'use strict';
(function () {
  /* ParadoX UI internationalisation — language packs.

   Japanese is the source language in code: UI calls tr('設定').
   English is the pack base language: the bundled English
   dictionary (src/locales/en.js) maps each Japanese source string
   to English, and every other language is a JSON language pack
   keyed by the English text:

     {
       "format": "paradox-language-pack",
       "version": 1,
       "code": "fr",
       "name": "Français",
       "base": "en",
       "rtl": false,
       "strings": { "Settings": "Paramètres", ... }
     }

   Bundled packs live in src/languages/<code>.json. Custom packs
   are imported from Settings → Language (or dropped into the
   userData "languages" folder) and can be reloaded without
   restarting. A pack that has not translated a string falls back
   to the English base text (then to the Japanese source), so a
   partial pack never breaks the UI. A custom pack whose code
   matches a bundled pack merges over it: its keys win, keys it
   omits keep the bundled text, then English.

   Pararel packs are interchangeable with ParadoX packs. Pararel
   keys its messages by ID instead of English text:

     {
       "meta": { "code": "fr", "label": "French",
                 "nativeLabel": "Français" },
       "messages": { "common.settings": "Paramètres", ... }
     }

   src/pararel-ids.js (generated from Pararel's base pack by
   scripts/generate-pararel-ids.js) maps each ID to its English
   text, so an ID key is converted to the English-text key on
   load and converted back when ParadoX writes a sample pack or
   exports a pack (toPararelPack). A flat { "key": "text" } map
   also works in either key space, with the code taken from the
   file name. Placeholders use {name} in both browsers and are
   substituted by translate()/tr() when params are passed, and
   by translateId() for ID-keyed lookups. Other accepted
   variants: meta fields named language/locale/id and
   name/label/nativeName, the dictionary under
   translations/dictionary, and dictionaries keyed by the
   Japanese source strings instead of English. Broken packs,
   invalid codes and non-string values are skipped, never fatal;
   pack files over 2 MB are refused by the loaders. */

  const BUNDLED_LANGUAGES = [
    { id: 'ja', label: '日本語' },
    { id: 'en', label: 'English' },
    { id: 'zh-CN', label: '简体中文' },
    { id: 'zh-TW', label: '繁體中文' },
    { id: 'ko', label: '한국어' },
    { id: 'es', label: 'Español' },
    { id: 'fr', label: 'Français' },
    { id: 'de', label: 'Deutsch' },
    { id: 'pt', label: 'Português' },
    { id: 'ru', label: 'Русский' },
    { id: 'it', label: 'Italiano' },
    { id: 'nl', label: 'Nederlands' },
    { id: 'ar', label: 'العربية', rtl: true },
    { id: 'hi', label: 'हिन्दी' },
    { id: 'id', label: 'Bahasa Indonesia' },
    { id: 'vi', label: 'Tiếng Việt' },
    { id: 'th', label: 'ไทย' }
  ];
  const LANGUAGE_IDS = BUNDLED_LANGUAGES.map((l) => l.id);
  const RTL_BASES = ['ar', 'he', 'fa', 'ur'];
  /* Same cap as Pararel: pack files over 2 MB are skipped. */
  const MAX_PACK_BYTES = 2 * 1024 * 1024;

  /* English base dictionary: Japanese source -> English. */
  let EN = {};
  /* Pararel ID -> English text (see header). */
  let PARAREL_IDS = {};
  if (typeof module !== 'undefined' && module.exports) {
    try {
      EN = require('./locales/en');
    } catch (_e) {
      EN = {};
    }
    try {
      PARAREL_IDS = require('./pararel-ids');
    } catch (_e) {
      PARAREL_IDS = {};
    }
  } else if (typeof window !== 'undefined') {
    if (window.ParadoxLocaleEn) EN = window.ParadoxLocaleEn;
    if (window.ParadoxPararelIds) PARAREL_IDS = window.ParadoxPararelIds;
  }
  /* English text -> every Pararel ID with that text (several IDs
     can share one English string; an export writes them all so
     Pararel finds the translation under whichever ID it asks). */
  const IDS_BY_ENGLISH = {};
  for (const [id, english] of Object.entries(PARAREL_IDS)) {
    if (!IDS_BY_ENGLISH[english]) IDS_BY_ENGLISH[english] = [];
    IDS_BY_ENGLISH[english].push(id);
  }

  /* Registered packs by code: {code, name, rtl, strings, custom}.
     strings is keyed by English base text (Pararel ID keys are
     converted to that shape on register and also kept under
     their ID, so translateId() and re-export stay exact; a pack
     keyed by the Japanese source is kept as-is and translate()
     checks both key spaces). BASE_PACKS holds the bundled pack
     per code so a same-code custom pack can merge over it and
     clearing custom packs restores the bundled text. */
  const PACKS = {};
  const BASE_PACKS = {};
  let currentLanguage = 'ja';

  function isValidCode(code) {
    return (
      typeof code === 'string' &&
      /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)
    );
  }

  const DANGEROUS_KEYS = ['__proto__', 'constructor', 'prototype'];
  /* Top-level fields that are pack metadata, not flat messages. */
  const META_KEYS = [
    'meta',
    '__meta',
    'format',
    'version',
    'code',
    'language',
    'locale',
    'id',
    'name',
    'label',
    'nativeName',
    'native_name',
    'nativeLabel',
    'base',
    'rtl',
    'dir',
    'packVersion',
    'author',
    'paradox',
    'app',
    'minVersion',
    'maxVersion',
    'minAppVersion',
    'maxAppVersion'
  ];

  /* Normalise a parsed pack JSON (any accepted variant, ParadoX
     or Pararel) into {code, name, rtl, strings} or return null
     when unusable. Non-string values are skipped. */
  function normalizePack(raw, fallbackCode) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const meta =
      raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta)
        ? raw.meta
        : raw.__meta &&
            typeof raw.__meta === 'object' &&
            !Array.isArray(raw.__meta)
          ? raw.__meta
          : {};
    let strings =
      raw.strings || raw.translations || raw.messages || raw.dictionary;
    if (!strings || typeof strings !== 'object' || Array.isArray(strings)) {
      /* Flat map: the object itself is the dictionary. */
      strings = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string' && !META_KEYS.includes(k)) {
          strings[k] = v;
        }
      }
      if (!Object.keys(strings).length) return null;
    }
    const entries = Object.entries(strings).filter(
      ([k, v]) =>
        typeof v === 'string' &&
        !DANGEROUS_KEYS.includes(k) &&
        k !== '__meta' &&
        k !== 'meta'
    );
    if (!entries.length) return null;
    const clean = {};
    /* Pararel ID keys first (kept under the ID and converted to
       the English-text key), then plain keys, so an explicit
       English/Japanese key in the same pack wins over the
       converted one. */
    for (const [k, v] of entries) {
      if (typeof PARAREL_IDS[k] === 'string') {
        clean[k] = v;
        clean[PARAREL_IDS[k]] = v;
      }
    }
    for (const [k, v] of entries) {
      if (typeof PARAREL_IDS[k] !== 'string') clean[k] = v;
    }
    const code =
      raw.code ||
      meta.code ||
      raw.language ||
      raw.locale ||
      raw.id ||
      fallbackCode;
    if (!isValidCode(code)) return null;
    const name =
      raw.name ||
      meta.nativeLabel ||
      meta.label ||
      raw.label ||
      raw.nativeName ||
      raw.native_name ||
      meta.nativeName ||
      code;
    const rtl =
      raw.rtl === true ||
      meta.rtl === true ||
      raw.dir === 'rtl' ||
      meta.dir === 'rtl' ||
      RTL_BASES.includes(String(code).split('-')[0].toLowerCase());
    const range = raw.paradox || raw.app || meta.paradox || {};
    const minVersion =
      raw.minVersion || raw.minAppVersion || range.minVersion || null;
    const maxVersion =
      raw.maxVersion || raw.maxAppVersion || range.maxVersion || null;
    /* A numeric top-level version is the ParadoX format version,
       not the pack version. */
    const packVersion =
      raw.packVersion ||
      meta.packVersion ||
      (typeof raw.version === 'string' ? raw.version : null) ||
      '1.0.0';
    return {
      code,
      name: String(name),
      rtl,
      strings: clean,
      packVersion: String(packVersion),
      author: String(raw.author || meta.author || ''),
      minVersion: minVersion ? String(minVersion) : null,
      maxVersion: maxVersion ? String(maxVersion) : null
    };
  }

  function registerPack(raw, opts) {
    const pack = normalizePack(raw, opts && opts.fallbackCode);
    if (!pack) return null;
    pack.custom = !!(opts && opts.custom);
    if (!pack.custom) {
      BASE_PACKS[pack.code] = pack;
      /* A custom pack already merged over an older base keeps
         winning; reloading bundled packs alone replaces. */
      if (!PACKS[pack.code] || !PACKS[pack.code].custom) {
        PACKS[pack.code] = pack;
      }
      return PACKS[pack.code];
    }
    const base = BASE_PACKS[pack.code];
    if (base) {
      /* Same code as a bundled pack: merge over it. The custom
         keys win; omitted keys keep the bundled text (then
         English at lookup time). A nameless override (flat map,
         name fell back to the code) keeps the bundled name. */
      const merged = {
        ...base,
        ...pack,
        name: pack.name === pack.code ? base.name : pack.name,
        rtl: pack.rtl || base.rtl,
        author: pack.author || base.author,
        minVersion: pack.minVersion || base.minVersion,
        maxVersion: pack.maxVersion || base.maxVersion,
        strings: { ...base.strings, ...pack.strings },
        custom: true
      };
      PACKS[pack.code] = merged;
      return merged;
    }
    const existing = PACKS[pack.code];
    if (existing && existing.custom) {
      /* Two custom files for one code: later keys win. */
      existing.strings = { ...existing.strings, ...pack.strings };
      if (pack.name !== pack.code) existing.name = pack.name;
      existing.packVersion = pack.packVersion;
      if (pack.author) existing.author = pack.author;
      return existing;
    }
    PACKS[pack.code] = pack;
    return pack;
  }

  function clearCustomPacks() {
    for (const code of Object.keys(PACKS)) {
      if (PACKS[code].custom) {
        if (BASE_PACKS[code]) PACKS[code] = BASE_PACKS[code];
        else delete PACKS[code];
      }
    }
  }

  /* Language picker entries: auto, bundled, then custom packs
     (a custom pack with a bundled code replaces its label). */
  function listLanguages() {
    const out = [{ id: 'auto', label: '自動（OSの設定）' }];
    const seen = new Set();
    for (const l of BUNDLED_LANGUAGES) {
      const pack = PACKS[l.id];
      out.push({ id: l.id, label: pack ? pack.name : l.label });
      seen.add(l.id);
    }
    for (const pack of Object.values(PACKS)) {
      if (!seen.has(pack.code)) {
        out.push({ id: pack.code, label: pack.name });
      }
    }
    return out;
  }

  function knownLanguage(code) {
    return (
      code === 'ja' ||
      code === 'en' ||
      LANGUAGE_IDS.includes(code) ||
      !!PACKS[code]
    );
  }

  /* Resolve the stored setting against the OS locale. Chinese
     script variants map to zh-CN / zh-TW; a custom pack whose code
     matches the OS language wins; unsupported OS languages fall
     back to English. The stored value stays "auto" (the same
     setting value Pararel uses), never the resolved code. */
  function resolveLanguage(setting, osLocale) {
    if (setting && setting !== 'auto' && knownLanguage(setting)) {
      return setting;
    }
    if (setting && setting !== 'auto' && isValidCode(setting)) {
      /* A pack that is not loaded (yet): keep the choice; strings
         fall back to English until the pack registers. */
      return setting;
    }
    const os = String(osLocale || '')
      .toLowerCase()
      .replace('_', '-');
    if (
      os.startsWith('zh-tw') ||
      os.startsWith('zh-hk') ||
      os.startsWith('zh-mo') ||
      os.includes('hant')
    ) {
      return 'zh-TW';
    }
    if (os.startsWith('zh')) return 'zh-CN';
    const base = os.split('-')[0];
    for (const code of Object.keys(PACKS)) {
      if (code.toLowerCase() === os || code.toLowerCase() === base) {
        return code;
      }
    }
    if (LANGUAGE_IDS.includes(base)) return base;
    return 'en';
  }

  function isRtl(lang) {
    const code = lang || currentLanguage;
    if (PACKS[code]) return !!PACKS[code].rtl;
    const bundled = BUNDLED_LANGUAGES.find((l) => l.id === code);
    if (bundled) return !!bundled.rtl;
    return RTL_BASES.includes(String(code).split('-')[0].toLowerCase());
  }

  function setLanguage(lang) {
    if (knownLanguage(lang) || isValidCode(lang)) currentLanguage = lang;
    return currentLanguage;
  }

  function getLanguage() {
    return currentLanguage;
  }

  /* Substitute {name} placeholders; a placeholder without a
     matching param is left as-is so the gap stays visible. */
  function formatMessage(template, params) {
    if (!params || typeof template !== 'string') return template;
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(params, name)
        ? String(params[name])
        : m
    );
  }

  /* Translate one UI string. Japanese is the source; English is
     the pack base; other languages look up the English text in
     their pack and fall back to English when untranslated. */
  function translate(key, lang, params) {
    const code = lang || currentLanguage;
    if (code === 'ja') return formatMessage(key, params);
    const english = typeof EN[key] === 'string' ? EN[key] : key;
    if (code === 'en') return formatMessage(english, params);
    const pack = PACKS[code];
    if (pack) {
      if (typeof pack.strings[english] === 'string') {
        return formatMessage(pack.strings[english], params);
      }
      /* Pack keyed by the Japanese source instead. */
      if (typeof pack.strings[key] === 'string') {
        return formatMessage(pack.strings[key], params);
      }
    }
    return formatMessage(english, params);
  }

  function tr(key, params) {
    return translate(key, null, params);
  }

  /* Translate by Pararel ID: the pack's ID entry wins, then its
     English-text entry, then Pararel's English base text, then
     the ID itself so a gap is visible instead of blank. */
  function translateId(id, lang, params) {
    const code = lang || currentLanguage;
    const english = typeof PARAREL_IDS[id] === 'string' ? PARAREL_IDS[id] : id;
    if (code !== 'en' && code !== 'ja') {
      const pack = PACKS[code];
      if (pack) {
        if (typeof pack.strings[id] === 'string') {
          return formatMessage(pack.strings[id], params);
        }
        if (typeof pack.strings[english] === 'string') {
          return formatMessage(pack.strings[english], params);
        }
      }
    }
    if (code === 'ja') {
      /* Japanese source for this English text, when known. */
      for (const [ja, en] of Object.entries(EN)) {
        if (en === english) return formatMessage(ja, params);
      }
    }
    return formatMessage(english, params);
  }

  function compareVersions(a, b) {
    const pa = String(a)
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
    const pb = String(b)
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  /* Is a pack compatible with this ParadoX version? Packs may
     declare paradox.minVersion / maxVersion; outside the range
     the pack still loads (strings fall back to English) but the
     UI warns. */
  function packCompatible(pack, appVersion) {
    if (!pack || !appVersion) return true;
    const range = pack.paradox || pack.app || {};
    const min = pack.minVersion || range.minVersion;
    const max = pack.maxVersion || range.maxVersion;
    if (min && compareVersions(appVersion, min) < 0) return false;
    if (max && compareVersions(appVersion, max) > 0) return false;
    return true;
  }

  /* Write a pack in Pararel form ({meta, messages}, ID keys) so
     Pararel can read what ParadoX produces. English-text keys
     expand to every Pararel ID with that text; strings with no
     ID stay under their English text (Pararel ignores keys it
     does not know, ParadoX reads them back). With opts.extra,
     ParadoX-only fields (packVersion, author, paradox range,
     rtl) ride along at the top level for the community pack
     store; Pararel ignores unknown fields. */
  function toPararelPack(pack, opts) {
    const normalized =
      pack && pack.strings ? pack : normalizePack(pack, opts && opts.code);
    if (!normalized) return null;
    const messages = {};
    for (const [k, v] of Object.entries(normalized.strings)) {
      if (typeof v !== 'string') continue;
      if (typeof PARAREL_IDS[k] === 'string') {
        messages[k] = v;
      } else if (IDS_BY_ENGLISH[k]) {
        for (const id of IDS_BY_ENGLISH[k]) {
          if (typeof messages[id] !== 'string') messages[id] = v;
        }
      } else {
        messages[k] = v;
      }
    }
    const out = {
      meta: {
        code: normalized.code,
        label: normalized.name,
        nativeLabel: normalized.name
      },
      messages
    };
    if (opts && opts.extra) {
      out.rtl = !!normalized.rtl;
      out.packVersion = normalized.packVersion || '1.0.0';
      out.author = normalized.author || '';
      out.paradox = {
        minVersion: normalized.minVersion || null,
        maxVersion: normalized.maxVersion || null
      };
    }
    return out;
  }

  /* Sample pack template in Pararel form: every Pararel ID and
     every ParadoX English base string mapped to its English
     text, ready to translate in either browser. */
  function samplePack() {
    const strings = {};
    for (const [id, english] of Object.entries(PARAREL_IDS)) {
      strings[id] = english;
    }
    for (const v of Object.values(EN)) {
      if (v && typeof strings[v] !== 'string') strings[v] = v;
    }
    return toPararelPack({
      code: 'xx',
      name: 'My Language',
      rtl: false,
      strings,
      packVersion: '1.0.0',
      author: '',
      minVersion: null,
      maxVersion: null
    });
  }

  const ParadoxI18n = {
    LANGUAGES: BUNDLED_LANGUAGES,
    LANGUAGE_IDS,
    PACKS,
    MAX_PACK_BYTES,
    isValidCode,
    normalizePack,
    registerPack,
    clearCustomPacks,
    listLanguages,
    knownLanguage,
    resolveLanguage,
    isRtl,
    setLanguage,
    getLanguage,
    translate,
    tr,
    translateId,
    formatMessage,
    samplePack,
    toPararelPack,
    compareVersions,
    packCompatible,
    englishBase: () => EN,
    pararelIds: () => PARAREL_IDS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ParadoxI18n;
  }
  if (typeof window !== 'undefined') {
    window.ParadoxI18n = ParadoxI18n;
  }
})();
