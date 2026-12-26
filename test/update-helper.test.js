'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Helper = require('../src/update-helper');

/* Fake app executable: records its version, writes the health
   marker the helper waits for (path via env, token from argv),
   then stays alive briefly like a real app would. */
function fakeApp(dir, version, healthy) {
  fs.mkdirSync(dir, { recursive: true });
  const script = healthy
    ? [
        '#!/bin/sh',
        'echo ' + version + ' > "' + dir + '/ran.txt"',
        'token=""',
        'for a in "$@"; do case "$a" in --paradox-update-health=*) token="${a#--paradox-update-health=}";; esac; done',
        'printf \'{"token":"%s","version":"' +
          version +
          '"}\' "$token" > "$PARADOX_TEST_HEALTH_FILE"',
        'sleep 2'
      ].join('\n')
    : '#!/bin/sh\necho ' + version + ' > "' + dir + '/ran.txt"\nexit 1\n';
  const exe = path.join(dir, 'ParadoX');
  fs.writeFileSync(exe, script + '\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'version.txt'), version);
  return dir;
}

function makePlan(root, extra) {
  return Object.assign(
    {
      installDir: path.join(root, 'ParadoX-app'),
      exeName: 'ParadoX',
      userDataDir: path.join(root, 'user-data'),
      healthFile: path.join(root, 'user-data', 'health.json'),
      healthToken: 'tok-' + Math.random().toString(36).slice(2),
      healthTimeoutMs: 8000,
      stateFile: path.join(root, 'user-data', 'update-state.json'),
      logFile: path.join(root, 'user-data', 'helper.log'),
      previousVersion: '1.0.1'
    },
    extra
  );
}

test('update helper: apply swaps in new version, keeps backup, health ok', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-upd-'));
  const install = fakeApp(path.join(root, 'ParadoX-app'), '1.0.1', true);
  const staging = fakeApp(path.join(root, 'staging'), '1.0.2', true);
  fs.mkdirSync(path.join(root, 'user-data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'user-data', 'keep.txt'), 'user data');
  const plan = makePlan(root, {
    mode: 'apply',
    version: '1.0.2',
    stagingDir: staging
  });
  process.env.PARADOX_TEST_HEALTH_FILE = plan.healthFile;
  const result = await Helper.runPlan(plan);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(
    fs.readFileSync(path.join(install, 'version.txt'), 'utf8'),
    '1.0.2'
  );
  assert.strictEqual(
    fs.readFileSync(install + '.paradox-backup/version.txt', 'utf8'),
    '1.0.1'
  );
  assert.strictEqual(
    fs.readFileSync(path.join(root, 'user-data', 'keep.txt'), 'utf8'),
    'user data'
  );
  const state = JSON.parse(fs.readFileSync(plan.stateFile, 'utf8'));
  assert.strictEqual(state.currentVersion, '1.0.2');
  assert.strictEqual(state.previousVersion, '1.0.1');
});

test('update helper: unhealthy new version rolls back automatically', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-upd-'));
  const install = fakeApp(path.join(root, 'ParadoX-app'), '1.0.1', true);
  const staging = fakeApp(path.join(root, 'staging'), '1.0.2', false);
  fs.mkdirSync(path.join(root, 'user-data'), { recursive: true });
  const plan = makePlan(root, {
    mode: 'apply',
    version: '1.0.2',
    stagingDir: staging
  });
  process.env.PARADOX_TEST_HEALTH_FILE = plan.healthFile;
  const result = await Helper.runPlan(plan);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.rolledBack, true);
  assert.strictEqual(
    fs.readFileSync(path.join(install, 'version.txt'), 'utf8'),
    '1.0.1'
  );
  assert.strictEqual(fs.existsSync(install + '.paradox-backup'), false);
  const state = JSON.parse(fs.readFileSync(plan.stateFile, 'utf8'));
  assert.strictEqual(state.failedVersion, '1.0.2');
});

test('update helper: manual rollback swaps install and backup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-upd-'));
  const install = fakeApp(path.join(root, 'ParadoX-app'), '1.0.2', true);
  fakeApp(install + '.paradox-backup', '1.0.1', true);
  fs.mkdirSync(path.join(root, 'user-data'), { recursive: true });
  const plan = makePlan(root, {
    mode: 'rollback',
    version: '1.0.1',
    previousVersion: '1.0.2'
  });
  process.env.PARADOX_TEST_HEALTH_FILE = plan.healthFile;
  const result = await Helper.runPlan(plan);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(
    fs.readFileSync(path.join(install, 'version.txt'), 'utf8'),
    '1.0.1'
  );
  assert.strictEqual(
    fs.readFileSync(install + '.paradox-backup/version.txt', 'utf8'),
    '1.0.2'
  );
});

test('update helper: refuses when user data is inside install folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-upd-'));
  fakeApp(path.join(root, 'ParadoX-app'), '1.0.1', true);
  const plan = makePlan(root, {
    mode: 'apply',
    version: '1.0.2',
    userDataDir: path.join(root, 'ParadoX-app', 'data')
  });
  assert.throws(() => Helper.validatePlan(plan), /user data/);
});

test('update helper: archive path safety', () => {
  assert.strictEqual(Helper.isSafeRelPath('app/ParadoX.exe'), true);
  assert.strictEqual(Helper.isSafeRelPath('../evil'), false);
  assert.strictEqual(Helper.isSafeRelPath('/abs/path'), false);
  assert.strictEqual(Helper.isSafeRelPath('C:/evil'), false);
});
