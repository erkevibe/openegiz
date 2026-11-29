#!/usr/bin/env node
/**
 * Translation catalog tool for the OpenEgiz Grafana plugins (EN / RU / KK).
 *
 *   node scripts/i18n.mjs check  [pluginDir]   fail on any catalog drift (used by `make lint`)
 *   node scripts/i18n.mjs extract [pluginDir]  rewrite en-US from the source defaults
 *
 * Source of truth: every `t('key', 'English default', ...)` call and
 * `<Trans i18nKey="key">English default</Trans>` in `src/`. The en-US catalog
 * must equal the extracted defaults; ru-RU and kk-KZ must carry exactly the same
 * keys, with non-empty strings and the same `{{placeholders}}`.
 */
import fs from 'node:fs';
import path from 'node:path';

const [, , mode = 'check', dirArg] = process.argv;
const pluginDir = path.resolve(dirArg || process.cwd());
const srcDir = path.join(pluginDir, 'src');
const pluginJson = JSON.parse(fs.readFileSync(path.join(srcDir, 'plugin.json'), 'utf8'));
const ns = pluginJson.id;
const LOCALES = ['en-US', 'ru-RU', 'kk-KZ'];
const catalogPath = (locale) => path.join(srcDir, 'locales', locale, `${ns}.json`);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'locales' && entry.name !== 'node_modules') {
        walk(full, out);
      }
    } else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\.[jt]sx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function unescapeLiteral(raw, quote) {
  if (quote === '`' && raw.includes('${')) {
    return null;
  }
  return raw.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c);
}

const errors = [];
const extracted = new Map();

function record(key, value, where) {
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(key) || !key.includes('.')) {
    errors.push(`${where}: key "${key}" must be lowercase, dot-separated, kebab-case`);
  }
  if (value === null) {
    errors.push(`${where}: default for "${key}" must be a plain string (use {{vars}}, not \${...})`);
    return;
  }
  const prev = extracted.get(key);
  if (prev && prev.value !== value) {
    errors.push(`${where}: key "${key}" has two different defaults ("${prev.value}" at ${prev.where})`);
  }
  extracted.set(key, { value, where });
}

// t('key', 'default'  — whitespace/newlines allowed, any quote style.
const T_CALL = /(?<![\w.$])t\(\s*(['"`])([^'"`]+)\1\s*(,\s*(['"`])((?:\\.|(?!\4)[^\\])*)\4)?/g;
const TRANS = /<Trans\s+i18nKey=(['"])([^'"]+)\1[^>]*>([\s\S]*?)<\/Trans>/g;

for (const file of walk(srcDir)) {
  const text = fs.readFileSync(file, 'utf8');
  if (!/from '@grafana\/i18n'/.test(text)) {
    continue;
  }
  const rel = path.relative(pluginDir, file);
  for (const m of text.matchAll(T_CALL)) {
    const line = text.slice(0, m.index).split('\n').length;
    if (m[3] === undefined) {
      errors.push(`${rel}:${line}: t('${m[2]}') has no English default`);
      continue;
    }
    record(m[2], unescapeLiteral(m[5], m[4]), `${rel}:${line}`);
  }
  for (const m of text.matchAll(TRANS)) {
    const line = text.slice(0, m.index).split('\n').length;
    record(m[2], m[3].trim().replace(/\s+/g, ' '), `${rel}:${line}`);
  }
}

function nest(flat) {
  const root = {};
  for (const key of [...flat.keys()].sort()) {
    const parts = key.split('.');
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (typeof node[p] === 'string') {
        errors.push(`key "${key}" collides with leaf "${parts.slice(0, parts.indexOf(p) + 1).join('.')}"`);
        break;
      }
      node = node[p] ??= {};
    }
    node[parts.at(-1)] = flat.get(key).value ?? '';
  }
  return root;
}

function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') {
      flatten(v, key, out);
    } else {
      out.set(key, v);
    }
  }
  return out;
}

const placeholders = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

if (mode === 'extract') {
  if (errors.length) {
    errors.forEach((e) => console.error(`ERROR ${e}`));
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(catalogPath('en-US')), { recursive: true });
  fs.writeFileSync(catalogPath('en-US'), JSON.stringify(nest(extracted), null, 2) + '\n');
  console.log(`i18n: wrote ${extracted.size} keys to ${path.relative(pluginDir, catalogPath('en-US'))}`);
  process.exit(0);
}

const catalogs = Object.fromEntries(
  LOCALES.map((l) => {
    try {
      return [l, flatten(JSON.parse(fs.readFileSync(catalogPath(l), 'utf8')))];
    } catch (e) {
      errors.push(`${path.relative(pluginDir, catalogPath(l))}: ${e.message}`);
      return [l, new Map()];
    }
  })
);

const en = catalogs['en-US'];
for (const [key, { value, where }] of extracted) {
  if (!en.has(key)) {
    errors.push(`en-US: missing "${key}" (from ${where}); run: npm run i18n:extract`);
  } else if (value !== null && en.get(key) !== value) {
    errors.push(`en-US: "${key}" differs from the source default at ${where}; run: npm run i18n:extract`);
  }
}
for (const key of en.keys()) {
  if (!extracted.has(key)) {
    errors.push(`en-US: "${key}" is not used in src/ any more; run: npm run i18n:extract`);
  }
}
for (const locale of LOCALES.filter((l) => l !== 'en-US')) {
  const cat = catalogs[locale];
  for (const [key, enValue] of en) {
    if (!cat.has(key)) {
      errors.push(`${locale}: missing translation for "${key}" ("${enValue}")`);
    } else if (typeof cat.get(key) !== 'string' || !cat.get(key).trim()) {
      errors.push(`${locale}: empty translation for "${key}"`);
    } else if (placeholders(cat.get(key)) !== placeholders(enValue)) {
      errors.push(`${locale}: "${key}" placeholders {${placeholders(cat.get(key))}} != en-US {${placeholders(enValue)}}`);
    }
  }
  for (const key of cat.keys()) {
    if (!en.has(key)) {
      errors.push(`${locale}: stale key "${key}" not in en-US`);
    }
  }
}

if (errors.length) {
  errors.forEach((e) => console.error(`ERROR ${e}`));
  console.error(`\ni18n check (${ns}): ${errors.length} problem(s)`);
  process.exit(1);
}
console.log(`i18n check (${ns}): ok, ${en.size} keys complete in ${LOCALES.join(', ')}`);
