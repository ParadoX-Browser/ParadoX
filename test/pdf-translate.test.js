'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Translate = require('../src/translate');
const PdfExtract = require('../src/pdf-extract');
const Ai = require('../src/ai');

test('normalizeLang maps tags to registry spellings', () => {
  assert.equal(Translate.normalizeLang('ja-JP'), 'ja');
  assert.equal(Translate.normalizeLang('zh-Hant'), 'zh_hant');
  assert.equal(Translate.normalizeLang('zh-CN'), 'zh');
  assert.equal(Translate.normalizeLang(''), '');
  assert.equal(Translate.normalizeLang('not a lang!'), '');
});

test('detectLanguage uses script and lang attribute', () => {
  assert.equal(
    Translate.detectLanguage('これはテストです。日本語の文章です。', ''),
    'ja'
  );
  assert.equal(
    Translate.detectLanguage('This is an English paragraph for testing.', ''),
    'en'
  );
  assert.equal(
    Translate.detectLanguage('Bonjour le monde, ceci est un texte.', 'fr'),
    'fr'
  );
});

test('isPdfUrl judges by address', () => {
  assert.equal(PdfExtract.isPdfUrl('https://example.com/a.PDF'), true);
  assert.equal(PdfExtract.isPdfUrl('https://example.com/a.pdf?x=1'), true);
  assert.equal(PdfExtract.isPdfUrl('https://example.com/a.html'), false);
  assert.equal(PdfExtract.isPdfUrl('data:application/pdf;base64,AAAA'), true);
});

test('isPdfBytes checks the magic', () => {
  assert.equal(PdfExtract.isPdfBytes(Buffer.from('%PDF-1.7 rest')), true);
  assert.equal(PdfExtract.isPdfBytes(Buffer.from('<html>no</html>')), false);
});

test('contentDispositionFilename handles plain and encoded names', () => {
  assert.equal(
    PdfExtract.contentDispositionFilename(
      'attachment; filename="1706.03762v7.pdf"'
    ),
    '1706.03762v7.pdf'
  );
  assert.equal(
    PdfExtract.contentDispositionFilename(
      "attachment; filename*=UTF-8''%E8%AB%96%E6%96%87.pdf"
    ),
    '論文.pdf'
  );
  assert.equal(PdfExtract.contentDispositionFilename(''), '');
});

test('groupTextItems groups lines into paragraphs with boxes', () => {
  const item = (str, x, y, h) => ({
    str,
    transform: [h, 0, 0, h, x, y],
    width: str.length * h * 0.5,
    height: h
  });
  const paras = PdfExtract.groupTextItems(
    [
      item('Hello world this is', 72, 700, 12),
      item('a first paragraph.', 72, 684, 12),
      item('Second paragraph here.', 72, 640, 12)
    ],
    612,
    792
  );
  assert.equal(paras.length, 2);
  assert.match(paras[0].text, /Hello world/);
  assert.match(paras[1].text, /Second paragraph/);
  assert.ok(paras[0].y < paras[1].y);
});

test('translate target language setting defaults and validates', () => {
  assert.equal(Ai.normalizeSettings(null).translateTargetLang, 'ja');
  assert.equal(
    Ai.normalizeSettings({ translateTargetLang: 'en' }).translateTargetLang,
    'en'
  );
  assert.equal(
    Ai.normalizeSettings({ translateTargetLang: 'zh_hant' })
      .translateTargetLang,
    'zh_hant'
  );
  assert.equal(
    Ai.normalizeSettings({ translateTargetLang: 'x;rm' }).translateTargetLang,
    'ja'
  );
});
