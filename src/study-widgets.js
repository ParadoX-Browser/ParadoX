'use strict';
/* 十語帳 / 千問帳 home widgets (main process).
 *
 * The study apps are not modified in any way. ParadoX logs in
 * to their existing sync API, downloads the same encrypted
 * sync record the apps themselves use, decrypts it locally,
 * shows one word/question on the home tile, and writes answer
 * points back through the same sync-put the apps use.
 *
 * Secrets: the password is used once at login (to unwrap the
 * data key) and never stored. Token, data key, wraps, the
 * decrypted cache and pending answer deltas live only in the
 * device-local store handed to createStudyClient (main.js
 * backs it with userData/paradox-study-widgets.json, mode
 * 0600). They never enter renderer state, so ParadoX sync
 * (logic.extractSyncData) cannot carry them; logic.js also
 * strips study-widget fields down to type/size/direction/set
 * at every sync boundary as a second line of defence.
 *
 * The API endpoint is fixed in this file. Nothing in a Hub
 * widget definition (or anywhere else) can redirect it; see
 * hub.validateHubWidgetDefinition.
 *
 * Wire format (the apps' own, verified against their source):
 *   POST {action:'login', user, pass} -> {token, user}
 *   POST {action:'sync-get', token, app} ->
 *     {updatedAt, ciphertext, iv, wraps}   (404 = sync unused)
 *   POST {action:'sync-put', token, app, updatedAt,
 *         ciphertext, iv, wraps}          (409 = conflict)
 *   wraps.password {salt, iv, data} (base64): the data key
 *     wrapped with an AES-256-GCM key derived from the account
 *     password via PBKDF2-SHA256, 310000 iterations.
 *   Body: AES-256-GCM under the data key, iv/ciphertext
 *     base64, plaintext is a JSON string. WebCrypto appends
 *     the GCM tag to the ciphertext; Node wants it separate.
 */
const crypto = require('crypto');
const L = require('./logic');

const STUDY_API_URL =
  'https://sukusho-mondaishu.netlify.app/.netlify/functions/api';
const STUDY_API_HOST = 'sukusho-mondaishu.netlify.app';
const STUDY_APPS = ['jugochou', 'senmoncho'];
const PBKDF2_ITERATIONS = 310000;
const REFRESH_THROTTLE_MS = 120 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024; // sync cap is 8MB

class StudyError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    if (status) this.status = status;
  }
}

function isStudyApp(app) {
  return STUDY_APPS.includes(app);
}

/* ---------- crypto (apps' format) ---------- */

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}
function unb64(str) {
  return Buffer.from(String(str || ''), 'base64');
}

/* WebCrypto AES-GCM output = ciphertext || 16-byte tag. */
function gcmDecrypt(key, iv, dataWithTag) {
  const data = Buffer.from(dataWithTag);
  if (data.length < 16) throw new StudyError('decrypt-failed');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([
    decipher.update(data.subarray(0, data.length - 16)),
    decipher.final()
  ]);
}
function gcmEncrypt(key, iv, plain) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([enc, cipher.getAuthTag()]);
}

function deriveWrapKey(password, salt) {
  return crypto.pbkdf2Sync(
    String(password),
    salt,
    PBKDF2_ITERATIONS,
    32,
    'sha256'
  );
}

/* wraps.password + account password -> raw data key (Buffer).
   Throws StudyError('bad-credentials') when the password does
   not unwrap it. */
function unwrapDataKey(password, wrap) {
  if (!wrap || !wrap.salt || !wrap.iv || !wrap.data) {
    throw new StudyError('bad-data');
  }
  try {
    const kek = deriveWrapKey(password, unb64(wrap.salt));
    const key = gcmDecrypt(kek, unb64(wrap.iv), unb64(wrap.data));
    if (key.length !== 32) throw new Error('key length');
    return key;
  } catch (err) {
    if (err instanceof StudyError && err.code === 'bad-data') throw err;
    throw new StudyError('bad-credentials');
  }
}

function wrapDataKey(password, dataKey) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const kek = deriveWrapKey(password, salt);
  return {
    salt: b64(salt),
    iv: b64(iv),
    data: b64(gcmEncrypt(kek, iv, dataKey))
  };
}

function encryptStudyData(dataKey, data) {
  const iv = crypto.randomBytes(12);
  const plain = Buffer.from(JSON.stringify(data), 'utf8');
  return { iv: b64(iv), ciphertext: b64(gcmEncrypt(dataKey, iv, plain)) };
}

function decryptStudyData(dataKey, ivB64, ciphertextB64) {
  let plain;
  try {
    plain = gcmDecrypt(dataKey, unb64(ivB64), unb64(ciphertextB64));
  } catch (_e) {
    throw new StudyError('decrypt-failed');
  }
  try {
    const data = JSON.parse(plain.toString('utf8'));
    if (!data || typeof data !== 'object') throw new Error('shape');
    return data;
  } catch (_e) {
    throw new StudyError('bad-data');
  }
}

/* ---------- client ----------
   store: {load(): object, save(object)} — device-local only.
   fetchImpl / now / apiUrl are injectable for tests; main.js
   passes no apiUrl, so production always uses STUDY_API_URL. */
function createStudyClient(opts) {
  const o = opts || {};
  const store = o.store;
  if (!store || typeof store.load !== 'function') {
    throw new Error('study store required');
  }
  const fetchImpl = o.fetchImpl || fetch;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const apiUrl = o.apiUrl || STUDY_API_URL;

  let data = store.load() || {};
  if (!data || typeof data !== 'object') data = {};
  if (!data.apps || typeof data.apps !== 'object') data.apps = {};
  for (const app of STUDY_APPS) {
    if (!data.apps[app] || typeof data.apps[app] !== 'object') {
      data.apps[app] = null;
    }
  }

  const persist = () => store.save(data);
  const record = (app) => data.apps[app] || null;
  const connected = (app) => {
    const rec = record(app);
    return !!(rec && rec.token && rec.key);
  };

  /* Serialise operations per app so a refresh, an answer flush
     and a login cannot interleave store writes. The two apps
     share an account but nothing else: disconnecting one must
     not break the other, so locks and records are per app. */
  const chains = { jugochou: Promise.resolve(), senmoncho: Promise.resolve() };
  function enqueue(app, fn) {
    const run = chains[app].then(fn, fn);
    chains[app] = run.catch(() => {});
    return run;
  }

  async function apiPost(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error'
      });
    } catch (_e) {
      throw new StudyError('network');
    } finally {
      clearTimeout(timer);
    }
    let parsed = null;
    try {
      const text = await res.text();
      if (text.length > MAX_RESPONSE_BYTES) {
        throw new StudyError('bad-data', res.status);
      }
      parsed = text ? JSON.parse(text) : null;
    } catch (err) {
      if (err instanceof StudyError) throw err;
      parsed = null;
    }
    return { status: res.status, body: parsed };
  }

  function statusOf(app) {
    const rec = record(app);
    return {
      app,
      connected: connected(app),
      user: rec && rec.user ? String(rec.user) : '',
      pending: rec && Array.isArray(rec.pending) ? rec.pending.length : 0,
      fetchedAt: rec && rec.cache ? rec.cache.fetchedAt || 0 : 0,
      lastError: (rec && rec.lastError) || ''
    };
  }

  /* What the tile renders. Pending deltas are applied onto a
     copy of the cache so points already reflect answers that
     have not reached the server yet. */
  function viewOf(app) {
    const rec = record(app);
    const base = { ...statusOf(app), items: [], sets: [] };
    if (!connected(app) || !rec.cache || !rec.cache.data) return base;
    const shown = JSON.parse(JSON.stringify(rec.cache.data));
    L.applyStudyDeltasToData(app, shown, rec.pending || []);
    base.items = L.studyItemsOf(app, shown);
    base.sets = app === 'senmoncho' ? L.studySetsOf(shown) : [];
    return base;
  }

  async function fetchRecord(app, rec) {
    const res = await apiPost({
      action: 'sync-get',
      token: rec.token,
      app
    });
    if (res.status === 404) throw new StudyError('not-enabled', 404);
    if (res.status === 401) throw new StudyError('bad-credentials', 401);
    if (res.status !== 200 || !res.body) {
      throw new StudyError('network', res.status);
    }
    return res.body;
  }

  /* Pull the latest record into the cache. The decrypted data
     replaces the cache; pending deltas stay pending and are
     layered on top for display. Wraps are refreshed from the
     server (a password change elsewhere re-wraps the same
     data key). */
  async function refreshLocked(app, force) {
    const rec = record(app);
    if (!connected(app)) return viewOf(app);
    /* Unsent answers go first, throttle or not (a home display
       is the retry point): flush re-reads the latest record
       anyway, so a plain refresh after it is current. */
    if (Array.isArray(rec.pending) && rec.pending.length) {
      await flushLocked(app);
      /* Whether it landed or failed (offline / conflict
         exhausted), cache + any remaining pending is what
         the tile shows; do not overwrite either. */
      return viewOf(app);
    }
    const fetchedAt = rec.cache ? rec.cache.fetchedAt || 0 : 0;
    if (!force && rec.cache && now() - fetchedAt < REFRESH_THROTTLE_MS) {
      return viewOf(app);
    }
    try {
      const remote = await fetchRecord(app, rec);
      const dataKey = unb64(rec.key);
      const plain = decryptStudyData(dataKey, remote.iv, remote.ciphertext);
      rec.cache = { data: plain, fetchedAt: now() };
      rec.updatedAt = Number(remote.updatedAt) || rec.updatedAt || 0;
      if (remote.wraps) rec.wraps = remote.wraps;
      rec.lastError = '';
      persist();
    } catch (err) {
      rec.lastError = err.code || 'network';
      persist();
      if (!rec.cache) throw err;
      /* With a cache, a failed refresh just shows stale data. */
    }
    return viewOf(app);
  }

  /* Write pending deltas back: re-read latest, apply by id,
     re-encrypt, sync-put with the server's own wraps returned
     untouched. 409 -> re-read and re-apply, up to 2 retries.
     Any failure keeps the deltas for the next attempt.
     Returns true when nothing is left pending. */
  async function flushLocked(app) {
    const rec = record(app);
    if (!connected(app)) return false;
    if (!Array.isArray(rec.pending) || !rec.pending.length) return true;
    const snapshot = rec.pending.slice();
    const dataKey = unb64(rec.key);
    for (let attempt = 0; attempt < 3; attempt++) {
      let remote;
      try {
        remote = await fetchRecord(app, rec);
      } catch (err) {
        rec.lastError = err.code || 'network';
        persist();
        return false;
      }
      let plain;
      try {
        plain = decryptStudyData(dataKey, remote.iv, remote.ciphertext);
      } catch (err) {
        rec.lastError = err.code || 'decrypt-failed';
        persist();
        return false;
      }
      L.applyStudyDeltasToData(app, plain, snapshot);
      const enc = encryptStudyData(dataKey, plain);
      const updatedAt = Math.max(now(), (Number(remote.updatedAt) || 0) + 1);
      let res;
      try {
        res = await apiPost({
          action: 'sync-put',
          token: rec.token,
          app,
          updatedAt,
          ciphertext: enc.ciphertext,
          iv: enc.iv,
          wraps: remote.wraps || rec.wraps
        });
      } catch (_e) {
        rec.lastError = 'network';
        persist();
        return false;
      }
      if (res.status === 200) {
        /* Drop only the deltas this flush carried; answers
           given while it was in flight stay pending. */
        rec.pending = (rec.pending || []).slice(snapshot.length);
        rec.cache = { data: plain, fetchedAt: now() };
        rec.updatedAt = updatedAt;
        if (remote.wraps) rec.wraps = remote.wraps;
        rec.lastError = '';
        persist();
        return rec.pending.length === 0;
      }
      if (res.status === 409 && attempt < 2) continue;
      rec.lastError =
        res.status === 401
          ? 'bad-credentials'
          : res.status === 409
            ? 'conflict'
            : 'network';
      persist();
      return false;
    }
    return false;
  }

  /* Login once per app: authenticate, pull the sync record,
     unwrap the data key with the password, decrypt, cache.
     The password itself is never stored. A 404 means the
     user has not enabled sync in the app yet — ParadoX does
     not create sync data for them. */
  async function loginLocked(app, user, pass) {
    const username = String(user || '').trim();
    if (!username || !pass) throw new StudyError('bad-credentials');
    const res = await apiPost({ action: 'login', user: username, pass });
    if (res.status === 401 || res.status === 403) {
      throw new StudyError('bad-credentials', res.status);
    }
    if (res.status !== 200 || !res.body || !res.body.token) {
      throw new StudyError('network', res.status);
    }
    const token = String(res.body.token);
    const accountUser = String(res.body.user || username);
    const remote = await fetchRecord(app, { token });
    if (!remote.wraps || !remote.wraps.password) {
      throw new StudyError('not-enabled');
    }
    const dataKey = unwrapDataKey(pass, remote.wraps.password);
    const plain = decryptStudyData(dataKey, remote.iv, remote.ciphertext);
    /* Keep any pending deltas from a previous connection of
       the same account; a different account starts clean. */
    const prev = record(app);
    const pending =
      prev && prev.user === accountUser && Array.isArray(prev.pending)
        ? prev.pending
        : [];
    data.apps[app] = {
      user: accountUser,
      token,
      key: b64(dataKey),
      wraps: remote.wraps,
      updatedAt: Number(remote.updatedAt) || 0,
      cache: { data: plain, fetchedAt: now() },
      pending,
      lastError: ''
    };
    persist();
    if (pending.length) await flushLocked(app);
    return viewOf(app);
  }

  return {
    status(app) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      return statusOf(app);
    },
    /* Cached view immediately; refreshes in the background of
       the call when the throttle allows (home display). */
    async view(app, opts) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      if (!connected(app)) return viewOf(app);
      return enqueue(app, () => refreshLocked(app, !!(opts && opts.force)));
    },
    async login(app, user, pass) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      return enqueue(app, () => loginLocked(app, user, pass));
    },
    /* Record one answer immediately (pending delta), then let
       the caller debounce the actual write-back via flush(). */
    async answer(app, id, ok) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      return enqueue(app, async () => {
        const rec = record(app);
        if (!connected(app)) throw new StudyError('not-connected');
        if (!Array.isArray(rec.pending)) rec.pending = [];
        rec.pending.push({
          id: String(id),
          delta: ok ? 1 : -1,
          at: now()
        });
        persist();
        return statusOf(app);
      });
    },
    async flush(app) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      return enqueue(app, async () => {
        await flushLocked(app);
        return viewOf(app);
      });
    },
    /* Forget this app only: token, key, wraps, cache and
       pending deltas. The other app's record is untouched. */
    async disconnect(app) {
      if (!isStudyApp(app)) throw new StudyError('bad-app');
      return enqueue(app, async () => {
        data.apps[app] = null;
        persist();
        return viewOf(app);
      });
    }
  };
}

module.exports = {
  STUDY_API_URL,
  STUDY_API_HOST,
  STUDY_APPS,
  PBKDF2_ITERATIONS,
  REFRESH_THROTTLE_MS,
  StudyError,
  isStudyApp,
  unwrapDataKey,
  wrapDataKey,
  encryptStudyData,
  decryptStudyData,
  createStudyClient
};
