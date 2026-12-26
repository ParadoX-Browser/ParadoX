'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Update = require('../src/update');

test('update version compare and platform key', () => {
  assert.strictEqual(Update.compareVersions('1.0.2', '1.0.1'), 1);
  assert.strictEqual(Update.compareVersions('1.0.1', '1.0.1'), 0);
  assert.strictEqual(Update.compareVersions('1.0.1', '1.1.0'), -1);
  assert.strictEqual(Update.platformKey('win32', false), 'win');
  assert.strictEqual(Update.platformKey('linux', true), 'flatpak');
  assert.strictEqual(Update.platformKey('linux', false), 'linux');
});

test('update signature: unchecked without embedded public key', () => {
  const r = Update.verifyManifestSignature({ version: '9.9.9', files: {} });
  assert.strictEqual(r.checked, false);
  assert.strictEqual(r.ok, true);
});

/* ---------- local feed fixture: dummy old -> new ---------- */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Helper = require('../src/update-helper');

/* Minimal stored (uncompressed) zip, enough for the helper's
   extractor, which ignores CRCs. */
function storedZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(((entry.mode || 0o644) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

function fakeAppScript(version, healthFile) {
  return (
    [
      '#!/bin/sh',
      'echo ' + version + ' > "$(dirname "$0")/ran.txt"',
      'token=""',
      'for a in "$@"; do case "$a" in --paradox-update-health=*) token="${a#--paradox-update-health=}";; esac; done',
      'printf \'{"token":"%s","version":"' +
        version +
        '"}\' "$token" > "' +
        healthFile +
        '"',
      'sleep 1'
    ].join('\n') + '\n'
  );
}

test('update feed: manifest validation and file URL resolution', () => {
  const sha = 'a'.repeat(64);
  const good = {
    version: '1.0.2',
    notes: 'fixes',
    files: { linux: { file: 'ParadoX-1.0.2.zip', sha256: sha } }
  };
  assert.ok(Update.validateManifest(good));
  assert.strictEqual(
    Update.validateManifest({
      version: '1.0.2',
      files: { linux: { file: 'x.zip' } }
    }),
    null,
    'missing SHA-256 refuses the feed'
  );
  assert.strictEqual(
    Update.resolveFileUrl('https://example.com/paradox-sync', {
      file: 'x.zip',
      url: 'v1/update/files/x.zip'
    }),
    'https://example.com/paradox-sync/v1/update/files/x.zip'
  );
  assert.strictEqual(
    Update.resolveFileUrl('https://example.com/paradox-sync', {
      file: 'x.zip'
    }),
    'https://example.com/paradox-sync/v1/update/files/x.zip'
  );
  assert.strictEqual(
    Update.resolveFileUrl('https://example.com/paradox-sync', {
      file: 'x.zip',
      url: 'http://evil.example/x.zip'
    }),
    null,
    'no http downgrade from an https feed'
  );
});

test('update feed fixture: download, verify, swap, restart, rollback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-feed-'));
  const install = path.join(root, 'ParadoX-app');
  const userData = path.join(root, 'user-data');
  const healthFile = path.join(userData, 'health.json');
  fs.mkdirSync(install, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'keep.txt'), 'user data');
  fs.writeFileSync(
    path.join(install, 'ParadoX'),
    fakeAppScript('1.0.1', healthFile),
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(install, 'version.txt'), '1.0.1');

  const archive = storedZip([
    {
      name: 'ParadoX-1.0.2/ParadoX',
      data: fakeAppScript('1.0.2', healthFile),
      mode: 0o755
    },
    { name: 'ParadoX-1.0.2/version.txt', data: '1.0.2' }
  ]);
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  let manifestSha = sha;
  const server = http.createServer((req, res) => {
    if (req.url === '/paradox-sync/v1/update') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          version: '1.0.2',
          notes: 'dummy release notes',
          files: {
            linux: {
              file: 'ParadoX-1.0.2.zip',
              url: 'v1/update/files/ParadoX-1.0.2.zip',
              sha256: manifestSha,
              size: archive.length
            }
          }
        })
      );
    } else if (req.url === '/paradox-sync/v1/update/files/ParadoX-1.0.2.zip') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(archive);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/paradox-sync';
  try {
    /* SHA-256 mismatch: refused, nothing kept. */
    manifestSha = 'b'.repeat(64);
    const bad = await Update.fetchManifest(base);
    await assert.rejects(
      Update.downloadUpdate(base, bad, 'linux', path.join(root, 'dl-bad')),
      /SHA-256/
    );
    assert.strictEqual(fs.existsSync(path.join(root, 'dl-bad')), false);

    /* Good feed: version + notes + URL + SHA-256 all honoured. */
    manifestSha = sha;
    const manifest = await Update.fetchManifest(base);
    assert.strictEqual(manifest.version, '1.0.2');
    assert.strictEqual(manifest.notes, 'dummy release notes');
    const downloaded = await Update.downloadUpdate(
      base,
      manifest,
      'linux',
      path.join(userData, 'updates', 'downloads')
    );
    assert.strictEqual(downloaded.sha256, sha);
    const stagingBase = path.join(userData, 'updates', 'staging-1.0.2');
    await Helper.extractArchive(downloaded.path, stagingBase);
    const stagingRoot = Helper.findAppRoot(stagingBase, 'ParadoX');
    assert.ok(stagingRoot);

    const plan = {
      mode: 'apply',
      version: '1.0.2',
      previousVersion: '1.0.1',
      installDir: install,
      exeName: 'ParadoX',
      userDataDir: userData,
      stagingDir: stagingRoot,
      healthFile,
      healthToken: 'tok-apply',
      healthTimeoutMs: 8000,
      stateFile: path.join(userData, 'updates', 'update-state.json'),
      logFile: path.join(userData, 'helper.log')
    };
    const applied = await Helper.runPlan(plan);
    assert.strictEqual(applied.ok, true);
    assert.strictEqual(
      fs.readFileSync(path.join(install, 'version.txt'), 'utf8'),
      '1.0.2'
    );
    assert.strictEqual(
      fs.readFileSync(path.join(install, 'ran.txt'), 'utf8').trim(),
      '1.0.2',
      'new version was relaunched'
    );
    assert.strictEqual(
      fs.readFileSync(install + '.paradox-backup/version.txt', 'utf8'),
      '1.0.1',
      'one previous generation kept'
    );
    assert.strictEqual(
      fs.readFileSync(path.join(userData, 'keep.txt'), 'utf8'),
      'user data',
      'user data untouched'
    );

    const rolled = await Helper.runPlan({
      ...plan,
      mode: 'rollback',
      version: '1.0.1',
      previousVersion: '1.0.2',
      stagingDir: undefined,
      healthToken: 'tok-rollback'
    });
    assert.strictEqual(rolled.ok, true);
    assert.strictEqual(
      fs.readFileSync(path.join(install, 'version.txt'), 'utf8'),
      '1.0.1'
    );
    assert.strictEqual(
      fs.readFileSync(path.join(userData, 'keep.txt'), 'utf8'),
      'user data'
    );
  } finally {
    server.close();
  }
});
