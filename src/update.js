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

/* ---------- GitHub release update check ----------
   The same route the Android client uses: the GitHub API
   releases list first, and when that fails (the unauthenticated
   API is rate-limited per IP and answers 403), the atom feed +
   expanded_assets pages, which are not API-rate-limited.
   Desktop releases are tagged like "w1.1.0-l1.1.0" (combined
   Windows/Linux) with assets ParadoX-W1.1.0-win-x64-unpacked.zip
   and ParadoX-L1.1.0-x86_64.flatpak; older plain tags ("v1.0.1")
   are accepted too, with the asset name deciding the platform.
   The asset's published SHA-256 (API "digest", or the digest
   shown on expanded_assets) must match the downloaded bytes
   before anything is staged or opened. */
const GITHUB_REPO = 'ParadoX-Browser/ParadoX';
const GITHUB_API_RELEASES =
  'https://api.github.com/repos/' + GITHUB_REPO + '/releases?per_page=30';
const GITHUB_ATOM = 'https://github.com/' + GITHUB_REPO + '/releases.atom';
const GITHUB_EXPANDED_ASSETS =
  'https://github.com/' + GITHUB_REPO + '/releases/expanded_assets/';

/* "w1.1.0" / "l1.1.0-beta" inside a tag -> {letter, version,
   beta} or null. A plain "v1.0.1" tag yields letter null (the
   asset name then decides which platform it serves). */
function parseReleaseTag(tag) {
  const text = String(tag || '').trim();
  const out = [];
  for (const m of text.matchAll(
    /(?:^|[-_])([wl])(\d+\.\d+\.\d+)(-beta|β)?/gi
  )) {
    out.push({
      letter: m[1].toUpperCase(),
      version: m[2],
      beta: !!m[3]
    });
  }
  if (out.length) return out;
  const plain = /^v?(\d+\.\d+\.\d+)(-beta|β)?$/i.exec(text);
  if (plain) return [{ letter: null, version: plain[1], beta: !!plain[2] }];
  return [];
}

function platformLetter(key) {
  return key === 'win' ? 'W' : 'L';
}

function versionLabel(key, version, beta) {
  return platformLetter(key) + version + (beta ? 'β' : '');
}

/* Newer-than-current test that also ranks a beta below the
   release of the same number (Android does the same). */
function isNewerVersion(candidate, candidateBeta, current) {
  const d = compareVersions(candidate, current);
  if (d !== 0) return d > 0;
  return false; // same number: a beta is never newer than the release
}

function assetMatchesPlatform(name, key) {
  const n = String(name || '');
  if (key === 'win') return /win.*\.zip$/i.test(n) && !/source/i.test(n);
  if (key === 'flatpak') return /\.flatpak$/i.test(n);
  return /\.tar\.gz$/i.test(n) && !/source/i.test(n);
}

function pickReleaseAsset(assets, key) {
  for (const asset of assets || []) {
    if (!asset || typeof asset.name !== 'string') continue;
    if (!assetMatchesPlatform(asset.name, key)) continue;
    const url = asset.browser_download_url || asset.url || '';
    if (!/^https:\/\//.test(url)) continue;
    const digest = String(asset.digest || '');
    const sha256 = digest.startsWith('sha256:')
      ? digest.slice('sha256:'.length).toLowerCase()
      : /^[0-9a-f]{64}$/i.test(String(asset.sha256 || ''))
        ? String(asset.sha256).toLowerCase()
        : '';
    return {
      name: asset.name,
      url,
      size: Number.isFinite(asset.size) ? asset.size : -1,
      sha256
    };
  }
  return null;
}

/* releases: GitHub API array. Returns the newest update for
   this platform, or null when current is already the newest. */
function findGithubUpdate(releases, currentVersion, key) {
  const letter = platformLetter(key);
  let best = null;
  for (const release of releases || []) {
    if (!release || release.draft) continue;
    const parsed = parseReleaseTag(release.tag_name).filter(
      (p) => p.letter === null || p.letter === letter
    );
    if (!parsed.length) continue;
    const cand = parsed[0];
    if (!isNewerVersion(cand.version, cand.beta, currentVersion)) continue;
    if (
      best &&
      compareVersions(cand.version, best.version) <= 0 &&
      !(
        compareVersions(cand.version, best.version) === 0 &&
        best.beta &&
        !cand.beta
      )
    ) {
      continue;
    }
    const asset = pickReleaseAsset(release.assets, key);
    if (!asset) continue;
    best = {
      version: cand.version,
      beta: cand.beta,
      label: versionLabel(key, cand.version, cand.beta),
      tag: release.tag_name,
      notesUrl:
        typeof release.html_url === 'string' &&
        /^https:\/\//.test(release.html_url)
          ? release.html_url
          : 'https://github.com/' +
            GITHUB_REPO +
            '/releases/tag/' +
            release.tag_name,
      ...asset
    };
  }
  return best;
}

/* Tag names out of the releases atom feed, newest first as
   published. Only tags that can carry a desktop build. */
function parseAtomTags(atom) {
  const tags = [];
  for (const m of String(atom || '').matchAll(/releases\/tag\/([^"<\s]+)/g)) {
    const tag = decodeURIComponent(m[1]);
    if (parseReleaseTag(tag).length && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/* Asset links + digests out of an expanded_assets page. The
   digest shown for an asset follows its download link, so each
   link is paired with the first sha256 after it (before the
   next asset link). */
function parseExpandedAssets(html, tag) {
  const text = String(html || '');
  const re = new RegExp(
    'href="(/' +
      GITHUB_REPO.replace('/', '\\/') +
      '/releases/download/' +
      String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
      '/([^"]+))"',
    'g'
  );
  const assets = [];
  let m;
  const hits = [];
  while ((m = re.exec(text)))
    hits.push({ path: m[1], name: decodeURIComponent(m[2]), at: m.index });
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].at : text.length;
    const segment = text.slice(hits[i].at, Math.min(end, hits[i].at + 4000));
    const digest = /sha256:([0-9a-f]{64})/i.exec(segment);
    assets.push({
      name: hits[i].name,
      url: 'https://github.com' + hits[i].path,
      size: -1,
      sha256: digest ? digest[1].toLowerCase() : ''
    });
  }
  return assets;
}

async function fetchTextCapped(url, maxBytes, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(url, {
    headers: {
      accept: 'application/vnd.github+json, text/html, application/atom+xml',
      'user-agent': 'ParadoX'
    },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    const err = new Error(tr('更新確認に失敗しました（') + res.status + '）');
    err.status = res.status;
    throw err;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(tr('更新情報の形式が不正です'));
  return buf.toString('utf8');
}

async function fetchGithubUpdateViaApi(currentVersion, key, fetchImpl) {
  const text = await fetchTextCapped(
    GITHUB_API_RELEASES,
    2 * 1024 * 1024,
    fetchImpl
  );
  let releases;
  try {
    releases = JSON.parse(text);
  } catch (_e) {
    throw new Error(tr('更新情報の形式が不正です'));
  }
  if (!Array.isArray(releases)) throw new Error(tr('更新情報の形式が不正です'));
  return findGithubUpdate(releases, currentVersion, key);
}

async function fetchGithubUpdateViaAtom(currentVersion, key, fetchImpl) {
  const letter = platformLetter(key);
  const atom = await fetchTextCapped(GITHUB_ATOM, 2 * 1024 * 1024, fetchImpl);
  let best = null;
  for (const tag of parseAtomTags(atom)) {
    const parsed = parseReleaseTag(tag).filter(
      (p) => p.letter === null || p.letter === letter
    );
    if (!parsed.length) continue;
    const cand = parsed[0];
    if (!isNewerVersion(cand.version, cand.beta, currentVersion)) continue;
    if (best && compareVersions(cand.version, best.version) <= 0) continue;
    const html = await fetchTextCapped(
      GITHUB_EXPANDED_ASSETS + encodeURIComponent(tag),
      1024 * 1024,
      fetchImpl
    );
    const asset = pickReleaseAsset(parseExpandedAssets(html, tag), key);
    if (!asset) continue;
    best = {
      version: cand.version,
      beta: cand.beta,
      label: versionLabel(key, cand.version, cand.beta),
      tag,
      notesUrl: 'https://github.com/' + GITHUB_REPO + '/releases/tag/' + tag,
      ...asset
    };
  }
  return best;
}

/* API first; any API failure (rate limit included) falls back
   to the atom route, exactly like Android. Only when both
   fail does the caller hear about it. */
async function fetchGithubUpdate(currentVersion, key, fetchImpl) {
  try {
    return await fetchGithubUpdateViaApi(currentVersion, key, fetchImpl);
  } catch (apiError) {
    try {
      return await fetchGithubUpdateViaAtom(currentVersion, key, fetchImpl);
    } catch (_atomError) {
      throw apiError;
    }
  }
}

/* Download a GitHub release asset and keep it only when the
   published SHA-256 matches. No published digest = no
   download is kept (verification is mandatory here). */
async function downloadGithubUpdate(update, destDir, fetchImpl) {
  if (!update || !/^https:\/\//.test(String(update.url || ''))) {
    throw new Error(tr('このプラットフォーム向けの更新がありません'));
  }
  if (!/^[0-9a-f]{64}$/.test(String(update.sha256 || ''))) {
    throw new Error(tr('公開ハッシュが無いため中止しました'));
  }
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(update.url, {
    headers: { 'user-agent': 'ParadoX' },
    signal: AbortSignal.timeout(600000)
  });
  if (!res.ok) {
    throw new Error(tr('ダウンロードに失敗しました（') + res.status + '）');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (update.size > 0 && buf.length !== update.size) {
    throw new Error(tr('SHA-256が一致しないため破棄しました'));
  }
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== update.sha256) {
    throw new Error(tr('SHA-256が一致しないため破棄しました'));
  }
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(update.name));
  fs.writeFileSync(dest, buf);
  return { path: dest, size: buf.length, sha256: sha };
}

/* "あとで" snooze: the same version is not announced again on
   the same calendar day; the next day it is. A newer version
   has a different label and is announced regardless. */
function isUpdateSnoozed(snoozedLabel, snoozedAt, label, now) {
  if (!label || snoozedLabel !== label || !snoozedAt) return false;
  const a = new Date(snoozedAt);
  const b = new Date(now == null ? Date.now() : now);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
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
  UPDATE_PUBLIC_KEY,
  GITHUB_REPO,
  parseReleaseTag,
  platformLetter,
  versionLabel,
  findGithubUpdate,
  parseAtomTags,
  parseExpandedAssets,
  fetchGithubUpdate,
  fetchGithubUpdateViaApi,
  fetchGithubUpdateViaAtom,
  downloadGithubUpdate,
  isUpdateSnoozed
};
