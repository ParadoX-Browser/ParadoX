'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const Study = require('../src/study-widgets');
const L = require('../src/logic');
const Hub = require('../src/hub');

const USER = 'alice';
const PASS = 'correct horse battery';
const TOKEN = 'tok-secret-123';

function jugoData() {
  return {
    words: [
      {
        id: 'w1',
        en: 'apple',
        meanings: [{ ja: 'りんご' }],
        memo: '',
        points: 0,
        seen: 1,
        lastSeen: 10,
        right: 1,
        wrong: 0
      },
      {
        id: 'w2',
        en: 'banana',
        meanings: ['バナナ'],
        memo: '黄色い',
        points: -2,
        seen: 3,
        lastSeen: 20,
        right: 0,
        wrong: 3
      },
      {
        id: 'w3',
        en: 'cat',
        meanings: [{ ja: '猫' }],
        points: 10,
        seen: 9,
        lastSeen: 30,
        right: 9,
        wrong: 0
      }
    ],
    settings: {},
    carryover: [],
    stats: { days: 2 }
  };
}
function senmonData() {
  return {
    sets: [
      {
        id: 's1',
        name: '数学',
        questions: [
          {
            id: 'q1',
            term: '二次関数',
            question: '頂点は？',
            answer: '(1, 2)',
            explanation: '平方完成',
            image: 'data:image/png;base64,iVBORw0KGgo=',
            aliases: ['（1,2）'],
            points: -1,
            seen: 2,
            lastSeen: 10,
            right: 0,
            wrong: 2
          },
          {
            id: 'q2',
            term: '微分',
            question: 'x^2 の微分は？',
            answer: '2x',
            explanation: '',
            image: 'https://evil.example/x.png',
            aliases: [],
            points: 5,
            seen: 1,
            lastSeen: 10,
            right: 1,
            wrong: 0
          }
        ]
      },
      {
        id: 's2',
        name: '英語',
        questions: [
          {
            id: 'q3',
            term: 'apple',
            question: '意味は？',
            answer: 'りんご',
            points: 0,
            seen: 0,
            lastSeen: 0,
            right: 0,
            wrong: 0
          }
        ]
      }
    ],
    sessions: [{ setId: 's1', total: 2 }],
    cur: 's1',
    settings: {}
  };
}

/* In-memory mock of the study sync API, holding records in
   exactly the apps' encrypted format. No real account, no
   network. */
function makeServer() {
  const dataKey = crypto.randomBytes(32);
  const wraps = {
    password: Study.wrapDataKey(PASS, dataKey),
    recovery: Study.wrapDataKey('RECOVERY-CODE', dataKey),
    secret: null
  };
  const records = {};
  for (const [app, data] of [
    ['jugochou', jugoData()],
    ['senmoncho', senmonData()]
  ]) {
    records[app] = {
      updatedAt: 1000,
      ...Study.encryptStudyData(dataKey, data),
      wraps: JSON.parse(JSON.stringify(wraps))
    };
  }
  const server = {
    dataKey,
    wraps,
    records,
    calls: [],
    offline: false,
    conflictNextPut: false,
    dropApp: null,
    async fetch(_url, opts) {
      const body = JSON.parse(opts.body);
      server.calls.push(body.action + ':' + (body.app || ''));
      const reply = (status, obj) => ({
        status,
        text: async () => JSON.stringify(obj || {})
      });
      if (server.offline) throw new Error('offline');
      if (body.action === 'login') {
        if (body.user === USER && body.pass === PASS) {
          return reply(200, { token: TOKEN, user: USER });
        }
        return reply(401, { error: 'bad credentials' });
      }
      if (body.token !== TOKEN) return reply(401, {});
      const app = body.app || 'senmoncho';
      if (body.action === 'sync-get') {
        if (server.dropApp === app || !records[app]) return reply(404, {});
        return reply(200, records[app]);
      }
      if (body.action === 'sync-put') {
        if (server.conflictNextPut) {
          server.conflictNextPut = false;
          /* Another device wrote first: its answer to w1/q1 is
             already in the record we now conflict with. */
          const plain = Study.decryptStudyData(
            dataKey,
            records[app].iv,
            records[app].ciphertext
          );
          L.applyStudyDeltasToData(
            app,
            plain,
            [{ id: app === 'jugochou' ? 'w1' : 'q1', delta: -1, at: 5000 }]
          );
          records[app] = {
            updatedAt: body.updatedAt,
            ...Study.encryptStudyData(dataKey, plain),
            wraps: records[app].wraps
          };
          return reply(409, {});
        }
        if (body.updatedAt <= records[app].updatedAt) return reply(409, {});
        records[app] = {
          updatedAt: body.updatedAt,
          ciphertext: body.ciphertext,
          iv: body.iv,
          wraps: body.wraps
        };
        return reply(200, {});
      }
      return reply(400, {});
    },
    plain(app) {
      return Study.decryptStudyData(
        dataKey,
        records[app].iv,
        records[app].ciphertext
      );
    }
  };
  return server;
}

function makeClient(server, clock) {
  let saved = {};
  const client = Study.createStudyClient({
    store: {
      load: () => JSON.parse(JSON.stringify(saved)),
      save: (data) => {
        saved = JSON.parse(JSON.stringify(data));
      }
    },
    fetchImpl: server.fetch,
    now: () => clock.t
  });
  return { client, saved: () => saved };
}

test('crypto: WebCrypto-format fixture unwraps and decrypts', async () => {
  /* Build the fixture the way the apps do (crypto.subtle),
     independently of study-widgets.js, to pin the format. */
  const subtle = crypto.webcrypto.subtle;
  const dataKeyRaw = crypto.randomBytes(32);
  const salt = crypto.randomBytes(16);
  const wrapIv = crypto.randomBytes(12);
  const base = await subtle.importKey(
    'raw',
    new TextEncoder().encode(PASS),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const kek = await subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const wrapped = await subtle.encrypt(
    { name: 'AES-GCM', iv: wrapIv },
    kek,
    dataKeyRaw
  );
  const wrap = {
    salt: salt.toString('base64'),
    iv: wrapIv.toString('base64'),
    data: Buffer.from(wrapped).toString('base64')
  };
  const unwrapped = Study.unwrapDataKey(PASS, wrap);
  assert.deepEqual(unwrapped, dataKeyRaw);
  assert.throws(
    () => Study.unwrapDataKey('wrong password', wrap),
    (err) => err.code === 'bad-credentials'
  );

  const data = jugoData();
  const enc = Study.encryptStudyData(unwrapped, data);
  assert.deepEqual(Study.decryptStudyData(unwrapped, enc.iv, enc.ciphertext), data);
  /* And the apps' decrypt path (subtle) reads our ciphertext. */
  const key = await subtle.importKey('raw', unwrapped, { name: 'AES-GCM' }, false, [
    'decrypt'
  ]);
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(enc.iv, 'base64') },
    key,
    Buffer.from(enc.ciphertext, 'base64')
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(plain)), data);
});

test('pure logic: clamp, picking, delta application, items', () => {
  assert.equal(L.clampStudyPoints(99), 10);
  assert.equal(L.clampStudyPoints(-99), -5);
  const items = [
    { id: 'a', points: 2 },
    { id: 'b', points: -1 },
    { id: 'c', points: -1 },
    { id: 'd', points: 5 }
  ];
  /* Lowest points first; rng picks within the lowest group. */
  assert.equal(L.pickStudyItem(items, null, () => 0).id, 'b');
  assert.equal(L.pickStudyItem(items, null, () => 0.99).id, 'c');
  /* Previous item avoided even when it is the lowest. */
  assert.equal(L.pickStudyItem(items, 'b', () => 0).id, 'c');
  assert.equal(L.pickStudyItem([{ id: 'x', points: 0 }], 'x', () => 0).id, 'x');
  assert.equal(L.pickStudyItem([], null), null);

  const data = senmonData();
  const applied = L.applyStudyDeltasToData('senmoncho', data, [
    { id: 'q1', delta: 1, at: 777 },
    { id: 'q2', delta: 1, at: 778 },
    { id: 'gone', delta: -1, at: 779 }
  ]);
  assert.equal(applied, 2);
  const [q1, q2] = data.sets[0].questions;
  assert.equal(q1.points, 0);
  assert.equal(q1.seen, 3);
  assert.equal(q1.right, 1);
  assert.equal(q1.lastSeen, 777);
  assert.equal(q2.points, 6);
  assert.deepEqual(data.sessions, [{ setId: 's1', total: 2 }]);

  const shown = L.studyItemsOf('senmoncho', senmonData());
  assert.equal(shown.length, 3);
  assert.ok(shown[0].image.startsWith('data:image/'));
  assert.equal(shown[1].image, ''); // remote image dropped
  assert.deepEqual(L.studySetsOf(senmonData()).map((s) => s.id), ['s1', 's2']);
  assert.equal(L.resolveStudySetId('s2', L.studySetsOf(senmonData())), 's2');
  assert.equal(L.resolveStudySetId('deleted', L.studySetsOf(senmonData())), '');
  assert.equal(L.resolveStudySetId('', []), '');

  const words = L.studyItemsOf('jugochou', jugoData());
  assert.deepEqual(words[0].meanings, ['りんご']);
  assert.deepEqual(words[1].meanings, ['バナナ']);
});

test('login -> view -> answer -> write-back -> re-read', async () => {
  const server = makeServer();
  const clock = { t: 100000 };
  const { client, saved } = makeClient(server, clock);

  let view = await client.view('jugochou');
  assert.equal(view.connected, false);

  view = await client.login('jugochou', USER, PASS);
  assert.equal(view.connected, true);
  assert.equal(view.user, USER);
  assert.equal(view.items.length, 3);
  /* Password is nowhere in the device-local store. */
  assert.ok(!JSON.stringify(saved()).includes(PASS));

  await client.answer('jugochou', 'w2', true);
  await client.answer('jugochou', 'w3', true); // clamps at 10
  view = await client.view('jugochou');
  /* Pending answers already show in points, before write-back
     (view retries the flush, which lands them). */
  const w2 = view.items.find((i) => i.id === 'w2');
  assert.equal(w2.points, -1);
  assert.equal(view.pending, 0);

  const plain = server.plain('jugochou');
  const sw2 = plain.words.find((w) => w.id === 'w2');
  assert.equal(sw2.points, -1);
  assert.equal(sw2.seen, 4);
  assert.equal(sw2.right, 1);
  assert.equal(sw2.wrong, 3);
  const sw3 = plain.words.find((w) => w.id === 'w3');
  assert.equal(sw3.points, 10);
  assert.deepEqual(plain.stats, { days: 2 });
  /* Wraps returned untouched, updatedAt advanced. */
  assert.deepEqual(server.records.jugochou.wraps, server.wraps);
  assert.ok(server.records.jugochou.updatedAt >= clock.t);

  /* A fresh client over the same store sees the connection
     without logging in again. */
  const again = Study.createStudyClient({
    store: { load: () => saved(), save: () => {} },
    fetchImpl: server.fetch,
    now: () => clock.t
  });
  view = await again.view('jugochou');
  assert.equal(view.connected, true);
  assert.equal(view.items.find((i) => i.id === 'w2').points, -1);
});

test('senmoncho login, set data and write-back', async () => {
  const server = makeServer();
  const clock = { t: 200000 };
  const { client } = makeClient(server, clock);
  const view = await client.login('senmoncho', USER, PASS);
  assert.deepEqual(view.sets.map((s) => s.name), ['数学', '英語']);
  assert.equal(view.items.length, 3);
  await client.answer('senmoncho', 'q1', false);
  const flushed = await client.flush('senmoncho');
  assert.equal(flushed.pending, 0);
  const plain = server.plain('senmoncho');
  const q1 = plain.sets[0].questions[0];
  assert.equal(q1.points, -2);
  assert.equal(q1.wrong, 3);
  assert.equal(q1.seen, 3);
  assert.deepEqual(plain.sessions, [{ setId: 's1', total: 2 }]);
});

test('409 conflict: re-read, re-apply, both answers survive', async () => {
  const server = makeServer();
  const clock = { t: 300000 };
  const { client } = makeClient(server, clock);
  await client.login('jugochou', USER, PASS);
  await client.answer('jugochou', 'w2', true);
  server.conflictNextPut = true;
  const view = await client.flush('jugochou');
  assert.equal(view.pending, 0);
  const plain = server.plain('jugochou');
  /* Other device: w1 -1. Ours: w2 +1. Both present. */
  assert.equal(plain.words.find((w) => w.id === 'w1').points, -1);
  assert.equal(plain.words.find((w) => w.id === 'w2').points, -1);
  assert.equal(
    server.calls.filter((c) => c === 'sync-put:jugochou').length,
    2
  );
});

test('offline: deltas kept, shown, and sent on reconnect', async () => {
  const server = makeServer();
  const clock = { t: 400000 };
  const { client, saved } = makeClient(server, clock);
  await client.login('senmoncho', USER, PASS);
  await client.answer('senmoncho', 'q3', true);
  server.offline = true;
  let view = await client.flush('senmoncho');
  assert.equal(view.pending, 1);
  assert.equal(view.items.find((i) => i.id === 'q3').points, 1);
  assert.equal(saved().apps.senmoncho.pending.length, 1);
  /* Server still has the old points. */
  server.offline = false;
  assert.equal(server.plain('senmoncho').sets[1].questions[0].points, 0);
  /* Home display (view) retries and lands it. */
  view = await client.view('senmoncho');
  assert.equal(view.pending, 0);
  assert.equal(server.plain('senmoncho').sets[1].questions[0].points, 1);
});

test('login failures: bad password, sync not enabled', async () => {
  const server = makeServer();
  const clock = { t: 500000 };
  const { client, saved } = makeClient(server, clock);
  await assert.rejects(
    client.login('jugochou', USER, 'wrong'),
    (err) => err.code === 'bad-credentials'
  );
  server.dropApp = 'jugochou';
  await assert.rejects(
    client.login('jugochou', USER, PASS),
    (err) => err.code === 'not-enabled'
  );
  /* Nothing was stored for the failed logins. */
  assert.equal(saved().apps && saved().apps.jugochou, null);
});

test('refresh throttle: 120s cache, force bypasses', async () => {
  const server = makeServer();
  const clock = { t: 600000 };
  const { client } = makeClient(server, clock);
  await client.login('jugochou', USER, PASS);
  const gets = () =>
    server.calls.filter((c) => c === 'sync-get:jugochou').length;
  const afterLogin = gets();
  clock.t += 60000;
  await client.view('jugochou');
  assert.equal(gets(), afterLogin);
  clock.t += 61000;
  await client.view('jugochou');
  assert.equal(gets(), afterLogin + 1);
  await client.view('jugochou', { force: true });
  assert.equal(gets(), afterLogin + 2);
});

test('disconnect clears one app only', async () => {
  const server = makeServer();
  const clock = { t: 700000 };
  const { client, saved } = makeClient(server, clock);
  await client.login('jugochou', USER, PASS);
  await client.login('senmoncho', USER, PASS);
  await client.disconnect('jugochou');
  assert.equal(saved().apps && saved().apps.jugochou, null);
  assert.ok(saved().apps.senmoncho.token);
  assert.equal((await client.view('jugochou')).connected, false);
  assert.equal((await client.view('senmoncho')).connected, true);
});

test('secrets never enter the ParadoX sync payload or merge', () => {
  const secretWidget = {
    id: 'widget-1',
    type: 'jugochou',
    size: '2x2',
    direction: 'ja-en',
    token: TOKEN,
    key: 'DATA-KEY-SECRET',
    cache: { words: [{ en: 'apple' }] },
    pending: [{ id: 'w1', delta: 1 }]
  };
  const state = {
    widgets: [
      secretWidget,
      {
        id: 'widget-2',
        type: 'senmoncho',
        size: '1x2',
        setId: 's1',
        setName: '数学',
        password: PASS
      },
      { id: 'widget-3', type: 'memo', size: '1x1', text: 'hi' }
    ],
    bookmarks: [],
    library: [],
    tileOrder: [],
    sections: { normal: [{ id: 'main', name: 'メイン' }], temp: [] },
    activeSection: { normal: 'main', temp: 'main' },
    settings: {},
    shortcuts: {},
    searchHistory: [],
    syncExtras: { studySecrets: { token: TOKEN }, futureField: 1 }
  };
  const payload = L.extractSyncData(state, 123);
  const payloadJson = JSON.stringify(payload);
  assert.ok(!payloadJson.includes(TOKEN));
  assert.ok(!payloadJson.includes('DATA-KEY-SECRET'));
  assert.ok(!payloadJson.includes(PASS));
  assert.deepEqual(payload.widgets[0], {
    id: 'widget-1',
    type: 'jugochou',
    size: '2x2',
    direction: 'ja-en'
  });
  assert.deepEqual(payload.widgets[1], {
    id: 'widget-2',
    type: 'senmoncho',
    size: '1x2',
    setId: 's1',
    setName: '数学'
  });
  assert.equal(payload.futureField, 1); // unknown fields still carried

  /* A hostile/buggy remote payload cannot smuggle secrets in
     through merge or apply either. */
  const remote = {
    ...payload,
    updatedAt: 999,
    widgets: [secretWidget],
    studyWidgetSecrets: { token: TOKEN }
  };
  const merged = L.mergeSyncData(payload, remote);
  assert.ok(!JSON.stringify(merged).includes(TOKEN));
  assert.deepEqual(merged.widgets[0], payload.widgets[0]);
  const applied = { widgets: [] };
  L.applySyncData(applied, remote);
  assert.ok(!JSON.stringify(applied).includes(TOKEN));
  assert.deepEqual(applied.widgets[0], payload.widgets[0]);
});

test('hub widget definitions: study types pinned to the one host', () => {
  assert.equal(Hub.HUB_STUDY_HOST, Study.STUDY_API_HOST);
  const good = {
    format: 'paradox-widget',
    formatVersion: 1,
    id: 'widget-jugochou',
    name: '十語帳（標準）',
    version: '1.0.0',
    author: 'ParadoX contributors',
    description: '単語を1つずつ',
    widgetType: 'jugochou',
    platforms: ['windows', 'linux', 'android'],
    sizes: ['1x1', '2x1', '1x2', '2x2'],
    defaultSize: '2x2',
    settings: [{ key: 'direction', label: '方向', type: 'select', default: 'en-ja' }],
    config: { direction: 'en-ja' },
    permissions: ['account-sync'],
    network: 'declared',
    networkHosts: ['sukusho-mondaishu.netlify.app'],
    license: 'MIT'
  };
  const accepted = Hub.validateHubWidgetDefinition(good);
  assert.ok(accepted);
  assert.equal(accepted.widgetType, 'jugochou');
  assert.deepEqual(accepted.config, { direction: 'en-ja' });

  const senmon = Hub.validateHubWidgetDefinition({
    ...good,
    id: 'widget-senmoncho',
    widgetType: 'senmoncho',
    config: { setId: '', setName: '' }
  });
  assert.ok(senmon);
  assert.deepEqual(senmon.config, { setId: '', setName: '' });

  /* Wrong / extra host, missing permission, endpoint fields,
     secret-bearing config: all rejected. */
  assert.equal(
    Hub.validateHubWidgetDefinition({ ...good, networkHosts: ['evil.example'] }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({
      ...good,
      networkHosts: ['sukusho-mondaishu.netlify.app', 'evil.example']
    }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({ ...good, permissions: [] }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({
      ...good,
      permissions: ['account-sync', 'paradoxLibrary']
    }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({ ...good, network: 'none' }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({
      ...good,
      apiUrl: 'https://evil.example/api'
    }),
    null
  );
  assert.equal(
    Hub.validateHubWidgetDefinition({
      ...good,
      config: { direction: 'en-ja', token: TOKEN }
    }),
    null
  );
  /* Plain widgets stay offline; a declared network on one is
     rejected, the standard shape is accepted. */
  const clock = {
    format: 'paradox-widget',
    id: 'widget-clock',
    name: '時計（標準）',
    widgetType: 'clock',
    sizes: ['1x1'],
    defaultSize: '1x1',
    settings: [],
    config: { tz: 'local' },
    permissions: [],
    network: 'none'
  };
  assert.ok(Hub.validateHubWidgetDefinition(clock));
  assert.equal(
    Hub.validateHubWidgetDefinition({
      ...clock,
      network: 'declared',
      networkHosts: ['sukusho-mondaishu.netlify.app'],
      permissions: ['account-sync']
    }),
    null
  );

  /* Registry listing applies the same rules. */
  const listed = Hub.parseHubWidgets({
    entries: [
      {
        id: 'widget-jugochou',
        category: 'widget',
        status: 'published',
        name: '十語帳（標準）',
        widgetType: 'jugochou',
        sizes: ['1x1', '2x2'],
        defaultSize: '2x2',
        permissions: ['account-sync'],
        network: 'declared',
        networkHosts: ['sukusho-mondaishu.netlify.app']
      },
      {
        id: 'widget-evil',
        category: 'widget',
        status: 'published',
        name: 'Evil',
        widgetType: 'senmoncho',
        permissions: ['account-sync'],
        network: 'declared',
        networkHosts: ['evil.example']
      },
      {
        id: 'widget-clock',
        category: 'widget',
        status: 'published',
        name: '時計（標準）',
        widgetType: 'clock',
        network: 'none',
        permissions: []
      }
    ]
  });
  assert.deepEqual(
    listed.map((w) => w.id).sort(),
    ['widget-clock', 'widget-jugochou']
  );
});
