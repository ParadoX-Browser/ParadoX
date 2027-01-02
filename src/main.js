'use strict';
/* All Electron/Chromium and platform access goes through the
   ParadoX API layer (src/paradox-api/); main.js itself never
   requires Electron, so the engine can be swapped underneath
   (Android Chromium-patch build) without touching this file's
   logic. */
const ParadoxApi = require('./paradox-api');
const fs = require('fs');
/* For paths inside a staged update (resources/app.asar): plain
   Electron fs treats .asar as an archive; original-fs does not. */
const originalFs = (() => {
  try {
    return require('original-fs');
  } catch (_e) {
    return fs;
  }
})();
const path = require('path');
const crypto = require('crypto');
const {
  PasswordStore,
  originOf,
  mergeTombstones: mergeVaultTombstones
} = require('./passwords');
const { verifyHello, checkHelloAvailability } = require('./hello');
const {
  shortcutAction,
  browserIdentity,
  electronUserAgent,
  userAgentForUrl,
  isGoogleSignInUrl,
  applyClientHints,
  partitionForTab,
  sectionPartition,
  legacyTempPartition,
  isParadoxPartition,
  orderFaviconUrls,
  originOfUrl,
  downloadModeForPartition,
  sanitizeDownloadFilename,
  uniqueDownloadFilename,
  assessSyncPassphrase,
  normalizeLibraryTags
} = require('./logic');
const Ai = require('./ai');
const Ext = require('./extensions');
const Hub = require('./hub');
const Sync = require('./sync');
const Study = require('./study-widgets');
const Update = require('./update');
const UpdateHelper = require('./update-helper');
const { spawn } = require('child_process');
const I18n = require('./i18n');
const tr = I18n.tr;

const SMOKE = process.argv.includes('--smoke-test');
/* Recovery switch: --no-user-css (or PARADOX_NO_USER_CSS=1) starts
   without applying the user's custom UI CSS, in case it hides the
   settings UI itself. The stored CSS is left untouched. */
const NO_USER_CSS =
  process.argv.includes('--no-user-css') ||
  process.env.PARADOX_NO_USER_CSS === '1';

/* Startup log (userData/paradox.log). The first Windows build hung before
   the window appeared, so every boot stage is recorded to make the next
   failure diagnosable from the log alone. Best effort: logging must never
   break startup. */
function logLine(msg) {
  try {
    const dir = ParadoxApi.appPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, 'paradox.log'),
      new Date().toISOString() + ' ' + msg + '\n'
    );
  } catch (_e) {
    /* ignore */
  }
  if (SMOKE) console.log('[paradox] ' + msg);
}

/* Hardware acceleration: on Windows the GPU process hung the whole
   desktop on first launch (window never appeared, Task Manager stopped
   responding, fans spun up), so Windows defaults to software rendering.
   Opt back in with --enable-gpu or PARADOX_ENABLE_GPU=1. Other platforms
   keep GPU acceleration unless --disable-gpu / PARADOX_DISABLE_GPU=1. */
const gpuOptOut =
  process.argv.includes('--disable-gpu') ||
  process.env.PARADOX_DISABLE_GPU === '1';
const gpuOptIn =
  process.argv.includes('--enable-gpu') ||
  process.env.PARADOX_ENABLE_GPU === '1';
const disableGpu = gpuOptOut || (process.platform === 'win32' && !gpuOptIn);
if (disableGpu) ParadoxApi.disableHardwareAcceleration();

/* Passkeys (WebAuthn): let sites try them. Conditional mediation
   (autofill passkey suggestions) is behind a Chromium feature flag;
   the permission handlers in createView allow WebAuthn-flavoured
   permission names if Chromium ever routes them there. If the
   platform prompt still fails, the site's own error page offers
   "another way" (password), as before. */
ParadoxApi.appendCommandSwitch(
  'enable-features',
  'WebAuthenticationConditionalUI'
);

/* Browser identity (see logic.browserIdentity): ParadoX names
   itself as what it is, a Chromium browser — Chrome/<version>
   compatibility token in the UA, "Chromium" + "ParadoX" in the
   Client Hints brands, no "Google Chrome" brand claim, and the
   signals mutually consistent (UA, sec-ch-ua headers in
   configureSession, navigator.userAgentData in preload-view.js).
 *
 * Google sign-in is the exception. The Chrome-shaped identity
   above was still refused on CachyOS ("this browser or app may
   not be secure"), matching 2026 measurements from other
   Electron apps: a Chrome-claiming UA whose other signals say
   Chromium/Electron fails Google's full check, while Electron's
   own plain UA (app name + Chrome + Electron tokens) presented
   only on accounts.google.com / accounts.youtube.com reaches
   the password screen and completes 2FA / OAuth callbacks. So
   while a tab's main frame is on a Google accounts host, that
   tab presents ELECTRON_UA — request header and
   navigator.userAgent — with Client Hints left untouched, and
   switches back on leaving. Switching happens at navigation
   start (will-navigate / did-start-navigation / will-redirect,
   plus before navigation) and is enforced again per request
   in the header interception, so redirect entries (DMM OAuth etc.) are
   covered even before the tab state catches up. */
const ENGINE = ParadoxApi.engineVersions();
const IDENTITY = browserIdentity(
  process.platform,
  ENGINE.chrome,
  ParadoxApi.appVersion()
);
const ELECTRON_UA = electronUserAgent(
  process.platform,
  ENGINE.chrome,
  ENGINE.electron,
  ParadoxApi.appVersion()
);
ParadoxApi.setFallbackUserAgent(IDENTITY.userAgent);

/* tab id -> true while that tab's main frame is on a
   Google accounts host. Read by the per-request header rewrite
   so subresources of a sign-in page keep the same UA as the
   main frame. */
const googleAccountsTabs = new Set();

function noteTabHost(wc, url) {
  if (isGoogleSignInUrl(url)) googleAccountsTabs.add(ParadoxApi.tabId(wc));
  else googleAccountsTabs.delete(ParadoxApi.tabId(wc));
}

function setTabUserAgent(wc, url) {
  noteTabHost(wc, url);
  const ua = userAgentForUrl(url, IDENTITY, ELECTRON_UA);
  if (ParadoxApi.tabUserAgent(wc) !== ua) ParadoxApi.applyTabUserAgent(wc, ua);
}

function acceptLanguages() {
  /* session.setUserAgent's second argument is a plain language
     list; Electron adds the q-values itself. */
  const locale = ParadoxApi.appLocale() || 'en-US';
  return locale.toLowerCase().startsWith('en')
    ? locale + ',en'
    : locale + ',en-US,en';
}

/* Per-session identity: same UA as the fallback, an Accept-Language
   matching the OS locale, and Client Hints headers rewritten to
   carry the ParadoX brand next to Chromium's. Configured once per
   partition; the permission handlers are (re)installed by
   createView as before. */
const configuredPartitions = new Set();
function configureSession(partition, ses) {
  if (configuredPartitions.has(partition)) return;
  configuredPartitions.add(partition);
  ParadoxApi.setSessionUserAgent(ses, IDENTITY.userAgent, acceptLanguages());
  ParadoxApi.interceptRequests(ses, (details, callback) => {
    /* Google accounts identity, enforced per request: a main-
       frame request decides by its own URL (covers the redirect
       that first lands on accounts.google.com, before the tab
       state updates); other requests follow the tab's current
       main frame, so a sign-in page's subresources match it.
       On accounts hosts the UA is the plain Electron one and
       Client Hints are not processed at all. */
    const onAccounts =
      details.resourceType === 'mainFrame'
        ? isGoogleSignInUrl(details.url)
        : googleAccountsTabs.has(details.webContentsId) ||
          isGoogleSignInUrl(details.url);
    const headers = Object.assign({}, details.requestHeaders);
    const uaKey =
      Object.keys(headers).find((k) => k.toLowerCase() === 'user-agent') ||
      'User-Agent';
    headers[uaKey] = onAccounts ? ELECTRON_UA : IDENTITY.userAgent;
    callback({
      requestHeaders: onAccounts
        ? headers
        : applyClientHints(headers, IDENTITY, details.url)
    });
  });
  if (isParadoxPartition(partition)) {
    knownPartitions.add(partition);
    /* Extensions are loaded lazily on first navigation in a
       partition (view-load), not here: seeding the partition
       with the canonical settings must happen before Chromium
       opens the extension's storage, and a partition created
       at startup (e.g. the secret sweep) must not lock in
       empty settings before another mode sets them. */
  }
  /* Downloads work in every mode; the partition tells us which
     mode started one, so secret / temp downloads stay out of the
     persistent history (see the downloads block below). */
  ParadoxApi.onDownload(ses, (item) => {
    handleDownload(partition, item);
  });
}

/* ---------- downloads ----------
   Every download asks where to save (defaulting to the OS
   downloads folder with a name that does not overwrite an
   existing file); cancelling that dialog cancels the download.
   Progress, completion and failure are pushed to the renderer
   (paradox:download) and listed in the … menu's ダウンロード
   dialog, where an active download can be cancelled and a
   finished file opened or shown in its folder.
 *
 * History: normal-mode downloads only, persisted in
 * userData/paradox-downloads.json (newest first, capped).
 * Secret / temp downloads live in memory for this session only
 * and are shown only in their own mode's list — nothing about
 * them is written to disk.
 *
 * PARADOX_DOWNLOAD_DIR, when set, skips the save dialog and
 * saves there directly (headless testing / scripted use). */
const downloads = new Map(); // id -> {entry, item|null}
let downloadHistoryLoaded = false;
const DOWNLOAD_HISTORY_MAX = 200;

function downloadHistoryFile() {
  return path.join(ParadoxApi.appPath('userData'), 'paradox-downloads.json');
}

function loadDownloadHistory() {
  if (downloadHistoryLoaded) return;
  downloadHistoryLoaded = true;
  try {
    const list = JSON.parse(fs.readFileSync(downloadHistoryFile(), 'utf8'));
    if (!Array.isArray(list)) return;
    for (const raw of list.slice(0, DOWNLOAD_HISTORY_MAX)) {
      if (
        !raw ||
        typeof raw.id !== 'string' ||
        typeof raw.filename !== 'string'
      )
        continue;
      const entry = {
        id: raw.id,
        filename: raw.filename,
        path: typeof raw.path === 'string' ? raw.path : '',
        url: typeof raw.url === 'string' ? raw.url : '',
        mode: 'normal',
        state: ['completed', 'cancelled', 'interrupted'].includes(raw.state)
          ? raw.state
          : 'interrupted',
        received: Number(raw.received) || 0,
        total: Number(raw.total) || 0,
        startedAt: Number(raw.startedAt) || 0,
        finishedAt: Number(raw.finishedAt) || 0
      };
      downloads.set(entry.id, { entry, item: null });
    }
  } catch (_e) {
    /* no history yet */
  }
}

function persistDownloadHistory() {
  loadDownloadHistory();
  const list = [...downloads.values()]
    .map((d) => d.entry)
    .filter(
      (e) =>
        e.mode === 'normal' &&
        ['completed', 'cancelled', 'interrupted'].includes(e.state)
    )
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, DOWNLOAD_HISTORY_MAX);
  try {
    fs.mkdirSync(ParadoxApi.appPath('userData'), { recursive: true });
    fs.writeFileSync(
      downloadHistoryFile(),
      JSON.stringify(list, null, 2) + '\n'
    );
  } catch (err) {
    logLine('download history save failed: ' + ((err && err.message) || err));
  }
}

function downloadSnapshot(entry) {
  return Object.assign({}, entry);
}

function emitDownload(entry) {
  send('paradox:download', downloadSnapshot(entry));
}

function uniquePathInDir(dir, filename) {
  let taken = [];
  try {
    taken = fs.readdirSync(dir);
  } catch (_e) {
    /* new dir */
  }
  /* Also avoid names other in-flight downloads are writing to. */
  for (const d of downloads.values()) {
    if (d.entry.path && path.dirname(d.entry.path) === dir) {
      taken.push(path.basename(d.entry.path));
    }
  }
  return path.join(dir, uniqueDownloadFilename(filename, taken));
}

async function handleDownload(partition, item) {
  loadDownloadHistory();
  const mode = downloadModeForPartition(partition);
  const entry = {
    id: crypto.randomUUID(),
    filename: sanitizeDownloadFilename(item.getFilename()),
    path: '',
    url: item.getUrl() || '',
    mode,
    state: 'choosing',
    received: 0,
    total: item.getTotalBytes() || 0,
    startedAt: Date.now(),
    finishedAt: 0
  };
  downloads.set(entry.id, { entry, item });
  emitDownload(entry);
  logLine('download started mode=' + mode + ' file=' + entry.filename);

  let lastEmit = 0;
  item.onUpdated((_e, state) => {
    entry.received = item.getReceivedBytes() || 0;
    entry.total = item.getTotalBytes() || entry.total;
    if (state === 'progressing' && entry.state === 'choosing') {
      entry.state = 'progressing';
    }
    const now = Date.now();
    if (now - lastEmit >= 200) {
      lastEmit = now;
      emitDownload(entry);
    }
  });
  item.onDone((_e, state) => {
    entry.state = state; // completed | cancelled | interrupted
    entry.received = item.getReceivedBytes() || entry.received;
    entry.total = item.getTotalBytes() || entry.total;
    entry.path = item.getSavePath() || entry.path;
    if (entry.path) entry.filename = path.basename(entry.path);
    entry.finishedAt = Date.now();
    const rec = downloads.get(entry.id);
    if (rec) rec.item = null;
    emitDownload(entry);
    if (mode === 'normal') persistDownloadHistory();
    logLine('download ' + state + ' file=' + entry.filename);
  });

  /* Choose the destination before any bytes land. Pausing first
     keeps a fast download from finishing into a default path
     while the dialog is open. */
  try {
    item.pause();
  } catch (_e) {
    /* already flowing */
  }
  let savePath = '';
  const forcedDir = process.env.PARADOX_DOWNLOAD_DIR;
  if (forcedDir) {
    try {
      fs.mkdirSync(forcedDir, { recursive: true });
    } catch (_e) {}
    savePath = uniquePathInDir(forcedDir, entry.filename);
  } else {
    let downloadsDir = '';
    try {
      downloadsDir = ParadoxApi.appPath('downloads');
    } catch (_e) {}
    if (!downloadsDir) downloadsDir = ParadoxApi.appPath('home');
    const defaultPath = uniquePathInDir(downloadsDir, entry.filename);
    try {
      const opts = { defaultPath, buttonLabel: tr('保存') };
      const res =
        win && !ParadoxApi.isWindowDestroyed(win)
          ? await ParadoxApi.showSaveDialog(win, opts)
          : await ParadoxApi.showSaveDialog(null, opts);
      if (!res.canceled && res.filePath) savePath = res.filePath;
    } catch (err) {
      logLine('download save dialog failed: ' + ((err && err.message) || err));
    }
  }
  if (!savePath) {
    /* User cancelled the save dialog (or it failed): cancel the
       download itself rather than dropping the file somewhere
       unasked. The done handler records it as cancelled. */
    try {
      item.cancel();
    } catch (_e) {
      /* already done */
    }
    return;
  }
  /* The dialog may have been confirmed over an existing file
     only if the user explicitly picked that name; a fresh name
     in an existing folder still gets de-duplicated. */
  entry.path = savePath;
  entry.filename = path.basename(savePath);
  entry.state = 'progressing';
  item.setSavePath(savePath);
  emitDownload(entry);
  try {
    item.resume();
  } catch (_e) {
    /* not paused */
  }
}

function downloadListForMode(mode) {
  loadDownloadHistory();
  const want = ['normal', 'secret', 'temp'].includes(mode) ? mode : 'normal';
  return [...downloads.values()]
    .map((d) => d.entry)
    .filter((e) => e.mode === want)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(downloadSnapshot);
}

ParadoxApi.ipcHandle('paradox:downloads-list', (_e, mode) =>
  downloadListForMode(mode)
);
ParadoxApi.ipcHandle('paradox:download-cancel', (_e, id) => {
  const rec = downloads.get(String(id || ''));
  if (!rec || !rec.item) return false;
  try {
    rec.item.cancel();
  } catch (_e) {
    return false;
  }
  return true;
});
ParadoxApi.ipcHandle('paradox:download-open', async (_e, id) => {
  const rec = downloads.get(String(id || ''));
  if (!rec || !rec.entry.path) return false;
  if (!fs.existsSync(rec.entry.path)) return false;
  const err = await ParadoxApi.openPath(rec.entry.path);
  return !err;
});
ParadoxApi.ipcHandle('paradox:download-show', (_e, id) => {
  const rec = downloads.get(String(id || ''));
  if (!rec || !rec.entry.path) return false;
  if (!fs.existsSync(rec.entry.path)) return false;
  ParadoxApi.showItemInFolder(rec.entry.path);
  return true;
});
ParadoxApi.ipcHandle('paradox:download-remove', (_e, id) => {
  const rec = downloads.get(String(id || ''));
  if (!rec || rec.item) return false; // active: cancel first
  downloads.delete(rec.entry.id);
  if (rec.entry.mode === 'normal') persistDownloadHistory();
  return true;
});
ParadoxApi.ipcHandle('paradox:downloads-clear', (_e, mode) => {
  loadDownloadHistory();
  const want = ['normal', 'secret', 'temp'].includes(mode) ? mode : 'normal';
  for (const [id, rec] of [...downloads.entries()]) {
    if (rec.entry.mode === want && !rec.item) downloads.delete(id);
  }
  if (want === 'normal') persistDownloadHistory();
  return downloadListForMode(want);
});

/* ---------- Chrome extensions ----------
   Electron implements only part of the Chrome extensions API and
   cannot install from the Web Store or load .crx directly, so
   extensions the user explicitly picks (folder / zip / crx) are
   copied under userData/extensions/<id>/ (src/extensions.js) and
   loaded from there on every boot.
 *
 * Scope: every mode. Extensions load into normal section
 * partitions (each Cookie sharing group), secret partitions
 * and temp section partitions alike, and stay installed with
 * their settings across all of them: settings live in a
 * canonical store (src/extensions.js) that is seeded into a
 * partition before loading and harvested back when the
 * partition is torn down, so a temp tab expiring or the last
 * secret tab closing wipes site data but never the extension
 * or its settings. Cookie/site-data separation between modes,
 * sections is unchanged. Secret partitions are
 * persistent on disk for this (Electron refuses extension
 * loading in an in-memory session); their site data is wiped
 * on last-secret-tab close and at startup. */
const knownPartitions = new Set(['persist:paradox-normal']);
const extLoadedIn = new Map(); // partition -> Set<extensionId>
/* Electron assigns its own id to an extension without a manifest
   key (derived from its path), which differs from our registry
   id. chrome-extension:// URLs must use Electron's id, so keep
   the mapping per partition. */
const extElectronIds = new Map(); // partition -> Map<ourId, electronId>
const extLoading = new Map(); // partition -> in-flight Promise
const extLoadErrors = new Map(); // extensionId -> last error message

function userDataDir() {
  return ParadoxApi.appPath('userData');
}

function ensureExtensionsLoaded(partition) {
  if (
    !isParadoxPartition(partition) ||
    !String(partition).startsWith('persist:')
  ) {
    return Promise.resolve();
  }
  knownPartitions.add(partition);
  if (extLoading.has(partition)) return extLoading.get(partition);
  const pass = (async () => {
    const ses = ParadoxApi.getSession(partition);
    configureSession(partition, ses);
    if (!extLoadedIn.has(partition)) extLoadedIn.set(partition, new Set());
    const loaded = extLoadedIn.get(partition);
    for (const ext of Ext.listInstalled(userDataDir())) {
      if (!ext.enabled || ext.error || loaded.has(ext.id)) continue;
      /* Seed this partition with the extension's persistent
         settings (or harvest pre-existing ones into the
         canonical store) before Chromium opens them. */
      try {
        Ext.syncExtensionDataOnLoad(
          userDataDir(),
          partition,
          ext.id,
          Ext.electronExtensionId(ext.dir)
        );
      } catch (_e) {
        /* best effort */
      }
      try {
        const loadedExtId = await ParadoxApi.loadExtension(ses, ext.dir);
        loaded.add(ext.id);
        if (!extElectronIds.has(partition)) {
          extElectronIds.set(partition, new Map());
        }
        if (loadedExtId) {
          extElectronIds.get(partition).set(ext.id, loadedExtId);
        }
        extLoadErrors.delete(ext.id);
        logLine('extension loaded id=' + ext.id + ' partition=' + partition);
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        extLoadErrors.set(ext.id, message);
        logLine(
          'extension load failed id=' +
            ext.id +
            ' partition=' +
            partition +
            ' error=' +
            message
        );
      }
    }
  })();
  extLoading.set(partition, pass);
  pass
    .finally(() => {
      if (extLoading.get(partition) === pass) extLoading.delete(partition);
    })
    .catch(() => {});
  return pass;
}

async function ensureExtensionsLoadedEverywhere() {
  await Promise.all(
    [...knownPartitions].map((p) => ensureExtensionsLoaded(p).catch(() => {}))
  );
}

/* Harvest one extension's settings from every known partition
   into the canonical store (last partition harvested wins).
   Called before unloading/teardown so settings survive. */
function harvestExtensionEverywhere(id) {
  const ext = Ext.listInstalled(userDataDir()).find((e) => e.id === id);
  if (!ext) return;
  const electronId = Ext.electronExtensionId(ext.dir);
  for (const partition of knownPartitions) {
    if (!extLoadedIn.has(partition) || !extLoadedIn.get(partition).has(id))
      continue;
    try {
      Ext.harvestExtensionData(userDataDir(), partition, id, electronId);
    } catch (_e) {
      /* best effort */
    }
  }
}

function harvestAllExtensions() {
  for (const ext of Ext.listInstalled(userDataDir())) {
    harvestExtensionEverywhere(ext.id);
  }
}

function unloadExtensionEverywhere(id) {
  harvestExtensionEverywhere(id);
  for (const partition of knownPartitions) {
    const loaded = extLoadedIn.get(partition);
    if (loaded && loaded.has(id)) {
      const electronId = extElectronIds.has(partition)
        ? extElectronIds.get(partition).get(id)
        : null;
      try {
        ParadoxApi.removeExtension(
          ParadoxApi.getSession(partition),
          electronId || id
        );
      } catch (_e) {
        /* not loaded there */
      }
      loaded.delete(id);
      if (extElectronIds.has(partition)) {
        extElectronIds.get(partition).delete(id);
      }
    }
  }
  extLoadErrors.delete(id);
}

function extensionIconDataUrl(dir, iconPath) {
  if (!iconPath) return null;
  try {
    const file = path.join(dir, ...iconPath.split('/'));
    const buf = fs.readFileSync(file);
    if (buf.length && buf.length <= 512 * 1024) {
      return faviconDataUrl(buf, '');
    }
  } catch (_e) {
    /* letter fallback in the renderer */
  }
  return null;
}

/* Metadata for the renderer: never the on-disk dir, plus the icon
   as a small data URL and the last load error, if any. */
function extensionListForRenderer() {
  return Ext.listInstalled(userDataDir()).map((ext) => ({
    id: ext.id,
    name: ext.name,
    version: ext.version,
    description: ext.description,
    manifestVersion: ext.manifestVersion,
    enabled: ext.enabled,
    popup: ext.popup,
    options: ext.options,
    warnings: ext.warnings,
    source: ext.source,
    hubId: ext.hubId || null,
    icon: extensionIconDataUrl(ext.dir, ext.iconPath),
    error: ext.error || extLoadErrors.get(ext.id) || null
  }));
}

/* Staged installs awaiting the confirmation screen, by token.
   The payload sits in a dot staging dir, unregistered and never
   loaded, until the user taps 追加する; キャンセル (or quitting,
   or picking another extension) discards it whole. */
const pendingExtInstalls = new Map(); // token -> prepared

function discardPendingExtInstalls() {
  for (const prepared of pendingExtInstalls.values()) {
    Ext.discardPrepared(prepared);
  }
  pendingExtInstalls.clear();
}

logLine(
  'start version=' +
    ParadoxApi.appVersion() +
    ' platform=' +
    process.platform +
    ' arch=' +
    process.arch +
    ' electron=' +
    ENGINE.electron +
    ' chrome=' +
    ENGINE.chrome +
    ' hardwareAcceleration=' +
    (disableGpu ? 'disabled' : 'enabled') +
    ' argv=' +
    process.argv.slice(1).join(' ')
);

process.on('uncaughtException', (err) => {
  logLine('uncaughtException: ' + ((err && err.stack) || err));
});
process.on('unhandledRejection', (err) => {
  logLine('unhandledRejection: ' + ((err && err.stack) || err));
});
ParadoxApi.onAppEvent('child-process-gone', (_e, details) => {
  logLine(
    'child-process-gone type=' +
      details.type +
      ' reason=' +
      details.reason +
      ' exitCode=' +
      details.exitCode
  );
});

let win = null;
/* Chrome UI (toolbar, home, panels, mini tree, toast) as a
   full-size transparent chrome view inside the one window.
   The renderer keeps the full window as its viewport; stacking
   order decides who receives the mouse (see chromeRaised). */
let chromeView = null;
/* Whether the chrome view currently sits above the page views.
   It is raised only while a popup / mini tree / suggest / find
   bar / toast is open (or home covers the window); otherwise the
   page views sit above it, so page clicks and scrolling reach
   the page directly. One window, no transparent child window:
   window shapes and child-window placement do not work on
   Wayland (the overlay intercepted scrolling, drifted over the
   title bar and vanished on focus changes), and the same
   architecture removes that whole class of bugs on Windows. */
let chromeRaised = true;
let viewOrderDirty = true;
let smokeScrollLock = false;
/* User-customised shortcut bindings (state.shortcuts overrides),
   pushed by the renderer on load and on every change; also read
   from the state file so page-focus shortcuts are right even
   before the renderer finishes loading. While the shortcut
   dialog is capturing a key, dispatch is paused so the pressed
   combo reaches the dialog instead of firing the action. */
let shortcutOverrides = null;
let shortcutCapture = false;
/* Keyboard-opened mini tree (Tab) open state, mirrored from
   the renderer so page-focus keys can be routed to it while it
   is open. tabBypassUntil marks a Tab we replay into a page
   ourselves (see below) so it is not claimed a second time. */
let miniTreeKeyboardOpen = false;
let bookmarkBarOpen = false;
const tabBypassUntil = new Map(); // tab id -> timestamp

/* Is an editable element focused in this page? Checked before
   claiming plain Tab for the mini tree, so Tab keeps
   moving through page forms exactly as before. Walks shadow
   roots and same-origin iframes; a cross-origin iframe counts
   as editable because its inner focus cannot be inspected and
   preserving form Tab there matters more than opening. */
const EDITABLE_FOCUS_SCRIPT = `(function () {
  try {
    if (document.designMode === 'on') return true;
    var a = document.activeElement;
    while (a) {
      var tag = (a.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
      }
      if (a.isContentEditable) return true;
      var role = a.getAttribute && a.getAttribute('role');
      if (['textbox', 'searchbox', 'combobox', 'listbox',
           'spinbutton'].indexOf(role) >= 0) return true;
      if (a.shadowRoot && a.shadowRoot.activeElement) {
        a = a.shadowRoot.activeElement;
        continue;
      }
      if (tag === 'IFRAME') {
        try {
          a = a.contentDocument && a.contentDocument.activeElement;
          if (!a) return true;
          continue;
        } catch (e) {
          return true;
        }
      }
      return false;
    }
    return false;
  } catch (e) {
    return true;
  }
})()`;

function replayTab(wc) {
  if (!wc || ParadoxApi.isTabDestroyed(wc)) return;
  tabBypassUntil.set(ParadoxApi.tabId(wc), Date.now() + 1000);
  ParadoxApi.sendTabInput(wc, { type: 'keyDown', keyCode: 'Tab' });
  ParadoxApi.sendTabInput(wc, { type: 'keyUp', keyCode: 'Tab' });
}

/* Overlay keys (fisheye mini tree / Alt bookmark bar) are routed
   here, in the main process, for EVERY view that can hold
   focus: page views, the Muse side panel, and (mini tree only)
   the chrome view itself. Relying on whichever view happened to
   have DOM focus made the fisheye intermittently deaf: focus in
   the Muse panel had no route at all, and a bookmark bar left
   open underneath swallowed Left/Right/Enter/Esc first. While
   the mini tree is open it wins over the bookmark bar and over
   editable fields; plain Tab is only claimed to OPEN it when no
   editable element is focused. Returns true when consumed. */
const altTapCandidates = new WeakMap();
function handleOverlayInput(wc, event, input, opts) {
  const claimTab = !opts || opts.claimTab !== false;
  /* miniOnly (chrome view): Alt/bookmark/Tab-to-open stay with
     the renderer's DOM handlers there, or both paths would
     toggle the bookmark bar twice and cancel out. */
  const miniOnly = !!(opts && opts.miniOnly);
  if (!miniOnly && input.key === 'Alt' && !input.control && !input.meta) {
    if (input.type === 'keyDown' && !input.isAutoRepeat) {
      altTapCandidates.set(wc, !shortcutCapture);
    } else if (input.type === 'keyUp' && altTapCandidates.get(wc)) {
      altTapCandidates.set(wc, false);
      if (bookmarkBarOpen || miniTreeKeyboardOpen) {
        /* Opening the bar closes the fisheye (renderer side), so
           the two never show at once. */
        send('paradox:shortcut', 'bookmark-bar-toggle');
      } else if (claimTab) {
        ParadoxApi.executeInTab(wc, EDITABLE_FOCUS_SCRIPT, true)
          .then((editable) => {
            if (!editable) send('paradox:shortcut', 'bookmark-bar-toggle');
          })
          .catch(() => {});
      }
    }
    return true;
  }
  if (input.alt && input.type === 'keyDown') altTapCandidates.set(wc, false);
  if (
    !miniOnly &&
    bookmarkBarOpen &&
    !miniTreeKeyboardOpen &&
    input.type === 'keyUp' &&
    input.key === 'Enter'
  ) {
    event.preventDefault();
    send('paradox:shortcut', 'bookmark-enter-up');
    return true;
  }
  if (input.type !== 'keyDown') return false;
  const plain = !input.control && !input.meta && !input.alt;
  if (miniTreeKeyboardOpen && plain && !input.shift) {
    const miniKeys = {
      Tab: 'mini-toggle',
      ArrowLeft: 'mini-left',
      ArrowRight: 'mini-right',
      ArrowUp: 'mini-up',
      ArrowDown: 'mini-down',
      Enter: 'mini-enter',
      Escape: 'mini-escape'
    };
    if (miniKeys[input.key]) {
      event.preventDefault();
      send('paradox:shortcut', miniKeys[input.key]);
      return true;
    }
  }
  if (!miniOnly && bookmarkBarOpen && plain && !input.shift) {
    const barKeys = {
      ArrowLeft: 'bookmark-left',
      ArrowRight: 'bookmark-right',
      Enter: 'bookmark-enter-down',
      Escape: 'bookmark-escape'
    };
    if (barKeys[input.key] && !input.isAutoRepeat) {
      event.preventDefault();
      send('paradox:shortcut', barKeys[input.key]);
      return true;
    }
    if (input.key === 'Enter') {
      event.preventDefault();
      return true;
    }
  }
  if (claimTab && input.key === 'Tab' && plain && !input.shift) {
    if ((tabBypassUntil.get(ParadoxApi.tabId(wc)) || 0) > Date.now()) {
      tabBypassUntil.delete(ParadoxApi.tabId(wc));
      return true; // our own replay: let the page have it
    }
    if (shortcutCapture) return false;
    event.preventDefault();
    /* Claim Tab for the mini tree only when no editable element
       is focused; in a form the key is replayed into the page so
       focus moves as usual. The open flag is set optimistically
       so an arrow key pressed immediately after Tab is routed
       too; if the renderer cannot open it, it resyncs the flag
       to false and asks for the same replay. */
    ParadoxApi.executeInTab(wc, EDITABLE_FOCUS_SCRIPT, true)
      .then((editable) => {
        if (editable) replayTab(wc);
        else {
          miniTreeKeyboardOpen = true;
          send('paradox:shortcut', 'mini-toggle');
        }
      })
      .catch(() => replayTab(wc));
    return true;
  }
  return false;
}
let chromeHeight = 118;
const views = new Map(); // tabId -> page view (ParadoX API handle)
/* tabId -> URL last requested via view-load. Tab views are kept
   alive across tab switches (only visibility changes), so
   re-activating a tab must not loadURL again: form input,
   scroll position and page state survive the round trip. */
const viewRequestedUrl = new Map();
let visibleTabId = null;
/* Muse side panel: a view docked on the right below
   the chrome, showing muse.ai on the normal-mode main session
   (so the Muse login persists like any normal tab's). The
   renderer owns open/closed + width; main only lays the view
   out and shrinks the page view beside it. */
let museView = null;
let musePanel = { open: false, width: 420 };
const MUSE_URL = process.env.PARADOX_MUSE_URL || 'https://muse.ai';
const viewModes = new Map(); // tabId -> mode, for password gating
const viewPartitions = new Map(); // tabId -> partition its view uses
let passwordStore = null;
function passwords() {
  if (!passwordStore) {
    /* On Windows the vault key can also be wrapped with the OS secret store
       (DPAPI, bound to the Windows user account). Unwrapping is
       gated by a Windows Hello consent check (see hello.js and the
       pw-*-hello IPC handlers below); DPAPI alone would let any
       process running as this user decrypt, so the consent check is
       what makes it "Windows PIN / biometric" unlock. */
    const helloOpts =
      process.platform === 'win32'
        ? {
            wrapHelloKey: (vaultKey) => {
              if (!ParadoxApi.encryptionAvailable()) return null;
              return ParadoxApi.encryptString(
                vaultKey.toString('base64')
              ).toString('base64');
            },
            unwrapHelloKey: (wrapped) => {
              if (!ParadoxApi.encryptionAvailable()) return null;
              const plain = ParadoxApi.decryptString(
                Buffer.from(wrapped, 'base64')
              );
              const key = Buffer.from(plain, 'base64');
              return key.length === 32 ? key : null;
            }
          }
        : {};
    passwordStore = new PasswordStore(
      path.join(ParadoxApi.appPath('userData'), 'paradox-passwords.json'),
      Object.assign({}, helloOpts, {
        /* 24h unlock session across restarts: vault key wrapped
           with the same scheme as AI keys / sync secrets. */
        sessionFile: path.join(
          ParadoxApi.appPath('userData'),
          'paradox-passwords.session.json'
        ),
        /* Sync bookkeeping: vault updated-at + deletion
           tombstones (no secrets). */
        metaFile: path.join(
          ParadoxApi.appPath('userData'),
          'paradox-passwords.meta.json'
        ),
        wrapSessionKey: (vaultKey) =>
          encryptApiKey(vaultKey.toString('base64')),
        unwrapSessionKey: (wrapped) => {
          const plain = decryptApiKey(wrapped);
          if (!plain) return null;
          const key = Buffer.from(plain, 'base64');
          return key.length === 32 ? key : null;
        }
      })
    );
  }
  return passwordStore;
}

/* Windows Hello availability, checked once per session via
   PowerShell/WinRT and cached (it only changes when the user sets
   up or removes a Windows PIN). Null = not checked yet / not
   Windows. */
let helloAvailability = null;
async function getHelloAvailability() {
  if (process.platform !== 'win32') return null;
  if (helloAvailability) return helloAvailability;
  const res = await checkHelloAvailability();
  helloAvailability = res.result || 'Error';
  logLine(
    'windows hello availability=' +
      helloAvailability +
      ' exit=' +
      (res.exitCode ?? '?')
  );
  for (const line of res.debug || []) logLine('windows hello ' + line);
  if (res.stderr) logLine('windows hello stderr=' + res.stderr);
  return helloAvailability;
}

function mainWindowHwnd() {
  /* HWND of the main window, so the Windows Hello prompt can be
     parented to ParadoX (RequestVerificationForWindowAsync). */
  if (process.platform !== 'win32' || !win || ParadoxApi.isWindowDestroyed(win))
    return 0;
  return ParadoxApi.nativeWindowHandle(win);
}

async function helloConsent() {
  if (win && !ParadoxApi.isWindowDestroyed(win)) {
    if (ParadoxApi.isWindowMinimized(win)) ParadoxApi.restoreWindow(win);
    ParadoxApi.showWindow(win);
    ParadoxApi.focusWindow(win);
  }
  const res = await verifyHello({ hwnd: mainWindowHwnd() });
  logLine(
    'windows hello verify result=' +
      (res.result || res.error || 'unknown') +
      ' exit=' +
      (res.exitCode ?? '?')
  );
  for (const line of res.debug || []) logLine('windows hello ' + line);
  if (res.stderr) logLine('windows hello stderr=' + res.stderr);
  if (res.result && res.result !== 'Verified') {
    /* Availability may have changed (PIN removed etc.); re-check
       next time instead of trusting the cache. */
    helloAvailability = null;
  }
  return res;
}

function stateFile() {
  return path.join(ParadoxApi.appPath('userData'), 'paradox-state.json');
}

/* One-time cleanup for the Google sign-in identity change: a
   refusal from Google can leave cookies on accounts.google.com
   that send the next attempt straight back to the rejection
   page ("poison cookies"). On the first launch of this build,
   drop those cookies once — normal partition only; secret and
   temp partitions are untouched. No working Google session can
   exist in the normal partition yet (sign-in was refused), so
   nothing usable is lost. The marker file makes it once-only;
   it is written even if clearing fails, so a broken cookie
   store cannot turn this into an every-launch wipe. */
async function clearGoogleAccountsCookiesOnce() {
  const marker = path.join(
    ParadoxApi.appPath('userData'),
    'paradox-google-accounts-cookies-cleared'
  );
  try {
    if (fs.existsSync(marker)) return;
  } catch (_e) {
    /* fall through and try */
  }
  try {
    const ses = ParadoxApi.getSession('persist:paradox-normal');
    configureSession('persist:paradox-normal', ses);
    const cookies = await ParadoxApi.listCookies(ses, {});
    let removed = 0;
    for (const cookie of cookies) {
      const domain = String(cookie.domain || '').replace(/^\./, '');
      if (
        domain !== 'accounts.google.com' &&
        !domain.endsWith('.accounts.google.com')
      )
        continue;
      const url = 'https://' + domain + (cookie.path || '/');
      try {
        await ParadoxApi.removeCookie(ses, url, cookie.name);
        removed++;
      } catch (_e) {
        /* best effort per cookie */
      }
    }
    logLine('google accounts cookies cleared once: ' + removed);
  } catch (err) {
    logLine(
      'google accounts cookie clear failed: ' + ((err && err.message) || err)
    );
  }
  try {
    fs.mkdirSync(ParadoxApi.appPath('userData'), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString() + '\n');
  } catch (_e) {
    /* best effort */
  }
}

/* Cookies / login state are separated per section within a
   mode (see logic.partitionForTab): the main section keeps the
   legacy partition so existing logins survive, other sections
   get their own, secret sections are per section (site data
   wiped when the last secret tab closes),
   and temp sections persist (only temp tabs expire; the
   section/group site data is wiped with its last tab). */
function partitionFor(tab) {
  return partitionForTab(tab);
}

function applyViewOrder() {
  if (!win || ParadoxApi.isWindowDestroyed(win) || !chromeView) return;
  const pageViews = [...views.values()];
  /* The translated-PDF viewer sits above the page it covers and
     below the chrome popups. */
  const pdfViews =
    typeof pdfOverlayView !== 'undefined' && pdfOverlayView
      ? [pdfOverlayView]
      : [];
  const order = chromeRaised
    ? [...pageViews, ...pdfViews, ...(museView ? [museView] : []), chromeView]
    : [chromeView, ...pageViews, ...pdfViews, ...(museView ? [museView] : [])];
  for (const view of order) {
    /* Re-adding an existing child reorders it to the top. */
    ParadoxApi.addViewToWindow(win, view);
  }
  viewOrderDirty = false;
}

function layoutViews() {
  if (!win || ParadoxApi.isWindowDestroyed(win)) return;
  const [w, h] = ParadoxApi.windowContentSize(win);
  if (chromeView) {
    ParadoxApi.setViewBounds(chromeView, { x: 0, y: 0, width: w, height: h });
  }
  /* Muse side panel reserves the right strip; the page works in
     the remaining width. Popups no longer shrink or move the
     page: the chrome view is raised above it while open. */
  const museW = musePanel.open
    ? Math.max(280, Math.min(musePanel.width, Math.max(280, w - 360)))
    : 0;
  if (museView) {
    ParadoxApi.setViewVisible(museView, musePanel.open);
    if (musePanel.open) {
      ParadoxApi.setViewBounds(museView, {
        x: w - museW,
        y: chromeHeight + 44,
        width: museW,
        height: Math.max(0, h - chromeHeight - 44)
      });
    }
  }
  for (const [tabId, view] of views) {
    const visible = tabId === visibleTabId;
    ParadoxApi.setViewVisible(view, visible);
    if (visible) {
      ParadoxApi.setViewBounds(view, {
        x: 0,
        y: chromeHeight,
        width: Math.max(0, w - museW),
        height: Math.max(0, h - chromeHeight)
      });
    }
  }
  if (typeof pdfOverlayView !== 'undefined' && pdfOverlayView) {
    const show = pdfOverlayVisible();
    ParadoxApi.setViewVisible(pdfOverlayView, show);
    if (show) {
      ParadoxApi.setViewBounds(pdfOverlayView, {
        x: 0,
        y: chromeHeight,
        width: Math.max(0, w - museW),
        height: Math.max(0, h - chromeHeight)
      });
    }
  }
  if (viewOrderDirty) applyViewOrder();
}

function send(channel, payload) {
  const target =
    chromeView && !ParadoxApi.isTabDestroyed(chromeView)
      ? chromeView
      : win && !ParadoxApi.isWindowDestroyed(win)
        ? win
        : null;
  if (target && !ParadoxApi.isTabDestroyed(target)) {
    ParadoxApi.sendToTab(target, channel, payload);
  }
}

/* ---------- right-click context menu ----------
   Native menu for web pages (and the Muse panel): link and
   image actions when the click lands on one, edit actions in
   editable fields, copy for a selection, plus reload and
   copy-page-address otherwise. Roles act on the focused
   page, so cut/copy/paste/select-all work in page
   forms. ParadoX's own inputs ask for the same edit menu over
   IPC (paradox:ui-context-menu); the renderer's own
   right-click menus (tabs, tiles, widgets) are DOM panels and
   never reach this code. */
function editMenuItems(flags) {
  const f = flags || {};
  return [
    { label: tr('切り取り'), role: 'cut', enabled: !!f.canCut },
    { label: tr('コピー'), role: 'copy', enabled: !!f.canCopy },
    { label: tr('貼り付け'), role: 'paste', enabled: !!f.canPaste },
    { type: 'separator' },
    { label: tr('すべて選択'), role: 'selectAll', enabled: !!f.canSelectAll }
  ];
}
function attachContextMenu(wc, tabId) {
  ParadoxApi.onTabEvent(wc, 'context-menu', (_event, params) => {
    const items = [];
    if (params.linkURL) {
      items.push(
        {
          label: tr('リンクを新しいタブで開く'),
          click: () => {
            if (/^https?:\/\//i.test(params.linkURL)) {
              send('paradox:open-tab', {
                fromTabId: tabId,
                url: params.linkURL
              });
            } else {
              ParadoxApi.openExternal(params.linkURL).catch(() => {});
            }
          }
        },
        {
          label: tr('リンクのアドレスをコピー'),
          click: () => ParadoxApi.clipboardWriteText(params.linkURL)
        }
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      if (items.length) items.push({ type: 'separator' });
      items.push(
        {
          label: tr('画像をコピー'),
          click: () => ParadoxApi.copyTabImageAt(wc, params.x, params.y)
        },
        {
          label: tr('画像を保存'),
          click: () => ParadoxApi.downloadTabUrl(wc, params.srcURL)
        },
        {
          label: tr('画像のアドレスをコピー'),
          click: () => ParadoxApi.clipboardWriteText(params.srcURL)
        }
      );
    }
    if (items.length) items.push({ type: 'separator' });
    if (params.isEditable) {
      items.push(...editMenuItems(params.editFlags));
    } else if (params.selectionText) {
      items.push(
        { label: tr('コピー'), role: 'copy' },
        { label: tr('すべて選択'), role: 'selectAll' }
      );
    }
    if (!params.isEditable) {
      if (items.length && items[items.length - 1].type !== 'separator') {
        items.push({ type: 'separator' });
      }
      items.push(
        { label: tr('再読み込み'), click: () => ParadoxApi.reloadTab(wc) },
        {
          label: tr('ページのアドレスをコピー'),
          click: () =>
            ParadoxApi.clipboardWriteText(
              params.pageURL || ParadoxApi.tabUrl(wc)
            )
        }
      );
    }
    if (SMOKE || process.env.PARADOX_DEBUG_CONTEXT_MENU === '1') {
      console.log(
        'PARADOX_CONTEXT_MENU ' + items.map((i) => i.label || '-').join('|')
      );
    }
    ParadoxApi.popupMenu(items, { window: win });
  });
}
ParadoxApi.ipcHandle('paradox:ui-context-menu', (_e, req) => {
  const r = req || {};
  const editable = r.editable === true;
  const hasSelection = r.hasSelection === true;
  const items = editMenuItems({
    canCut: editable && hasSelection,
    canCopy: hasSelection,
    canPaste: editable && ParadoxApi.clipboardReadText().length > 0,
    canSelectAll: true
  });
  if (SMOKE || process.env.PARADOX_DEBUG_CONTEXT_MENU === '1') {
    console.log(
      'PARADOX_UI_CONTEXT_MENU ' +
        items
          .map((i) => (i.label || '-') + (i.enabled === false ? '(off)' : ''))
          .join('|')
    );
  }
  ParadoxApi.popupMenu(items, {
    window: win,
    x: Math.round(Number(r.x) || 0),
    y: Math.round(Number(r.y) || 0)
  });
  return true;
});

function createView(tab) {
  const partition = partitionFor(tab);
  if (views.has(tab.id)) {
    /* The tab moved to another section/mode: its view still sits
       on the old section's storage. Recreate it on the new
       partition so cookies/login state are the destination
       section's, never carried over. */
    if (viewPartitions.get(tab.id) === partition) {
      return views.get(tab.id);
    }
    destroyView(tab.id);
  }
  const ses = ParadoxApi.getSession(partition);
  configureSession(partition, ses);
  /* Deny page permissions by default, but never block WebAuthn:
     passkey prompts are the OS dialog itself, and if Chromium
     routes a publickey-credentials permission here it must pass. */
  const allowWebAuthn = (permission) =>
    /webauthn|publickey/i.test(String(permission || ''));
  ParadoxApi.setPermissionPolicy(ses, allowWebAuthn);
  const view = ParadoxApi.createTabView({
    session: ses,
    preload: path.join(__dirname, 'preload-view.js'),
    additionalArguments: [
      '--paradox-mode=' + tab.mode,
      '--paradox-version=' + ParadoxApi.appVersion(),
      '--paradox-identity-ua=' + IDENTITY.userAgent,
      '--paradox-electron-ua=' + ELECTRON_UA
    ]
  });
  viewModes.set(tab.id, tab.mode);
  viewPartitions.set(tab.id, partition);
  const wc = view;
  attachContextMenu(wc, tab.id);
  /* Browser shortcuts while a page has focus: intercept in the main
     process (before-input-event) and route to the renderer, which
     owns tab state. Alt+Left/Right in particular must not drive
     Chromium's own history, whose navigation events would look like
     fresh navigations and multiply worldline nodes. */
  ParadoxApi.onTabEvent(wc, 'before-input-event', (event, input) => {
    if (handleOverlayInput(wc, event, input)) return;
    if (input.type !== 'keyDown') return;
    const action = shortcutCapture
      ? null
      : shortcutAction(input, shortcutOverrides);
    if (action) {
      event.preventDefault();
      send('paradox:shortcut', action);
    }
  });
  ParadoxApi.onTabEvent(wc, 'found-in-page', (_e, result) => {
    send('paradox:find-result', {
      tabId: tab.id,
      active: result.activeMatchOrdinal || 0,
      total: result.matches || 0,
      final: !!result.finalUpdate
    });
  });
  ParadoxApi.setTabWindowOpenHandler(wc, ({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      send('paradox:open-tab', { fromTabId: tab.id, url });
    } else {
      ParadoxApi.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  ParadoxApi.onTabEvent(wc, 'will-navigate', (event, url) => {
    if (!/^(https?|about|data):/i.test(url)) {
      event.preventDefault();
      ParadoxApi.openExternal(url).catch(() => {});
      return;
    }
    /* Switch identity at navigation start, before the new
       document commits, so navigator.userAgent matches the
       request header (Google accounts hosts get the plain
       Electron UA; see IDENTITY comment). */
    setTabUserAgent(wc, url);
  });
  ParadoxApi.onTabEvent(
    wc,
    'did-start-navigation',
    (_event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame) setTabUserAgent(wc, url);
    }
  );
  let redirecting = false;
  /* Redirect entries into (or out of) Google sign-in, e.g. DMM
     OAuth: only record the host here. Calling setUserAgent
     during a redirect breaks the navigation itself (measured
     locally: will-redirect / did-redirect-navigation loop or
     stall, and switching on commit reloads the landing page —
     dangerous on an OAuth callback URL with a one-time code).
     The request header is already correct via
     onBeforeSendHeaders, and the preload pins
     navigator.userAgent for the landing document when it would
     otherwise disagree. The tab UA itself catches up
     at the next navigation start. */
  ParadoxApi.onTabEvent(
    wc,
    'will-redirect',
    (_event, url, _isInPlace, isMainFrame) => {
      redirecting = true;
      if (isMainFrame) noteTabHost(wc, url);
    }
  );
  ParadoxApi.onTabEvent(wc, 'did-navigate', (_event, url) => {
    noteTabHost(wc, url);
  });
  const onNav = (inPage) => (_event, url, isMainFrame) => {
    if (inPage && isMainFrame === false) return;
    /* The view now shows this URL (link click, redirect, SPA):
       a later tab re-activation asking for it is a no-op. */
    viewRequestedUrl.set(tab.id, url);
    send('paradox:nav', {
      tabId: tab.id,
      url,
      title: ParadoxApi.tabTitle(wc),
      redirect: redirecting,
      inPage: !!inPage
    });
    redirecting = false;
  };
  ParadoxApi.onTabEvent(wc, 'did-navigate', onNav(false));
  ParadoxApi.onTabEvent(wc, 'did-navigate-in-page', onNav(true));
  if (tab.mode === 'normal') {
    const watch = () => {
      watchLoginForm(tab.id, wc);
    };
    ParadoxApi.onTabEvent(wc, 'dom-ready', watch);
    ParadoxApi.onTabEvent(wc, 'did-navigate-in-page', watch);
  }
  ParadoxApi.onTabEvent(wc, 'page-title-updated', (_e, title) => {
    send('paradox:title', { tabId: tab.id, title, url: ParadoxApi.tabUrl(wc) });
  });
  /* The icon(s) the page itself declares. The renderer decides
     whether the origin still needs one (cache hit / session-only
     for secret and temp) and asks paradox:favicon-fetch to get it. */
  ParadoxApi.onTabEvent(wc, 'page-favicon-updated', (_e, favicons) => {
    send('paradox:favicon', {
      tabId: tab.id,
      url: ParadoxApi.tabUrl(wc),
      favicons: Array.isArray(favicons) ? favicons.slice(0, 8) : []
    });
  });
  ParadoxApi.onTabEvent(wc, 'did-start-loading', () =>
    send('paradox:loading', { tabId: tab.id, loading: true })
  );
  ParadoxApi.onTabEvent(wc, 'did-stop-loading', () =>
    send('paradox:loading', { tabId: tab.id, loading: false })
  );
  ParadoxApi.addViewToWindow(win, view);
  viewOrderDirty = true;
  views.set(tab.id, view);
  layoutViews();
  return view;
}

function destroyView(tabId) {
  const view = views.get(tabId);
  if (!view) return;
  if (typeof pdfJob !== 'undefined' && pdfJob && pdfJob.tabId === tabId) {
    closePdfJob();
  }
  if (typeof pageTranslateJobs !== 'undefined') {
    const job = pageTranslateJobs.get(tabId);
    if (job) job.cancelled = true;
    pageTranslateJobs.delete(tabId);
  }
  googleAccountsTabs.delete(ParadoxApi.tabId(view));
  views.delete(tabId);
  viewRequestedUrl.delete(tabId);
  viewModes.delete(tabId);
  viewPartitions.delete(tabId);
  if (visibleTabId === tabId) visibleTabId = null;
  try {
    ParadoxApi.removeViewFromWindow(win, view);
  } catch (_e) {
    /* already gone */
  }
  ParadoxApi.destroyTabView(view);
  layoutViews();
}

/* Wipe a partition's site data. Extension settings are first
   harvested into the canonical store, so they survive in every
   mode. With preserveExtensionData (secret wipe) the extension
   settings directories also stay in place and the extension
   stays loaded, ready for the next secret tab; everything else
   in the partition directory is deleted. Without it (temp
   expiry, section deletion) the whole directory goes and the
   partition is forgotten, so a later partition of the same
   name is re-seeded from the canonical store. */
async function clearPartition(partition, opts) {
  const preserve = !!(opts && opts.preserveExtensionData);
  for (const ext of Ext.listInstalled(userDataDir())) {
    if (!extLoadedIn.has(partition) || !extLoadedIn.get(partition).has(ext.id))
      continue;
    try {
      Ext.harvestExtensionData(
        userDataDir(),
        partition,
        ext.id,
        Ext.electronExtensionId(ext.dir)
      );
    } catch (_e) {
      /* best effort */
    }
  }
  try {
    const ses = ParadoxApi.getSession(partition);
    await ParadoxApi.clearSessionData(ses, { cache: true });
  } catch (_e) {
    /* best effort */
  }
  if (partition.startsWith('persist:')) {
    const dir = path.join(
      ParadoxApi.appPath('userData'),
      'Partitions',
      partition.slice('persist:'.length)
    );
    if (!preserve) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_e) {
        /* in use */
      }
      knownPartitions.delete(partition);
      extLoadedIn.delete(partition);
      extElectronIds.delete(partition);
    } else {
      const keep = new Set([
        'Local Extension Settings',
        'Sync Extension Settings',
        'Extension State'
      ]);
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_e) {
        /* no directory yet */
      }
      for (const entry of entries) {
        if (keep.has(entry.name)) continue;
        const target = path.join(dir, entry.name);
        if (entry.name === 'IndexedDB' && entry.isDirectory()) {
          /* Keep only the extensions' own IndexedDB. */
          let subs = [];
          try {
            subs = fs.readdirSync(target);
          } catch (_e) {
            /* gone */
          }
          for (const sub of subs) {
            if (!sub.startsWith('chrome-extension_')) {
              try {
                fs.rmSync(path.join(target, sub), {
                  recursive: true,
                  force: true
                });
              } catch (_e) {
                /* in use */
              }
            }
          }
          continue;
        }
        try {
          fs.rmSync(target, { recursive: true, force: true });
        } catch (_e) {
          /* in use */
        }
      }
    }
  }
}

/* Inject a login-form watcher into a normal-mode page. On submit (or a
   click on a submit-like button with a filled password field) the
   credential is handed to the main process via the preload bridge,
   which asks the user whether to save it. The watcher only reads the
   form at submit time; it never fills anything by itself. */
const LOGIN_WATCHER = `(function () {
  if (window.__paradoxWatching) return;
  window.__paradoxWatching = true;
  function fields() {
    var pw = document.querySelector('input[type="password"]');
    if (!pw || !pw.value) return null;
    var user = document.querySelector(
      'input[autocomplete="username"], input[autocomplete="email"],' +
      'input[type="email"], input[type="tel"]');
    if (!user) {
      var inputs = Array.prototype.slice.call(
        document.querySelectorAll('input'));
      var before = inputs.slice(0, inputs.indexOf(pw)).filter(function (i) {
        return ['text', 'email', 'tel', ''].indexOf(i.type) >= 0 && i.value;
      });
      user = before[before.length - 1] || null;
    }
    return { username: user ? user.value : '', password: pw.value };
  }
  function report() {
    var f = fields();
    if (f && window.__paradoxCred) {
      window.__paradoxCred.submit(f.username, f.password);
    }
  }
  document.addEventListener('submit', report, true);
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest
      ? e.target.closest('button, input[type="submit"]') : null;
    if (t) setTimeout(report, 0);
  }, true);
})();`;

function watchLoginForm(tabId, wc) {
  if (viewModes.get(tabId) !== 'normal') return;
  const url = ParadoxApi.tabUrl(wc);
  if (!/^https?:/i.test(url)) return;
  ParadoxApi.executeInTab(wc, LOGIN_WATCHER, true).catch(() => {});
  /* Tell the renderer a login form is present, so it can offer
     autofill. Only the origin is sent, no page content. */
  ParadoxApi.executeInTab(
    wc,
    `!!document.querySelector('input[type="password"]')`,
    true
  )
    .then((has) => {
      if (has) send('paradox:login-form', { tabId, origin: originOf(url) });
    })
    .catch(() => {});
}

/* Fill the login form in a tab with a stored credential. The entry
   must belong to the page's current origin (checked in the store),
   and only normal-mode tabs may be filled. */
async function fillCredential(tabId, entryId) {
  const view = views.get(tabId);
  if (!view || viewModes.get(tabId) !== 'normal') {
    return { ok: false, error: 'mode' };
  }
  const wc = view;
  const origin = originOf(ParadoxApi.tabUrl(wc));
  if (!origin) return { ok: false, error: 'origin' };
  const store = passwords();
  if (!store.unlocked()) return { ok: false, error: 'locked' };
  const cred = store.credential(entryId, origin);
  if (!cred) return { ok: false, error: 'no-entry' };
  const script = `(function (username, password) {
    function setValue(input, value) {
      if (!input) return false;
      var proto = Object.getPrototypeOf(input);
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(input, value);
      else input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    var pw = document.querySelector('input[type="password"]');
    if (!pw) return false;
    var user = document.querySelector(
      'input[autocomplete="username"], input[autocomplete="email"],' +
      'input[type="email"], input[type="tel"]');
    if (!user) {
      var inputs = Array.prototype.slice.call(
        document.querySelectorAll('input'));
      var before = inputs.slice(0, inputs.indexOf(pw)).filter(function (i) {
        return ['text', 'email', 'tel', ''].indexOf(i.type) >= 0;
      });
      user = before[before.length - 1] || null;
    }
    if (username) setValue(user, username);
    setValue(pw, password);
    pw.focus();
    return true;
  })(${JSON.stringify(cred.username)}, ${JSON.stringify(cred.password)})`;
  try {
    const filled = await ParadoxApi.executeInTab(wc, script, true);
    return filled ? { ok: true } : { ok: false, error: 'no-form' };
  } catch (_e) {
    return { ok: false, error: 'fill-failed' };
  }
}

function createWindow() {
  logLine('createWindow');
  /* One native-frame window. The chrome UI is a full-size
     transparent chrome view inside it; page views stack
     above it normally (page input/scrolling untouched, toolbar
     visible because pages start below the chrome), and the
     chrome view is raised above the pages only while a popup
     is open. No transparent child window, no setShape: those
     do not work on Wayland and caused the tab bar to vanish /
     overlap the title bar / block scrolling on CachyOS, and
     the same risk existed on Windows. */
  win = ParadoxApi.createWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    title: 'ParadoX',
    backgroundColor: '#140a44',
    show: false
  });
  ParadoxApi.hideMenuBar(win);
  ParadoxApi.loadWindowUrl(win, 'about:blank').catch(() => {});
  chromeView = ParadoxApi.createChromeView({
    preload: path.join(__dirname, 'preload.js'),
    additionalArguments: NO_USER_CSS ? ['--paradox-no-user-css'] : [],
    backgroundColor: '#00000000'
  });
  ParadoxApi.addViewToWindow(win, chromeView);
  viewOrderDirty = true;
  const syncChromeBounds = () => {
    if (!win || ParadoxApi.isWindowDestroyed(win)) return;
    layoutViews();
  };
  const onShortcutInput = (event, input) => {
    /* While the fisheye is open it owns Tab/arrows/Enter/Esc even
       if DOM focus sits in the address bar or another chrome
       input; intercepting here (before the DOM sees the key)
       keeps exactly one handling path. Tab-to-open stays with
       the renderer's DOM handler so editable fields keep Tab. */
    if (
      chromeView &&
      handleOverlayInput(chromeView, event, input, {
        claimTab: false,
        miniOnly: true
      })
    ) {
      return;
    }
    if (input.type !== 'keyDown') return;
    const action = shortcutCapture
      ? null
      : shortcutAction(input, shortcutOverrides);
    if (action) {
      event.preventDefault();
      send('paradox:shortcut', action);
    }
  };
  ParadoxApi.onTabEvent(win, 'before-input-event', onShortcutInput);
  ParadoxApi.onTabEvent(chromeView, 'before-input-event', onShortcutInput);
  ParadoxApi.onWindowEvent(win, 'app-command', (event, command) => {
    if (command === 'browser-backward') {
      event.preventDefault();
      send('paradox:shortcut', 'back');
    } else if (command === 'browser-forward') {
      event.preventDefault();
      send('paradox:shortcut', 'forward');
    }
  });
  let shown = false;
  const showWin = (why) => {
    if (shown || !win || ParadoxApi.isWindowDestroyed(win)) return;
    shown = true;
    logLine('window shown (' + why + ')');
    syncChromeBounds();
    /* Open maximised, as asked; un-maximising afterwards is the
       user's own window-manager action. */
    ParadoxApi.maximizeWindow(win);
    ParadoxApi.showWindow(win);
    if (chromeView && !ParadoxApi.isTabDestroyed(chromeView)) {
      ParadoxApi.focusTab(chromeView);
    }
  };
  ParadoxApi.onceWindowEvent(win, 'ready-to-show', () =>
    showWin('ready-to-show')
  );
  /* If ready-to-show never fires (renderer/GPU trouble), still show the
     window so the user sees something instead of a silent hang. */
  setTimeout(() => showWin('fallback timeout'), 4000);
  ParadoxApi.onTabEvent(chromeView, 'did-finish-load', () => {
    miniTreeKeyboardOpen = false;
    bookmarkBarOpen = false;
    logLine('renderer did-finish-load');
    noteHealthyStart();
  });
  ParadoxApi.onTabEvent(chromeView, 'did-fail-load', (_e, code, desc) =>
    logLine('renderer did-fail-load code=' + code + ' ' + desc)
  );
  ParadoxApi.onTabEvent(chromeView, 'unresponsive', () =>
    logLine('renderer unresponsive')
  );
  ParadoxApi.onTabEvent(chromeView, 'responsive', () =>
    logLine('renderer responsive again')
  );
  ParadoxApi.onTabEvent(chromeView, 'render-process-gone', (_e, details) =>
    logLine(
      'render-process-gone reason=' +
        details.reason +
        ' exitCode=' +
        details.exitCode
    )
  );
  const shotState = process.argv.find((a) =>
    a.startsWith('--screenshot-state=')
  );
  ParadoxApi.loadTabFile(
    chromeView,
    path.join(__dirname, 'renderer', 'index.html'),
    shotState
      ? {
          search: 'screenshot=' + shotState.slice('--screenshot-state='.length)
        }
      : {}
  );
  for (const ev of [
    'resize',
    'maximize',
    'unmaximize',
    'restore',
    'enter-full-screen',
    'leave-full-screen'
  ]) {
    ParadoxApi.onWindowEvent(win, ev, syncChromeBounds);
  }
  ParadoxApi.onWindowEvent(win, 'closed', () => {
    win = null;
    chromeView = null;
    logLine('window closed');
  });

  if (SMOKE) {
    ParadoxApi.onceTabEvent(chromeView, 'did-finish-load', async () => {
      try {
        const view = createView({ id: 'smoke', mode: 'normal' });
        await ParadoxApi.navigate(
          view,
          'data:text/html,<title>smoke</title>' +
            '<div style="height:4000px">ok</div>'
        );
        console.log('PARADOX_SMOKE_OK title=' + ParadoxApi.tabTitle(view));
        if (process.env.PARADOX_SMOKE_TRANSLATE === '1') {
          /* Page-translation collect/apply/restore against a
             local fixture (no model, no network): collect blocks,
             write fake results back, restore the original. */
          await ParadoxApi.navigate(
            view,
            'data:text/html;charset=utf-8,<title>t</title>' +
              '<p>Hello <a href="https://example.com/">link text</a> ' +
              'world, this is a test paragraph.</p>' +
              '<p>Second paragraph with <code>code()</code> inside.</p>'
          );
          const collected = await ParadoxApi.executeInTab(
            view,
            PAGE_COLLECT_SCRIPT,
            true
          );
          const payload = collected.blocks.map((b, i) => ({
            index: i,
            results: b.slots.map((s) =>
              s.kind === 'protected' ? null : '訳文' + i
            )
          }));
          await ParadoxApi.executeInTab(view, PAGE_APPLY_SCRIPT(payload), true);
          const applied = await ParadoxApi.executeInTab(
            view,
            'document.body.innerText',
            true
          );
          await ParadoxApi.executeInTab(view, PAGE_RESTORE_SCRIPT, true);
          const restored = await ParadoxApi.executeInTab(
            view,
            'document.body.innerText',
            true
          );
          console.log(
            'PARADOX_SMOKE_TRANSLATE blocks=' +
              collected.blocks.length +
              ' applied=' +
              JSON.stringify(applied) +
              ' restored=' +
              JSON.stringify(restored)
          );
          /* PDF overlay: open the fixture PDF bytes in the viewer
             (rendering only; translation needs a model download). */
          const fixture = process.env.PARADOX_SMOKE_PDF;
          if (fixture) {
            const bytes = fs.readFileSync(fixture);
            visibleTabId = 'smoke';
            pdfJob = {
              id: ++pdfJobSeq,
              tabId: 'smoke',
              url: 'file://' + fixture,
              cancelled: false,
              bytes,
              fileName: 'fixture.pdf',
              currentPage: 1,
              zoom: 100,
              totalPages: 0,
              translated: false
            };
            await ensurePdfOverlayView();
            layoutViews();
            sendPdfOverlay({
              type: 'open',
              jobId: pdfJob.id,
              bytes: new Uint8Array(bytes),
              fileName: 'fixture.pdf',
              labels: pdfLabels(),
              translated: false
            });
            await new Promise((r) => setTimeout(r, 3000));
            const overlayText = await ParadoxApi.executeInTab(
              pdfOverlayView,
              'document.body.innerText.slice(0,200)',
              true
            ).catch((e) => 'ERR ' + e.message);
            console.log(
              'PARADOX_SMOKE_PDF_OVERLAY ' + JSON.stringify(overlayText)
            );
            closePdfJob();
          }
        }
        if (process.env.PARADOX_SMOKE_SCROLL === '1') {
          /* Page-open stacking: page view above the chrome view,
             wheel input at the window centre must scroll the
             page, and the tab bar must be laid out at the top
             of the chrome view (below the native title bar,
             which is outside the content area). */
          visibleTabId = 'smoke';
          smokeScrollLock = true;
          chromeRaised = false;
          viewOrderDirty = true;
          layoutViews();
          await new Promise((r) => setTimeout(r, 400));
          const before = await ParadoxApi.executeInTab(
            view,
            'window.scrollY',
            true
          );
          const [cw, ch] = ParadoxApi.windowContentSize(win);
          await ParadoxApi.dispatchTabMouseWheel(
            win,
            Math.round(cw / 2),
            Math.round(ch / 2),
            600
          );
          await new Promise((r) => setTimeout(r, 600));
          const after = await ParadoxApi.executeInTab(
            view,
            'window.scrollY',
            true
          );
          const chromeRect = await ParadoxApi.executeInTab(
            chromeView,
            'JSON.stringify(document.getElementById("chrome")' +
              '.getBoundingClientRect())',
            true
          );
          console.log(
            'PARADOX_SMOKE_SCROLL before=' +
              before +
              ' after=' +
              after +
              ' pageBounds=' +
              JSON.stringify(ParadoxApi.viewBounds(view)) +
              ' chromeBounds=' +
              JSON.stringify(ParadoxApi.viewBounds(chromeView)) +
              ' chromeRect=' +
              chromeRect +
              ' order=' +
              ParadoxApi.windowChildViews(win)
                .map((c) =>
                  c === chromeView ? 'chrome' : c === view ? 'page' : 'other'
                )
                .join(',')
          );
        }
      } catch (err) {
        console.log('PARADOX_SMOKE_FAIL ' + (err && err.message));
      }
      /* Local panel check: with PARADOX_MUSE_URL pointed at a
         local page and --screenshot-state=muse, report what the
         docked panel view actually loaded and where it sits. */
      for (
        let i = 0;
        i < 20 &&
        process.argv.some((a) => a === '--screenshot-state=muse') &&
        !museView;
        i++
      ) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (museView && !ParadoxApi.isTabDestroyed(museView)) {
        await new Promise((r) => setTimeout(r, 1200));
        try {
          const text = await ParadoxApi.executeInTab(
            museView,
            'document.body ? document.body.innerText.slice(0, 200) : ""',
            true
          );
          console.log(
            'PARADOX_MUSE_PANEL url=' +
              ParadoxApi.tabUrl(museView) +
              ' bounds=' +
              JSON.stringify(ParadoxApi.viewBounds(museView)) +
              ' text=' +
              JSON.stringify(String(text || ''))
          );
        } catch (err) {
          console.log('PARADOX_MUSE_PANEL_FAIL ' + (err && err.message));
        }
      }
      const shotArg = process.argv.find((a) => a.startsWith('--screenshot='));
      if (shotArg) {
        const delayArg = process.argv.find((a) =>
          a.startsWith('--screenshot-delay=')
        );
        const delay = delayArg
          ? Math.max(0, Number(delayArg.split('=')[1]) || 0)
          : 900;
        await new Promise((r) => setTimeout(r, delay));
        try {
          /* Composite what the user sees: the page view (and the
             Muse panel) underneath, the transparent chrome
             view on top. Capturing the chrome alone would
             hide whether popups really paint over the page. */
          const chromeImg = await ParadoxApi.captureTab(chromeView);
          const { width: cw, height: ch } = ParadoxApi.imageSize(chromeImg);
          const [winW] = ParadoxApi.windowContentSize(win);
          const scale = winW ? cw / winW : 1;
          const out = Buffer.alloc(cw * ch * 4);
          for (let i = 0; i < out.length; i += 4) {
            out[i] = 0x44; // BGRA of the base window background
            out[i + 1] = 0x0a;
            out[i + 2] = 0x14;
            out[i + 3] = 0xff;
          }
          const draw = (img, bounds) => {
            if (!img || ParadoxApi.imageIsEmpty(img)) return;
            const { width: sw, height: sh } = ParadoxApi.imageSize(img);
            const src = ParadoxApi.imageToBitmap(img);
            const dx = Math.round((bounds ? bounds.x : 0) * scale);
            const dy = Math.round((bounds ? bounds.y : 0) * scale);
            for (let y = 0; y < sh; y++) {
              const oy = dy + y;
              if (oy < 0 || oy >= ch) continue;
              for (let x = 0; x < sw; x++) {
                const ox = dx + x;
                if (ox < 0 || ox >= cw) continue;
                const si = (y * sw + x) * 4;
                const di = (oy * cw + ox) * 4;
                const a = src[si + 3] / 255;
                if (a <= 0) continue;
                if (a >= 1) {
                  out[di] = src[si];
                  out[di + 1] = src[si + 1];
                  out[di + 2] = src[si + 2];
                } else {
                  /* toBitmap is premultiplied BGRA. */
                  out[di] = Math.min(255, src[si] + out[di] * (1 - a));
                  out[di + 1] = Math.min(
                    255,
                    src[si + 1] + out[di + 1] * (1 - a)
                  );
                  out[di + 2] = Math.min(
                    255,
                    src[si + 2] + out[di + 2] * (1 - a)
                  );
                }
                out[di + 3] = 0xff;
              }
            }
          };
          const pageView = visibleTabId ? views.get(visibleTabId) : null;
          if (pageView && !ParadoxApi.isTabDestroyed(pageView)) {
            draw(
              await ParadoxApi.captureTab(pageView),
              ParadoxApi.viewBounds(pageView)
            );
            console.log(
              'PARADOX_PAGE_VIEW url=' +
                ParadoxApi.tabUrl(pageView) +
                ' bounds=' +
                JSON.stringify(ParadoxApi.viewBounds(pageView))
            );
          }
          if (
            musePanel.open &&
            museView &&
            !ParadoxApi.isTabDestroyed(museView)
          ) {
            draw(
              await ParadoxApi.captureTab(museView),
              ParadoxApi.viewBounds(museView)
            );
          }
          draw(chromeImg, null);
          const img = ParadoxApi.imageFromBitmap(out, {
            width: cw,
            height: ch
          });
          fs.writeFileSync(
            shotArg.slice('--screenshot='.length),
            ParadoxApi.imageToPng(img)
          );
          console.log('PARADOX_SCREENSHOT_OK');
        } catch (err) {
          console.log('PARADOX_SCREENSHOT_FAIL ' + (err && err.message));
        }
      }
      setTimeout(() => ParadoxApi.quitApp(), 300);
    });
  }
}

/* UI language for main-process dialogs and error messages. The
   renderer owns the setting and pushes the resolved language;
   load/save-state also pick it up so dialogs are right even
   before the renderer finishes starting. */
function noteStateLanguage(state) {
  ensureLanguagePacks();
  const setting = state && state.settings ? state.settings.language : null;
  if (setting) {
    I18n.setLanguage(I18n.resolveLanguage(setting, ParadoxApi.appLocale()));
  }
}

ParadoxApi.ipcHandle('paradox:set-language', (_e, lang) => {
  I18n.setLanguage(lang);
  return I18n.getLanguage();
});

/* ---------- language packs ----------
   Bundled packs ship in src/languages/<code>.json; custom packs
   live in userData/languages/ (imported from Settings, or dropped
   there by hand — the same folder Pararel uses). ParadoX-format
   packs (English-text keys) and Pararel-format packs
   (meta/messages, ID keys) both load; see src/i18n.js. A custom
   pack with a bundled code merges over the bundled pack.
   Reloading rescans both folders, so editing a pack file and
   pressing reload is enough while translating. Broken JSON,
   packs over 2 MB and invalid codes are skipped and reported to
   Settings, never fatal. */
function userLanguagesDir() {
  return path.join(ParadoxApi.appPath('userData'), 'languages');
}
function readPackDir(dir, custom, out, errors) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch (_e) {
    return;
  }
  for (const name of names.sort()) {
    try {
      const buf = fs.readFileSync(path.join(dir, name));
      if (buf.length > I18n.MAX_PACK_BYTES) {
        errors.push({ file: name, error: 'too-large' });
        continue;
      }
      const raw = JSON.parse(buf.toString('utf8'));
      const pack = I18n.normalizePack(raw, name.slice(0, -5));
      if (pack) out.push({ ...pack, custom });
      else errors.push({ file: name, error: 'invalid' });
    } catch (_e) {
      /* A broken pack file is skipped and reported, never fatal. */
      errors.push({ file: name, error: 'invalid' });
    }
  }
}
let languagePacksLoaded = false;
function loadLanguagePacks() {
  const packs = [];
  const errors = [];
  readPackDir(path.join(__dirname, 'languages'), false, packs, errors);
  readPackDir(userLanguagesDir(), true, packs, errors);
  I18n.clearCustomPacks();
  for (const pack of packs) I18n.registerPack(pack, { custom: pack.custom });
  languagePacksLoaded = true;
  return { packs, errors };
}
function ensureLanguagePacks() {
  if (!languagePacksLoaded) loadLanguagePacks();
}
ParadoxApi.ipcHandle('paradox:lang-packs', () => loadLanguagePacks());
ParadoxApi.ipcHandle('paradox:lang-reload', () => loadLanguagePacks());
ParadoxApi.ipcHandle('paradox:lang-import', async () => {
  const res = await ParadoxApi.showOpenDialog(win, {
    title: tr('言語パックを取り込む'),
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  try {
    const buf = fs.readFileSync(res.filePaths[0]);
    if (buf.length > I18n.MAX_PACK_BYTES) {
      return { error: tr('ファイルが大きすぎます') };
    }
    const raw = JSON.parse(buf.toString('utf8'));
    const pack = I18n.normalizePack(
      raw,
      path.basename(res.filePaths[0], '.json')
    );
    if (!pack) return { error: tr('言語パックとして読めませんでした') };
    fs.mkdirSync(userLanguagesDir(), { recursive: true });
    /* Keep the file as written (ParadoX or Pararel form) so the
       same pack file works in both browsers. */
    fs.writeFileSync(path.join(userLanguagesDir(), pack.code + '.json'), buf);
    const loaded = loadLanguagePacks();
    return { code: pack.code, packs: loaded.packs, errors: loaded.errors };
  } catch (_e) {
    return { error: tr('言語パックとして読めませんでした') };
  }
});
ParadoxApi.ipcHandle('paradox:lang-sample', async () => {
  const res = await ParadoxApi.showSaveDialog(win, {
    title: tr('言語パックのサンプルを作成'),
    defaultPath: 'sample.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePath) return null;
  try {
    fs.writeFileSync(
      res.filePath,
      JSON.stringify(I18n.samplePack(), null, 2) + '\n'
    );
    return { path: res.filePath };
  } catch (_e) {
    return { error: tr('ファイルを書き込めませんでした') };
  }
});

/* Community language packs on the self-hosted server. The main
   process does the fetching so the renderer never talks to the
   pack server directly; downloads are schema-validated and the
   SHA-256 from the listing must match before anything is saved
   into userData/languages/. */
function langServerBase(url) {
  return Sync.normalizeServerUrl(String(url || '').trim());
}
ParadoxApi.ipcHandle('paradox:lang-remote-list', async (_e, url) => {
  const base = langServerBase(url);
  if (!base) return { error: tr('言語パックサーバー未設定') };
  try {
    const res = await fetch(base + '/v1/language-packs');
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    return { packs: Array.isArray(data.packs) ? data.packs : [] };
  } catch (_e) {
    return { error: tr('コミュニティパックを取得できませんでした') };
  }
});
ParadoxApi.ipcHandle('paradox:lang-remote-install', async (_e, req) => {
  const base = langServerBase(req && req.url);
  const code = String((req && req.code) || '');
  if (!base || !I18n.isValidCode(code)) {
    return { error: tr('言語パックサーバー未設定') };
  }
  try {
    const res = await fetch(
      base + '/v1/language-packs/' + encodeURIComponent(code)
    );
    if (!res.ok) throw new Error(String(res.status));
    const text = await res.text();
    if (Buffer.byteLength(text) > I18n.MAX_PACK_BYTES) {
      return { error: tr('ファイルが大きすぎます') };
    }
    const expected = String((req && req.sha256) || '');
    const actual = crypto
      .createHash('sha256')
      .update(text, 'utf8')
      .digest('hex');
    /* The listing hash is over the server's canonical JSON; if
       the body was re-serialised in transit the hash of the
       parsed pack is checked instead. */
    const pack = I18n.normalizePack(JSON.parse(text), code);
    if (!pack || pack.code !== code) {
      return { error: tr('言語パックとして読めませんでした') };
    }
    if (expected) {
      const canonical = crypto
        .createHash('sha256')
        .update(JSON.stringify(packAsStored(pack)), 'utf8')
        .digest('hex');
      if (expected !== actual && expected !== canonical) {
        return { error: tr('言語パックのハッシュが一致しません') };
      }
    }
    fs.mkdirSync(userLanguagesDir(), { recursive: true });
    /* Save the downloaded pack as served (hash-verified above);
       the server stores Pararel form, which loads here too. */
    fs.writeFileSync(path.join(userLanguagesDir(), pack.code + '.json'), text);
    const loaded = loadLanguagePacks();
    return {
      code: pack.code,
      compatible: I18n.packCompatible(pack, ParadoxApi.appVersion()),
      packs: loaded.packs,
      errors: loaded.errors
    };
  } catch (_e) {
    return { error: tr('コミュニティパックを取得できませんでした') };
  }
});
/* Canonical stored form: Pararel meta/messages with ID keys,
   plus ParadoX-only fields (pack version, author, version range)
   at the top level. The sync server stores the same shape, so
   the listing SHA-256 can be checked against it. */
function packAsStored(pack) {
  return I18n.toPararelPack(pack, { extra: true });
}
ParadoxApi.ipcHandle('paradox:lang-remote-upload', async (_e, url) => {
  const base = langServerBase(url);
  if (!base) return { error: tr('言語パックサーバー未設定') };
  const res = await ParadoxApi.showOpenDialog(win, {
    title: tr('言語パックをアップロード'),
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  try {
    const buf = fs.readFileSync(res.filePaths[0]);
    if (buf.length > I18n.MAX_PACK_BYTES) {
      return { error: tr('ファイルが大きすぎます') };
    }
    const pack = I18n.normalizePack(
      JSON.parse(buf.toString('utf8')),
      path.basename(res.filePaths[0], '.json')
    );
    if (!pack) return { error: tr('言語パックとして読めませんでした') };
    const up = await fetch(base + '/v1/language-packs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(packAsStored(pack))
    });
    if (!up.ok) throw new Error(String(up.status));
    return { ok: true, code: pack.code };
  } catch (_e) {
    return { error: tr('アップロードに失敗しました') };
  }
});
ParadoxApi.ipcHandle('paradox:lang-delete', (_e, code) => {
  if (!I18n.isValidCode(String(code || ''))) return loadLanguagePacks();
  try {
    fs.rmSync(path.join(userLanguagesDir(), code + '.json'), {
      force: true
    });
  } catch (_e) {}
  return loadLanguagePacks();
});

ParadoxApi.ipcHandle('paradox:load-state', () => {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (state && state.shortcuts) shortcutOverrides = state.shortcuts;
    noteStateLanguage(state);
    return state;
  } catch (_e) {
    return null;
  }
});

ParadoxApi.ipcHandle('paradox:set-shortcuts', (_e, overrides, capture) => {
  if (overrides && typeof overrides === 'object') {
    shortcutOverrides = overrides;
  }
  shortcutCapture = !!capture;
  return true;
});

ParadoxApi.ipcHandle('paradox:save-state', (_e, state) => {
  if (state && state.shortcuts) shortcutOverrides = state.shortcuts;
  noteStateLanguage(state);
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(state));
    return true;
  } catch (_e) {
    return false;
  }
});

ParadoxApi.ipcHandle('paradox:view-create', (_e, tab) => {
  createView(tab);
  return true;
});

ParadoxApi.ipcHandle('paradox:view-load', async (_e, tab, url) => {
  /* Navigating away ends that tab's translation (the PDF
     overlay belongs to the old document; page translation
     state lives in the old document). */
  if (pdfJob && pdfJob.tabId === tab.id && url !== pdfJob.url) closePdfJob();
  if (
    pageTranslateJobs.has(tab.id) &&
    url !== pageTranslateJobs.get(tab.id).url
  ) {
    pageTranslateJobs.get(tab.id).cancelled = true;
    pageTranslateJobs.delete(tab.id);
  }
  const existed = views.has(tab.id);
  const view = createView(tab);
  if (url && url !== 'paradox://home') {
    /* Same tab, same URL as last time: the page is already
       loaded in the kept-alive view (tab switch back). Do not
       reload it. Explicit reload goes through view-reload. */
    if (existed && viewRequestedUrl.get(tab.id) === url) {
      return true;
    }
    viewRequestedUrl.set(tab.id, url);
    /* Tabs in every mode wait (briefly) for extensions to load
       into their session, so content scripts apply to this
       page instead of only the next one. A slow/broken extension
       must not stall navigation: cap the wait. */
    const partition = viewPartitions.get(tab.id);
    if (isParadoxPartition(partition)) {
      await Promise.race([
        ensureExtensionsLoaded(partition).catch(() => {}),
        new Promise((r) => setTimeout(r, 3000))
      ]);
    }
    /* Identity for the target host before the first request
       (direct entry into Google sign-in included). */
    setTabUserAgent(view, url);
    ParadoxApi.navigate(view, url).catch(() => {});
  }
  return true;
});

ParadoxApi.ipcHandle('paradox:view-reload', (_e, tabId, hard) => {
  const view = views.get(tabId);
  if (view) {
    ParadoxApi.reloadTab(view, hard);
  }
  return true;
});

ParadoxApi.ipcHandle('paradox:view-find', (_e, tabId, text, opts) => {
  const view = views.get(tabId);
  if (!view) return false;
  if (!text) {
    ParadoxApi.stopFindInTab(view, 'clearSelection');
    return true;
  }
  ParadoxApi.findInTab(view, String(text).slice(0, 500), {
    forward: !opts || opts.forward !== false,
    findNext: !!(opts && opts.findNext),
    matchCase: false
  });
  return true;
});

ParadoxApi.ipcHandle('paradox:view-find-stop', (_e, tabId) => {
  const view = views.get(tabId);
  if (view) ParadoxApi.stopFindInTab(view, 'clearSelection');
  return true;
});

ParadoxApi.ipcHandle('paradox:view-zoom', (_e, tabId, factor) => {
  const f = Math.max(0.25, Math.min(5, Number(factor) || 1));
  const view = tabId ? views.get(tabId) : null;
  if (view) ParadoxApi.setTabZoom(view, f);
  else if (win && !ParadoxApi.isWindowDestroyed(win))
    ParadoxApi.setTabZoom(win, f);
  return Math.round(f * 100);
});

/* Clear browsing data for the given partitions. Cache and cookies
   have no per-period API in Electron, so those are cleared in full;
   the renderer says so in the dialog. Browsing (navigation) history
   is cleared per open view. Tree history lives in renderer state
   and is cleared there. */
ParadoxApi.ipcHandle('paradox:clear-browsing-data', async (_e, req) => {
  const partitions = (
    req && Array.isArray(req.partitions) ? req.partitions : []
  ).filter((name) => isParadoxPartition(name));
  for (const name of [...new Set(partitions)]) {
    const ses = ParadoxApi.getSession(name);
    try {
      if (req.cache) {
        await ParadoxApi.clearSessionData(ses, {
          cache: true,
          cacheOnly: true
        });
      }
      if (req.cookies) {
        await ParadoxApi.clearSessionData(ses, { storages: ['cookies'] });
      }
    } catch (_e2) {
      /* best effort */
    }
  }
  if (req && req.history) {
    for (const view of views.values()) {
      try {
        ParadoxApi.clearTabHistory(view);
      } catch (_e2) {
        /* ignore */
      }
    }
  }
  return true;
});

ParadoxApi.ipcHandle('paradox:view-close', (_e, tabId) => {
  destroyView(tabId);
  return true;
});

/* Open a page in the system default browser. Fallback for sign-in
   flows Google refuses in an unrecognised browser (OAuth in
   embedded/unlisted browsers is blocked by policy); the login
   then happens outside ParadoX and its session does not come
   back, which the chrome banner says out loud. http(s) and
   mailto (contact dialog) only. */
ParadoxApi.ipcHandle('paradox:open-external', async (_e, url) => {
  if (
    !/^https?:\/\//i.test(String(url || '')) &&
    !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+(\?[^\s]*)?$/i.test(String(url || ''))
  )
    return false;
  try {
    await ParadoxApi.openExternal(String(url));
    return true;
  } catch (_e) {
    return false;
  }
});

ParadoxApi.ipcHandle('paradox:view-show', (_e, tabId) => {
  visibleTabId = tabId || null;
  layoutViews();
  return true;
});

/* The renderer reports whether a popup (panel / mini tree /
   suggest / find bar / toast) is open over the page, or the
   home / onboarding / splash covers the window. The chrome
   view is raised above the page views only then; otherwise
   the page views sit on top and receive clicks and scrolling
   directly. The page itself never shrinks or moves. */
ParadoxApi.ipcHandle('paradox:view-overlay', (_e, payload) => {
  if (!win || ParadoxApi.isWindowDestroyed(win) || smokeScrollLock) return true;
  const raised = !payload || payload.full !== false || payload.popup === true;
  if (raised !== chromeRaised) {
    chromeRaised = raised;
    viewOrderDirty = true;
    layoutViews();
  }
  return true;
});

/* Wheel forwarding for the brief toast-only raise: the chrome
   view is on top so the toast paints over the page, but wheel
   scrolling must still reach the page underneath. */
ParadoxApi.ipcHandle('paradox:view-wheel', (_e, payload) => {
  const view = visibleTabId ? views.get(visibleTabId) : null;
  if (!view || ParadoxApi.isTabDestroyed(view) || !win) return true;
  const [w, h] = ParadoxApi.windowContentSize(win);
  const x = Math.max(
    0,
    Math.min(w - 1, Math.round(Number(payload && payload.x) || w / 2))
  );
  const y = Math.max(
    chromeHeight,
    Math.min(h - 1, Math.round(Number(payload && payload.y) || h / 2))
  );
  ParadoxApi.sendTabInput(view, {
    type: 'mouseWheel',
    x,
    y: y - chromeHeight,
    deltaX: -Math.round(Number(payload && payload.deltaX) || 0),
    deltaY: -Math.round(Number(payload && payload.deltaY) || 0),
    canScroll: true
  });
  return true;
});

ParadoxApi.ipcHandle('paradox:set-mini-tree-keyboard', (_e, open) => {
  miniTreeKeyboardOpen = !!open;
  /* Pull keyboard focus into the chrome view so DOM focus and
     the routed keys agree; page/panel focus is restored by the
     renderer when the fisheye closes. */
  if (
    miniTreeKeyboardOpen &&
    chromeView &&
    !ParadoxApi.isTabDestroyed(chromeView)
  ) {
    ParadoxApi.focusTab(chromeView);
  }
  return true;
});

ParadoxApi.ipcHandle('paradox:set-bookmark-bar-open', (_e, open) => {
  bookmarkBarOpen = !!open;
  return true;
});

/* The renderer could not open the mini tree for a Tab
   claimed in the page (e.g. a panel is open): replay it into
   the visible page so focus still moves there. */
ParadoxApi.ipcHandle('paradox:replay-tab', () => {
  const view = visibleTabId ? views.get(visibleTabId) : null;
  if (view) replayTab(view);
  return true;
});

ParadoxApi.ipcHandle('paradox:view-focus', (_e, tabId) => {
  const view = views.get(tabId);
  if (view && !ParadoxApi.isTabDestroyed(view)) {
    ParadoxApi.focusTab(view);
  }
  return true;
});

/* Address-bar / home-search suggestions from the chosen search
   engine. Only engines with a public suggestion endpoint are
   queried (DuckDuckGo / Google / Bing); Brave, Yahoo! JAPAN and
   custom engines get local candidates only, so typed text never
   goes somewhere the user did not pick. Fetched here so the
   renderer CSP stays closed; the renderer debounces and never
   calls this in secret mode. Failures just mean no search
   suggestions. The query is not logged. */
const SUGGEST_ENDPOINTS = {
  duckduckgo: (q) =>
    'https://duckduckgo.com/ac/?type=list&q=' + encodeURIComponent(q),
  google: (q) =>
    'https://suggestqueries.google.com/complete/search?client=firefox&q=' +
    encodeURIComponent(q),
  bing: (q) => 'https://api.bing.com/osjson.aspx?query=' + encodeURIComponent(q)
};
ParadoxApi.ipcHandle('paradox:suggest', async (_e, query, engine) => {
  const q = String(query || '')
    .trim()
    .slice(0, 200);
  const endpoint = SUGGEST_ENDPOINTS[engine || 'duckduckgo'];
  if (!q || !endpoint) return [];
  try {
    const res = await fetch(endpoint(q), {
      signal: AbortSignal.timeout(2500)
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
    return list.filter((s) => typeof s === 'string' && s).slice(0, 8);
  } catch (_e) {
    return [];
  }
});

ParadoxApi.ipcHandle('paradox:chrome-height', (_e, height) => {
  chromeHeight = Math.max(0, Math.round(height));
  layoutViews();
  return true;
});

/* A temp tab ended (expiry, close, mode move, section
   deletion). Always clear its legacy per-tab partition. The
   section/group partition is cleared only when the renderer
   says no other temp tab still uses it (clearSectionStorage);
   the section and group layout themselves persist either way. */
ParadoxApi.ipcHandle(
  'paradox:clear-temp',
  async (_e, tab, clearSectionStorage) => {
    const t = tab && typeof tab === 'object' ? tab : { id: tab };
    destroyView(t.id);
    await clearPartition(legacyTempPartition(t.id));
    if (clearSectionStorage) {
      await clearPartition(
        sectionPartition('temp', t.sectionId, t.cookieGroup)
      );
    }
    return true;
  }
);

/* All secret site data is gone once no secret tab remains:
   the main secret partition plus every secret section's.
   Extensions and their settings are preserved (harvested to
   the canonical store and left in place, still loaded). */
async function clearSecretPartitions() {
  const names = new Set(['persist:paradox-secret']);
  for (const name of configuredPartitions) {
    if (name.startsWith('persist:paradox-secret')) names.add(name);
  }
  /* Sections from a previous run may have left partition
     directories behind (crash before the wipe); sweep those. */
  try {
    const base = path.join(ParadoxApi.appPath('userData'), 'Partitions');
    for (const entry of fs.readdirSync(base)) {
      if (
        entry === 'paradox-secret' ||
        entry.startsWith('paradox-secret-sec-')
      ) {
        names.add('persist:' + entry);
      }
    }
  } catch (_e) {
    /* no partitions yet */
  }
  for (const name of names) {
    await clearPartition(name, { preserveExtensionData: true });
  }
}
ParadoxApi.ipcHandle('paradox:clear-secret', async () => {
  await clearSecretPartitions();
  return true;
});

/* Section deletion also deletes that section's storage
   (cookies, cache, site data), temp sections included; the
   renderer only calls this when no remaining section shares
   the cookie group. Main cannot be deleted from the UI, but
   refuse it here too: its partition is the legacy one holding
   existing logins. */
ParadoxApi.ipcHandle(
  'paradox:clear-section',
  async (_e, mode, sectionId, cookieGroup) => {
    if (!sectionId || sectionId === 'main') return false;
    if (cookieGroup === 'main') return false;
    const partition = sectionPartition(mode, sectionId, cookieGroup);
    if (!partition) return true;
    await clearPartition(partition);
    return true;
  }
);

/* Sample the representative colour of a site's favicon, so bookmark
   tiles can be tinted with the site's icon colour. Best effort only:
   any failure returns null and the renderer falls back to its palette. */
async function faviconColor(wc) {
  try {
    const pageUrl = ParadoxApi.tabUrl(wc);
    if (!/^https?:/i.test(pageUrl)) return null;
    let iconUrl = '';
    try {
      iconUrl = await ParadoxApi.executeInTab(
        wc,
        `(document.querySelector('link[rel~="icon"]')||{}).href || ''`,
        true
      );
    } catch (_e) {
      /* fall through to /favicon.ico */
    }
    if (!iconUrl) iconUrl = new URL('/favicon.ico', pageUrl).href;
    const res = await fetch(iconUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { 'user-agent': 'ParadoX/0.3' }
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 512 * 1024) return null;
    const img = ParadoxApi.imageFromBuffer(buf);
    if (ParadoxApi.imageIsEmpty(img)) return null;
    const { width, height } = ParadoxApi.imageSize(img);
    const small = ParadoxApi.resizeImage(img, {
      width: 16,
      height: Math.max(1, Math.round((16 * height) / width))
    });
    const bmp = ParadoxApi.imageToBitmap(small); // BGRA
    let r = 0,
      g = 0,
      b = 0,
      wsum = 0;
    for (let i = 0; i + 3 < bmp.length; i += 4) {
      const a = bmp[i + 3] / 255;
      if (a < 0.4) continue;
      const pr = bmp[i + 2],
        pg = bmp[i + 1],
        pb = bmp[i];
      const mx = Math.max(pr, pg, pb),
        mn = Math.min(pr, pg, pb);
      /* weight saturated, mid-bright pixels most: they carry the brand */
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      const w = a * (0.25 + sat * 2) * (mx > 245 && sat < 0.08 ? 0.15 : 1);
      r += pr * w;
      g += pg * w;
      b += pb * w;
      wsum += w;
    }
    if (!wsum) return null;
    return [r, g, b].map((v) =>
      Math.max(0, Math.min(255, Math.round(v / wsum)))
    );
  } catch (_e) {
    return null;
  }
}

/* Fetch one site's favicon and return it as a small data URL for
   the tab strip / tree panel. Candidates are the URLs the page
   declared (page-favicon-updated); with none, /favicon.ico on the
   page's own origin is tried. The fetch goes through the tab's own
   session, so an icon behind the same login as the page still
   loads, and secret/temp icons never touch another partition.
   Raster icons are re-encoded as a 32px PNG; SVG / ICO that
   the image decoder cannot decode are passed through only when small and
   free of scripts / external references. Anything else -> null,
   and the renderer shows a letter tile instead. */
function faviconDataUrl(buf, contentType) {
  if (!buf || !buf.length || buf.length > 512 * 1024) return null;
  const img = ParadoxApi.imageFromBuffer(buf);
  if (!ParadoxApi.imageIsEmpty(img)) {
    const { width, height } = ParadoxApi.imageSize(img);
    if (!width || !height) return null;
    const scale = Math.min(1, 32 / Math.max(width, height));
    const small =
      scale < 1
        ? ParadoxApi.resizeImage(img, {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale))
          })
        : img;
    const png = ParadoxApi.imageToPng(small);
    return png.length
      ? 'data:image/png;base64,' + png.toString('base64')
      : null;
  }
  const head = buf.subarray(0, 512).toString('utf8');
  const isSvg =
    /image\/svg/i.test(contentType || '') ||
    /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(head);
  if (isSvg && buf.length <= 64 * 1024) {
    const text = buf.toString('utf8');
    if (!/<script|on\w+\s*=|href\s*=\s*["'](?!#|data:image\/)/i.test(text)) {
      return 'data:image/svg+xml;base64,' + buf.toString('base64');
    }
    return null;
  }
  const isIco =
    buf.length > 4 &&
    buf[0] === 0 &&
    buf[1] === 0 &&
    (buf[2] === 1 || buf[2] === 2) &&
    buf[3] === 0;
  if (isIco && buf.length <= 128 * 1024) {
    return 'data:image/x-icon;base64,' + buf.toString('base64');
  }
  return null;
}

/* Read a response body up to a byte cap (icon / page-head
   fetches must not buffer an unbounded body first). Returns a
   Buffer, or null when the body is larger than the cap. */
async function readBodyCapped(res, cap) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > cap) return null;
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= cap ? buf : null;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      try {
        await reader.cancel();
      } catch (_e) {
        /* already closed */
      }
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

ParadoxApi.ipcHandle('paradox:favicon-fetch', async (_e, tabId, urls) => {
  const view = views.get(tabId);
  if (!view) return null;
  const wc = view;
  const origin = originOfUrl(ParadoxApi.tabUrl(wc));
  if (!origin) return null;
  let candidates = orderFaviconUrls(urls);
  if (!candidates.length) candidates = [origin + '/favicon.ico'];
  for (const url of candidates.slice(0, 4)) {
    try {
      if (/^data:image\//i.test(url)) {
        const comma = url.indexOf(',');
        if (comma < 0) continue;
        const meta = url.slice(0, comma);
        const buf = /;base64/i.test(meta)
          ? Buffer.from(url.slice(comma + 1), 'base64')
          : Buffer.from(decodeURIComponent(url.slice(comma + 1)), 'utf8');
        const data = faviconDataUrl(buf, meta);
        if (data) return data;
        continue;
      }
      const res = await ParadoxApi.fetchInSession(
        ParadoxApi.sessionOfTab(wc),
        url,
        {
          signal: AbortSignal.timeout(5000),
          headers: { accept: 'image/*' }
        }
      );
      if (!res.ok) continue;
      const buf = await readBodyCapped(res, 512 * 1024);
      if (!buf) continue;
      const data = faviconDataUrl(buf, res.headers.get('content-type') || '');
      if (data) return data;
    } catch (_e2) {
      /* try the next candidate */
    }
  }
  return null;
});

/* Favicon for a bookmark tile whose site may not be open in any
   tab (hand-typed URL, existing tile): fetch through the given
   tab's own session/partition, so secret/temp fetches stay in
   that storage and the renderer keeps them memory-only, while
   normal-mode icons join the persistent per-origin cache.
   Candidates: icons declared in the page HTML (link rel=icon),
   then /favicon.ico, /favicon.png, /apple-touch-icon.png. */
ParadoxApi.ipcHandle('paradox:favicon-for-url', async (_e, tab, rawUrl) => {
  const origin = originOfUrl(String(rawUrl || ''));
  if (!origin || !tab) return null;
  let ses;
  try {
    ses = ParadoxApi.getSession(partitionFor(tab));
  } catch (_e2) {
    return null;
  }
  const fetchIcon = async (url) => {
    try {
      const res = await ParadoxApi.fetchInSession(ses, url, {
        signal: AbortSignal.timeout(5000),
        headers: { accept: 'image/*' }
      });
      if (!res.ok) return null;
      const buf = await readBodyCapped(res, 512 * 1024);
      if (!buf) return null;
      return faviconDataUrl(buf, res.headers.get('content-type') || '');
    } catch (_e3) {
      return null;
    }
  };
  const declared = [];
  try {
    const res = await ParadoxApi.fetchInSession(ses, String(rawUrl), {
      signal: AbortSignal.timeout(6000),
      headers: { accept: 'text/html' }
    });
    if (res.ok && /text\/html/i.test(res.headers.get('content-type') || '')) {
      const body = await readBodyCapped(res, 512 * 1024);
      const html = body ? body.toString('utf8') : '';
      for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
        const tag = m[0];
        const rel = /rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        const relValue = rel ? rel[1] || rel[2] || rel[3] || '' : '';
        if (!/icon/i.test(relValue)) continue;
        const href = /href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
        if (!href) continue;
        try {
          declared.push(
            new URL(
              (href[1] || href[2] || href[3]).replace(/&amp;/gi, '&'),
              res.url || rawUrl
            ).href
          );
        } catch (_e4) {
          /* skip unparsable href */
        }
      }
    }
  } catch (_e5) {
    /* fall through to the well-known paths */
  }
  const candidates = [
    ...orderFaviconUrls(declared),
    origin + '/favicon.ico',
    origin + '/favicon.png',
    origin + '/apple-touch-icon.png'
  ];
  for (const url of [...new Set(candidates)].slice(0, 6)) {
    const data = await fetchIcon(url);
    if (data) return data;
  }
  return null;
});

ParadoxApi.ipcHandle('paradox:page-meta', async (_e, tabId) => {
  const view = views.get(tabId);
  if (!view) return null;
  const wc = view;
  let description = '';
  try {
    description = await ParadoxApi.executeInTab(
      wc,
      `(document.querySelector('meta[name="description"]')||document.querySelector('meta[property="og:description"]')||{}).content || ''`,
      true
    );
  } catch (_e) {
    /* page may not allow it */
  }
  const iconColor = await faviconColor(wc);
  return {
    title: ParadoxApi.tabTitle(wc),
    url: ParadoxApi.tabUrl(wc),
    description: String(description || ''),
    iconColor
  };
});

/* ---------- library tag hook (paradoxLibraryTags) ----------
   At library-save time the renderer asks for the active tab's
   tags. Every enabled extension that holds the
   paradoxLibraryTags permission and declares
   paradox.library_tags with a match pattern covering the
   tab's URL gets its extractor file run in the page context
   as (function(){ <file> })(); the file returns an array of
   tag strings. Results are merged and normalised here (see
   logic.normalizeLibraryTags) so the renderer only ever
   prefills a clean "#tag" line the user can edit. Any
   failure — no hook, unreadable file, exception, timeout,
   non-array result — yields no tags from that extension and
   never blocks saving. */
const LIBRARY_TAGS_TIMEOUT_MS = 3000;
const LIBRARY_TAGS_MAX_FILE_BYTES = 512 * 1024;

ParadoxApi.ipcHandle('paradox:library-tags', async (_e, tabId) => {
  try {
    const view = views.get(tabId);
    if (!view) return [];
    const url = ParadoxApi.tabUrl(view);
    if (!/^https?:\/\//i.test(String(url || ''))) return [];
    const hooks = [];
    for (const ext of Ext.listInstalled(userDataDir())) {
      if (!ext.enabled || ext.error) continue;
      if (!ext.paradox || !ext.paradox.libraryTags) continue;
      const hook = ext.libraryTags;
      if (!hook || !hook.js || !Array.isArray(hook.matches)) continue;
      if (!hook.matches.some((m) => Ext.matchPatternMatches(m, url))) {
        continue;
      }
      hooks.push({ ext, hook });
    }
    if (!hooks.length) return [];
    const runOne = async ({ ext, hook }) => {
      try {
        const file = path.resolve(ext.dir, ...hook.js.split('/'));
        /* The declared path is validated at manifest read, but
           re-check containment before reading: the extractor
           must come from inside the extension folder. */
        if (!file.startsWith(path.resolve(ext.dir) + path.sep)) return [];
        const code = fs.readFileSync(file, 'utf8');
        if (code.length > LIBRARY_TAGS_MAX_FILE_BYTES) return [];
        let timer = null;
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), LIBRARY_TAGS_TIMEOUT_MS);
        });
        const result = await Promise.race([
          ParadoxApi.executeInTab(
            view,
            '(function(){' + code + '\n})()',
            true
          ).catch(() => null),
          timeout
        ]);
        clearTimeout(timer);
        return Array.isArray(result) ? result : [];
      } catch (_err) {
        return [];
      }
    };
    const batches = await Promise.all(hooks.map(runOne));
    return normalizeLibraryTags(batches.flat());
  } catch (_err) {
    return [];
  }
});

/* ---------- password vault IPC ---------- */

ParadoxApi.ipcHandle('paradox:pw-status', async () => ({
  ...passwords().status(),
  platform: process.platform,
  helloAvailability: await getHelloAvailability()
}));
ParadoxApi.ipcHandle('paradox:pw-setup', (_e, pin) => passwords().setup(pin));
ParadoxApi.ipcHandle('paradox:pw-unlock', (_e, pin) => passwords().unlock(pin));
/* Windows Hello setup/unlock/migration. Each requires a fresh
   Hello consent check in this process before the DPAPI-wrapped
   vault key is created or unwrapped. Any non-Verified result is
   returned to the renderer so it can fall back to the app PIN. */
/* Failure detail for the renderer dialog, so the user can report
   why the Hello prompt did not appear without digging out the log. */
function helloFailure(consent) {
  return {
    ok: false,
    error: 'hello-not-verified',
    result: consent.result || consent.error || 'unknown',
    debug: consent.debug || [],
    exitCode: consent.exitCode ?? null,
    stderr: consent.stderr || '',
    availability: helloAvailability
  };
}
ParadoxApi.ipcHandle('paradox:pw-setup-hello', async () => {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'hello-unsupported' };
  }
  /* No availability gate: always attempt the consent prompt. */
  const consent = await helloConsent();
  if (!consent.ok) return helloFailure(consent);
  return passwords().setupHello();
});
ParadoxApi.ipcHandle('paradox:pw-unlock-hello', async () => {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'hello-unsupported' };
  }
  const consent = await helloConsent();
  if (!consent.ok) return helloFailure(consent);
  return passwords().unlockHello();
});
ParadoxApi.ipcHandle('paradox:pw-enable-hello', async () => {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'hello-unsupported' };
  }
  if (!passwords().unlocked()) return { ok: false, error: 'locked' };
  const consent = await helloConsent();
  if (!consent.ok) return helloFailure(consent);
  const res = passwords().addHelloWrap();
  logLine('windows hello wrap added ok=' + res.ok);
  return res;
});
ParadoxApi.ipcHandle('paradox:pw-add-pin', (_e, pin) =>
  passwords().addPinWrap(pin)
);
ParadoxApi.ipcHandle('paradox:pw-lock', () => passwords().lock());
ParadoxApi.ipcHandle('paradox:pw-list', () => passwords().list());
ParadoxApi.ipcHandle('paradox:pw-save', (_e, origin, username, password) =>
  passwords().save(origin, username, password)
);
ParadoxApi.ipcHandle('paradox:pw-delete', (_e, id) => passwords().remove(id));
ParadoxApi.ipcHandle('paradox:pw-matching', (_e, origin) =>
  passwords().matching(origin)
);
ParadoxApi.ipcHandle('paradox:pw-fill', (_e, tabId, entryId) =>
  fillCredential(tabId, entryId)
);

/* A submitted login form in a normal-mode tab. The origin comes from
   the view's real URL; page-supplied data is only the credential.
   The renderer asks the user whether to save it. */
ParadoxApi.ipcOn('paradox:cred-captured', (event, cred) => {
  let tabId = null;
  for (const [id, view] of views) {
    if (ParadoxApi.tabId(view) === ParadoxApi.tabId(event.sender)) {
      tabId = id;
      break;
    }
  }
  if (!tabId || viewModes.get(tabId) !== 'normal') return;
  const origin = originOf(ParadoxApi.tabUrl(event.sender));
  if (!origin || !cred || !cred.password) return;
  logLine('login form submitted origin=' + origin);
  send('paradox:cred-offer', {
    tabId,
    origin,
    username: String(cred.username || ''),
    password: String(cred.password || '')
  });
});

/* ---------- AI feature: encrypted API keys + chat ----------
   API keys are never written in plaintext and never sent to the
   renderer. They are encrypted with the OS secret store (DPAPI on Windows,
   keychain/secret-service where available) and kept in
   paradox-ai.json; only "is a key set for provider X" is reported.
   When the OS secret store is unavailable, keys are AES-256-GCM encrypted
   with a random local key file (0600) as a fallback. */
function aiKeyFile() {
  return path.join(ParadoxApi.appPath('userData'), 'paradox-ai.json');
}
function readAiKeys() {
  try {
    const data = JSON.parse(fs.readFileSync(aiKeyFile(), 'utf8'));
    return data && typeof data === 'object' && data.keys ? data : { keys: {} };
  } catch (_e) {
    return { keys: {} };
  }
}
function writeAiKeys(data) {
  fs.mkdirSync(path.dirname(aiKeyFile()), { recursive: true });
  fs.writeFileSync(aiKeyFile(), JSON.stringify(data), { mode: 0o600 });
}
function fallbackKey() {
  const file = path.join(ParadoxApi.appPath('userData'), 'paradox-ai.key');
  try {
    const key = fs.readFileSync(file);
    if (key.length === 32) return key;
  } catch (_e) {
    /* create below */
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key, { mode: 0o600 });
  return key;
}
function encryptApiKey(plain) {
  if (ParadoxApi.encryptionAvailable()) {
    return 'ss:' + ParadoxApi.encryptString(plain).toString('base64');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fallbackKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return (
    'gcm:' + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64')
  );
}
function decryptApiKey(stored) {
  try {
    if (typeof stored !== 'string') return null;
    if (stored.startsWith('ss:')) {
      if (!ParadoxApi.encryptionAvailable()) return null;
      return ParadoxApi.decryptString(Buffer.from(stored.slice(3), 'base64'));
    }
    if (stored.startsWith('gcm:')) {
      const buf = Buffer.from(stored.slice(4), 'base64');
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        fallbackKey(),
        buf.subarray(0, 12)
      );
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([
        decipher.update(buf.subarray(28)),
        decipher.final()
      ]).toString('utf8');
    }
  } catch (_e) {
    /* corrupted / different machine */
  }
  return null;
}
function validProvider(p) {
  return Object.prototype.hasOwnProperty.call(Ai.AI_PROVIDERS, p) ? p : null;
}

ParadoxApi.ipcHandle('paradox:ai-status', () => {
  const data = readAiKeys();
  const set = {};
  for (const p of Object.keys(Ai.AI_PROVIDERS)) set[p] = !!data.keys[p];
  return {
    keys: set,
    encryption: ParadoxApi.encryptionAvailable() ? 'safeStorage' : 'aes-gcm'
  };
});
ParadoxApi.ipcHandle('paradox:ai-set-key', (_e, provider, key) => {
  const p = validProvider(provider);
  const value = String(key || '').trim();
  if (!p || !value || value.length > 500) return { ok: false };
  const data = readAiKeys();
  data.keys[p] = encryptApiKey(value);
  writeAiKeys(data);
  logLine('ai api key saved provider=' + p);
  return { ok: true };
});
ParadoxApi.ipcHandle('paradox:ai-clear-key', (_e, provider) => {
  const p = validProvider(provider);
  if (!p) return { ok: false };
  const data = readAiKeys();
  delete data.keys[p];
  writeAiKeys(data);
  return { ok: true };
});

/* ---------- 十語帳 / 千問帳 widgets ----------
   The study apps are untouched: src/study-widgets.js talks to
   their existing sync API (endpoint fixed there), decrypts
   locally, and writes answer points back. Token / data key /
   wraps / decrypted cache / pending deltas live only in
   paradox-study-widgets.json (0600, device-local) — never in
   the state file, so ParadoX sync cannot carry them. The
   password is used once at login and never stored; it is
   also never logged, and neither is decrypted study data. */
function studyStoreFile() {
  return path.join(
    ParadoxApi.appPath('userData'),
    'paradox-study-widgets.json'
  );
}
let studyClient = null;
function study() {
  if (studyClient) return studyClient;
  studyClient = Study.createStudyClient({
    store: {
      load() {
        try {
          const data = JSON.parse(fs.readFileSync(studyStoreFile(), 'utf8'));
          return data && typeof data === 'object' ? data : {};
        } catch (_e) {
          return {};
        }
      },
      save(data) {
        fs.mkdirSync(path.dirname(studyStoreFile()), { recursive: true });
        const tmp = studyStoreFile() + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
        fs.renameSync(tmp, studyStoreFile());
      }
    }
  });
  return studyClient;
}
const studyFlushTimers = {};
function scheduleStudyFlush(app) {
  clearTimeout(studyFlushTimers[app]);
  studyFlushTimers[app] = setTimeout(() => {
    study()
      .flush(app)
      .catch(() => {});
  }, 1500);
}
function studyResult(promise) {
  return promise
    .then((view) => ({ ok: true, view }))
    .catch((err) => ({
      ok: false,
      error: (err && err.code) || 'network'
    }));
}
ParadoxApi.ipcHandle('paradox:study-view', (_e, app, force) => {
  if (!Study.isStudyApp(app)) return { ok: false, error: 'bad-app' };
  return studyResult(study().view(app, { force: !!force }));
});
ParadoxApi.ipcHandle('paradox:study-login', (_e, app, user, pass) => {
  if (!Study.isStudyApp(app)) return { ok: false, error: 'bad-app' };
  return studyResult(study().login(app, user, pass));
});
ParadoxApi.ipcHandle('paradox:study-answer', async (_e, app, id, ok) => {
  if (!Study.isStudyApp(app)) return { ok: false, error: 'bad-app' };
  try {
    const status = await study().answer(app, id, !!ok);
    scheduleStudyFlush(app);
    return { ok: true, status };
  } catch (err) {
    return { ok: false, error: (err && err.code) || 'network' };
  }
});
ParadoxApi.ipcHandle('paradox:study-flush', (_e, app) => {
  if (!Study.isStudyApp(app)) return { ok: false, error: 'bad-app' };
  clearTimeout(studyFlushTimers[app]);
  return studyResult(study().flush(app));
});
ParadoxApi.ipcHandle('paradox:study-disconnect', (_e, app) => {
  if (!Study.isStudyApp(app)) return { ok: false, error: 'bad-app' };
  clearTimeout(studyFlushTimers[app]);
  return studyResult(study().disconnect(app));
});

/* ---------- ParadoX-to-ParadoX sync ----------
   Self-hosted sync server (see paradox-sync-server): the server
   only stores ciphertext. The payload is encrypted here with
   the user's passphrase (src/sync.js) before it leaves the app;
   the passphrase is never sent anywhere. Token and passphrase
   are stored encrypted (same scheme as AI keys) in
   paradox-sync.json — never plaintext in the state file.
   The password vault syncs as ciphertext inside the payload
   (double encryption; helloWrap stripped, PIN separate from
   the sync passphrase — see passwords.js). Cookies and
   secret/temp data are not part of the payload
   (logic.extractSyncData). */
function syncConfigFile() {
  return path.join(ParadoxApi.appPath('userData'), 'paradox-sync.json');
}
function readSyncConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(syncConfigFile(), 'utf8'));
    if (data && typeof data === 'object') return data;
  } catch (_e) {
    /* not configured yet */
  }
  return {};
}
function writeSyncConfig(data) {
  fs.mkdirSync(path.dirname(syncConfigFile()), { recursive: true });
  fs.writeFileSync(syncConfigFile(), JSON.stringify(data), { mode: 0o600 });
}
function syncStatusOf(cfg) {
  return {
    enabled: cfg.enabled === true,
    serverUrl: cfg.serverUrl || '',
    serverName: cfg.serverName || '',
    hasToken: !!cfg.token,
    accountName: cfg.accountName || '',
    hasPassphrase: !!cfg.passphrase,
    lastSyncAt: cfg.lastSyncAt || null,
    lastVersion: cfg.lastVersion || 0,
    lastError: cfg.lastError || null
  };
}
ParadoxApi.ipcHandle('paradox:sync-status', () =>
  syncStatusOf(readSyncConfig())
);
ParadoxApi.ipcHandle('paradox:sync-configure', (_e, req) => {
  const cfg = readSyncConfig();
  const r = req || {};
  if (typeof r.passphrase === 'string' && r.passphrase) {
    /* Re-entering the already-stored passphrase is not a
       change, so an older weak passphrase is not retroactively
       invalidated. A new or changed one must pass the gate
       before anything else in the config is touched. */
    const existing = cfg.passphrase ? decryptApiKey(cfg.passphrase) : null;
    if (r.passphrase !== existing) {
      const assessed = assessSyncPassphrase(r.passphrase);
      if (!assessed.ok) return { ok: false, error: tr(assessed.reason) };
    }
  }
  if (typeof r.serverUrl === 'string') {
    const url = Sync.normalizeServerUrl(r.serverUrl);
    if (r.serverUrl.trim() && !url) {
      return { ok: false, error: tr('サーバーURLが不正です') };
    }
    /* A hand-typed URL is no longer the Hub-listed server
       the stored name came from. */
    if ((url || '') !== (cfg.serverUrl || '')) cfg.serverName = '';
    cfg.serverUrl = url || '';
  }
  if (typeof r.token === 'string' && r.token.trim()) {
    cfg.token = encryptApiKey(r.token.trim());
  }
  if (typeof r.passphrase === 'string' && r.passphrase) {
    cfg.passphrase = encryptApiKey(r.passphrase);
  }
  if (typeof r.enabled === 'boolean') cfg.enabled = r.enabled;
  if (cfg.enabled && (!cfg.serverUrl || !cfg.token || !cfg.passphrase)) {
    return {
      ok: false,
      error: tr('サーバーURL・トークン・パスフレーズが必要です')
    };
  }
  writeSyncConfig(cfg);
  logLine('sync configured enabled=' + (cfg.enabled === true));
  return { ok: true, status: syncStatusOf(cfg) };
});
/* Automatic token registration: the account name is generated
   here and the issued token is stored encrypted right away.
   The server's arithmetic confirmation, when it asks one,
   is answered by the user in the sync UI. The token is
   returned once so the user can copy it to other devices
   (every device must share the same token + passphrase).

   Which server: an already-configured server URL is kept
   as-is and never swapped. Otherwise the ParadoX Hub
   sync-server list is fetched and one listed server is
   picked (weighted by declared capacity, see
   Hub.orderSyncServers) so new accounts spread across
   operators; failures fall through to the next candidate.
   When the registry cannot be fetched, or lists nothing
   usable, the default public server is the fallback. */
async function syncRegisterCandidates(cfg, registryUrl) {
  if (cfg.serverUrl) {
    return [{ url: cfg.serverUrl, name: cfg.serverName || '' }];
  }
  let listed = [];
  try {
    listed = Hub.orderSyncServers(await Hub.fetchSyncServers(registryUrl));
  } catch (_e) {
    /* offline / registry down: default server below */
  }
  const candidates = listed.map((s) => ({ url: s.url, name: s.name }));
  if (!candidates.some((c) => c.url === Sync.DEFAULT_SYNC_SERVER)) {
    candidates.push({ url: Sync.DEFAULT_SYNC_SERVER, name: '' });
  }
  return candidates;
}
/* The candidate chosen by the challenge step, kept until the
   register step so a confirmation answer goes back to the
   server that asked it. */
let syncPendingRegister = null;
ParadoxApi.ipcHandle(
  'paradox:sync-register-challenge',
  async (_e, registryUrl) => {
    try {
      const cfg = readSyncConfig();
      const candidates = await syncRegisterCandidates(cfg, registryUrl);
      let lastError = null;
      for (let i = 0; i < candidates.length; i++) {
        try {
          const challenge = await Sync.fetchRegisterChallenge(
            candidates[i].url
          );
          syncPendingRegister = {
            candidate: candidates[i],
            rest: candidates.slice(i + 1),
            at: Date.now()
          };
          /* challenge is null when the server registers
             without a confirmation question; the UI then
             registers at once. */
          return { ok: true, challenge, server: candidates[i] };
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error(tr('同期サーバーに接続できません'));
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err)
      };
    }
  }
);
ParadoxApi.ipcHandle('paradox:sync-register', async (_e, req) => {
  try {
    const cfg = readSyncConfig();
    const r = req || {};
    const pending =
      syncPendingRegister && Date.now() - syncPendingRegister.at < 600000
        ? syncPendingRegister
        : null;
    syncPendingRegister = null;
    let candidates;
    if (cfg.serverUrl) {
      candidates = [{ url: cfg.serverUrl, name: cfg.serverName || '' }];
    } else if (pending) {
      candidates = [pending.candidate, ...pending.rest];
    } else {
      candidates = await syncRegisterCandidates(cfg, r.registryUrl);
    }
    /* A confirmation answer is bound to the server that
       asked, so that path tries only the first candidate.
       Without one, failures fall through to the next
       listed server; a fallback that asks a question is
       reported back so the UI can collect the answer. */
    const attempts = r.challengeId ? candidates.slice(0, 1) : candidates;
    let lastError = null;
    for (let i = 0; i < attempts.length; i++) {
      const target = attempts[i];
      try {
        if (!r.challengeId && i > 0) {
          const challenge = await Sync.fetchRegisterChallenge(target.url);
          if (challenge) {
            syncPendingRegister = {
              candidate: target,
              rest: attempts.slice(i + 1),
              at: Date.now()
            };
            return {
              ok: false,
              needChallenge: true,
              challenge,
              server: target
            };
          }
        }
        const { token, name } = await Sync.registerSyncToken({
          serverUrl: target.url,
          name: Sync.generateSyncName(),
          challengeId: r.challengeId,
          answer: r.answer
        });
        if (!cfg.serverUrl) {
          cfg.serverUrl = target.url;
          cfg.serverName = target.name || '';
        }
        cfg.token = encryptApiKey(token);
        cfg.accountName = name;
        if (cfg.passphrase) cfg.enabled = true;
        writeSyncConfig(cfg);
        logLine('sync token registered name=' + name + ' server=' + target.url);
        return {
          ok: true,
          token,
          name,
          server: target,
          status: syncStatusOf(cfg)
        };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error(tr('同期サーバーに接続できません'));
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
});
let syncInFlight = null;
ParadoxApi.ipcHandle('paradox:sync-now', async (_e, localData) => {
  const cfg = readSyncConfig();
  if (!cfg.enabled) return { ok: false, error: tr('同期が無効です') };
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    try {
      const token = decryptApiKey(cfg.token);
      const passphrase = decryptApiKey(cfg.passphrase);
      if (!token || !passphrase) {
        throw new Error(tr('トークン／パスフレーズを復号できません'));
      }
      /* The vault file on disk is authoritative for the
         vault fields (the renderer's copy may be a carried
         ciphertext from another device). No local vault ->
         keep whatever the renderer carried, so a vault made
         on Android is sent back untouched instead of erased. */
      const data = { ...(localData || {}) };
      const store = passwords();
      const localVault = store.vaultForSync();
      if (localVault) {
        data.passwordVault = localVault;
        data.passwordVaultUpdatedAt = store.vaultUpdatedAt();
      }
      data.passwordVaultTombstones = mergeVaultTombstones(
        store.vaultTombstones(),
        data.passwordVaultTombstones
      );
      const result = await Sync.syncRound({
        serverUrl: cfg.serverUrl,
        token,
        passphrase,
        localData: data
      });
      /* Take the merged vault back in (entry merge when
         unlocked with the same key, whole-vault adoption
         otherwise) and persist the merged tombstones. */
      if (result.merged && result.merged.passwordVault) {
        store.adoptSyncedVault(
          result.merged.passwordVault,
          result.merged.passwordVaultUpdatedAt || 0,
          result.merged.passwordVaultTombstones
        );
      }
      if (result.merged && result.merged.passwordVaultTombstones) {
        store.setVaultTombstones(result.merged.passwordVaultTombstones);
      }
      const fresh = readSyncConfig();
      fresh.lastSyncAt = new Date().toISOString();
      fresh.lastVersion = result.version;
      fresh.lastError = null;
      writeSyncConfig(fresh);
      logLine('sync ok version=' + result.version);
      return {
        ok: true,
        merged: result.merged,
        status: syncStatusOf(fresh)
      };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      const fresh = readSyncConfig();
      fresh.lastError = message;
      writeSyncConfig(fresh);
      logLine('sync failed error=' + message);
      return { ok: false, error: message, status: syncStatusOf(fresh) };
    } finally {
      syncInFlight = null;
    }
  })();
  return syncInFlight;
});

/* ---------- update distribution + auto-update ----------
   Separate from sync: an update-server URL alone (no token or
   passphrase) enables update checks. The server is the same
   self-hosted one behind the reverse proxy; the manifest and
   files are public and cacheable there. Downloads are verified
   against the manifest SHA-256 before being kept.

   Applying (Windows zip / Linux tar.gz): the archive is staged
   under userData/updates/, then a standalone helper
   (src/update-helper.js, copied out of the app) runs from the
   staged copy's executable in ELECTRON_RUN_AS_NODE mode after
   this process exits. It swaps the install folder, keeping the
   old version one generation as <install>.paradox-backup,
   relaunches, and rolls back automatically if the new version
   does not report a healthy start. Manual rollback from the
   settings uses the same helper run from the backup copy.
   User data lives in userData, never in the install folder,
   and the helper refuses to run if it ever did.

   Flatpak: /app is read-only and replacing it is Flatpak's own
   job, so applying installs the downloaded bundle with the
   host's flatpak (via flatpak-spawn --host, which needs the
   org.freedesktop.Flatpak talk permission the user can grant
   with flatpak override; it is not granted by default because
   it is effectively host command execution). Without that
   permission the bundle is kept in Downloads with the exact
   install command shown. The previously applied bundle is
   kept for one-generation rollback the same way. */
function updateConfigFile() {
  return path.join(ParadoxApi.appPath('userData'), 'paradox-update.json');
}
function readUpdateConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(updateConfigFile(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (_e) {
    return {};
  }
}
function writeUpdateConfig(cfg) {
  fs.mkdirSync(path.dirname(updateConfigFile()), { recursive: true });
  fs.writeFileSync(updateConfigFile(), JSON.stringify(cfg), { mode: 0o600 });
}
function updatePlatformKey() {
  return Update.platformKey(
    process.platform,
    !!process.env.FLATPAK_ID || fs.existsSync('/.flatpak-info')
  );
}
function updatesDir() {
  return path.join(ParadoxApi.appPath('userData'), 'updates');
}
function updateStateFile() {
  return path.join(updatesDir(), 'update-state.json');
}
function readUpdateState() {
  try {
    const data = JSON.parse(fs.readFileSync(updateStateFile(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (_e) {
    return {};
  }
}
function stagedFile() {
  return path.join(updatesDir(), 'staged.json');
}
function readStaged() {
  try {
    const data = JSON.parse(fs.readFileSync(stagedFile(), 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch (_e) {
    return null;
  }
}
function installDir() {
  return ParadoxApi.isPackaged() ? path.dirname(process.execPath) : null;
}
function exeName() {
  return path.basename(process.execPath);
}
function backupInfo() {
  const state = readUpdateState();
  const key = updatePlatformKey();
  if (key === 'flatpak') {
    const prev = path.join(updatesDir(), 'flatpak-previous.flatpak');
    return {
      hasBackup: fs.existsSync(prev),
      backupVersion: state.previousVersion || null
    };
  }
  const dir = installDir();
  const backup = dir ? dir + '.paradox-backup' : null;
  return {
    hasBackup: !!(backup && fs.existsSync(path.join(backup, exeName()))),
    backupVersion: state.previousVersion || null
  };
}
ParadoxApi.ipcHandle('paradox:update-status', () => {
  const cfg = readUpdateConfig();
  const staged = readStaged();
  const state = readUpdateState();
  return {
    serverUrl: cfg.serverUrl || '',
    version: ParadoxApi.appVersion(),
    versionLabel: Update.versionLabel(
      updatePlatformKey(),
      ParadoxApi.appVersion(),
      false
    ),
    platform: updatePlatformKey(),
    /* GitHub release check (Android-style announcement):
       on by default, can be turned off in settings. */
    githubCheckEnabled: cfg.githubCheckEnabled !== false,
    githubSnoozedLabel: cfg.githubSnoozedLabel || '',
    githubSnoozedAt: cfg.githubSnoozedAt || 0,
    lastCheckAt: cfg.lastCheckAt || null,
    lastError: cfg.lastError || null,
    stagedVersion: staged ? staged.version : null,
    canApply: ParadoxApi.isPackaged(),
    rolledBack: state.rolledBack === true,
    failedVersion: state.failedVersion || null,
    ...backupInfo()
  };
});
ParadoxApi.ipcHandle('paradox:update-configure', (_e, req) => {
  const r = req || {};
  const cfg = readUpdateConfig();
  if (typeof r.serverUrl === 'string') {
    const url = r.serverUrl.trim();
    if (url && !Sync.normalizeServerUrl(url)) {
      return { ok: false, error: tr('更新サーバーURLが不正です') };
    }
    cfg.serverUrl = url ? Sync.normalizeServerUrl(url) : '';
  }
  if (typeof r.githubCheckEnabled === 'boolean') {
    cfg.githubCheckEnabled = r.githubCheckEnabled;
  }
  if (typeof r.githubSnoozeLabel === 'string' && r.githubSnoozeLabel) {
    cfg.githubSnoozedLabel = r.githubSnoozeLabel;
    cfg.githubSnoozedAt = Date.now();
  }
  writeUpdateConfig(cfg);
  return { ok: true };
});
ParadoxApi.ipcHandle('paradox:update-check', async () => {
  const cfg = readUpdateConfig();
  if (!cfg.serverUrl) return { ok: false, error: tr('更新サーバー未設定') };
  try {
    const manifest = await Update.fetchManifest(cfg.serverUrl);
    cfg.lastCheckAt = new Date().toISOString();
    cfg.lastError = null;
    writeUpdateConfig(cfg);
    if (!manifest) return { ok: true, update: null };
    const newer =
      Update.compareVersions(manifest.version, ParadoxApi.appVersion()) > 0;
    return {
      ok: true,
      update: newer
        ? {
            version: manifest.version,
            notes: manifest.notes || '',
            file: manifest.files[updatePlatformKey()] || null
          }
        : null,
      latest: manifest.version
    };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    cfg.lastError = message;
    writeUpdateConfig(cfg);
    return { ok: false, error: message };
  }
});
/* Where a downloaded update file lands: Flatpak bundles go
   to Downloads (visible to the host flatpak command; the
   sandbox userData path is not), other platforms stage under
   userData/updates, away from the install folder. */
function updateDestDir(key) {
  let destDir = path.join(updatesDir(), 'downloads');
  if (key === 'flatpak') {
    try {
      destDir = ParadoxApi.appPath('downloads');
    } catch (_e) {
      /* keep updates/downloads */
    }
  }
  return destDir;
}

/* Stage an already SHA-256-verified download for the existing
   apply flow (helper swap / flatpak install, one-generation
   rollback). Shared by the update-server and GitHub routes. */
async function stageDownloadedUpdate(version, filePath, key) {
  if (key === 'flatpak') {
    fs.mkdirSync(updatesDir(), { recursive: true });
    fs.writeFileSync(
      stagedFile(),
      JSON.stringify({
        version,
        bundlePath: filePath,
        downloadedAt: new Date().toISOString()
      })
    );
    return;
  }
  const stagingBase = path.join(updatesDir(), 'staging-' + version);
  originalFs.rmSync(stagingBase, { recursive: true, force: true });
  await UpdateHelper.extractArchive(filePath, stagingBase);
  const root = UpdateHelper.findAppRoot(stagingBase, exeName());
  if (!root) {
    throw new Error(tr('更新ファイルの中に実行ファイルが見つかりません'));
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(path.join(root, exeName()), 0o755);
    } catch (_e) {
      /* extraction already kept the mode */
    }
  }
  fs.mkdirSync(updatesDir(), { recursive: true });
  fs.writeFileSync(
    stagedFile(),
    JSON.stringify({
      version,
      stagingRoot: root,
      archive: filePath,
      downloadedAt: new Date().toISOString()
    })
  );
}

ParadoxApi.ipcHandle('paradox:update-download', async () => {
  const cfg = readUpdateConfig();
  if (!cfg.serverUrl) return { ok: false, error: tr('更新サーバー未設定') };
  try {
    const manifest = await Update.fetchManifest(cfg.serverUrl);
    if (
      !manifest ||
      Update.compareVersions(manifest.version, ParadoxApi.appVersion()) <= 0
    ) {
      return { ok: false, error: tr('新しい版はありません') };
    }
    const key = updatePlatformKey();
    const result = await Update.downloadUpdate(
      cfg.serverUrl,
      manifest,
      key,
      updateDestDir(key)
    );
    logLine(
      'update downloaded version=' + manifest.version + ' file=' + result.path
    );
    await stageDownloadedUpdate(manifest.version, result.path, key);
    return {
      ok: true,
      version: manifest.version,
      path: result.path,
      staged: true,
      guide: tr(
        'ダウンロードと検証が完了しました。「更新して再起動」で適用します。'
      )
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
});

/* GitHub release announcement (the Android route): startup
   check, "アップデートが来ました！" dialog in the renderer,
   download verified against the published SHA-256, then the
   same staging/apply flow as above. Independent of the
   self-hosted update server, which keeps working as before. */
ParadoxApi.ipcHandle('paradox:github-update-check', async () => {
  try {
    const update = await Update.fetchGithubUpdate(
      ParadoxApi.appVersion(),
      updatePlatformKey()
    );
    return { ok: true, update };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
});
ParadoxApi.ipcHandle('paradox:github-update-download', async () => {
  try {
    const key = updatePlatformKey();
    /* Re-check here so the URL/digest come from GitHub, never
       from the renderer. */
    const update = await Update.fetchGithubUpdate(ParadoxApi.appVersion(), key);
    if (!update) return { ok: false, error: tr('新しい版はありません') };
    const result = await Update.downloadGithubUpdate(
      update,
      updateDestDir(key)
    );
    logLine(
      'github update downloaded version=' +
        update.label +
        ' file=' +
        result.path
    );
    await stageDownloadedUpdate(update.version, result.path, key);
    return {
      ok: true,
      version: update.version,
      label: update.label,
      path: result.path,
      staged: true,
      guide: tr(
        'ダウンロードと検証が完了しました。「更新して再起動」で適用します。'
      )
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
});

/* Copy the standalone helper out of the app (it must not run
   from inside the install folder being replaced) and write the
   plan it will execute after this process exits. */
function writeHelperPlan(plan) {
  fs.mkdirSync(updatesDir(), { recursive: true });
  const helperCopy = path.join(updatesDir(), 'update-helper.js');
  fs.copyFileSync(path.join(__dirname, 'update-helper.js'), helperCopy);
  const planFile = path.join(updatesDir(), 'update-plan.json');
  const full = Object.assign(
    {
      exeName: exeName(),
      installDir: installDir(),
      userDataDir: ParadoxApi.appPath('userData'),
      healthFile: path.join(updatesDir(), 'health.json'),
      healthToken:
        Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
      stateFile: updateStateFile(),
      logFile: path.join(ParadoxApi.appPath('userData'), 'paradox.log'),
      waitPid: process.pid,
      previousVersion: ParadoxApi.appVersion(),
      /* Relaunch with the same flags the user launched with
         (e.g. --no-sandbox, --disable-gpu), minus one-shot
         test/screenshot switches. */
      launchArgs: process.argv
        .slice(1)
        .filter(
          (x) =>
            !x.startsWith('--paradox-update-health=') &&
            x !== '--smoke-test' &&
            !x.startsWith('--screenshot')
        )
    },
    plan
  );
  fs.writeFileSync(planFile, JSON.stringify(full, null, 2));
  return { helperCopy, planFile };
}
function spawnHelper(runnerExe, helperCopy, planFile) {
  const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' });
  const child = spawn(runnerExe, [helperCopy, '--plan', planFile], {
    detached: true,
    stdio: 'ignore',
    env
  });
  child.unref();
  logLine('update helper spawned runner=' + runnerExe);
  setTimeout(() => ParadoxApi.quitApp(), 400);
}
function flatpakHostInstall(bundlePath) {
  return new Promise((resolve) => {
    const { execFile } = require('child_process');
    execFile(
      'flatpak-spawn',
      [
        '--host',
        'flatpak',
        'install',
        '--user',
        '-y',
        '--noninteractive',
        bundlePath
      ],
      { timeout: 300000 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          error: err ? String(stderr || stdout || err.message) : null
        });
      }
    );
  });
}
async function flatpakApply(bundlePath, version, isRollback) {
  const res = await flatpakHostInstall(bundlePath);
  if (!res.ok) {
    ParadoxApi.showItemInFolder(bundlePath);
    return {
      ok: false,
      error: tr(
        'Flatpakの自動適用にはホスト権限が必要です。次のコマンドで適用できます：'
      ),
      guide: 'flatpak install --user ' + bundlePath
    };
  }
  /* Rotate the kept bundles: one previous generation. */
  const current = path.join(updatesDir(), 'flatpak-current.flatpak');
  const previous = path.join(updatesDir(), 'flatpak-previous.flatpak');
  const state = readUpdateState();
  try {
    if (!isRollback && fs.existsSync(current)) {
      fs.copyFileSync(current, previous);
    }
    if (isRollback && fs.existsSync(current)) {
      const swap = path.join(updatesDir(), 'flatpak-swap.flatpak');
      fs.copyFileSync(current, swap);
      fs.copyFileSync(bundlePath, current);
      fs.copyFileSync(swap, previous);
      fs.rmSync(swap, { force: true });
    } else {
      fs.copyFileSync(bundlePath, current);
    }
  } catch (_e) {
    /* bundle bookkeeping is best effort */
  }
  fs.mkdirSync(updatesDir(), { recursive: true });
  fs.writeFileSync(
    updateStateFile(),
    JSON.stringify(
      {
        currentVersion: version,
        previousVersion: isRollback
          ? state.currentVersion || ParadoxApi.appVersion()
          : ParadoxApi.appVersion(),
        updatedAt: new Date().toISOString(),
        rolledBack: !!isRollback
      },
      null,
      2
    )
  );
  try {
    fs.rmSync(stagedFile(), { force: true });
  } catch (_e) {
    /* ignore */
  }
  const { spawn: spawnChild } = require('child_process');
  const child = spawnChild(
    'flatpak-spawn',
    ['--host', 'flatpak', 'run', 'org.paradox.browser'],
    { detached: true, stdio: 'ignore' }
  );
  child.unref();
  setTimeout(() => ParadoxApi.quitApp(), 400);
  return { ok: true, restarting: true };
}
ParadoxApi.ipcHandle('paradox:update-apply', async () => {
  try {
    const staged = readStaged();
    if (!staged) return { ok: false, error: tr('適用できる更新がありません') };
    if (updatePlatformKey() === 'flatpak') {
      if (!staged.bundlePath || !fs.existsSync(staged.bundlePath)) {
        return { ok: false, error: tr('適用できる更新がありません') };
      }
      return await flatpakApply(staged.bundlePath, staged.version, false);
    }
    if (!ParadoxApi.isPackaged() || !installDir()) {
      return {
        ok: false,
        error: tr('開発版では自動更新を適用できません')
      };
    }
    if (
      !staged.stagingRoot ||
      !fs.existsSync(path.join(staged.stagingRoot, exeName()))
    ) {
      return { ok: false, error: tr('適用できる更新がありません') };
    }
    const { helperCopy, planFile } = writeHelperPlan({
      mode: 'apply',
      version: staged.version,
      stagingDir: staged.stagingRoot
    });
    spawnHelper(path.join(staged.stagingRoot, exeName()), helperCopy, planFile);
    return { ok: true, restarting: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});
ParadoxApi.ipcHandle('paradox:update-rollback', async () => {
  try {
    const state = readUpdateState();
    if (updatePlatformKey() === 'flatpak') {
      const previous = path.join(updatesDir(), 'flatpak-previous.flatpak');
      if (!fs.existsSync(previous)) {
        return { ok: false, error: tr('戻せる旧版がありません') };
      }
      return await flatpakApply(previous, state.previousVersion || '', true);
    }
    if (!ParadoxApi.isPackaged() || !installDir()) {
      return { ok: false, error: tr('開発版では自動更新を適用できません') };
    }
    const backup = installDir() + '.paradox-backup';
    if (!fs.existsSync(path.join(backup, exeName()))) {
      return { ok: false, error: tr('戻せる旧版がありません') };
    }
    const { helperCopy, planFile } = writeHelperPlan({
      mode: 'rollback',
      version: state.previousVersion || ''
    });
    spawnHelper(path.join(backup, exeName()), helperCopy, planFile);
    return { ok: true, restarting: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

/* Healthy-start marker for the update helper: when launched
   with --paradox-update-health=<token>, write the token to
   userData/updates/health.json once the renderer has loaded.
   The helper rolls back if this never appears. Also drop staged
   copies a completed update left behind (the helper ran from
   the staged executable, so it could not delete it itself). */
function noteHealthyStart() {
  const arg = process.argv.find((a) =>
    a.startsWith('--paradox-update-health=')
  );
  if (!arg) return;
  try {
    fs.mkdirSync(updatesDir(), { recursive: true });
    fs.writeFileSync(
      path.join(updatesDir(), 'health.json'),
      JSON.stringify({
        token: arg.slice('--paradox-update-health='.length),
        version: ParadoxApi.appVersion(),
        at: new Date().toISOString()
      })
    );
    logLine('update health marker written version=' + ParadoxApi.appVersion());
  } catch (_e) {
    /* best effort */
  }
}
function cleanupStagedUpdates() {
  /* Only after an update actually landed (health launch) or the
     staged version is no longer newer: a downloaded update the
     user has not applied yet must survive restarts. */
  const staged = readStaged();
  const justUpdated = process.argv.some((x) =>
    x.startsWith('--paradox-update-health=')
  );
  if (
    staged &&
    !justUpdated &&
    Update.compareVersions(staged.version, ParadoxApi.appVersion()) > 0
  ) {
    return;
  }
  try {
    for (const name of fs.readdirSync(updatesDir())) {
      if (name.startsWith('staging-')) {
        originalFs.rmSync(path.join(updatesDir(), name), {
          recursive: true,
          force: true
        });
      }
    }
    fs.rmSync(stagedFile(), { force: true });
  } catch (_e) {
    /* no updates dir yet */
  }
}

/* ---------- help / feedback sending ----------
   The contact dialog collects kind, body, an optional image
   and a required reply address. Environment info (version, OS,
   Electron/Chromium, locale) is attached automatically; no
   browsing data of any kind is included, which the dialog says
   out loud. Delivery: POST /v1/feedback on the configured
   update/sync server (the server queues it and, when SMTP is
   configured there, mails it to paradoxbrowser@gmail.com).
   With no server configured, fall back to a mail draft in the
   user's mail client addressed to paradoxbrowser@gmail.com,
   saving any image into Downloads for manual attaching. */
const FEEDBACK_KINDS = ['bug', 'request', 'question', 'other'];
ParadoxApi.ipcHandle('paradox:feedback-send', async (_e, req) => {
  const r = req || {};
  const kind = FEEDBACK_KINDS.includes(r.kind) ? r.kind : 'other';
  const body = String(r.body || '').trim();
  const replyTo = String(r.replyTo || '').trim();
  if (!body) return { ok: false, error: tr('本文を入力してください') };
  if (body.length > 10000) return { ok: false, error: tr('本文が長すぎます') };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) {
    return { ok: false, error: tr('返信用メールアドレスを入力してください') };
  }
  let image = null;
  if (r.image && r.image.dataBase64) {
    const mime = String(r.image.mime || '');
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) {
      return { ok: false, error: tr('画像はPNG／JPEG／WebP／GIFのみです') };
    }
    if (String(r.image.dataBase64).length > 7 * 1024 * 1024) {
      return { ok: false, error: tr('画像は5MBまでです') };
    }
    image = {
      name: path.basename(String(r.image.name || 'image')).slice(0, 120),
      mime,
      dataBase64: String(r.image.dataBase64)
    };
  }
  const env = {
    version: ParadoxApi.appVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: ENGINE.electron,
    chrome: ENGINE.chrome,
    locale: ParadoxApi.appLocale(),
    language: I18n.getLanguage ? I18n.getLanguage() : ''
  };
  const serverUrl =
    readUpdateConfig().serverUrl || readSyncConfig().serverUrl || '';
  if (serverUrl) {
    try {
      const res = await fetch(
        Sync.normalizeServerUrl(serverUrl) + '/v1/feedback',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind, body, replyTo, env, image })
        }
      );
      if (!res.ok) throw new Error('HTTP ' + res.status);
      logLine('feedback sent via server kind=' + kind);
      return { ok: true, via: 'server' };
    } catch (err) {
      return {
        ok: false,
        error:
          tr('送信に失敗しました：') + ((err && err.message) || String(err))
      };
    }
  }
  let imagePath = null;
  if (image) {
    try {
      const ext = image.mime.split('/')[1].replace('jpeg', 'jpg');
      let dir = ParadoxApi.appPath('userData');
      try {
        dir = ParadoxApi.appPath('downloads');
      } catch (_e) {
        /* keep userData */
      }
      imagePath = path.join(dir, 'paradox-feedback-' + Date.now() + '.' + ext);
      fs.writeFileSync(imagePath, Buffer.from(image.dataBase64, 'base64'));
      ParadoxApi.showItemInFolder(imagePath);
    } catch (_e) {
      imagePath = null;
    }
  }
  const kindLabel = {
    bug: tr('不具合'),
    request: tr('要望'),
    question: tr('質問'),
    other: tr('その他')
  }[kind];
  const subject = encodeURIComponent(
    'ParadoX ' + kindLabel + ' ' + ParadoxApi.appVersion()
  );
  const mailBody = encodeURIComponent(
    body +
      '\n\n' +
      tr('返信先：') +
      replyTo +
      (imagePath ? '\n' + tr('添付画像：') + path.basename(imagePath) : '') +
      '\n\n---\nParadoX ' +
      env.version +
      '\nOS: ' +
      env.platform +
      ' ' +
      env.arch +
      '\nElectron: ' +
      env.electron +
      '\nChromium: ' +
      env.chrome
  );
  await ParadoxApi.openExternal(
    'mailto:paradoxbrowser@gmail.com?subject=' + subject + '&body=' + mailBody
  );
  logLine('feedback mail draft opened kind=' + kind);
  return { ok: true, via: 'mailto', imagePath };
});

/* ---------- Muse side panel ----------
   muse.ai in a docked view on the normal-mode main session,
   so its login persists. No official API exists, so context
   handoff is copy-to-clipboard (current URL / selected text)
   for the user to paste; nothing is sent automatically. */
function ensureMuseView() {
  if (museView && !ParadoxApi.isTabDestroyed(museView)) return museView;
  const partition = 'persist:paradox-normal';
  const ses = ParadoxApi.getSession(partition);
  configureSession(partition, ses);
  const allowWebAuthn = (permission) =>
    /webauthn|publickey/i.test(String(permission || ''));
  ParadoxApi.setPermissionPolicy(ses, allowWebAuthn);
  museView = ParadoxApi.createTabView({
    session: ses,
    preload: path.join(__dirname, 'preload-view.js'),
    additionalArguments: [
      '--paradox-mode=normal',
      '--paradox-version=' + ParadoxApi.appVersion(),
      '--paradox-identity-ua=' + IDENTITY.userAgent,
      '--paradox-electron-ua=' + ELECTRON_UA
    ]
  });
  const wc = museView;
  attachContextMenu(wc, null);
  ParadoxApi.onTabEvent(wc, 'before-input-event', (event, input) => {
    if (handleOverlayInput(wc, event, input)) return;
    if (input.type !== 'keyDown' || shortcutCapture) return;
    const action = shortcutAction(input, shortcutOverrides);
    if (action) {
      event.preventDefault();
      send('paradox:shortcut', action);
    }
  });
  ParadoxApi.setTabWindowOpenHandler(wc, ({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      send('paradox:open-tab', { fromTabId: null, url });
    } else {
      ParadoxApi.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  ParadoxApi.onTabEvent(wc, 'will-navigate', (event, url) => {
    if (!/^(https?|about|data):/i.test(url)) {
      event.preventDefault();
      ParadoxApi.openExternal(url).catch(() => {});
      return;
    }
    setTabUserAgent(wc, url);
  });
  ParadoxApi.onTabEvent(
    wc,
    'did-start-navigation',
    (_event, url, _inPlace, isMainFrame) => {
      if (isMainFrame) setTabUserAgent(wc, url);
    }
  );
  ParadoxApi.onTabEvent(wc, 'did-navigate', (_event, url) =>
    noteTabHost(wc, url)
  );
  ParadoxApi.addViewToWindow(win, museView);
  viewOrderDirty = true;
  ParadoxApi.navigate(wc, MUSE_URL).catch(() => {});
  logLine('muse panel view created');
  return museView;
}
ParadoxApi.ipcHandle('paradox:muse-panel', (_e, req) => {
  const r = req || {};
  musePanel.open = r.open === true;
  if (Number(r.width) > 0) {
    musePanel.width = Math.max(280, Math.min(900, Math.round(r.width)));
  }
  if (musePanel.open && win) ensureMuseView();
  layoutViews();
  return { open: musePanel.open, width: musePanel.width };
});
ParadoxApi.ipcHandle('paradox:muse-reload', () => {
  if (museView && !ParadoxApi.isTabDestroyed(museView)) {
    ParadoxApi.reloadTab(museView);
  }
  return true;
});
ParadoxApi.ipcHandle('paradox:muse-context', async () => {
  const view = visibleTabId ? views.get(visibleTabId) : null;
  if (!view || ParadoxApi.isTabDestroyed(view)) return null;
  const wc = view;
  let selection = '';
  try {
    selection = await ParadoxApi.executeInTab(
      wc,
      'String(window.getSelection ? window.getSelection() : "").slice(0, 4000)',
      true
    );
  } catch (_e) {
    selection = '';
  }
  return {
    url: ParadoxApi.tabUrl(wc),
    title: ParadoxApi.tabTitle(wc),
    selection
  };
});

/* Extract readable page text for the AI panel. Normal mode only:
   secret/temp page content is never read for AI, even on request. */
ParadoxApi.ipcHandle('paradox:ai-page-text', async (_e, tabId) => {
  const view = views.get(tabId);
  if (!view || viewModes.get(tabId) !== 'normal') return null;
  const wc = view;
  if (!/^https?:/i.test(ParadoxApi.tabUrl(wc))) return null;
  try {
    const text = await ParadoxApi.executeInTab(
      wc,
      `(document.body ? document.body.innerText : '').slice(0, 12000)`,
      true
    );
    return {
      title: ParadoxApi.tabTitle(wc),
      url: ParadoxApi.tabUrl(wc),
      text: String(text || '')
    };
  } catch (_e) {
    return null;
  }
});

/* One AI chat round-trip. The renderer sends the conversation (and,
   only when the user pressed send with attachment on in normal mode,
   the page text). The API key is decrypted here and never leaves
   this process except in the provider request itself. */
ParadoxApi.ipcHandle('paradox:ai-chat', async (_e, req) => {
  const r = req || {};
  const provider = validProvider(r.provider) || 'openai';
  const data = readAiKeys();
  const apiKey = decryptApiKey(data.keys[provider]);
  if (!apiKey) return { ok: false, error: 'no-api-key' };
  const built = Ai.buildAiRequest({
    provider,
    apiKey,
    model: r.model,
    endpoint: r.endpoint,
    messages: r.messages,
    page: r.page || null
  });
  if (built.error) return { ok: false, error: built.error };
  try {
    const res = await fetch(built.url, {
      method: 'POST',
      headers: built.headers,
      body: JSON.stringify(built.body),
      signal: AbortSignal.timeout(90000)
    });
    let json = null;
    try {
      json = await res.json();
    } catch (_e) {
      /* non-JSON error */
    }
    if (!res.ok) {
      return {
        ok: false,
        error: Ai.aiErrorMessage(provider, res.status, json)
      };
    }
    const text = Ai.parseAiResponse(provider, json);
    if (!text)
      return { ok: false, error: tr('AIの応答を読み取れませんでした') };
    return { ok: true, text };
  } catch (err) {
    logLine(
      'ai chat failed provider=' +
        provider +
        ' ' +
        ((err && err.name) || 'error')
    );
    return { ok: false, error: tr('AIへの接続に失敗しました（ネットワーク）') };
  }
});

/* ---------- on-device translation (page + PDF) ----------
   Engine: Bergamot / Firefox Translations (src/translate.js,
   MPL-2.0), models downloaded on first use from Mozilla's
   registry into userData/translation-models and reused offline.
   Page/PDF text never leaves the device. PDF text extraction
   and the translated-PDF viewer come from Pararel
   (src/pdf-extract.js, src/renderer/pdf-overlay.*) through the
   Pararel PDF-viewer API (src/pdf-viewer-api.mjs); PDF.js is
   Apache-2.0. See src/translation/NOTICE.md and
   src/pdf/NOTICE.md. */
const Translate = require('./translate');
const PdfExtract = require('./pdf-extract');

let translationEngine = null;
function engine() {
  if (!translationEngine) {
    translationEngine = new Translate.TranslationEngine({
      userDataDir: ParadoxApi.appPath('userData'),
      onProgress: (p) => {
        if (p.phase === 'downloading') {
          send('paradox:translate-progress', {
            type: 'downloading',
            message: tr('翻訳モデルをダウンロード中…')
          });
          if (pdfJob) {
            sendPdfOverlay({
              type: 'status',
              jobId: pdfJob.id,
              text: tr('翻訳モデルをダウンロード中…')
            });
          }
        }
      }
    });
  }
  return translationEngine;
}

function translateErrorMessage(err) {
  if (err && err.code === 'unsupported-pair')
    return tr('対応していない言語ペアです');
  logLine(
    'translate failed: ' + String((err && err.message) || err).slice(0, 300)
  );
  return tr('翻訳できませんでした');
}

/* --- PDF viewer overlay --- */
let pdfOverlayView = null;
let pdfOverlayReady = null;
let pdfJob = null; // {id, tabId, url, fileName, bytes, cancelled, ...}
let pdfJobSeq = 0;

function pdfOverlayVisible() {
  return !!(
    pdfJob &&
    pdfOverlayView &&
    !ParadoxApi.isTabDestroyed(pdfOverlayView) &&
    visibleTabId === pdfJob.tabId
  );
}

function sendPdfOverlay(msg) {
  if (pdfOverlayView && !ParadoxApi.isTabDestroyed(pdfOverlayView)) {
    ParadoxApi.sendToTab(pdfOverlayView, 'paradox:pdf-overlay-render', msg);
  }
}

function ensurePdfOverlayView() {
  if (pdfOverlayView && !ParadoxApi.isTabDestroyed(pdfOverlayView)) {
    return pdfOverlayReady;
  }
  pdfOverlayView = ParadoxApi.createTabView({
    preload: path.join(__dirname, 'preload-pdf.js')
  });
  const wc = pdfOverlayView;
  ParadoxApi.onTabEvent(wc, 'before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault();
      closePdfJob();
      return;
    }
    if (handleOverlayInput(wc, event, input)) return;
    if (input.type !== 'keyDown' || shortcutCapture) return;
    const action = shortcutAction(input, shortcutOverrides);
    if (action) {
      event.preventDefault();
      send('paradox:shortcut', action);
    }
  });
  ParadoxApi.setTabWindowOpenHandler(wc, () => ({ action: 'deny' }));
  ParadoxApi.addViewToWindow(win, pdfOverlayView);
  viewOrderDirty = true;
  pdfOverlayReady = new Promise((resolve) => {
    ParadoxApi.onceTabEvent(wc, 'did-finish-load', () => resolve(true));
    setTimeout(() => resolve(true), 5000);
  });
  ParadoxApi.loadTabFile(
    pdfOverlayView,
    path.join(__dirname, 'renderer', 'pdf-overlay.html')
  ).catch(() => {});
  layoutViews();
  return pdfOverlayReady;
}

function closePdfJob() {
  if (!pdfJob) return false;
  pdfJob.cancelled = true;
  const id = pdfJob.id;
  pdfJob = null;
  sendPdfOverlay({ type: 'close', jobId: id });
  layoutViews();
  return true;
}

function pdfLabels() {
  return {
    zoomIn: tr('拡大'),
    zoomOut: tr('縮小'),
    thumbnails: tr('サムネイル'),
    outline: tr('目次'),
    fitWidth: tr('幅に合わせる'),
    fitPage: tr('全体を表示'),
    rotate: tr('回転'),
    download: tr('ダウンロード'),
    print: tr('印刷'),
    more: tr('その他'),
    annotate: tr('注釈'),
    undo: tr('元に戻す'),
    redo: tr('やり直す'),
    previousPage: tr('前のページ'),
    nextPage: tr('次のページ'),
    pageTitle: tr('ページ'),
    properties: tr('プロパティ'),
    close: tr('閉じる'),
    noOutline: tr('目次はありません'),
    find: tr('検索'),
    findNoResults: tr('検索結果はありません'),
    propFileName: tr('ファイル名'),
    propTitle: tr('タイトル'),
    propAuthor: tr('作者'),
    propPages: tr('ページ数'),
    propPageSize: tr('ページサイズ'),
    translating: tr('翻訳中…'),
    progress: tr('{done} / {total} ページ'),
    truncated: tr('一部だけ翻訳しました'),
    failed: tr('翻訳できませんでした')
  };
}

function pdfFileName(url, disposition) {
  const fromHeader = PdfExtract.contentDispositionFilename(disposition);
  if (fromHeader) return fromHeader;
  try {
    const name = decodeURIComponent(
      new URL(url).pathname.split('/').filter(Boolean).pop() || ''
    );
    if (name) return name.slice(0, 200);
  } catch (_e) {
    /* fall through */
  }
  return 'PDF';
}

/* Fetch the PDF bytes the way the tab itself would (same
   session, so cookies/login apply). Local files are read from
   disk; data: PDFs are decoded inline. */
async function fetchPdfBytes(view, url) {
  if (/^file:/i.test(url)) {
    const { fileURLToPath } = require('url');
    const buf = fs.readFileSync(fileURLToPath(url));
    return { buffer: buf, disposition: '' };
  }
  if (/^data:application\/pdf/i.test(url)) {
    const comma = url.indexOf(',');
    const meta = url.slice(0, comma);
    const data = url.slice(comma + 1);
    const buffer = /;base64/i.test(meta)
      ? Buffer.from(data, 'base64')
      : Buffer.from(decodeURIComponent(data), 'utf8');
    return { buffer, disposition: '' };
  }
  const ses = ParadoxApi.sessionOfTab(view);
  const res = await ParadoxApi.fetchInSession(ses, url, {
    credentials: 'include'
  });
  if (!res.ok) throw new Error('PDF fetch HTTP ' + res.status);
  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    buffer,
    disposition: res.headers.get('content-disposition') || ''
  };
}

async function runPdfTranslation(tab, url, target) {
  const view = views.get(tab.id);
  if (!view || ParadoxApi.isTabDestroyed(view)) return;
  const job = {
    id: ++pdfJobSeq,
    tabId: tab.id,
    url,
    cancelled: false,
    bytes: null,
    fileName: 'PDF',
    currentPage: 1,
    zoom: 100,
    totalPages: 0,
    translated: true
  };
  pdfJob = job;
  try {
    const { buffer, disposition } = await fetchPdfBytes(view, url);
    if (job.cancelled) return;
    if (buffer.length > PdfExtract.MAX_PDF_BYTES) {
      throw Object.assign(new Error('too large'), { code: 'too-large' });
    }
    if (!PdfExtract.isPdfBytes(buffer)) {
      throw Object.assign(new Error('not pdf'), { code: 'not-pdf' });
    }
    job.bytes = buffer;
    job.fileName = pdfFileName(url, disposition);
    await ensurePdfOverlayView();
    if (job.cancelled) return;
    layoutViews();
    sendPdfOverlay({
      type: 'open',
      jobId: job.id,
      bytes: new Uint8Array(buffer),
      fileName: job.fileName,
      labels: pdfLabels(),
      translated: true
    });
    ParadoxApi.focusTab(pdfOverlayView);
    let source = '';
    let sawText = false;
    const result = await PdfExtract.extractPdfPages(buffer, {
      isCancelled: () => job.cancelled,
      onPage: async (page, totalPages, paragraphs, pageSize) => {
        if (job.cancelled) return;
        job.totalPages = totalPages;
        const texts = paragraphs.map((p) => p.text);
        if (!source) {
          source = Translate.detectLanguage(texts.join('\n'), '');
          if (source && source === target) {
            throw Object.assign(new Error('same language'), {
              code: 'same-language'
            });
          }
        }
        if (texts.some((t) => t.trim())) sawText = true;
        let blocks = paragraphs.map((p) => ({ ...p }));
        if (source && texts.length) {
          const translated = await engine().translateSegments(
            source,
            target,
            texts
          );
          blocks = paragraphs.map((p, i) => ({
            ...p,
            text: Translate.preserveWhitespace(p.text, translated[i] || '')
          }));
        }
        if (job.cancelled) return;
        sendPdfOverlay({
          type: 'page',
          jobId: job.id,
          page,
          totalPages,
          pageWidth: pageSize.width,
          pageHeight: pageSize.height,
          blocks
        });
      }
    });
    if (job.cancelled) return;
    if (!sawText) {
      throw Object.assign(new Error('no text'), { code: 'no-text' });
    }
    sendPdfOverlay({
      type: 'done',
      jobId: job.id,
      truncated: !!result.truncated
    });
  } catch (err) {
    if (job.cancelled) return;
    const messages = {
      'not-pdf': tr('PDFではありません'),
      'too-large': tr('PDFが大きすぎます'),
      'no-text': tr('テキストがありません'),
      'same-language': tr('翻訳先と同じ言語です')
    };
    send('paradox:translate-progress', {
      type: 'error',
      message: messages[err && err.code] || translateErrorMessage(err)
    });
    if (pdfJob === job) closePdfJob();
  }
}

ParadoxApi.ipcOn('paradox:pdf-overlay-event', (_e, ev) => {
  if (!pdfJob || !ev) return;
  if (ev.type === 'state') {
    pdfJob.currentPage = ev.currentPage || pdfJob.currentPage;
    pdfJob.zoom = ev.zoom || pdfJob.zoom;
    pdfJob.totalPages = ev.totalPages || pdfJob.totalPages;
  } else if (ev.type === 'download' && pdfJob.bytes) {
    const job = pdfJob;
    (async () => {
      const picked = await ParadoxApi.showSaveDialog(win, {
        defaultPath: job.fileName
      });
      if (picked && !picked.canceled && picked.filePath) {
        fs.writeFileSync(picked.filePath, job.bytes);
      }
    })().catch(() => {});
  } else if (ev.type === 'print' && pdfOverlayView) {
    ParadoxApi.printTab(pdfOverlayView).then(() => {
      sendPdfOverlay({ type: 'print-done', jobId: pdfJob && pdfJob.id });
    });
  }
});

/* --- web page translation --- */
const pageTranslateJobs = new Map(); // tabId -> {cancelled, url}

/* Collect translatable blocks in the page. Blocks are leaf-ish
   elements; each block's text nodes become slots (plain /
   inline element / protected code) so the translation can be
   distributed back over them. Originals are kept in the page
   for restore. */
const PAGE_COLLECT_SCRIPT = `(function () {
  if (window.__paradoxTranslate) return { already: true };
  var BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,td,th,blockquote,figcaption,dt,dd,summary,caption';
  var SKIP = 'script,style,noscript,code,pre,kbd,samp,textarea,input,select,svg,math';
  var INLINE = 'a,em,strong,b,i,small,sup,sub,mark,abbr,cite,q,span';
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    var s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden';
  }
  var candidates = Array.from(document.querySelectorAll(BLOCKS));
  var blocks = [];
  var stored = [];
  for (var el of candidates) {
    if (blocks.length >= 1200) break;
    if (el.closest(SKIP) || el.isContentEditable) continue;
    if (el.querySelector(BLOCKS)) continue;
    if (!visible(el)) continue;
    var slots = [];
    var nodes = [];
    var inlineId = 0;
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      var parent = node.parentElement;
      if (!parent || parent.closest(SKIP)) {
        if (parent && parent.closest('code,kbd,samp')) {
          slots.push({ kind: 'protected', id: inlineId++, text: node.nodeValue });
          nodes.push(node);
        }
        continue;
      }
      var inlineEl = parent === el ? null : parent.closest(INLINE);
      if (inlineEl && el.contains(inlineEl)) {
        var existing = slots.find(function (s) { return s.el === inlineEl; });
        if (existing) {
          existing.text += node.nodeValue;
          existing.nodes.push(node);
          continue;
        }
        var slot = { kind: 'inline', id: inlineId++, text: node.nodeValue, el: inlineEl, nodes: [node] };
        slots.push(slot);
        nodes.push(node);
      } else {
        slots.push({ kind: 'plain', text: node.nodeValue });
        nodes.push(node);
      }
    }
    var text = slots.map(function (s) { return s.text; }).join(' ').replace(/\\s+/g, ' ').trim();
    if (text.length < 2) continue;
    if (!/[\\p{L}]/u.test(text)) continue;
    var rect = el.getBoundingClientRect();
    var fixed = false;
    for (var a = el; a; a = a.parentElement) {
      if (getComputedStyle(a).position === 'fixed') { fixed = true; break; }
    }
    stored.push({
      nodes: nodes,
      originals: nodes.map(function (n) { return n.nodeValue; }),
      slots: slots
    });
    blocks.push({
      text: text,
      slots: slots.map(function (s) {
        return { kind: s.kind, id: s.id == null ? null : s.id, text: s.text };
      }),
      pos: [rect.top + scrollY, rect.bottom + scrollY, fixed ? 1 : 0]
    });
  }
  window.__paradoxTranslate = { blocks: stored, title: document.title };
  return {
    lang: document.documentElement.lang || '',
    title: document.title || '',
    viewTop: scrollY,
    viewBottom: scrollY + innerHeight,
    blocks: blocks
  };
})()`;

const PAGE_APPLY_SCRIPT = (payload) =>
  `(function () {
  var state = window.__paradoxTranslate;
  if (!state) return false;
  var items = ${JSON.stringify(payload)};
  for (var item of items) {
    var block = state.blocks[item.index];
    if (!block) continue;
    var slotNodeIndex = 0;
    var results = item.results || [];
    for (var i = 0; i < block.slots.length; i++) {
      var slot = block.slots[i];
      var value = results[i];
      var slotNodes = slot.nodes || [block.nodes[slotNodeIndex]];
      slotNodeIndex += slotNodes.length;
      if (value == null) continue;
      slotNodes.forEach(function (n, j) {
        n.nodeValue = j === 0 ? value : '';
      });
    }
  }
  return true;
})()`;

const PAGE_RESTORE_SCRIPT = `(function () {
  var state = window.__paradoxTranslate;
  if (!state) return false;
  for (var block of state.blocks) {
    block.nodes.forEach(function (n, i) { n.nodeValue = block.originals[i]; });
  }
  if (state.title) document.title = state.title;
  delete window.__paradoxTranslate;
  return true;
})()`;

async function runPageTranslation(tab, url, target) {
  const view = views.get(tab.id);
  if (!view || ParadoxApi.isTabDestroyed(view)) return;
  const job = { cancelled: false, url };
  pageTranslateJobs.set(tab.id, job);
  try {
    const collected = await ParadoxApi.executeInTab(
      view,
      PAGE_COLLECT_SCRIPT,
      true
    );
    if (job.cancelled) return;
    if (!collected || collected.already || !collected.blocks.length) {
      pageTranslateJobs.delete(tab.id);
      send('paradox:translate-progress', {
        type: 'error',
        message: tr('テキストがありません')
      });
      return;
    }
    const sample = collected.blocks
      .slice(0, 40)
      .map((b) => b.text)
      .join('\n');
    const source = Translate.detectLanguage(sample, collected.lang);
    if (!source || source === target) {
      await ParadoxApi.executeInTab(view, PAGE_RESTORE_SCRIPT, true).catch(
        () => {}
      );
      pageTranslateJobs.delete(tab.id);
      send('paradox:translate-progress', {
        type: 'error',
        message: tr('翻訳先と同じ言語です')
      });
      return;
    }
    send('paradox:translate-progress', {
      type: 'translating',
      message: tr('翻訳中…')
    });
    const segments = collected.blocks.map((b) => b.text);
    const positions = collected.blocks.map((b) => b.pos);
    let remaining = Translate.prioritizeIndices(
      segments.map((_, i) => i),
      positions,
      collected.viewTop,
      collected.viewBottom
    );
    while (remaining.length && !job.cancelled) {
      const chunk = Translate.takeChunk(remaining, segments, 4000, 24);
      remaining = remaining.slice(chunk.length);
      /* Block text plus each inline element's own text, so links
         can be wrapped back into the translated sentence. */
      const inlineJobs = [];
      for (const idx of chunk) {
        for (const slot of collected.blocks[idx].slots) {
          if (slot.kind === 'inline' && slot.text.trim().length >= 2) {
            inlineJobs.push({ idx, slot });
          }
        }
      }
      const [translated, inlineTranslated] = await Promise.all([
        engine().translateSegments(
          source,
          target,
          chunk.map((i) => segments[i])
        ),
        inlineJobs.length
          ? engine().translateSegments(
              source,
              target,
              inlineJobs.map((j) => j.slot.text.trim())
            )
          : Promise.resolve([])
      ]);
      if (job.cancelled) return;
      const inlineByBlock = new Map();
      inlineJobs.forEach((j, k) => {
        if (!inlineByBlock.has(j.idx)) inlineByBlock.set(j.idx, []);
        inlineByBlock.get(j.idx).push({
          id: j.slot.id,
          text: j.slot.text,
          translated: inlineTranslated[k] || ''
        });
      });
      const payload = chunk.map((idx, k) => {
        const wrapped = Translate.wrapInlineTranslations(
          Translate.fixProperNounMistranslations(
            translated[k] || '',
            segments[idx]
          ),
          inlineByBlock.get(idx) || []
        );
        const distributed = Translate.distributeMarkedText(
          wrapped,
          collected.blocks[idx].slots
        );
        return { index: idx, results: distributed.results };
      });
      await ParadoxApi.executeInTab(
        view,
        PAGE_APPLY_SCRIPT(payload),
        true
      ).catch(() => {});
    }
    if (!job.cancelled) {
      send('paradox:translate-progress', { type: 'done' });
    }
  } catch (err) {
    if (!job.cancelled) {
      send('paradox:translate-progress', {
        type: 'error',
        message: translateErrorMessage(err)
      });
    }
  }
}

/* One entry point for the menu's 翻訳 action: PDFs go to the
   translated-PDF viewer, everything else is translated in
   place. Pressing it again restores the original. */
ParadoxApi.ipcHandle('paradox:translate', async (_e, tab, targetLang) => {
  if (!tab || !tab.id) return { ok: false };
  const view = views.get(tab.id);
  if (!view || ParadoxApi.isTabDestroyed(view)) return { ok: false };
  const url = ParadoxApi.tabUrl(view);
  if (!/^(https?|file|data):/i.test(url)) return { ok: false };
  if (pdfJob && pdfJob.tabId === tab.id) {
    closePdfJob();
    return { ok: true, restored: true };
  }
  if (pageTranslateJobs.has(tab.id)) {
    const job = pageTranslateJobs.get(tab.id);
    job.cancelled = true;
    pageTranslateJobs.delete(tab.id);
    await ParadoxApi.executeInTab(view, PAGE_RESTORE_SCRIPT, true).catch(
      () => {}
    );
    return { ok: true, restored: true };
  }
  const target =
    Translate.normalizeLang(targetLang) ||
    Translate.normalizeLang(I18n.getLanguage ? I18n.getLanguage() : 'ja') ||
    'ja';
  if (PdfExtract.isPdfUrl(url)) {
    runPdfTranslation(tab, url, target).catch(() => {});
  } else {
    runPageTranslation(tab, url, target).catch(() => {});
  }
  return { ok: true, started: true };
});

/* ---------- extension IPC ----------
   Install is always explicit: a file the user picks, or a Hub
   entry the user taps 入れる on. Both stage first and show the
   confirmation screen before anything is enabled. Nothing is
   fetched from the Web Store. */
ParadoxApi.ipcHandle('paradox:ext-list', () => extensionListForRenderer());

/* Pick -> stage -> confirmation screen (name / permissions /
   target sites) -> 追加する commits and loads, キャンセル
   discards the staged copy. Nothing is enabled before that. */
ParadoxApi.ipcHandle('paradox:ext-install', async (_e, kind) => {
  const isFolder = kind === 'folder';
  const res = await ParadoxApi.showOpenDialog(win, {
    title: isFolder
      ? tr('拡張機能フォルダを選ぶ（manifest.jsonのあるフォルダ）')
      : tr('拡張機能のzip / CRXファイルを選ぶ'),
    properties: isFolder ? ['openDirectory'] : ['openFile'],
    filters: isFolder
      ? []
      : [{ name: tr('拡張機能'), extensions: ['zip', 'crx'] }]
  });
  if (res.canceled || !res.filePaths.length) {
    return { ok: false, canceled: true, list: extensionListForRenderer() };
  }
  try {
    discardPendingExtInstalls();
    const prepared = Ext.prepareInstall(userDataDir(), res.filePaths[0]);
    return {
      ok: true,
      pending: pendingExtPayload(prepared),
      list: extensionListForRenderer()
    };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    logLine('extension install failed error=' + message);
    return { ok: false, error: message, list: extensionListForRenderer() };
  }
});

function pendingExtPayload(prepared) {
  const token = crypto.randomBytes(12).toString('hex');
  pendingExtInstalls.set(token, prepared);
  logLine(
    'extension install pending id=' + prepared.id + ' source=' + prepared.source
  );
  return {
    token,
    name: prepared.info.name,
    version: prepared.info.version,
    description: prepared.info.description,
    permissions: prepared.info.permissions,
    sites: prepared.info.sites,
    warnings: prepared.info.warnings,
    isUpdate: prepared.isUpdate,
    icon: extensionIconDataUrl(prepared.manifestRoot, prepared.info.iconPath)
  };
}

/* ParadoX Hub: list published extensions from the registry
   (default GitHub Pages, overridable in advanced settings),
   annotated against what is already installed. A failed fetch
   only fails this list, never the dialog around it. */
ParadoxApi.ipcHandle('paradox:ext-hub-list', async (_e, registryUrl) => {
  try {
    const entries = await Hub.fetchRegistry(registryUrl);
    return {
      ok: true,
      entries: Hub.annotateInstalled(entries, Ext.listInstalled(userDataDir()))
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
      entries: []
    };
  }
});

/* Hub install: re-fetch the registry here (the renderer only
   names an entry id, never a URL or digest), download the zip
   with SHA-256 verification, then join the exact same
   stage -> confirmation screen flow as a picked file. */
ParadoxApi.ipcHandle(
  'paradox:ext-hub-install',
  async (_e, registryUrl, hubId) => {
    let zipPath = null;
    try {
      const entries = await Hub.fetchRegistry(registryUrl);
      const entry = entries.find((e) => e.id === String(hubId || ''));
      if (!entry) {
        return {
          ok: false,
          error: tr('Hubにその拡張機能がありません'),
          list: extensionListForRenderer()
        };
      }
      zipPath = await Hub.downloadExtension(
        entry,
        path.join(userDataDir(), 'hub-downloads')
      );
      discardPendingExtInstalls();
      const prepared = Ext.prepareInstall(userDataDir(), zipPath, {
        source: 'hub',
        hubId: entry.id
      });
      return {
        ok: true,
        pending: pendingExtPayload(prepared),
        list: extensionListForRenderer()
      };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      logLine('hub install failed error=' + message);
      return { ok: false, error: message, list: extensionListForRenderer() };
    } finally {
      if (zipPath) fs.rmSync(zipPath, { force: true });
    }
  }
);

ParadoxApi.ipcHandle('paradox:ext-install-confirm', async (_e, token) => {
  const prepared = pendingExtInstalls.get(String(token || ''));
  if (!prepared) {
    return {
      ok: false,
      error: tr('追加の準備が切れています。もう一度選んでください'),
      list: extensionListForRenderer()
    };
  }
  pendingExtInstalls.delete(String(token));
  try {
    /* If this is an update of a loaded extension, unload it
       before its files are swapped, then load the new copy. */
    const installed = Ext.commitPrepared(userDataDir(), prepared, {
      onBeforeSwap: (id) => unloadExtensionEverywhere(id)
    });
    logLine(
      'extension installed id=' + installed.id + ' source=' + installed.source
    );
    await ensureExtensionsLoadedEverywhere();
    return { ok: true, id: installed.id, list: extensionListForRenderer() };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    logLine('extension install failed error=' + message);
    return { ok: false, error: message, list: extensionListForRenderer() };
  }
});

ParadoxApi.ipcHandle('paradox:ext-install-cancel', (_e, token) => {
  const prepared = pendingExtInstalls.get(String(token || ''));
  if (prepared) {
    pendingExtInstalls.delete(String(token));
    Ext.discardPrepared(prepared);
    logLine('extension install canceled id=' + prepared.id);
  }
  return { ok: true, canceled: true, list: extensionListForRenderer() };
});

ParadoxApi.ipcHandle('paradox:ext-set-enabled', async (_e, id, enabled) => {
  try {
    Ext.setEnabled(userDataDir(), id, !!enabled);
    if (enabled) await ensureExtensionsLoadedEverywhere();
    else unloadExtensionEverywhere(id);
    return { ok: true, list: extensionListForRenderer() };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
      list: extensionListForRenderer()
    };
  }
});

ParadoxApi.ipcHandle('paradox:ext-remove', async (_e, id) => {
  try {
    unloadExtensionEverywhere(id);
    Ext.removeInstalled(userDataDir(), id);
    logLine('extension removed id=' + id);
    return { ok: true, list: extensionListForRenderer() };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
      list: extensionListForRenderer()
    };
  }
});

/* ---------- ParadoX API for extensions ----------
   Extension pages (popup / options) opened by ParadoX get
   window.paradox via preload-extension.js. Every call is
   checked here: the sender must be a window we opened for that
   extension, still showing that extension's page, and the
   manifest must declare paradoxRead (reads), paradoxWrite
   (operations) or paradoxLibrary (library reads) in its
   required permissions (paradoxBookmarks / paradoxDownloads
   gate their event types) — the same entries the pre-install
   confirmation screen shows. Tab/tree data and operations are
   scoped to the mode the page was opened from (temp: only the
   originating tab), so secret / temp tabs never reach a
   normal-mode extension and vice versa. The library is a
   single list shared across modes (items saved from secret /
   temp tabs sit in the same list), so library.list is gated
   by its own paradoxLibrary permission instead of the mode
   scope; what an extension then does with an item (e.g. show
   a preview and let the user send it somewhere) is the user's
   call at that point. The renderer owns tabs/tree/library
   state, so calls are forwarded there and answered
   asynchronously. */
const extApiContexts = new Map(); // tab id -> context
const extApiPending = new Map(); // requestId -> resolve
let extApiSeq = 0;
const EXT_API_METHODS = {
  version: null,
  'tabs.list': 'read',
  'tabs.current': 'read',
  'tree.get': 'read',
  'sections.list': 'read',
  'tabs.open': 'write',
  'tabs.activate': 'write',
  'tabs.close': 'write',
  'tree.jump': 'write',
  'sections.activate': 'write',
  'library.list': 'library',
  /* events.poll has no single permission: the renderer filters
     each event type by the granted areas forwarded below. */
  'events.poll': null
};

ParadoxApi.ipcOn('paradox:ext-api-response', (_e, payload) => {
  if (!payload || !extApiPending.has(payload.requestId)) return;
  const resolve = extApiPending.get(payload.requestId);
  extApiPending.delete(payload.requestId);
  resolve(payload);
});

ParadoxApi.ipcHandle('paradox:ext-api', async (e, method, args) => {
  const fail = (error) => ({ ok: false, error });
  const ctx = extApiContexts.get(ParadoxApi.tabId(e.sender));
  if (!ctx) return fail(tr('ParadoX APIは拡張機能ページからのみ使えます'));
  let senderHost = '';
  try {
    const u = new URL(ParadoxApi.tabUrl(e.sender));
    if (u.protocol === 'chrome-extension:') senderHost = u.hostname;
  } catch (_err) {
    /* not an extension page */
  }
  if (senderHost !== ctx.electronId) {
    return fail(tr('ParadoX APIは拡張機能ページからのみ使えます'));
  }
  if (!(method in EXT_API_METHODS))
    return fail(tr('不明なメソッドです: ') + method);
  const ext = Ext.listInstalled(userDataDir()).find((x) => x.id === ctx.extId);
  if (!ext || !ext.enabled) return fail(tr('拡張機能が無効になっています'));
  const need = EXT_API_METHODS[method];
  const granted = ext.paradox || {
    read: false,
    write: false,
    library: false,
    bookmarks: false,
    downloads: false,
    libraryTags: false
  };
  if (need === 'read' && !granted.read && !granted.write) {
    return fail(tr('権限がありません（paradoxRead）'));
  }
  if (need === 'write' && !granted.write) {
    return fail(tr('権限がありません（paradoxWrite）'));
  }
  if (need === 'library' && !granted.library) {
    return fail(tr('権限がありません（paradoxLibrary）'));
  }
  if (method === 'version') {
    return {
      ok: true,
      result: { api: 1, app: ParadoxApi.appVersion(), mode: ctx.mode }
    };
  }
  if (!win || ParadoxApi.isWindowDestroyed(win))
    return fail(tr('ParadoXのウィンドウがありません'));
  const requestId = 'extapi-' + ++extApiSeq;
  const reply = new Promise((resolve) => {
    extApiPending.set(requestId, resolve);
    setTimeout(() => {
      if (extApiPending.delete(requestId)) {
        resolve({ ok: false, error: tr('ParadoX APIがタイムアウトしました') });
      }
    }, 5000);
  });
  send('paradox:ext-api-request', {
    requestId,
    method,
    args: args && typeof args === 'object' ? args : {},
    mode: ctx.mode,
    tabId: ctx.tabId,
    granted
  });
  const res = await reply;
  return res && res.ok
    ? { ok: true, result: res.result }
    : fail((res && res.error) || tr('ParadoX APIエラー'));
});

ParadoxApi.ipcHandle('paradox:app-info', () => ({
  version: ParadoxApi.appVersion(),
  // Display version carries the platform letter (W=Windows,
  // L=Linux, per the version naming rule); the numeric version
  // stays bare for update comparison and pack compatibility.
  displayVersion:
    (process.platform === 'win32'
      ? 'W'
      : process.platform === 'linux'
        ? 'L'
        : '') + ParadoxApi.appVersion(),
  platform: process.platform,
  arch: process.arch,
  electron: ENGINE.electron,
  chrome: ENGINE.chrome
}));

/* Open an extension's popup / options page in a small window on
   the same session the tab uses (any mode), so it runs where
   the user clicked it. Only manifest-declared pages can be
   opened; the renderer supplies just the id and which of the
   two it wants. */
ParadoxApi.ipcHandle('paradox:ext-open', async (_e, id, kind, tab) => {
  const ext = Ext.listInstalled(userDataDir()).find((e) => e.id === id);
  if (!ext) return { ok: false, error: tr('拡張機能が見つかりません') };
  if (!ext.enabled) return { ok: false, error: tr('無効になっています') };
  const page = kind === 'options' ? ext.options : ext.popup;
  if (!page) {
    return {
      ok: false,
      error:
        kind === 'options'
          ? tr('オプションページがありません')
          : tr('ポップアップがありません')
    };
  }
  const partition =
    tab && tab.mode ? partitionFor(tab) : 'persist:paradox-normal';
  await ensureExtensionsLoaded(partition).catch(() => {});
  const loadError = extLoadErrors.get(id);
  if (loadError) return { ok: false, error: loadError };
  const isPopup = kind !== 'options';
  const electronId =
    (extElectronIds.has(partition)
      ? extElectronIds.get(partition).get(id)
      : null) || Ext.electronExtensionId(ext.dir);
  const callerMode = ['normal', 'secret', 'temp'].includes(tab && tab.mode)
    ? tab.mode
    : 'normal';
  const popupWin = ParadoxApi.createWindow({
    width: isPopup ? 380 : 900,
    height: isPopup ? 520 : 700,
    minWidth: 300,
    minHeight: 240,
    title: ext.name,
    parent: win && !ParadoxApi.isWindowDestroyed(win) ? win : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      session: ParadoxApi.getSession(partition),
      preload: path.join(__dirname, 'preload-extension.js'),
      additionalArguments: [
        '--paradox-ext-id=' + id,
        '--paradox-ext-electron-id=' + electronId
      ]
    }
  });
  /* Who may call the ParadoX API from this window, and in which
     mode's scope. Checked again on every call. */
  extApiContexts.set(ParadoxApi.tabId(popupWin), {
    extId: id,
    electronId,
    mode: callerMode,
    tabId: tab && typeof tab.id === 'string' ? tab.id : null,
    partition
  });
  ParadoxApi.hideMenuBar(popupWin);
  ParadoxApi.setTabWindowOpenHandler(popupWin, ({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      send('paradox:open-tab', {
        fromTabId: tab ? tab.id : null,
        url
      });
    } else if (!/^chrome-extension:\/\//i.test(url)) {
      ParadoxApi.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  ParadoxApi.onTabEvent(popupWin, 'will-navigate', (event, url) => {
    if (!/^(https?|about|data|chrome-extension):/i.test(url)) {
      event.preventDefault();
      ParadoxApi.openExternal(url).catch(() => {});
    }
  });
  ParadoxApi.onWindowEvent(popupWin, 'closed', () => {
    extApiContexts.delete(ParadoxApi.tabId(popupWin));
    /* Settings changed in the popup/options page go back to
       the canonical store for the other modes. */
    try {
      Ext.harvestExtensionData(
        userDataDir(),
        partition,
        id,
        Ext.electronExtensionId(ext.dir)
      );
    } catch (_e) {
      /* best effort */
    }
  });
  try {
    await ParadoxApi.loadWindowUrl(
      popupWin,
      'chrome-extension://' +
        (electronId || id) +
        '/' +
        page.split('/').map(encodeURIComponent).join('/')
    );
    logLine('extension page opened id=' + id + ' kind=' + kind);
    return { ok: true };
  } catch (err) {
    logLine(
      'extension page open failed id=' +
        id +
        ' kind=' +
        kind +
        ' error=' +
        ((err && err.message) || err)
    );
    try {
      ParadoxApi.closeWindow(popupWin);
    } catch (_e) {
      /* already gone */
    }
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
});

/* ---------- background images (tab bar / home) ----------
   Picked images are copied into userData/backgrounds under a content
   hash name; state only keeps {id, name}. The renderer asks for a
   data URL when it actually displays one. */
function bgDir() {
  return path.join(ParadoxApi.appPath('userData'), 'backgrounds');
}
const BG_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
ParadoxApi.ipcHandle('paradox:bg-pick', async () => {
  const res = await ParadoxApi.showOpenDialog(win, {
    title: tr('背景画像を選ぶ'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: tr('画像'),
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']
      }
    ]
  });
  if (res.canceled || !res.filePaths.length) return [];
  fs.mkdirSync(bgDir(), { recursive: true });
  const out = [];
  for (const file of res.filePaths.slice(0, 60)) {
    try {
      const buf = fs.readFileSync(file);
      if (!buf.length || buf.length > 24 * 1024 * 1024) continue;
      const ext = (path.extname(file).toLowerCase().match(BG_EXT) || [
        '.png'
      ])[0];
      const id =
        crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) +
        ext;
      const dest = path.join(bgDir(), id);
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
      out.push({ id, name: path.basename(file) });
    } catch (_e) {
      /* skip unreadable file */
    }
  }
  return out;
});
ParadoxApi.ipcHandle('paradox:bg-data', (_e, id) => {
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9._-]+$/.test(id) ||
    id.includes('..')
  )
    return null;
  try {
    const buf = fs.readFileSync(path.join(bgDir(), id));
    if (buf.length > 24 * 1024 * 1024) return null;
    const ext = path.extname(id).toLowerCase();
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.bmp'
              ? 'image/bmp'
              : ext === '.avif'
                ? 'image/avif'
                : 'image/png';
    return 'data:' + mime + ';base64,' + buf.toString('base64');
  } catch (_e) {
    return null;
  }
});
ParadoxApi.ipcHandle('paradox:bg-remove', (_e, id) => {
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9._-]+$/.test(id) ||
    id.includes('..')
  )
    return false;
  try {
    fs.rmSync(path.join(bgDir(), id), { force: true });
  } catch (_e) {}
  return true;
});
/* User CSS file import: read one .css/.txt file and hand its text
   to the renderer, which stores it in settings. Size-capped to
   match Ai.USER_CSS_MAX; the file itself is not kept. */
ParadoxApi.ipcHandle('paradox:css-pick', async () => {
  const res = await ParadoxApi.showOpenDialog(win, {
    title: tr('ユーザーCSSファイルを選ぶ'),
    properties: ['openFile'],
    filters: [{ name: 'CSS', extensions: ['css', 'txt'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  try {
    const buf = fs.readFileSync(res.filePaths[0]);
    if (buf.length > Ai.USER_CSS_MAX) {
      return { error: tr('ファイルが大きすぎます（128KBまで）') };
    }
    return {
      name: path.basename(res.filePaths[0]),
      css: buf.toString('utf8')
    };
  } catch (_e) {
    return { error: tr('ファイルを読み込めませんでした') };
  }
});

/* Single instance: repeated double-clicks while the first launch is
   still starting must not pile up extra processes. */
const gotLock = ParadoxApi.requestSingleInstanceLock();
if (!gotLock) {
  logLine('another instance is already running; quitting');
  ParadoxApi.quitApp();
} else {
  ParadoxApi.onAppEvent('second-instance', () => {
    logLine('second-instance; focusing existing window');
    if (win && !ParadoxApi.isWindowDestroyed(win)) {
      if (ParadoxApi.isWindowMinimized(win)) ParadoxApi.restoreWindow(win);
      ParadoxApi.showWindow(win);
      ParadoxApi.focusWindow(win);
    }
  });
  ParadoxApi.whenAppReady().then(async () => {
    logLine(
      'app ready; gpuFeatureStatus=' +
        JSON.stringify(ParadoxApi.gpuFeatureStatus())
    );
    /* Before any tab can load a page, so a restored Google
       sign-in tab does not race the one-time cookie cleanup. */
    await clearGoogleAccountsCookiesOnce();
    /* Secret partitions are persistent (extensions need that),
       so wipe any secret site data a crash left behind.
       Extension settings are preserved. */
    await clearSecretPartitions().catch(() => {});
    /* Staged-but-unconfirmed extension copies from a previous
       run never became installs; drop them. */
    try {
      Ext.cleanupStalePending(userDataDir());
    } catch (_e) {}
    cleanupStagedUpdates();
    createWindow();
  });
  ParadoxApi.onAppEvent('before-quit', () => {
    discardPendingExtInstalls();
    harvestAllExtensions();
  });
  ParadoxApi.onAppEvent('window-all-closed', () => {
    logLine('window-all-closed; quitting');
    ParadoxApi.quitApp();
  });
  ParadoxApi.onAppEvent('activate', () => {
    if (!win) createWindow();
  });
}
