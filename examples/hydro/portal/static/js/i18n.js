/**
 * EN / KZ localization engine for OpenEgiz Hydro Portal.
 */

const catalogs = { en: {}, kz: {} };
let currentLang = 'en';
const listeners = new Set();

export async function initI18n() {
  const [enRes, kzRes] = await Promise.all([
    fetch('/i18n/en.json'),
    fetch('/i18n/kz.json'),
  ]);
  catalogs.en = await enRes.json();
  catalogs.kz = await kzRes.json();

  const saved = window.localStorage?.getItem('openegiz_hydro_lang');
  if (saved === 'en' || saved === 'kz') {
    currentLang = saved;
  }
  document.documentElement.lang = currentLang === 'kz' ? 'kk' : 'en';
  applyTranslations();
  return currentLang;
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (lang !== 'en' && lang !== 'kz') return;
  currentLang = lang;
  try {
    window.localStorage?.setItem('openegiz_hydro_lang', lang);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  document.documentElement.lang = lang === 'kz' ? 'kk' : 'en';
  applyTranslations();
  for (const fn of listeners) {
    fn(currentLang);
  }
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key, vars = null) {
  const dict = catalogs[currentLang] || catalogs.en;
  let text = dict[key] ?? catalogs.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key);
    }
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
}

/** Plural-aware lookup: uses `${base}_one` for n === 1 and `${base}_many` otherwise. */
export function tn(base, n, vars = {}) {
  return t(Number(n) === 1 ? `${base}_one` : `${base}_many`, { n, ...vars });
}
