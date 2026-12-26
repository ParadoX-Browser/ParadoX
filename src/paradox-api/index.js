'use strict';
/* ParadoX API — the abstraction layer between ParadoX itself
   (UI, worldline logic, modes, sections, sync, ...) and the
   Chromium engine underneath (today Electron; tomorrow possibly
   a patched Chromium on Android).

   Rule: ParadoX code must not call Electron/Chromium APIs for
   the surfaces covered here directly. It calls this layer, and
   only this layer knows how the current engine implements it.
   When a Chromium/Electron update changes an API, fix it here
   and the rest of ParadoX keeps working unchanged.

   Covered surfaces (see README.md in this folder for the spec):
     - sessions/partitions (cookie & storage isolation), request
       interception, cookies, per-session fetch, user agents
     - tab views (create/destroy/navigate/reload), tab events,
       tab state and page operations (script, find, zoom, input)
     - permission policy
     - downloads (item handles are wrapped, not leaked)
     - extension load/remove
     - session data clearing
     - platform surface (app, windows, placement, dialogs,
       clipboard, secret storage, images, IPC transport)
       in ./platform.js, re-exported here so callers have one
       door: ParadoxApi.*

   Handles returned here (session, view, window, image) are
   opaque to callers: pass them back to this layer. Tab helpers
   accept either a view or its contents handle, because the
   chrome view, page views and extension windows all need the
   same operations. */
const { session, WebContentsView } = require('electron');
const platform = require('./platform');

/* A view's contents handle, or the handle itself when the
   caller already holds one (chrome view, extension window). */
function contentsOf(target) {
  return target && target.webContents ? target.webContents : target;
}

/* ---- sessions / partitions ---- */

/* Get (creating if needed) the isolated storage session for a
   partition name. Partition naming is ParadoX's own scheme
   (logic.sectionPartition / partitionForTab); the engine only
   sees the string. */
function getSession(partition) {
  return session.fromPartition(partition);
}

/* Clear site data of a session. opts.storages limits the kinds
   (e.g. ['cookies']); opts.cache also clears the HTTP cache. */
async function clearSessionData(ses, opts) {
  const o = opts || {};
  if (o.cache) await ses.clearCache();
  if (o.storages) await ses.clearStorageData({ storages: o.storages });
  else if (!o.cacheOnly) await ses.clearStorageData();
}

/* Intercept outgoing request headers in a session.
   handler(details, callback) decides the final headers;
   details carries url, resourceType, webContentsId and
   requestHeaders. This is where ParadoX's browser identity
   (UA / Client Hints, Google sign-in exception) is enforced. */
function interceptRequests(ses, handler) {
  ses.webRequest.onBeforeSendHeaders(handler);
}

function setSessionUserAgent(ses, ua, acceptLanguages) {
  ses.setUserAgent(ua, acceptLanguages);
}

/* Cookies of a session (filter as in the engine: {} for all). */
function listCookies(ses, filter) {
  return ses.cookies.get(filter || {});
}

function removeCookie(ses, url, name) {
  return ses.cookies.remove(url, name);
}

/* Fetch through a session, so the request carries that
   partition's cookies/login state (favicon fetching). */
function fetchInSession(ses, url, opts) {
  return ses.fetch(url, opts);
}

/* ---- tab views ---- */

/* Create a page view bound to a session. ParadoX pages always
   run sandboxed, context-isolated, without Node. */
function createTabView(opts) {
  const o = opts || {};
  return new WebContentsView({
    webPreferences: {
      session: o.session,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: o.preload || undefined,
      additionalArguments: o.additionalArguments || []
    }
  });
}

function destroyTabView(view) {
  try {
    contentsOf(view).close();
  } catch (_e) {
    /* already gone */
  }
}

/* Navigate a tab view. Returns a promise that rejects on load
   failure (callers usually ignore: the error page flow is
   event-driven). */
function navigate(view, url) {
  return contentsOf(view).loadURL(url);
}

function loadTabFile(view, file, opts) {
  return contentsOf(view).loadFile(file, opts || {});
}

function reloadTab(view, hard) {
  const wc = contentsOf(view);
  if (hard) wc.reloadIgnoringCache();
  else wc.reload();
}

/* ---- tab events ----
   The worldline recording itself rides on these: navigation
   detection, favicons, key interception (shortcuts, Tab
   fisheye, Alt bookmark bar), window-open routing, find
   results. Event names and argument shapes are the engine's
   for now; Android maps them to WebContentsObserver /
   NavigationObserver equivalents behind the same names. */

function onTabEvent(view, name, handler) {
  contentsOf(view).on(name, handler);
}

function onceTabEvent(view, name, handler) {
  contentsOf(view).once(name, handler);
}

/* Decide what a page's window.open / target=_blank does.
   handler({url}) returns {action: 'deny'} etc. */
function setTabWindowOpenHandler(view, handler) {
  contentsOf(view).setWindowOpenHandler(handler);
}

/* ---- tab state and page operations ---- */

function tabId(view) {
  return contentsOf(view).id;
}

function isTabDestroyed(view) {
  const wc = contentsOf(view);
  return !wc || wc.isDestroyed();
}

function tabUrl(view) {
  return contentsOf(view).getURL();
}

function tabTitle(view) {
  return contentsOf(view).getTitle();
}

function focusTab(view) {
  contentsOf(view).focus();
}

function sessionOfTab(view) {
  return contentsOf(view).session;
}

function tabUserAgent(view) {
  return contentsOf(view).getUserAgent();
}

function applyTabUserAgent(view, ua) {
  contentsOf(view).setUserAgent(ua);
}

/* Run script in the page (login detection, password autofill,
   page summary, AI page text, editable-element checks).
   userGesture mirrors the engine flag of the same name. */
function executeInTab(view, code, userGesture) {
  return contentsOf(view).executeJavaScript(code, userGesture);
}

/* Send a synthetic input event (Tab replay into the page,
   wheel forwarding over toasts). */
function sendTabInput(view, event) {
  contentsOf(view).sendInputEvent(event);
}

/* Push a message to the chrome renderer through its view. */
function sendToTab(view, channel, payload) {
  contentsOf(view).send(channel, payload);
}

function setTabZoom(view, factor) {
  contentsOf(view).setZoomFactor(factor);
}

function findInTab(view, text, opts) {
  return contentsOf(view).findInPage(text, opts);
}

function stopFindInTab(view, action) {
  contentsOf(view).stopFindInPage(action);
}

function clearTabHistory(view) {
  contentsOf(view).clearHistory();
}

function copyTabImageAt(view, x, y) {
  contentsOf(view).copyImageAt(x, y);
}

function downloadTabUrl(view, url) {
  contentsOf(view).downloadURL(url);
}

/* Print a view (the PDF viewer overlay's print button).
   Resolves true when the print job was accepted. */
function printTab(view) {
  return new Promise((resolve) => {
    try {
      contentsOf(view).print({}, (success) => resolve(!!success));
    } catch (_e) {
      resolve(false);
    }
  });
}

/* Capture the tab's pixels (smoke screenshots). Resolves to
   an opaque image handle for platform.image* helpers. */
function captureTab(view) {
  return contentsOf(view).capturePage();
}

/* Dispatch a synthetic mouse-wheel through the engine's
   input pipeline (smoke scroll check). */
async function dispatchTabMouseWheel(view, x, y, deltaY) {
  const wc = contentsOf(view);
  wc.debugger.attach('1.3');
  try {
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY
    });
  } finally {
    wc.debugger.detach();
  }
}

/* ---- permissions ---- */

/* Install ParadoX's permission policy on a session: deny by
   default; `allow(permission)` decides exceptions (WebAuthn). */
function setPermissionPolicy(ses, allow) {
  ses.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(!!allow(permission))
  );
  ses.setPermissionCheckHandler((_wc, permission) => !!allow(permission));
}

/* ---- downloads ---- */

/* Wrap an engine download item so callers never hold the raw
   handle. The surface is exactly what ParadoX's download flow
   uses: name/url/progress, pause while the save dialog is
   open, setSavePath, resume/cancel, updated/done events. */
function wrapDownloadItem(item) {
  return {
    getFilename: () => item.getFilename(),
    getUrl: () => item.getURL(),
    getTotalBytes: () => item.getTotalBytes(),
    getReceivedBytes: () => item.getReceivedBytes(),
    getSavePath: () => item.getSavePath(),
    setSavePath: (filePath) => item.setSavePath(filePath),
    pause: () => item.pause(),
    resume: () => item.resume(),
    cancel: () => item.cancel(),
    onUpdated: (handler) => item.on('updated', handler),
    onDone: (handler) => item.once('done', handler)
  };
}

/* Route every download started in this session to
   handler(item), with item wrapped as above. */
function onDownload(ses, handler) {
  ses.on('will-download', (_event, item) => handler(wrapDownloadItem(item)));
}

/* ---- extensions ---- */

/* Load an unpacked extension directory into a session.
   Resolves to the engine-assigned extension id. Note: engines
   refuse extensions in non-persistent sessions. */
async function loadExtension(ses, dir) {
  const loaded = await ses.extensions.loadExtension(dir, {
    allowFileAccess: false
  });
  return loaded && loaded.id ? loaded.id : null;
}

function removeExtension(ses, electronId) {
  ses.extensions.removeExtension(electronId);
}

module.exports = Object.assign({}, platform, {
  platform,
  getSession,
  clearSessionData,
  interceptRequests,
  setSessionUserAgent,
  listCookies,
  removeCookie,
  fetchInSession,
  createTabView,
  destroyTabView,
  navigate,
  loadTabFile,
  reloadTab,
  onTabEvent,
  onceTabEvent,
  setTabWindowOpenHandler,
  tabId,
  isTabDestroyed,
  tabUrl,
  tabTitle,
  focusTab,
  sessionOfTab,
  tabUserAgent,
  applyTabUserAgent,
  executeInTab,
  sendTabInput,
  sendToTab,
  setTabZoom,
  findInTab,
  stopFindInTab,
  clearTabHistory,
  copyTabImageAt,
  downloadTabUrl,
  printTab,
  captureTab,
  dispatchTabMouseWheel,
  setPermissionPolicy,
  onDownload,
  loadExtension,
  removeExtension
});
