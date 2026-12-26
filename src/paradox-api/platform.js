'use strict';
/* ParadoX API — platform surface.

   Everything ParadoX needs from the host platform rather than
   from the web engine itself: app identity and lifecycle,
   windows and view placement, native dialogs and menus, the
   clipboard, OS-backed secret storage, opening things outside
   the app, image decoding, and the IPC transport that carries
   the renderer bridge (preload.js's window.paradox).

   Today this is Electron. On Android the same calls map to
   Activity/View placement, SAF file pickers, Intents, the
   Android Keystore, BiometricPrompt and a JavaScript bridge —
   which is exactly why they live here and not scattered
   through main.js. Handles returned here (window, view, image)
   are opaque to callers; pass them back to this layer. */
const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  shell,
  nativeImage,
  safeStorage,
  dialog,
  Menu,
  clipboard
} = require('electron');

/* ---- app identity and lifecycle ---- */

function appPath(name) {
  return app.getPath(name);
}

function appVersion() {
  return app.getVersion();
}

function appLocale() {
  return app.getLocale();
}

/* Engine versions for identity strings, logs and the
   environment block attached to feedback. */
function engineVersions() {
  return {
    chrome: process.versions.chrome,
    electron: process.versions.electron
  };
}

function isPackaged() {
  return app.isPackaged;
}

function gpuFeatureStatus() {
  return app.getGPUFeatureStatus();
}

function quitApp() {
  app.quit();
}

function disableHardwareAcceleration() {
  app.disableHardwareAcceleration();
}

function appendCommandSwitch(name, value) {
  if (value === undefined) app.commandLine.appendSwitch(name);
  else app.commandLine.appendSwitch(name, value);
}

function setFallbackUserAgent(ua) {
  app.userAgentFallback = ua;
}

function onAppEvent(name, handler) {
  app.on(name, handler);
}

function whenAppReady() {
  return app.whenReady();
}

function requestSingleInstanceLock() {
  return app.requestSingleInstanceLock();
}

/* ---- windows and view placement ---- */

/* Create a top-level window. opts is passed through to the
   engine (size, title, parent, webPreferences, ...); ParadoX
   always runs window content sandboxed, context-isolated and
   without Node, so those three are forced here rather than
   repeated at every call site. */
function createWindow(opts) {
  const o = Object.assign({}, opts || {});
  o.webPreferences = Object.assign({}, o.webPreferences || {}, {
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true
  });
  return new BrowserWindow(o);
}

/* Create the chrome (ParadoX's own UI) view: a full-window
   transparent view carrying the renderer bridge preload. */
function createChromeView(opts) {
  const o = opts || {};
  const view = new WebContentsView({
    webPreferences: {
      preload: o.preload || undefined,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments: o.additionalArguments || []
    }
  });
  if (o.backgroundColor) view.setBackgroundColor(o.backgroundColor);
  return view;
}

function isWindowDestroyed(win) {
  return !win || win.isDestroyed();
}

function focusWindow(win) {
  win.focus();
}

function showWindow(win) {
  win.show();
}

function maximizeWindow(win) {
  win.maximize();
}

function restoreWindow(win) {
  win.restore();
}

function isWindowMinimized(win) {
  return win.isMinimized();
}

function closeWindow(win) {
  win.close();
}

function hideMenuBar(win) {
  win.setMenuBarVisibility(false);
}

function windowContentSize(win) {
  return win.getContentSize();
}

/* Native window handle as a number (Windows HWND for the
   Hello prompt), or 0 when unavailable. */
function nativeWindowHandle(win) {
  try {
    const buf = win.getNativeWindowHandle();
    const value =
      buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
    return Number.isSafeInteger(value) ? value : 0;
  } catch (_e) {
    return 0;
  }
}

function onWindowEvent(win, name, handler) {
  win.on(name, handler);
}

function onceWindowEvent(win, name, handler) {
  win.once(name, handler);
}

function loadWindowUrl(win, url) {
  return win.loadURL(url);
}

/* Stack a view inside a window. Re-adding an existing child
   moves it to the top, which is how view order is applied. */
function addViewToWindow(win, view) {
  win.contentView.addChildView(view);
}

function removeViewFromWindow(win, view) {
  win.contentView.removeChildView(view);
}

/* Current child views of a window, bottom to top. */
function windowChildViews(win) {
  return win.contentView.children.slice();
}

function setViewBounds(view, bounds) {
  view.setBounds(bounds);
}

function viewBounds(view) {
  return view.getBounds();
}

function setViewVisible(view, visible) {
  view.setVisible(visible);
}

function setViewBackgroundColor(view, color) {
  view.setBackgroundColor(color);
}

/* ---- native dialogs, menus, clipboard ---- */

function showSaveDialog(win, opts) {
  return win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts);
}

function showOpenDialog(win, opts) {
  return win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts);
}

/* Show a native context menu from a template of
   {label, role, type, enabled, click} items. */
function popupMenu(items, opts) {
  Menu.buildFromTemplate(items).popup(opts || {});
}

function clipboardWriteText(text) {
  clipboard.writeText(text);
}

function clipboardReadText() {
  return clipboard.readText();
}

/* ---- opening things outside the app ---- */

function openExternal(url) {
  return shell.openExternal(url);
}

function openPath(filePath) {
  return shell.openPath(filePath);
}

function showItemInFolder(filePath) {
  shell.showItemInFolder(filePath);
}

/* ---- OS-backed secret storage ----
   API keys, sync tokens and the password-vault key wrap.
   Android maps this to the Android Keystore. */

function encryptionAvailable() {
  return safeStorage.isEncryptionAvailable();
}

function encryptString(plain) {
  return safeStorage.encryptString(plain);
}

function decryptString(buffer) {
  return safeStorage.decryptString(buffer);
}

/* ---- images ----
   Favicon decoding/re-encoding and smoke screenshots. Image
   handles are opaque; read them back through these helpers. */

function imageFromBuffer(buffer) {
  return nativeImage.createFromBuffer(buffer);
}

function imageFromBitmap(buffer, size) {
  return nativeImage.createFromBitmap(buffer, size);
}

function imageIsEmpty(image) {
  return image.isEmpty();
}

function imageSize(image) {
  return image.getSize();
}

function resizeImage(image, size) {
  return image.resize(size);
}

function imageToBitmap(image) {
  return image.toBitmap();
}

function imageToPng(image) {
  return image.toPNG();
}

/* ---- renderer bridge transport ----
   The shape of the bridge (channel names, payloads) is
   ParadoX's own and engine-independent; only the transport
   is the platform's. Android replaces this with its own
   JavaScript bridge carrying the same channels. */

function ipcHandle(channel, handler) {
  ipcMain.handle(channel, handler);
}

function ipcOn(channel, handler) {
  ipcMain.on(channel, handler);
}

module.exports = {
  appPath,
  appVersion,
  appLocale,
  engineVersions,
  isPackaged,
  gpuFeatureStatus,
  quitApp,
  disableHardwareAcceleration,
  appendCommandSwitch,
  setFallbackUserAgent,
  onAppEvent,
  whenAppReady,
  requestSingleInstanceLock,
  createWindow,
  createChromeView,
  isWindowDestroyed,
  focusWindow,
  showWindow,
  maximizeWindow,
  restoreWindow,
  isWindowMinimized,
  closeWindow,
  hideMenuBar,
  windowContentSize,
  nativeWindowHandle,
  onWindowEvent,
  onceWindowEvent,
  loadWindowUrl,
  addViewToWindow,
  removeViewFromWindow,
  windowChildViews,
  setViewBounds,
  viewBounds,
  setViewVisible,
  setViewBackgroundColor,
  showSaveDialog,
  showOpenDialog,
  popupMenu,
  clipboardWriteText,
  clipboardReadText,
  openExternal,
  openPath,
  showItemInFolder,
  encryptionAvailable,
  encryptString,
  decryptString,
  imageFromBuffer,
  imageFromBitmap,
  imageIsEmpty,
  imageSize,
  resizeImage,
  imageToBitmap,
  imageToPng,
  ipcHandle,
  ipcOn
};
