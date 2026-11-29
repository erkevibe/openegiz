import { normalizeLocale, readLocaleOverride, resolvePluginLocale, writeLocaleOverride, LOCALE_STORAGE_KEY } from './locale';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
};

describe('plugin locale', () => {
  it('normalizes codes and bare languages', () => {
    expect(normalizeLocale('ru-RU')).toBe('ru-RU');
    expect(normalizeLocale('ru')).toBe('ru-RU');
    expect(normalizeLocale('KK_kz')).toBe('kk-KZ');
    expect(normalizeLocale('en-GB')).toBe('en-US');
    expect(normalizeLocale('de-DE')).toBeUndefined();
    expect(normalizeLocale('')).toBeUndefined();
  });

  it('prefers the override, then the Grafana language, then English', () => {
    expect(resolvePluginLocale('en-US', 'kk-KZ')).toBe('kk-KZ');
    expect(resolvePluginLocale('ru-RU', 'en-US')).toBe('en-US');
    expect(resolvePluginLocale('ru-RU', undefined)).toBe('ru-RU');
    expect(resolvePluginLocale('fr-FR', null)).toBe('en-US');
    expect(resolvePluginLocale(undefined, 'garbage')).toBe('en-US');
  });

  it('persists and clears the override', () => {
    const s = memoryStorage();
    writeLocaleOverride('kk-KZ', s);
    expect(s.data.get(LOCALE_STORAGE_KEY)).toBe('kk-KZ');
    expect(readLocaleOverride(s)).toBe('kk-KZ');
    writeLocaleOverride(undefined, s);
    expect(readLocaleOverride(s)).toBeUndefined();
  });

  it('survives throwing storage', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readLocaleOverride(broken)).toBeUndefined();
  });
});
