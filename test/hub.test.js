'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Hub = require('../src/hub');
const Ext = require('../src/extensions');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const GOOD = {
  id: 'sample-ext',
  category: 'extension',
  status: 'published',
  name: 'Sample',
  author: 'Someone',
  description: 'desc',
  version: '1.0.0',
  tier: 'verified',
  permissions: ['paradoxLibrary', 'https://discord.com/*'],
  download: 'https://example.com/sample-ext.zip',
  sha256: 'a'.repeat(64)
};

test('hub url rules: https, plus http only on localhost', () => {
  assert.equal(Hub.isAllowedHubUrl('https://example.com/r.json'), true);
  assert.equal(Hub.isAllowedHubUrl('http://localhost:8080/r.json'), true);
  assert.equal(Hub.isAllowedHubUrl('http://127.0.0.1:8080/r.json'), true);
  assert.equal(Hub.isAllowedHubUrl('http://example.com/r.json'), false);
  assert.equal(Hub.isAllowedHubUrl('http://localhost.evil.com/r.json'), false);
  assert.equal(Hub.isAllowedHubUrl('file:///etc/passwd'), false);
  assert.equal(Hub.isAllowedHubUrl('not a url'), false);
  assert.equal(Hub.resolveRegistryUrl(''), Hub.DEFAULT_REGISTRY_URL);
  assert.equal(Hub.resolveRegistryUrl('  '), Hub.DEFAULT_REGISTRY_URL);
  assert.equal(
    Hub.resolveRegistryUrl('https://example.com/r.json'),
    'https://example.com/r.json'
  );
  assert.equal(Hub.resolveRegistryUrl('http://example.com/r.json'), null);
});

test('parseRegistry keeps only installable published extensions', () => {
  const entries = Hub.parseRegistry({
    generatedAt: '2026-12-26T00:00:00Z',
    entries: [
      GOOD,
      { ...GOOD, id: 'pending-one', status: 'pending-approval' },
      { ...GOOD, id: 'a-derivative', category: 'derivative' },
      { ...GOOD, id: 'http-one', download: 'http://example.com/x.zip' },
      { ...GOOD, id: 'no-sha', sha256: '' },
      { ...GOOD, id: 'bad-sha', sha256: 'xyz' },
      { ...GOOD }, // duplicate id
      { ...GOOD, id: 'Bad Id!' },
      null,
      'junk'
    ]
  });
  assert.deepEqual(
    entries.map((e) => e.id),
    ['sample-ext']
  );
  assert.equal(entries[0].tier, 'verified');
  assert.deepEqual(entries[0].permissions, GOOD.permissions);
  assert.throws(() => Hub.parseRegistry({ nope: true }), /形式が不正/);
  assert.throws(() => Hub.parseRegistry(null), /形式が不正/);
});

test('annotateInstalled: new / installed / update by hubId only', () => {
  const entries = Hub.parseRegistry({
    entries: [
      GOOD,
      { ...GOOD, id: 'other-ext', name: 'Other', version: '2.0.0' },
      { ...GOOD, id: 'same-name', name: 'Sample', version: '9.9.9' }
    ]
  });
  const annotated = Hub.annotateInstalled(entries, [
    { hubId: 'sample-ext', version: '1.0.0', name: 'Sample' },
    { hubId: 'other-ext', version: '1.5.0', name: 'Other' },
    { hubId: null, version: '9.9.9', name: 'Sample' }
  ]);
  const byId = Object.fromEntries(annotated.map((e) => [e.id, e]));
  assert.equal(byId['sample-ext'].state, 'installed');
  assert.equal(byId['other-ext'].state, 'update');
  assert.equal(byId['other-ext'].installedVersion, '1.5.0');
  /* A manual install with the same name is not claimed. */
  assert.equal(byId['same-name'].state, 'new');
  assert.equal(Hub.compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(Hub.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(Hub.compareVersions('', '0.0.1'), -1);
});

/* Minimal zip builder (deflate), same shape as extensions.test. */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  const count = Object.keys(files).length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('localhost registry: fetch -> verify -> stage -> hubId recorded', async () => {
  const manifest = JSON.stringify({
    manifest_version: 3,
    name: 'Hub Sample',
    version: '1.0.0',
    description: 'from the hub',
    action: { default_popup: 'popup.html' },
    permissions: ['paradoxLibrary', 'storage'],
    host_permissions: ['https://discord.com/*']
  });
  const zip = makeZip({ 'manifest.json': manifest, 'popup.html': '<p>hi</p>' });
  let base = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/registry.json') {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          generatedAt: '2026-12-26T00:00:00Z',
          entries: [
            {
              ...GOOD,
              id: 'hub-sample',
              name: 'Hub Sample',
              download: base + '/files/hub-sample.zip',
              sha256: sha256(zip)
            }
          ]
        })
      );
    } else if (req.url === '/files/hub-sample.zip') {
      res.setHeader('content-type', 'application/zip');
      res.end(zip);
    } else if (req.url === '/files/tampered.zip') {
      res.end(Buffer.from('not the zip you pinned'));
    } else {
      res.statusCode = 404;
      res.end('nope');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-hub-test-'));
  try {
    const entries = await Hub.fetchRegistry(base + '/registry.json');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'hub-sample');

    /* Download + SHA-256 verification, then the same staging
       the confirmation screen sits on. */
    const zipPath = await Hub.downloadExtension(
      entries[0],
      path.join(userData, 'hub-downloads')
    );
    const prepared = Ext.prepareInstall(userData, zipPath, {
      source: 'hub',
      hubId: entries[0].id
    });
    fs.rmSync(zipPath, { force: true });
    assert.equal(prepared.info.name, 'Hub Sample');
    assert.ok(
      prepared.info.permissions.some((p) => p.label.includes('paradoxLibrary'))
    );
    assert.ok(prepared.info.sites.some((s) => s.label.includes('discord.com')));

    const installed = Ext.commitPrepared(userData, prepared);
    assert.equal(installed.source, 'hub');
    assert.equal(installed.hubId, 'hub-sample');
    const list = Ext.listInstalled(userData);
    assert.equal(list[0].hubId, 'hub-sample');
    assert.equal(Hub.annotateInstalled(entries, list)[0].state, 'installed');

    /* Tampered bytes never reach prepareInstall. */
    await assert.rejects(
      Hub.downloadExtension(
        { ...entries[0], download: base + '/files/tampered.zip' },
        path.join(userData, 'hub-downloads')
      ),
      /SHA-256が一致しない/
    );
    /* A registry URL off the https/localhost rule is refused
       before any network traffic. */
    await assert.rejects(
      Hub.fetchRegistry('http://example.com/registry.json'),
      /URLが不正/
    );
    await assert.rejects(
      Hub.fetchRegistry(base + '/missing.json'),
      /取得に失敗しました（404）/
    );
  } finally {
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

const SYNC_SERVER = {
  id: 'sync-one',
  category: 'sync-server',
  status: 'published',
  name: 'Server One',
  author: 'Someone',
  homepage: 'https://sync1.example.com/',
  capacity: '1人16MBまで、利用者200人まで'
};

test('parseSyncServers keeps only published https sync servers', () => {
  const servers = Hub.parseSyncServers({
    entries: [
      SYNC_SERVER,
      { ...SYNC_SERVER, id: 'sync-two', homepage: 'https://sync2.example.com' },
      { ...SYNC_SERVER, id: 'sync-pending', status: 'pending-approval' },
      { ...SYNC_SERVER, id: 'sync-http', homepage: 'http://sync3.example.com' },
      { ...SYNC_SERVER, id: 'sync-dup' },
      { ...SYNC_SERVER, id: 'sync-noname', name: '  ' },
      { ...GOOD },
      null,
      'junk'
    ]
  });
  assert.deepEqual(
    servers.map((s) => s.id),
    ['sync-one', 'sync-two']
  );
  /* Trailing slash is stripped; capacity text gives the weight. */
  assert.equal(servers[0].url, 'https://sync1.example.com');
  assert.equal(servers[0].weight, 200);
  assert.throws(() => Hub.parseSyncServers({ nope: true }), /形式が不正/);
});

test('orderSyncServers: weighted shuffle keeps every candidate', () => {
  const servers = [
    { id: 'big', url: 'https://big.example.com', weight: 900 },
    { id: 'small', url: 'https://small.example.com', weight: 100 },
    { id: 'unknown', url: 'https://unknown.example.com', weight: 0 }
  ];
  /* rng near 0 picks the first pool entry each round. */
  assert.deepEqual(
    Hub.orderSyncServers(servers, () => 0).map((s) => s.id),
    ['big', 'small', 'unknown']
  );
  /* rng near 1 picks from the tail. */
  assert.deepEqual(
    Hub.orderSyncServers(servers, () => 0.999).map((s) => s.id),
    ['unknown', 'small', 'big']
  );
  /* Over many draws the bigger server is picked first more
     often, but the small one still gets its share. */
  let bigFirst = 0;
  let smallFirst = 0;
  for (let i = 0; i < 2000; i++) {
    const first = Hub.orderSyncServers(servers.slice(0, 2))[0].id;
    if (first === 'big') bigFirst++;
    else smallFirst++;
  }
  assert.ok(bigFirst > smallFirst * 3, bigFirst + ' vs ' + smallFirst);
  assert.ok(smallFirst > 50, 'small server still picked: ' + smallFirst);
  assert.deepEqual(Hub.orderSyncServers([]), []);
});

test('fetchSyncServers reads the registry over localhost', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ entries: [SYNC_SERVER, { ...GOOD }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const servers = await Hub.fetchSyncServers(base + '/registry.json');
    assert.deepEqual(
      servers.map((s) => s.id),
      ['sync-one']
    );
  } finally {
    server.close();
  }
});

test('parseRegistry carries card fields (summary/icon/platforms/audit)', () => {
  const entries = Hub.parseRegistry({
    entries: [
      {
        ...GOOD,
        summary: 'short summary',
        icon: 'https://example.com/icon.png',
        screenshots: [
          'https://example.com/shot.png',
          'http://evil.example/x.png'
        ],
        platforms: ['windows', 'linux', 'android', 'plan9'],
        audit: 'verified',
        network: 'no network',
        license: 'MIT',
        paradoxRange: '>=1.0.1'
      },
      { ...GOOD, id: 'bad-icon', icon: 'http://example.com/icon.png' }
    ]
  });
  const card = entries.find((e) => e.id === 'sample-ext');
  assert.strictEqual(card.summary, 'short summary');
  assert.strictEqual(card.icon, 'https://example.com/icon.png');
  assert.deepStrictEqual(card.screenshots, ['https://example.com/shot.png']);
  assert.deepStrictEqual(card.platforms, ['windows', 'linux', 'android']);
  assert.strictEqual(card.audit, 'verified');
  assert.strictEqual(card.network, 'no network');
  // A non-https icon is dropped, the entry itself stays.
  assert.strictEqual(entries.find((e) => e.id === 'bad-icon').icon, '');
});
