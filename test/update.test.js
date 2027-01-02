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

/* ---------- GitHub release update (Android route) ---------- */

function ghRelease(tag, assets) {
  return {
    tag_name: tag,
    draft: false,
    html_url: 'https://github.com/ParadoX-Browser/ParadoX/releases/tag/' + tag,
    assets
  };
}
function ghAsset(name, sha) {
  return {
    name,
    browser_download_url:
      'https://github.com/ParadoX-Browser/ParadoX/releases/download/x/' + name,
    size: 123,
    digest: sha ? 'sha256:' + sha : ''
  };
}

test('github update: combined w/l tag picks the platform asset', () => {
  const releases = [
    ghRelease('a1.1.1-beta', [
      ghAsset('ParadoX-A1.1.1-beta.apk', 'a'.repeat(64))
    ]),
    ghRelease('w1.1.0-l1.1.0', [
      ghAsset('ParadoX-W1.1.0-win-x64-unpacked.zip', 'b'.repeat(64)),
      ghAsset('ParadoX-L1.1.0-x86_64.flatpak', 'c'.repeat(64)),
      ghAsset('paradox-1.1.0-source.zip', 'd'.repeat(64))
    ]),
    ghRelease('w1.0.2-l1.0.2', [
      ghAsset('ParadoX-W1.0.2-win-x64-unpacked.zip', 'e'.repeat(64))
    ])
  ];
  const win = Update.findGithubUpdate(releases, '1.0.2', 'win');
  assert.strictEqual(win.label, 'W1.1.0');
  assert.strictEqual(win.name, 'ParadoX-W1.1.0-win-x64-unpacked.zip');
  assert.strictEqual(win.sha256, 'b'.repeat(64));
  const flat = Update.findGithubUpdate(releases, '1.0.2', 'flatpak');
  assert.strictEqual(flat.label, 'L1.1.0');
  assert.strictEqual(flat.sha256, 'c'.repeat(64));
  // Already current: nothing announced.
  assert.strictEqual(Update.findGithubUpdate(releases, '1.1.0', 'win'), null);
  // Android-only release never matches desktop.
  assert.strictEqual(
    Update.findGithubUpdate([releases[0]], '1.0.2', 'win'),
    null
  );
});

test('github update: atom fallback after API rate limit', async () => {
  const sha = 'f'.repeat(64);
  const atom =
    '<feed><entry><link href="https://github.com/ParadoX-Browser/ParadoX/releases/tag/w1.1.0-l1.1.0"/></entry></feed>';
  const assetsHtml =
    '<a href="/ParadoX-Browser/ParadoX/releases/download/w1.1.0-l1.1.0/ParadoX-L1.1.0-x86_64.flatpak">x</a>' +
    '<span>sha256:' +
    sha +
    '</span>' +
    '<a href="/ParadoX-Browser/ParadoX/releases/download/w1.1.0-l1.1.0/ParadoX-W1.1.0-win-x64-unpacked.zip">y</a>' +
    '<span>sha256:' +
    'a'.repeat(64) +
    '</span>';
  const fetchImpl = async (url) => {
    if (url.includes('api.github.com')) {
      return {
        ok: false,
        status: 403,
        arrayBuffer: async () => new ArrayBuffer(0)
      };
    }
    const body = url.endsWith('.atom') ? atom : assetsHtml;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => Buffer.from(body, 'utf8')
    };
  };
  const found = await Update.fetchGithubUpdate('1.0.2', 'win', fetchImpl);
  assert.strictEqual(found.label, 'W1.1.0');
  // Digest paired with its own asset, not the first on the page.
  assert.strictEqual(found.sha256, 'a'.repeat(64));
  const flat = await Update.fetchGithubUpdate('1.0.2', 'flatpak', fetchImpl);
  assert.strictEqual(flat.sha256, sha);
});

test('github update: download kept only on SHA-256 match', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-gh-'));
  const payload = Buffer.from('fake-zip-bytes');
  const sha = crypto.createHash('sha256').update(payload).digest('hex');
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => payload
  });
  const ok = await Update.downloadGithubUpdate(
    {
      name: 'ParadoX-W1.1.0-win-x64-unpacked.zip',
      url: 'https://github.com/x/y.zip',
      size: payload.length,
      sha256: sha
    },
    dir,
    fetchImpl
  );
  assert.strictEqual(fs.readFileSync(ok.path).equals(payload), true);
  await assert.rejects(
    Update.downloadGithubUpdate(
      {
        name: 'ParadoX-W1.1.0-win-x64-unpacked.zip',
        url: 'https://github.com/x/y.zip',
        size: payload.length,
        sha256: '0'.repeat(64)
      },
      dir,
      fetchImpl
    )
  );
  // No published digest: refused outright.
  await assert.rejects(
    Update.downloadGithubUpdate(
      {
        name: 'x.zip',
        url: 'https://github.com/x/y.zip',
        size: -1,
        sha256: ''
      },
      dir,
      fetchImpl
    )
  );
});

test('github update: snooze lasts until tomorrow', () => {
  const noon = new Date(2027, 0, 1, 12, 0, 0).getTime();
  const evening = new Date(2027, 0, 1, 23, 0, 0).getTime();
  const tomorrow = new Date(2027, 0, 2, 0, 30, 0).getTime();
  assert.strictEqual(
    Update.isUpdateSnoozed('W1.1.0', noon, 'W1.1.0', evening),
    true
  );
  assert.strictEqual(
    Update.isUpdateSnoozed('W1.1.0', noon, 'W1.1.0', tomorrow),
    false
  );
  // A newer version is announced regardless.
  assert.strictEqual(
    Update.isUpdateSnoozed('W1.1.0', noon, 'W1.2.0', evening),
    false
  );
});
