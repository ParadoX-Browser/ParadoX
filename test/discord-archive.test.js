'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const D = require('../samples/paradox-discord-archive/lib.js');

const ITEM = {
  id: 'lib-1',
  title: '世界線ブラウザParadoXの拡張機能について',
  url: 'https://example.com/paradox',
  description: 'ブラウザの履歴を分岐として残す世界線ブラウザの紹介ページです',
  sectionPath: '開発/ブラウザ',
  memo: '拡張機能のイベント基盤が重要',
  savedAt: 123
};

test('discord archive: keywords from section, memo, title, description', () => {
  const kws = D.extractKeywords(ITEM);
  assert.ok(kws.length >= 3 && kws.length <= 6);
  /* Section segments weigh most. */
  assert.ok(kws.includes('ブラウザ'));
  assert.ok(kws.includes('開発'));
  /* Memo words outrank description-only words. */
  assert.ok(kws.includes('イベント'));
  /* Particles and generic page words never appear. */
  for (const bad of ['について', 'の', '紹介', 'ページ']) {
    assert.ok(!kws.includes(bad), bad);
  }
  /* No duplicates, nothing shorter than 2 characters. */
  assert.equal(new Set(kws).size, kws.length);
  assert.ok(kws.every((k) => [...k].length >= 2));
});

test('discord archive: keyword extraction edge cases', () => {
  assert.deepEqual(D.extractKeywords({}), []);
  assert.deepEqual(D.extractKeywords(null), []);
  const kws = D.extractKeywords(
    { title: 'Electron browser extension guide', memo: 'webhook' },
    3
  );
  assert.ok(kws.length <= 3);
  assert.ok(kws.includes('webhook'));
  assert.deepEqual(D.parseKeywords('a / b, c、a  d'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(D.parseKeywords(''), []);
});

test('discord archive: message format and payload', () => {
  const payload = D.buildPayload(ITEM, ['ブラウザ', '拡張']);
  assert.equal(
    payload.content,
    '**世界線ブラウザParadoXの拡張機能について**\n' +
      'キーワード: ブラウザ / 拡張\n' +
      'メモ: 拡張機能のイベント基盤が重要\n' +
      'https://example.com/paradox'
  );
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  /* No memo / no keywords: lines are omitted, URL stays last. */
  const bare = D.formatMessage({ title: 'T', url: 'https://x.example/' }, []);
  assert.equal(bare, '**T**\nhttps://x.example/');
});

test('discord archive: markdown escaping and 2000 char limit', () => {
  const content = D.formatMessage(
    {
      title: '**太字** _斜体_ `code`',
      memo: '@everyone 見て\n改行もある',
      url: 'https://example.com/'
    },
    ['a*b']
  );
  assert.ok(content.includes('\\*\\*太字\\*\\*'));
  assert.ok(content.includes('\\_斜体\\_'));
  assert.ok(content.includes('a\\*b'));
  assert.ok(!content.includes('\n改行'));
  const long = D.formatMessage(
    {
      title: '題'.repeat(500),
      memo: 'メ'.repeat(3000),
      url: 'https://example.com/keep-this-url'
    },
    ['キーワード']
  );
  assert.ok(long.length <= 2000);
  assert.ok(long.endsWith('https://example.com/keep-this-url'));
});

test('discord archive: webhook URL validation', () => {
  assert.equal(
    D.validateWebhookUrl(
      ' https://discord.com/api/webhooks/123456789/abc-DEF_123 '
    ),
    'https://discord.com/api/webhooks/123456789/abc-DEF_123'
  );
  assert.equal(
    D.validateWebhookUrl('https://discordapp.com/api/webhooks/1/token/'),
    'https://discordapp.com/api/webhooks/1/token'
  );
  for (const bad of [
    'http://discord.com/api/webhooks/1/token',
    'https://evil.example/api/webhooks/1/token',
    'https://discord.com.evil.example/api/webhooks/1/token',
    'https://discord.com/api/webhooks/abc/token',
    'https://discord.com/channels/1/2',
    'https://discord.com/api/webhooks/1/',
    'not a url',
    ''
  ]) {
    assert.equal(D.validateWebhookUrl(bad), null, bad);
  }
});

test('discord archive: item hash changes when edited', () => {
  const h = D.itemHash(ITEM);
  assert.equal(D.itemHash({ ...ITEM, savedAt: 999 }), h);
  assert.notEqual(D.itemHash({ ...ITEM, memo: '書き換えた' }), h);
  assert.notEqual(D.itemHash({ ...ITEM, sectionPath: '別/場所' }), h);
});
