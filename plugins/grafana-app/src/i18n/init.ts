import i18next from 'i18next';
import { initPluginTranslations } from '@grafana/i18n';

import { PLUGIN_ID } from 'utils/data/consts';
import { PluginLocale, readLocaleOverride, resolvePluginLocale } from './locale';

type Catalog = Record<string, unknown>;

const loaders: Record<PluginLocale, () => Promise<{ default: Catalog }>> = {
  'en-US': () => import(/* webpackChunkName: "locale-en-US" */ '../locales/en-US/openegiz-app.json'),
  'ru-RU': () => import(/* webpackChunkName: "locale-ru-RU" */ '../locales/ru-RU/openegiz-app.json'),
  'kk-KZ': () => import(/* webpackChunkName: "locale-kk-KZ" */ '../locales/kk-KZ/openegiz-app.json'),
};

// i18next is a Grafana-shared external: this is the host instance.
const host = (): typeof i18next => ((i18next as any).default ?? i18next) as typeof i18next;

let ready: Promise<PluginLocale> | undefined;
let active: PluginLocale = 'en-US';

/** The plugin locale in effect after `initI18n()` resolved. */
export const getPluginLocale = (): PluginLocale => active;

/**
 * Initialise the plugin namespace once. Never awaited at module scope:
 * Grafana loads plugin modules as synchronous AMD factories, so the root
 * component waits for this promise instead (see `I18nGate`).
 *
 * The effective catalog is registered under the HOST's active language for the
 * plugin namespace only (overwrite = true), so a Kazakh override works although
 * Grafana has no Kazakh UI, and Grafana's own strings stay untouched. Missing
 * keys fall back to the English default passed to `t()`.
 */
export function initI18n(): Promise<PluginLocale> {
  if (!ready) {
    ready = (async () => {
      try {
        const { language } = await initPluginTranslations(PLUGIN_ID);
        const locale = resolvePluginLocale(language, readLocaleOverride());
        const catalog = (await loaders[locale]()).default;
        host().addResourceBundle(language, PLUGIN_ID, catalog, true, true);
        active = locale;
      } catch (err) {
        console.error('[openegiz] could not load translations, using English', err);
      }
      return active;
    })();
  }
  return ready;
}
