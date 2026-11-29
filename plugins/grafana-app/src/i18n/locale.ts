/**
 * Plugin-scoped locale resolution for the OpenEgiz app.
 *
 * Grafana 12 offers Russian as a user language but not Kazakh, so the app keeps
 * its own optional override (Auto / English / Russian / Kazakh) in localStorage.
 * "Auto" follows the Grafana user language; anything unsupported falls back to
 * English. The same key is read by the glTF 3D Scene panel.
 */
export const SUPPORTED_LOCALES = ['en-US', 'ru-RU', 'kk-KZ'] as const;
export type PluginLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: PluginLocale = 'en-US';
export const LOCALE_STORAGE_KEY = 'openegiz.locale';

/** Native names: a language picker always shows each language in itself. */
export const LOCALE_NATIVE_NAMES: Record<PluginLocale, string> = {
  'en-US': 'English',
  'ru-RU': 'Русский',
  'kk-KZ': 'Қазақша',
};

export function normalizeLocale(value: string | null | undefined): PluginLocale | undefined {
  if (!value) {
    return undefined;
  }
  const lower = value.toLowerCase();
  const exact = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === lower);
  if (exact) {
    return exact;
  }
  const lang = lower.split(/[-_]/)[0];
  return SUPPORTED_LOCALES.find((l) => l.toLowerCase().startsWith(lang + '-'));
}

/** Effective plugin locale: an explicit override wins, then the Grafana language. */
export function resolvePluginLocale(hostLanguage: string | undefined, override: string | null | undefined): PluginLocale {
  return normalizeLocale(override) ?? normalizeLocale(hostLanguage) ?? DEFAULT_LOCALE;
}

export function readLocaleOverride(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): PluginLocale | undefined {
  try {
    return normalizeLocale(storage?.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return undefined;
  }
}

/** `undefined` clears the override (Auto). */
export function writeLocaleOverride(
  locale: PluginLocale | undefined,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = safeStorage()
): void {
  try {
    if (locale) {
      storage?.setItem(LOCALE_STORAGE_KEY, locale);
    } else {
      storage?.removeItem(LOCALE_STORAGE_KEY);
    }
  } catch {
    // Private mode or blocked storage: the picker then only lasts until reload.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}
