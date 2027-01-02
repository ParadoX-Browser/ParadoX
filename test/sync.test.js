'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic');
const Sync = require('../src/sync');

test('sync payload: excludes secret, tabs, cookies', () => {
  const data = L.extractSyncData(
    {
      bookmarks: [{ id: 'b1', title: 'A', url: 'https://a.example/' }],
      library: [{ id: 'l1', title: '本', url: 'https://b.example/' }],
      widgets: [{ id: 'w1', type: 'memo', text: 'メモ' }],
      sections: {
        normal: [{ id: 'main', name: 'メイン' }],
        secret: [{ id: 'sec-secret', name: '秘密' }],
        temp: [{ id: 'main', name: 'メイン' }]
      },
      settings: { theme: 'dark' },
      tabs: [{ id: 't1', mode: 'secret' }],
      favicons: { 'https://a.example': { data: 'x' } }
    },
    1000
  );
  const json = JSON.stringify(data);
  assert.ok(!json.includes('sec-secret'));
  assert.ok(!json.includes('favicons'));
  assert.ok(!json.includes('"tabs"'));
  assert.strictEqual(data.bookmarks.length, 1);
  assert.strictEqual(data.updatedAt, 1000);
});

test('sync merge: union by id, newer wins same id and settings', () => {
  const local = L.extractSyncData(
    {
      bookmarks: [{ id: 'b1', title: '旧', url: 'https://a.example/' }],
      settings: { theme: 'dark' },
      sections: { normal: [{ id: 'main', name: 'メイン' }], temp: [] }
    },
    1000
  );
  const remote = L.extractSyncData(
    {
      bookmarks: [
        { id: 'b1', title: '新', url: 'https://a.example/' },
        { id: 'b2', title: '追加', url: 'https://b.example/' }
      ],
      settings: { theme: 'light' },
      sections: { normal: [{ id: 'main', name: 'メイン' }], temp: [] }
    },
    2000
  );
  const merged = L.mergeSyncData(local, remote);
  assert.strictEqual(merged.bookmarks.length, 2);
  assert.strictEqual(merged.bookmarks.find((b) => b.id === 'b1').title, '新');
  assert.strictEqual(merged.settings.theme, 'light');
  // Applying keeps secret sections untouched.
  const state = {
    bookmarks: [],
    library: [],
    widgets: [],
    tileOrder: [],
    sections: {
      normal: [{ id: 'main', name: 'メイン' }],
      secret: [{ id: 'sec-secret', name: '秘密' }],
      temp: [{ id: 'main', name: 'メイン' }]
    },
    activeSection: { normal: 'main', secret: 'sec-secret', temp: 'main' },
    settings: {},
    shortcuts: {},
    searchHistory: []
  };
  L.applySyncData(state, merged);
  assert.strictEqual(state.bookmarks.length, 2);
  assert.strictEqual(state.sections.secret[0].id, 'sec-secret');
});

test('sync crypto: roundtrip, wrong passphrase rejected, no plaintext', () => {
  const data = { bookmarks: [{ id: 'b1', title: '秘密のブックマーク' }] };
  const blob = Sync.encryptSyncData(data, 'correct horse');
  assert.ok(!JSON.stringify(blob).includes('秘密'));
  assert.deepStrictEqual(Sync.decryptSyncData(blob, 'correct horse'), data);
  assert.throws(() => Sync.decryptSyncData(blob, 'wrong'));
  assert.throws(() => Sync.decryptSyncData({ v: 1 }, 'x'));
});

test('sync passphrase gate: weak new passphrases are rejected', () => {
  const weak = [
    '',
    'short-pass',
    'password',
    'Password123!',
    'qwerty123456',
    '123456789012',
    '202612291234',
    'abcdefghijkl',
    'sunshine2026',
    'paradox2026!',
    'aaaaaaaaaaaa1!',
    'abcabcabcabc',
    '121212121212',
    'hello world!',
    'correct horse',
    'onlylettersx',
    'さくらのはなびらがゆれる'
  ];
  for (const value of weak) {
    const assessed = L.assessSyncPassphrase(value);
    assert.strictEqual(assessed.ok, false, value);
    assert.strictEqual(assessed.strength, 'weak', value);
    assert.ok(assessed.reason, value);
  }
  assert.match(L.assessSyncPassphrase('short-pass').reason, /12文字以上/);
});

test('sync passphrase gate: practical passphrases are accepted', () => {
  const accepted = [
    'correct horse battery staple',
    'my dog is named pochi',
    'Tr0ub4dor&3x',
    'onlylettersxyzab',
    '4829163758201946',
    'さくらのはなびらがゆれるよるのそら',
    'passwordless-fox-river',
    'Blue!River42Stone'
  ];
  for (const value of accepted) {
    const assessed = L.assessSyncPassphrase(value);
    assert.strictEqual(assessed.ok, true, value + ': ' + assessed.reason);
    assert.ok(['fair', 'strong'].includes(assessed.strength), value);
  }
  assert.strictEqual(
    L.assessSyncPassphrase('correct horse battery staple').strength,
    'strong'
  );
});

test('sync server URL validation', () => {
  assert.strictEqual(
    Sync.normalizeServerUrl('https://sync.example.com/'),
    'https://sync.example.com'
  );
  assert.strictEqual(
    Sync.normalizeServerUrl('http://127.0.0.1:8787'),
    'http://127.0.0.1:8787'
  );
  assert.strictEqual(Sync.normalizeServerUrl('ftp://x.example'), null);
  assert.strictEqual(
    Sync.normalizeServerUrl('https://user:pass@x.example'),
    null
  );
  assert.strictEqual(Sync.normalizeServerUrl(''), null);
});

test('sync register: generated name is valid and random', () => {
  const a = Sync.generateSyncName();
  const b = Sync.generateSyncName();
  assert.ok(Sync.validSyncName(a));
  assert.notStrictEqual(a, b);
  assert.ok(!Sync.validSyncName('bad name!'));
  assert.ok(!Sync.validSyncName('x'.repeat(65)));
});

test('sync register: challenge + token flow against a fixture', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/register/challenge')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ challengeId: 'c1', question: '4 + 4 = ?' })
      };
    }
    const body = JSON.parse(init.body);
    assert.strictEqual(body.challengeId, 'c1');
    assert.strictEqual(body.answer, 8);
    assert.ok(Sync.validSyncName(body.name));
    return {
      ok: true,
      status: 200,
      json: async () => ({ token: 'tok-123' })
    };
  };
  const challenge = await Sync.fetchRegisterChallenge(
    Sync.DEFAULT_SYNC_SERVER,
    fakeFetch
  );
  assert.strictEqual(challenge.question, '4 + 4 = ?');
  const done = await Sync.registerSyncToken(
    {
      serverUrl: Sync.DEFAULT_SYNC_SERVER,
      name: Sync.generateSyncName(),
      challengeId: challenge.challengeId,
      answer: 8
    },
    fakeFetch
  );
  assert.strictEqual(done.token, 'tok-123');
  assert.strictEqual(calls.length, 2);
  assert.ok(calls[1].url.endsWith('/register'));
});

test('sync register: server error and bad input surface', async () => {
  const failFetch = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: '答えが違います' })
  });
  await assert.rejects(
    Sync.registerSyncToken(
      {
        serverUrl: Sync.DEFAULT_SYNC_SERVER,
        name: 'paradox-test',
        challengeId: 'c1',
        answer: 1
      },
      failFetch
    ),
    /答えが違います/
  );
  await assert.rejects(
    Sync.registerSyncToken(
      {
        serverUrl: Sync.DEFAULT_SYNC_SERVER,
        name: 'bad name!',
        challengeId: 'c1',
        answer: 1
      },
      failFetch
    )
  );
  await assert.rejects(
    Sync.fetchRegisterChallenge('ftp://x.example', failFetch)
  );
});

test('sync register: no confirmation question registers directly', async () => {
  const goneFetch = async (url, init) => {
    if (url.endsWith('/register/challenge')) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    const body = JSON.parse(init.body);
    assert.ok(Sync.validSyncName(body.name));
    assert.ok(!('challengeId' in body));
    assert.ok(!('answer' in body));
    return {
      ok: true,
      status: 200,
      json: async () => ({ token: 'tok-direct' })
    };
  };
  const challenge = await Sync.fetchRegisterChallenge(
    Sync.DEFAULT_SYNC_SERVER,
    goneFetch
  );
  assert.strictEqual(challenge, null);
  const done = await Sync.registerSyncToken(
    { serverUrl: Sync.DEFAULT_SYNC_SERVER, name: Sync.generateSyncName() },
    goneFetch
  );
  assert.strictEqual(done.token, 'tok-direct');

  const explicitFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ required: false })
  });
  assert.strictEqual(
    await Sync.fetchRegisterChallenge(Sync.DEFAULT_SYNC_SERVER, explicitFetch),
    null
  );
});

test('sync merge: unknown fields and vault ciphertext survive', () => {
  const local = L.extractSyncData(
    { bookmarks: [], sections: { normal: [], temp: [] } },
    1000
  );
  const remote = {
    ...L.extractSyncData(
      { bookmarks: [], sections: { normal: [], temp: [] } },
      2000
    ),
    android: { zoomPercent: 120 },
    passwordVault: { version: 2, blob: 'ciphertext' },
    tabs: [{ id: 'must-not-carry' }]
  };
  const merged = L.mergeSyncData(local, remote);
  assert.deepStrictEqual(merged.android, { zoomPercent: 120 });
  assert.deepStrictEqual(merged.passwordVault, {
    version: 2,
    blob: 'ciphertext'
  });
  assert.ok(!('tabs' in merged));
  // A newer null vault never erases an older non-null one.
  const merged2 = L.mergeSyncData(
    { ...remote, updatedAt: 1000 },
    { ...local, updatedAt: 3000, passwordVault: null }
  );
  assert.deepStrictEqual(merged2.passwordVault, {
    version: 2,
    blob: 'ciphertext'
  });
  // Apply + extract round-trips the carried fields.
  const state = { sections: { normal: [], temp: [] } };
  L.applySyncData(state, merged);
  const again = L.extractSyncData(state, 4000);
  assert.deepStrictEqual(again.android, { zoomPercent: 120 });
  assert.deepStrictEqual(again.passwordVault, {
    version: 2,
    blob: 'ciphertext'
  });
});

test('sync vault: newer updatedAt wins, helloWrap stripped, tombstones merge', () => {
  const base = { bookmarks: [], sections: { normal: [], temp: [] } };
  const local = {
    ...L.extractSyncData(base, 5000),
    passwordVault: { version: 2, blob: 'local', helloWrap: { data: 'x' } },
    passwordVaultUpdatedAt: 1000,
    passwordVaultTombstones: [{ id: 'pw-a', deletedAt: 10 }]
  };
  const remote = {
    ...L.extractSyncData(base, 2000),
    passwordVault: { version: 2, blob: 'remote', helloWrap: { data: 'y' } },
    passwordVaultUpdatedAt: 3000,
    passwordVaultTombstones: [
      { id: 'pw-a', deletedAt: 20 },
      { id: 'pw-b', deletedAt: 5 }
    ]
  };
  const merged = L.mergeSyncData(local, remote);
  // Remote vault is newer even though the local payload is.
  assert.strictEqual(merged.passwordVault.blob, 'remote');
  assert.ok(!('helloWrap' in merged.passwordVault));
  assert.strictEqual(merged.passwordVaultUpdatedAt, 3000);
  assert.deepStrictEqual(merged.passwordVaultTombstones, [
    { id: 'pw-b', deletedAt: 5 },
    { id: 'pw-a', deletedAt: 20 }
  ]);
  // Extract also strips helloWrap from a carried vault.
  const extracted = L.extractSyncData(
    {
      ...base,
      passwordVault: local.passwordVault,
      passwordVaultUpdatedAt: 1000
    },
    6000
  );
  assert.ok(!('helloWrap' in extracted.passwordVault));
  assert.strictEqual(extracted.passwordVaultUpdatedAt, 1000);
});
