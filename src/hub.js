'use strict';
/* ParadoX Hub client (main process): fetch the Hub registry,
   list published extensions, download one zip and verify its
   SHA-256 before it ever reaches the install confirmation
   screen. The registry is a static JSON file generated from
   the paradox-hub repository (GitHub Pages); the zips live in
   that repo's files/ and are pinned by digest in the registry.

   Trust rules:
   - https only, except http on localhost / 127.0.0.1 so a
     local registry can be used for development and tests.
   - Registry body capped at 1MB, zip at 20MB, both timed out.
   - A missing or mismatching SHA-256 aborts the install; the
     downloaded bytes are never handed to prepareInstall.
   - Installing still goes through the same confirmation
     screen (permissions / target sites) as a picked file. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { tr } = require('./i18n');

const DEFAULT_REGISTRY_URL =
  'https://paradox-browser.github.io/ParadoX-Hub/registry.json';
const REGISTRY_MAX_BYTES = 1024 * 1024;
const ZIP_MAX_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const HUB_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

function isAllowedHubUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch (_e) {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return (
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  );
}

/* Empty setting = the default registry. A non-empty setting
   must still pass the https/localhost rule. */
function resolveRegistryUrl(custom) {
  const value = String(custom || '').trim();
  if (!value) return DEFAULT_REGISTRY_URL;
  return isAllowedHubUrl(value) ? value : null;
}

function cleanString(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/* Normalize one registry entry, or null when it is not a
   published extension the browser could install. Malformed
   entries are dropped rather than failing the whole list:
   the registry is community-edited data. */
function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.category !== 'extension' || raw.status !== 'published') return null;
  const id = cleanString(raw.id, 100);
  if (!HUB_ID_RE.test(id)) return null;
  const download = cleanString(raw.download, 1000);
  if (!isAllowedHubUrl(download)) return null;
  const sha256 = cleanString(raw.sha256, 64).toLowerCase();
  if (!SHA256_RE.test(sha256)) return null;
  const name = cleanString(raw.name, 200).trim();
  if (!name) return null;
  return {
    id,
    name,
    author: cleanString(raw.author, 200),
    description: cleanString(raw.description, 1000),
    version: cleanString(raw.version, 50),
    tier: raw.tier === 'verified' ? 'verified' : 'community',
    permissions: Array.isArray(raw.permissions)
      ? raw.permissions
          .filter((p) => typeof p === 'string')
          .slice(0, 50)
          .map((p) => p.slice(0, 200))
      : [],
    download,
    sha256
  };
}

/* Registry JSON: {generatedAt, entries:[...]} (a bare array is
   also accepted). Returns installable published extensions. */
function parseRegistry(data) {
  const list = Array.isArray(data)
    ? data
    : data && Array.isArray(data.entries)
      ? data.entries
      : null;
  if (!list) throw new Error(tr('Hub一覧の形式が不正です'));
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const entry = normalizeEntry(raw);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return out;
}

function compareVersions(a, b) {
  const pa = String(a || '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/* Mark each Hub entry against what is installed. Matching is
   by the hubId recorded at install time, never by name: a
   same-named manual install is not claimed as the Hub one. */
function annotateInstalled(entries, installed) {
  const byHubId = new Map();
  for (const ext of installed || []) {
    if (ext && ext.hubId) byHubId.set(ext.hubId, ext);
  }
  return (entries || []).map((entry) => {
    const found = byHubId.get(entry.id);
    if (!found) return { ...entry, state: 'new', installedVersion: null };
    const newer =
      entry.version && compareVersions(entry.version, found.version || '') > 0;
    return {
      ...entry,
      state: newer ? 'update' : 'installed',
      installedVersion: found.version || ''
    };
  });
}

async function readCapped(res, maxBytes) {
  const declared = Number(
    res.headers && res.headers.get ? res.headers.get('content-length') : NaN
  );
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(tr('Hubのデータが大きすぎます'));
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch (_e) {
          /* already gone */
        }
        throw new Error(tr('Hubのデータが大きすぎます'));
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(tr('Hubのデータが大きすぎます'));
  return buf;
}

async function fetchCapped(url, maxBytes, opts) {
  const o = opts || {};
  if (!isAllowedHubUrl(url)) throw new Error(tr('HubのURLが不正です'));
  const fetchImpl = o.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    o.timeoutMs || FETCH_TIMEOUT_MS
  );
  let res;
  try {
    res = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'follow'
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(tr('Hubへの接続がタイムアウトしました'));
    }
    throw new Error(tr('Hubに接続できませんでした'));
  } finally {
    clearTimeout(timer);
  }
  /* Redirects must not smuggle the fetch onto plain http. */
  if (res.url && !isAllowedHubUrl(res.url)) {
    throw new Error(tr('HubのURLが不正です'));
  }
  if (!res.ok) {
    throw new Error(tr('Hubの取得に失敗しました（') + res.status + '）');
  }
  return readCapped(res, maxBytes);
}

async function fetchRegistryData(registryUrl, opts) {
  const url = resolveRegistryUrl(registryUrl);
  if (!url) throw new Error(tr('HubのURLが不正です'));
  const buf = await fetchCapped(url, REGISTRY_MAX_BYTES, opts);
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (_e) {
    throw new Error(tr('Hub一覧の形式が不正です'));
  }
}

async function fetchRegistry(registryUrl, opts) {
  return parseRegistry(await fetchRegistryData(registryUrl, opts));
}

/* ---------- sync servers ----------
   The same registry lists community sync servers
   (category "sync-server"). Automatic registration picks
   one so new accounts spread across servers instead of
   piling onto a single operator. Only published entries
   with an https (or localhost) homepage are usable; the
   homepage is the server base URL registration posts to. */
function syncServerWeight(raw) {
  for (const key of ['capacityUsers', 'maxUsers', 'users']) {
    const n = Number(raw && raw[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  /* Capacity text like "1人16MBまで、利用者200人まで": the
     per-user size also matches, so take the largest count. */
  let best = 0;
  for (const m of cleanString(raw && raw.capacity, 200).matchAll(
    /(\d[\d,]*)\s*(?:人|users?)/gi
  )) {
    best = Math.max(best, parseInt(m[1].replace(/,/g, ''), 10) || 0);
  }
  if (best > 0) return best;
  return 0;
}

function normalizeSyncServer(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.category !== 'sync-server' || raw.status !== 'published') {
    return null;
  }
  const id = cleanString(raw.id, 100);
  if (!HUB_ID_RE.test(id)) return null;
  const url = cleanString(
    raw.homepage || raw.url || raw.serverUrl,
    1000
  ).replace(/\/+$/, '');
  if (!isAllowedHubUrl(url)) return null;
  const name = cleanString(raw.name, 200).trim();
  if (!name) return null;
  return {
    id,
    name,
    author: cleanString(raw.author, 200),
    description: cleanString(raw.description, 1000),
    capacity: cleanString(raw.capacity, 200),
    weight: syncServerWeight(raw),
    url
  };
}

function parseSyncServers(data) {
  const list = Array.isArray(data)
    ? data
    : data && Array.isArray(data.entries)
      ? data.entries
      : null;
  if (!list) throw new Error(tr('Hub一覧の形式が不正です'));
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const entry = normalizeSyncServer(raw);
    if (!entry || seen.has(entry.url)) continue;
    seen.add(entry.url);
    out.push(entry);
  }
  return out;
}

async function fetchSyncServers(registryUrl, opts) {
  return parseSyncServers(await fetchRegistryData(registryUrl, opts));
}

/* Order candidates for automatic registration: a weighted
   shuffle, so larger servers (by declared user capacity)
   take proportionally more new accounts and the rest still
   get picked sometimes. Servers without a declared
   capacity share the average known weight; when nothing
   declares capacity this is a plain random order. The
   caller tries them in order, so the tail is the fallback
   chain. rng is injectable for tests. */
function orderSyncServers(servers, rng) {
  const rand = typeof rng === 'function' ? rng : Math.random;
  const list = (servers || []).slice();
  const known = list.map((s) => s.weight || 0).filter((w) => w > 0);
  const fallback = known.length
    ? known.reduce((a, b) => a + b, 0) / known.length
    : 1;
  const pool = list.map((s) => ({ s, w: s.weight > 0 ? s.weight : fallback }));
  const out = [];
  while (pool.length) {
    const total = pool.reduce((a, p) => a + p.w, 0);
    let pick = rand() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      pick -= pool[i].w;
      if (pick < 0) {
        idx = i;
        break;
      }
    }
    out.push(pool.splice(idx, 1)[0].s);
  }
  return out;
}

/* Download one entry's zip into destDir and verify SHA-256.
   Returns the temp file path; the caller stages it through
   prepareInstall and deletes the temp file either way. */
async function downloadExtension(entry, destDir, opts) {
  if (!entry || !isAllowedHubUrl(entry.download)) {
    throw new Error(tr('HubのURLが不正です'));
  }
  if (!SHA256_RE.test(String(entry.sha256 || ''))) {
    throw new Error(tr('SHA-256が無いため中止しました'));
  }
  const buf = await fetchCapped(entry.download, ZIP_MAX_BYTES, opts);
  const digest = crypto.createHash('sha256').update(buf).digest('hex');
  if (digest !== entry.sha256) {
    throw new Error(tr('SHA-256が一致しないため中止しました'));
  }
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(
    destDir,
    entry.id + '-' + crypto.randomBytes(6).toString('hex') + '.zip'
  );
  fs.writeFileSync(dest, buf);
  return dest;
}

module.exports = {
  DEFAULT_REGISTRY_URL,
  REGISTRY_MAX_BYTES,
  ZIP_MAX_BYTES,
  isAllowedHubUrl,
  resolveRegistryUrl,
  parseRegistry,
  compareVersions,
  annotateInstalled,
  fetchRegistry,
  parseSyncServers,
  fetchSyncServers,
  orderSyncServers,
  downloadExtension
};
