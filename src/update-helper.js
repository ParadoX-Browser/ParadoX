'use strict';
/* ParadoX auto-update helper.
 *
 * This file is deliberately standalone (Node standard library
 * only, no Electron, no i18n): the app copies it into
 * userData/updates/ and runs it with the *new* version's
 * executable in ELECTRON_RUN_AS_NODE mode (for a rollback, with
 * the backup copy's executable), so the helper process image
 * never lives inside the install folder it is about to replace
 * — on Windows a running .exe locks its own directory against
 * being renamed.
 *
 * Apply flow (plan.mode === 'apply'):
 *   1. wait for the old app process (plan.waitPid) to exit;
 *   2. copy the staged new version to <install>.paradox-new
 *      (a sibling, so the final swap is same-volume renames);
 *   3. rename <install> -> <install>.paradox-backup (one
 *      generation kept; any older backup is removed first),
 *      then <install>.paradox-new -> <install>;
 *   4. launch the new version with a one-time health token and
 *      wait for it to write plan.healthFile (the app does that
 *      once its renderer has loaded). If it exits early or the
 *      marker never appears, kill it, swap the backup back,
 *      delete the failed copy, and relaunch the old version.
 * Rollback flow (plan.mode === 'rollback') swaps install and
 * backup the same way, with the same health check; if the old
 * version also fails to start, the newer one is put back.
 *
 * User data never lives in the install folder (it is under the
 * OS userData directory), and the helper refuses to run when
 * plan.userDataDir is inside plan.installDir, so an update can
 * never overwrite user data.
 *
 * The same file provides the archive extraction used by the
 * main process to stage a downloaded update (zip for Windows,
 * tar.gz for Linux), with path-traversal checks. Extraction is
 * streamed entry by entry so a ~250MB executable never has to
 * sit in memory whole. */
/* original-fs when running under Electron (main process or
   ELECTRON_RUN_AS_NODE): plain fs treats any path ending in
   .asar as an archive, which makes extracting or copying the
   app's own resources/app.asar fail with "Invalid package".
   Plain Node (tests) has no original-fs and needs none. */
const fs = (() => {
  try {
    return require('original-fs');
  } catch (_e) {
    return require('fs');
  }
})();
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');

const MAX_ENTRIES = 20000;
const MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;

function isSafeRelPath(name) {
  const norm = String(name || '').replace(/\\/g, '/');
  if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return false;
  return !norm.split('/').some((part) => part === '..');
}

function destFor(destDir, name) {
  const dest = path.join(
    destDir,
    ...String(name).replace(/\\/g, '/').split('/')
  );
  const rel = path.relative(destDir, dest);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('unsafe archive path: ' + name);
  }
  return dest;
}

/* ---------- zip extraction (store + deflate, streamed) ---------- */
async function extractZip(file, destDir) {
  const stat = fs.statSync(file);
  const tailLen = Math.min(stat.size, 22 + 65536);
  const tail = Buffer.alloc(tailLen);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
  } finally {
    fs.closeSync(fd);
  }
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file (no end record)');
  const total = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('zip64 archives are not supported');
  }
  if (total > MAX_ENTRIES) throw new Error('too many files in archive');
  const cd = Buffer.alloc(cdSize);
  const fd2 = fs.openSync(file, 'r');
  try {
    fs.readSync(fd2, cd, 0, cdSize, cdOffset);
  } finally {
    fs.closeSync(fd2);
  }
  fs.mkdirSync(destDir, { recursive: true });
  let pos = 0;
  let extracted = 0;
  for (let n = 0; n < total; n++) {
    if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('corrupt zip central directory');
    }
    const flags = cd.readUInt16LE(pos + 8);
    const method = cd.readUInt16LE(pos + 10);
    const compSize = cd.readUInt32LE(pos + 20);
    const rawSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const extAttrs = cd.readUInt32LE(pos + 38);
    const localOffset = cd.readUInt32LE(pos + 42);
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/')) continue;
    if (!isSafeRelPath(name)) throw new Error('unsafe archive path: ' + name);
    if (flags & 0x1) throw new Error('encrypted zip entries are not supported');
    if (compSize === 0xffffffff || rawSize === 0xffffffff) {
      throw new Error('zip64 archives are not supported');
    }
    extracted += rawSize;
    if (extracted > MAX_EXTRACTED_BYTES) {
      throw new Error('extracted update is too large');
    }
    const head = Buffer.alloc(30);
    const fd3 = fs.openSync(file, 'r');
    try {
      fs.readSync(fd3, head, 0, 30, localOffset);
    } finally {
      fs.closeSync(fd3);
    }
    if (head.readUInt32LE(0) !== 0x04034b50) {
      throw new Error('corrupt zip local header');
    }
    const dataStart =
      localOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const dest = destFor(destDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const input = fs.createReadStream(file, {
      start: dataStart,
      end: dataStart + compSize - 1
    });
    if (method === 0) {
      await pipeline(input, fs.createWriteStream(dest));
    } else if (method === 8) {
      await pipeline(
        input,
        zlib.createInflateRaw(),
        fs.createWriteStream(dest)
      );
    } else {
      throw new Error('unsupported zip compression method ' + method);
    }
    const mode = (extAttrs >>> 16) & 0o777;
    if (mode) {
      try {
        fs.chmodSync(dest, mode);
      } catch (_e) {
        /* Windows: no unix modes */
      }
    }
  }
}

/* ---------- tar.gz extraction (ustar, streamed) ---------- */
function tarString(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? len : end).toString('utf8');
}
function tarOctal(buf, start, len) {
  const text = tarString(buf, start, len).trim();
  return text ? parseInt(text, 8) || 0 : 0;
}

async function extractTarGz(file, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const gunzip = zlib.createGunzip();
  fs.createReadStream(file).pipe(gunzip);
  const iter = gunzip[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  let ended = false;
  async function fill(min) {
    while (pending.length < min && !ended) {
      const next = await iter.next();
      if (next.done) ended = true;
      else {
        pending = pending.length
          ? Buffer.concat([pending, next.value])
          : next.value;
      }
    }
    return pending.length >= min;
  }
  async function take(n) {
    await fill(n);
    const out = pending.subarray(0, n);
    pending = pending.subarray(out.length);
    return out;
  }
  let longName = null;
  let paxPath = null;
  let extracted = 0;
  let entries = 0;
  for (;;) {
    if (!(await fill(512))) break;
    const header = await take(512);
    const name0 = tarString(header, 0, 100);
    if (!name0) continue; /* end-of-archive zero blocks */
    const size = tarOctal(header, 124, 12);
    const mode = tarOctal(header, 100, 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = tarString(header, 345, 155);
    let name = prefix ? prefix + '/' + name0 : name0;
    const padded = Math.ceil(size / 512) * 512;
    if (type === 'L' || type === 'x' || type === 'g') {
      const data = await take(padded);
      const text = data.subarray(0, size).toString('utf8');
      if (type === 'L') longName = text.replace(/\0.*$/, '');
      if (type === 'x') {
        const m = /(?:^|\n)\d+ path=([^\n]+)/.exec(text);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (longName) {
      name = longName;
      longName = null;
    }
    if (paxPath) {
      name = paxPath;
      paxPath = null;
    }
    entries++;
    if (entries > MAX_ENTRIES) throw new Error('too many files in archive');
    if (type === '5' || name.endsWith('/')) {
      if (isSafeRelPath(name.replace(/\/$/, ''))) {
        fs.mkdirSync(destFor(destDir, name), { recursive: true });
      }
      await take(padded);
      continue;
    }
    if (type !== '0' && type !== '\0') {
      /* links and devices are never part of an app bundle */
      await take(padded);
      continue;
    }
    if (!isSafeRelPath(name)) throw new Error('unsafe archive path: ' + name);
    extracted += size;
    if (extracted > MAX_EXTRACTED_BYTES) {
      throw new Error('extracted update is too large');
    }
    const dest = destFor(destDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(dest);
    let left = size;
    while (left > 0) {
      await fill(1);
      if (!pending.length) break;
      const slice = pending.subarray(0, Math.min(left, pending.length));
      pending = pending.subarray(slice.length);
      left -= slice.length;
      if (!out.write(slice)) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise((resolve, reject) => {
      out.end((err) => (err ? reject(err) : resolve()));
    });
    if (mode) {
      try {
        fs.chmodSync(dest, mode & 0o777);
      } catch (_e) {
        /* best effort */
      }
    }
    await take(padded - size);
  }
}

async function extractArchive(file, destDir) {
  if (/\.zip$/i.test(file)) return extractZip(file, destDir);
  if (/\.tar\.gz$/i.test(file) || /\.tgz$/i.test(file)) {
    return extractTarGz(file, destDir);
  }
  throw new Error('unsupported update archive: ' + path.basename(file));
}

/* The distributed archives wrap the app in one top folder
   (ParadoX-<version>-win-x64/…, paradox-browser-<version>/…).
   Find the directory that actually holds the executable. */
function findAppRoot(dir, exeName) {
  if (fs.existsSync(path.join(dir, exeName))) return dir;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_e) {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(dir, entry.name);
    if (fs.existsSync(path.join(sub, exeName))) return sub;
  }
  return null;
}

/* ---------- helper plan execution ---------- */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}
async function waitPidExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (pidAlive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(250);
  }
  return true;
}
function log(plan, msg) {
  const line = new Date().toISOString() + ' update-helper ' + msg + '\n';
  try {
    if (plan.logFile) fs.appendFileSync(plan.logFile, line);
  } catch (_e) {
    /* ignore */
  }
  process.stdout.write(line);
}
function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}
function renameRetry(from, to) {
  /* Windows can hold file locks a moment after the app exits. */
  let lastErr = null;
  for (let i = 0; i < 40; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      lastErr = err;
      const until = Date.now() + 250;
      while (Date.now() < until) {
        /* brief synchronous wait; helper has nothing else to do */
      }
    }
  }
  throw lastErr;
}
function copyTree(src, dest) {
  fs.cpSync(src, dest, { recursive: true, dereference: false });
}
function writeState(plan, state) {
  if (!plan.stateFile) return;
  try {
    fs.mkdirSync(path.dirname(plan.stateFile), { recursive: true });
    fs.writeFileSync(plan.stateFile, JSON.stringify(state, null, 2) + '\n');
  } catch (_e) {
    /* best effort */
  }
}

/* Launch the app in installDir and wait for its health marker.
   Returns true when the marker appears, false on early exit or
   timeout (the child is killed in that case). */
async function launchAndCheck(plan, installDir) {
  const exe = path.join(installDir, plan.exeName);
  try {
    fs.rmSync(plan.healthFile, { force: true });
  } catch (_e) {
    /* ignore */
  }
  const child = spawn(
    exe,
    ['--paradox-update-health=' + plan.healthToken].concat(
      plan.launchArgs || []
    ),
    {
      cwd: installDir,
      detached: false,
      stdio: 'ignore',
      env: (() => {
        const env = Object.assign({}, process.env);
        delete env.ELECTRON_RUN_AS_NODE;
        return env;
      })()
    }
  );
  let exited = false;
  child.on('exit', (code, signal) => {
    exited = true;
    log(plan, 'launched app exited code=' + code + ' signal=' + signal);
  });
  child.on('error', () => {
    exited = true;
  });
  const deadline = Date.now() + (plan.healthTimeoutMs || 45000);
  while (Date.now() < deadline) {
    try {
      const marker = JSON.parse(fs.readFileSync(plan.healthFile, 'utf8'));
      if (marker && marker.token === plan.healthToken) {
        child.unref();
        return true;
      }
    } catch (_e) {
      /* not written yet */
    }
    if (exited) return false;
    await sleep(300);
  }
  try {
    child.kill();
  } catch (_e) {
    /* ignore */
  }
  await sleep(1000);
  return false;
}

function validatePlan(plan) {
  for (const key of ['installDir', 'exeName', 'healthFile', 'healthToken']) {
    if (!plan[key]) throw new Error('plan missing ' + key);
  }
  const install = path.resolve(plan.installDir);
  if (plan.userDataDir) {
    const userData = path.resolve(plan.userDataDir);
    const rel = path.relative(install, userData);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      throw new Error('user data is inside the install folder; refusing');
    }
  }
  if (!fs.existsSync(path.join(install, plan.exeName))) {
    throw new Error('install folder does not hold ' + plan.exeName);
  }
  return install;
}

async function runPlan(plan) {
  const installDir = validatePlan(plan);
  const backupDir = installDir + '.paradox-backup';
  const newDir = installDir + '.paradox-new';
  const failedDir = installDir + '.paradox-failed';
  log(plan, 'start mode=' + plan.mode + ' version=' + plan.version);
  if (plan.waitPid) {
    const gone = await waitPidExit(plan.waitPid, plan.waitTimeoutMs || 60000);
    if (!gone) throw new Error('old app process did not exit');
  }
  /* Give the OS a moment to release file locks. */
  await sleep(500);

  if (plan.mode === 'apply') {
    if (
      !plan.stagingDir ||
      !fs.existsSync(path.join(plan.stagingDir, plan.exeName))
    ) {
      throw new Error('staged update does not hold ' + plan.exeName);
    }
    rmrf(newDir);
    copyTree(plan.stagingDir, newDir);
    rmrf(backupDir);
    renameRetry(installDir, backupDir);
    try {
      renameRetry(newDir, installDir);
    } catch (err) {
      renameRetry(backupDir, installDir);
      throw err;
    }
    log(plan, 'swapped in version=' + plan.version + '; launching');
    if (await launchAndCheck(plan, installDir)) {
      writeState(plan, {
        currentVersion: plan.version,
        previousVersion: plan.previousVersion || null,
        backupDir,
        updatedAt: new Date().toISOString(),
        rolledBack: false
      });
      log(plan, 'health ok; update complete, backup kept at ' + backupDir);
      return { ok: true, rolledBack: false };
    }
    log(plan, 'new version failed health check; rolling back');
    rmrf(failedDir);
    renameRetry(installDir, failedDir);
    renameRetry(backupDir, installDir);
    rmrf(failedDir);
    writeState(plan, {
      currentVersion: plan.previousVersion || null,
      previousVersion: null,
      backupDir: null,
      updatedAt: new Date().toISOString(),
      rolledBack: true,
      failedVersion: plan.version
    });
    await launchAndCheck(plan, installDir);
    log(plan, 'rolled back to previous version');
    return { ok: false, rolledBack: true };
  }

  if (plan.mode === 'rollback') {
    if (!fs.existsSync(path.join(backupDir, plan.exeName))) {
      throw new Error('no backup version to roll back to');
    }
    const swapDir = installDir + '.paradox-swap';
    rmrf(swapDir);
    renameRetry(installDir, swapDir);
    try {
      renameRetry(backupDir, installDir);
    } catch (err) {
      renameRetry(swapDir, installDir);
      throw err;
    }
    renameRetry(swapDir, backupDir);
    log(plan, 'rolled back; launching previous version');
    if (await launchAndCheck(plan, installDir)) {
      writeState(plan, {
        currentVersion: plan.version,
        previousVersion: plan.previousVersion || null,
        backupDir,
        updatedAt: new Date().toISOString(),
        rolledBack: true,
        manualRollback: true
      });
      log(plan, 'rollback health ok');
      return { ok: true, rolledBack: true };
    }
    log(plan, 'previous version failed health check; restoring newer');
    rmrf(swapDir);
    renameRetry(installDir, swapDir);
    renameRetry(backupDir, installDir);
    renameRetry(swapDir, backupDir);
    await launchAndCheck(plan, installDir);
    return { ok: false, rolledBack: false };
  }

  throw new Error('unknown plan mode: ' + plan.mode);
}

if (require.main === module) {
  const idx = process.argv.indexOf('--plan');
  if (idx < 0 || !process.argv[idx + 1]) {
    console.error('usage: update-helper --plan <plan.json>');
    process.exit(2);
  }
  const plan = JSON.parse(fs.readFileSync(process.argv[idx + 1], 'utf8'));
  runPlan(plan)
    .then((result) => {
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      try {
        log(plan, 'failed: ' + ((err && err.message) || err));
      } catch (_e) {
        console.error(err);
      }
      process.exit(1);
    });
}

module.exports = {
  extractArchive,
  extractZip,
  extractTarGz,
  findAppRoot,
  runPlan,
  validatePlan,
  isSafeRelPath
};
