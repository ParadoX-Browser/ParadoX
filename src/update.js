'use strict';
/* ParadoX update check / download (main process).
   The update server is the same self-hosted server as sync
   (or any host serving the same paths), behind the reverse
   proxy on HTTPS 443: GET <base>/v1/update returns a manifest
   {version, notes, files:{win|flatpak|linux:
    {file,url,sha256,size}}, signature?}. url may be relative
   to the update-server base (the bundled server emits
   "v1/update/files/<name>") or an absolute https URL; when
   absent it is derived as <base>/v1/update/files/<file>.

   Integrity: the downloaded file's SHA-256 must match the
   manifest or it is deleted and never applied. Signature:
   optional Ed25519 over the canonical manifest (see
   canonicalManifest). UPDATE_PUBLIC_KEY is empty in this
   build: to enable, the maintainer generates a keypair offline
   (scripts/sign-release.js), embeds the public key here, and
   signs each manifest; the private key must never ship in the
   app, the source, or any distribution zip. Until then,
   integrity rests on HTTPS + SHA-256. If a public key IS set,
   a missing/invalid signature refuses the update. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { normalizeServerUrl } = require('./sync');
const { tr } = require('./i18n');

const UPDATE_PUBLIC_KEY = ''; // PEM, maintainer-set; see above

function compareVersions(a, b) {
  const pa = String(a)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function platformKey(platform, isFlatpak) {
  if (platform === 'win32') return 'win';
  if (isFlatpak) return 'flatpak';
  return 'linux';
}

function canonicalManifest(manifest) {
  const files = {};
  for (const k of Object.keys(manifest.files || {}).sort()) {
    const f = manifest.files[k];
    files[k] = {
      file: f.file,
      url: f.url || null,
      sha256: f.sha256,
      size: f.size || null
    };
  }
  return JSON.stringify({ version: manifest.version, files });
}

function verifyManifestSignature(manifest) {
  if (!UPDATE_PUBLIC_KEY) return { checked: false, ok: true };
  if (!manifest.signature) return { checked: true, ok: false };
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(canonicalManifest(manifest), 'utf8'),
      UPDATE_PUBLIC_KEY,
      Buffer.from(manifest.signature, 'base64')
    );
    return { checked: true, ok };
  } catch (_e) {
    return { checked: true, ok: false };
  }
}

/* A manifest is only usable when every file entry carries a
   safe file name and a SHA-256 (verification is mandatory, so
   a missing/!hex digest refuses the whole feed rather than
   downloading something unverifiable). */
function validateManifest(manifest) {
  if (
    !manifest ||
    typeof manifest.version !== 'string' ||
    !/^\d+\.\d+\.\d+/.test(manifest.version) ||
    !manifest.files ||
    typeof manifest.files !== 'object' ||
    Array.isArray(manifest.files)
  ) {
    return null;
  }
  const entries = Object.entries(manifest.files);
  if (!entries.length) return null;
  for (const [_key, entry] of entries) {
    if (
      !entry ||
      typeof entry.file !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(entry.file) ||
      entry.file.includes('..') ||
      !/^[0-9a-f]{64}$/i.test(String(entry.sha256 || '')) ||
      (entry.url != null && typeof entry.url !== 'string') ||
      (entry.size != null && (!Number.isFinite(entry.size) || entry.size <= 0))
    ) {
      return null;
    }
    entry.sha256 = String(entry.sha256).toLowerCase();
  }
  manifest.notes =
    typeof manifest.notes === 'string' ? manifest.notes.slice(0, 4000) : '';
  return manifest;
}

/* Resolve a file entry's download URL. Relative URLs resolve
   against the update-server base (so a base path prefix such
   as /paradox-sync is kept); absolute URLs must be https,
   except plain http on the same host as an http base (local
   test fixtures / LAN mirrors the user configured). */
function resolveFileUrl(serverUrl, entry) {
  const base = normalizeServerUrl(serverUrl);
  if (!base || !entry || !entry.file) return null;
  if (!entry.url) {
    return base + '/v1/update/files/' + encodeURIComponent(entry.file);
  }
  try {
    const url = new URL(entry.url, base + '/');
    const baseUrl = new URL(base);
    if (url.protocol === 'https:') return url.toString();
    if (
      url.protocol === 'http:' &&
      baseUrl.protocol === 'http:' &&
      url.host === baseUrl.host
    ) {
      return url.toString();
    }
    return null;
  } catch (_e) {
    return null;
  }
}

async function fetchManifest(serverUrl) {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error(tr('更新サーバーURLが不正です'));
  const res = await fetch(base + '/v1/update');
  if (res.status === 404) return null;
  if (!res.ok)
    throw new Error(tr('更新確認に失敗しました（') + res.status + '）');
  const manifest = validateManifest(await res.json());
  if (!manifest) {
    throw new Error(tr('更新情報の形式が不正です'));
  }
  const sig = verifyManifestSignature(manifest);
  if (!sig.ok) throw new Error(tr('更新情報の署名検証に失敗しました'));
  return manifest;
}

/* Download the platform file, verify SHA-256, and only then
   keep it. On mismatch the file is deleted. */
async function downloadUpdate(serverUrl, manifest, key, destDir) {
  const entry = manifest.files[key];
  const url = resolveFileUrl(serverUrl, entry);
  if (!url) throw new Error(tr('このプラットフォーム向けの更新がありません'));
  const res = await fetch(url);
  if (!res.ok)
    throw new Error(tr('ダウンロードに失敗しました（') + res.status + '）');
  const buf = Buffer.from(await res.arrayBuffer());
  if (entry.size && buf.length !== entry.size) {
    throw new Error(tr('SHA-256が一致しないため破棄しました'));
  }
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== entry.sha256) {
    throw new Error(tr('SHA-256が一致しないため破棄しました'));
  }
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(entry.file));
  fs.writeFileSync(dest, buf);
  return { path: dest, size: buf.length, sha256: sha };
}

module.exports = {
  compareVersions,
  platformKey,
  canonicalManifest,
  verifyManifestSignature,
  validateManifest,
  resolveFileUrl,
  fetchManifest,
  downloadUpdate,
  UPDATE_PUBLIC_KEY
};
