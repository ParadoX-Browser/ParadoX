'use strict';
/* Report translation coverage.
 *
 * UI code passes Japanese source strings to tr(). English is the
 * language-pack base: src/locales/en.js maps Japanese -> English,
 * and each pack in src/languages/<code>.json maps English ->
 * translation. This script checks that English covers every UI
 * string and that each bundled pack covers every English string
 * (untranslated pack strings fall back to English at runtime).
 *
 * Usage: node scripts/check-i18n.js [code ...]  (default: all)
 * Exit code 1 when anything is missing. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const JA = /[぀-ヿ一-鿿]/;

const SOURCE_FILES = [
  'src/renderer/app.js',
  'src/main.js',
  'src/logic.js',
  'src/ai.js',
  'src/extensions.js',
  'src/hub.js',
  'src/sync.js',
  'src/update.js',
  'src/hello.js'
];

function unescapeLiteral(body) {
  return body.replace(/\\(.)/g, (_m, c) =>
    c === 'n' ? '\n' : c === 't' ? '\t' : c
  );
}

function collectKeys() {
  const keys = new Set();
  const trRe = /\btr\w*\(\s*'((?:\\.|[^'\\])*)'\s*\)/g;
  for (const rel of SOURCE_FILES) {
    let src = fs.readFileSync(path.join(root, rel), 'utf8');
    /* Screenshot fixtures carry sample page titles as data, not
       UI strings; they are not translated. */
    src = src.replace(
      /function setup\w*Screenshot\([^)]*\) \{[\s\S]*?\n\}\n/g,
      ''
    );
    for (const m of src.matchAll(trRe)) {
      const key = unescapeLiteral(m[1]);
      if (JA.test(key)) keys.add(key);
    }
    /* Label constants keep Japanese values and are translated
       where they are shown; collect every Japanese string
       literal so they are covered too. */
    const litRe = /'((?:\\.|[^'\\\n])*)'/g;
    for (const m of src.matchAll(litRe)) {
      const key = unescapeLiteral(m[1]);
      if (JA.test(key)) keys.add(key);
    }
  }
  const html = fs.readFileSync(
    path.join(root, 'src/renderer/index.html'),
    'utf8'
  );
  for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]*)"/g)) {
    if (JA.test(m[1])) keys.add(m[1]);
  }
  return keys;
}

const keys = collectKeys();
const en = require(path.join(root, 'src/locales/en.js'));
let failed = false;

const enMissing = [...keys].filter((k) => typeof en[k] !== 'string');
console.log(
  'en: ' + (keys.size - enMissing.length) + '/' + keys.size + ' translated'
);
for (const k of enMissing) console.log('  missing: ' + JSON.stringify(k));
if (enMissing.length) failed = true;

const englishStrings = [...new Set(Object.values(en).filter(Boolean))];
const packDir = path.join(root, 'src/languages');
const codes = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.existsSync(packDir)
    ? fs
        .readdirSync(packDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .sort()
    : [];
for (const code of codes) {
  const pack = JSON.parse(
    fs.readFileSync(path.join(packDir, code + '.json'), 'utf8')
  );
  const strings = pack.strings || {};
  const missing = englishStrings.filter((s) => typeof strings[s] !== 'string');
  console.log(
    code +
      ': ' +
      (englishStrings.length - missing.length) +
      '/' +
      englishStrings.length +
      ' translated'
  );
  for (const k of missing) console.log('  missing: ' + JSON.stringify(k));
  if (missing.length) failed = true;
}
process.exit(failed ? 1 : 0);
