'use strict';
const test = require('node:test');
const assert = require('node:assert');
const I18n = require('../src/i18n');
const Ai = require('../src/ai');

test('resolveLanguage: explicit choice wins, auto follows OS', () => {
  assert.equal(I18n.resolveLanguage('ja', 'en-US'), 'ja');
  assert.equal(I18n.resolveLanguage('en', 'ja-JP'), 'en');
  assert.equal(I18n.resolveLanguage('auto', 'ja-JP'), 'ja');
  assert.equal(I18n.resolveLanguage('auto', 'en-GB'), 'en');
  assert.equal(I18n.resolveLanguage('auto', 'fr-FR'), 'fr');
  assert.equal(I18n.resolveLanguage('auto', 'zh-Hans-CN'), 'zh-CN');
  assert.equal(I18n.resolveLanguage('auto', 'zh-Hant-TW'), 'zh-TW');
  assert.equal(I18n.resolveLanguage('auto', 'zh-HK'), 'zh-TW');
  assert.equal(I18n.resolveLanguage('ko', 'ja-JP'), 'ko');
  /* Unsupported OS languages fall back to English. */
  assert.equal(I18n.resolveLanguage('auto', 'sv-SE'), 'en');
  assert.equal(I18n.resolveLanguage('auto', ''), 'en');
  assert.equal(I18n.resolveLanguage(undefined, 'ja'), 'ja');
});

test('translate: English dictionary, Japanese fallback', () => {
  assert.equal(I18n.translate('設定', 'en'), 'Settings');
  assert.equal(I18n.translate('設定', 'ja'), '設定');
  /* Untranslated keys fall back to the Japanese source. */
  assert.equal(I18n.translate('未翻訳の文言', 'en'), '未翻訳の文言');
});

test('setLanguage / tr follow the active language', () => {
  I18n.setLanguage('en');
  assert.equal(I18n.getLanguage(), 'en');
  assert.equal(I18n.tr('戻る'), 'Back');
  I18n.setLanguage('ja');
  assert.equal(I18n.tr('戻る'), '戻る');
  /* A valid but unloaded pack code is kept and falls back to
     English; garbage codes are ignored. */
  I18n.setLanguage('xx');
  assert.equal(I18n.getLanguage(), 'xx');
  assert.equal(I18n.tr('戻る'), 'Back');
  I18n.setLanguage('not a lang!');
  assert.equal(I18n.getLanguage(), 'xx');
  I18n.setLanguage('ja');
});

test('language setting defaults to Japanese and normalises', () => {
  assert.equal(Ai.defaultSettings().language, 'ja');
  assert.equal(Ai.normalizeSettings({ language: 'en' }).language, 'en');
  assert.equal(Ai.normalizeSettings({ language: 'auto' }).language, 'auto');
  assert.equal(Ai.normalizeSettings({ language: 'fr' }).language, 'fr');
  assert.equal(Ai.normalizeSettings({ language: 'zh-TW' }).language, 'zh-TW');
  assert.equal(Ai.normalizeSettings({ language: 'xx' }).language, 'xx');
  assert.equal(
    Ai.normalizeSettings({ language: 'not a lang!' }).language,
    'ja'
  );
  assert.equal(Ai.normalizeSettings({}).language, 'ja');
});

test('bundled language list; Arabic is RTL', () => {
  assert.equal(I18n.LANGUAGE_IDS.length, 17);
  assert.equal(I18n.isRtl('ar'), true);
  assert.equal(I18n.isRtl('ja'), false);
  const ids = I18n.listLanguages().map((l) => l.id);
  assert.equal(ids[0], 'auto');
  assert.ok(ids.includes('zh-TW') && ids.includes('th'));
});

test('language packs: English base, fallback, variants, custom', () => {
  const pack = I18n.registerPack(
    {
      format: 'paradox-language-pack',
      code: 'fr',
      name: 'Français',
      base: 'en',
      strings: { Settings: 'Paramètres' }
    },
    { custom: true }
  );
  assert.equal(pack.code, 'fr');
  assert.equal(I18n.translate('設定', 'fr'), 'Paramètres');
  /* Untranslated strings fall back to the English base. */
  assert.equal(I18n.translate('戻る', 'fr'), 'Back');
  /* Variant shapes: flat map and Japanese-keyed dictionary. */
  I18n.registerPack({ language: 'tl', label: 'Tagalog', Back: 'Bumalik' });
  assert.equal(I18n.translate('戻る', 'tl'), 'Bumalik');
  I18n.registerPack({
    locale: 'ms',
    translations: { 設定: 'Tetapan' }
  });
  assert.equal(I18n.translate('設定', 'ms'), 'Tetapan');
  assert.ok(I18n.listLanguages().some((l) => l.id === 'tl'));
  assert.equal(I18n.normalizePack({ nope: 1 }), null);
  assert.equal(I18n.normalizePack(null), null);
  I18n.clearCustomPacks();
  I18n.setLanguage('ja');
});

test('Pararel packs: meta/messages ID keys load and merge', () => {
  /* Bundled-style base pack, then a Pararel user pack with the
     same code: its keys win, omitted keys keep the bundled
     text, and clearing custom packs restores the base. */
  I18n.registerPack({
    format: 'paradox-language-pack',
    code: 'fr',
    name: 'Français',
    base: 'en',
    strings: { Settings: 'Paramètres', Back: 'Retour' }
  });
  const merged = I18n.registerPack(
    {
      meta: { code: 'fr', label: 'French', nativeLabel: 'Français perso' },
      messages: {
        'common.settings': 'Réglages',
        'common.cancel': 'Annuler',
        'history.moreCount': '… encore {count}',
        'common.home': 42
      }
    },
    { custom: true }
  );
  assert.equal(merged.name, 'Français perso');
  assert.equal(I18n.translate('設定', 'fr'), 'Réglages');
  assert.equal(I18n.translate('戻る', 'fr'), 'Retour');
  /* Non-string values are skipped, not fatal. */
  assert.equal(I18n.translateId('common.home', 'fr'), 'Home');
  /* Placeholders survive conversion and substitute by ID. */
  assert.equal(
    I18n.translateId('history.moreCount', 'fr', { count: 3 }),
    '… encore 3'
  );
  assert.equal(I18n.formatMessage('… {count} more', { count: 2 }), '… 2 more');
  I18n.clearCustomPacks();
  assert.equal(I18n.translate('設定', 'fr'), 'Paramètres');
  /* Flat ID map: code comes from the file name. */
  I18n.registerPack(
    { 'common.back': 'Bumalik' },
    { custom: true, fallbackCode: 'tl' }
  );
  assert.equal(I18n.translate('戻る', 'tl'), 'Bumalik');
  I18n.clearCustomPacks();
  /* Invalid packs are refused, never thrown. */
  assert.equal(
    I18n.normalizePack({ meta: { code: 'bad code!' }, messages: { a: 'b' } }),
    null
  );
  assert.equal(
    I18n.normalizePack({ meta: { code: 'xx' }, messages: {} }),
    null
  );
  assert.equal(I18n.MAX_PACK_BYTES, 2 * 1024 * 1024);
});

test('sample/export packs are Pararel form and round-trip', () => {
  const sample = I18n.samplePack();
  assert.equal(sample.meta.code, 'xx');
  assert.equal(sample.messages['common.settings'], 'Settings');
  assert.equal(sample.messages['common.cancel'], 'Cancel');
  /* ParadoX-only strings without an ID stay as English keys. */
  assert.ok(Object.keys(sample.messages).length > 700);
  /* A bundled-style pack exports to ID keys Pararel can read,
     and loading that export gives the same translations. */
  const exported = I18n.toPararelPack(
    {
      code: 'fr',
      name: 'Français',
      strings: { Settings: 'Paramètres', Back: 'Retour' },
      packVersion: '1.2.3',
      author: 'tester',
      minVersion: '1.0.1',
      maxVersion: null
    },
    { extra: true }
  );
  assert.equal(exported.meta.nativeLabel, 'Français');
  assert.equal(exported.messages['common.settings'], 'Paramètres');
  assert.equal(exported.messages['common.back'], 'Retour');
  assert.equal(exported.messages['ui.back'], 'Retour');
  assert.equal(exported.packVersion, '1.2.3');
  I18n.registerPack(exported, { custom: true });
  assert.equal(I18n.translate('設定', 'fr'), 'Paramètres');
  I18n.clearCustomPacks();
  I18n.setLanguage('ja');
});
