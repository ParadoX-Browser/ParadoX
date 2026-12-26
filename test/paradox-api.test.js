'use strict';
/* The ParadoX API layer is the only door to Electron/Chromium
   and the host platform. These tests pin its surface and guard
   the rule that main.js never requires Electron directly, so
   the engine can be swapped underneath (Android build). */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ParadoxApi = require('../src/paradox-api');

test('paradox-api: engine surface is present', () => {
  for (const name of [
    'getSession',
    'clearSessionData',
    'interceptRequests',
    'setSessionUserAgent',
    'listCookies',
    'removeCookie',
    'fetchInSession',
    'createTabView',
    'destroyTabView',
    'navigate',
    'loadTabFile',
    'reloadTab',
    'onTabEvent',
    'onceTabEvent',
    'setTabWindowOpenHandler',
    'tabId',
    'isTabDestroyed',
    'tabUrl',
    'tabTitle',
    'focusTab',
    'sessionOfTab',
    'tabUserAgent',
    'applyTabUserAgent',
    'executeInTab',
    'sendTabInput',
    'sendToTab',
    'setTabZoom',
    'findInTab',
    'stopFindInTab',
    'clearTabHistory',
    'copyTabImageAt',
    'downloadTabUrl',
    'captureTab',
    'setPermissionPolicy',
    'onDownload',
    'loadExtension',
    'removeExtension'
  ]) {
    assert.strictEqual(typeof ParadoxApi[name], 'function', name);
  }
});

test('paradox-api: platform surface is present', () => {
  for (const name of [
    'appPath',
    'appVersion',
    'appLocale',
    'engineVersions',
    'isPackaged',
    'quitApp',
    'onAppEvent',
    'whenAppReady',
    'requestSingleInstanceLock',
    'createWindow',
    'createChromeView',
    'isWindowDestroyed',
    'focusWindow',
    'showWindow',
    'maximizeWindow',
    'windowContentSize',
    'nativeWindowHandle',
    'onWindowEvent',
    'onceWindowEvent',
    'loadWindowUrl',
    'addViewToWindow',
    'removeViewFromWindow',
    'windowChildViews',
    'setViewBounds',
    'viewBounds',
    'setViewVisible',
    'showSaveDialog',
    'showOpenDialog',
    'popupMenu',
    'clipboardWriteText',
    'clipboardReadText',
    'openExternal',
    'openPath',
    'showItemInFolder',
    'encryptionAvailable',
    'encryptString',
    'decryptString',
    'imageFromBuffer',
    'imageFromBitmap',
    'ipcHandle',
    'ipcOn'
  ]) {
    assert.strictEqual(typeof ParadoxApi[name], 'function', name);
    assert.strictEqual(typeof ParadoxApi.platform[name], 'function', name);
  }
});

test('paradox-api: main.js does not require Electron directly', () => {
  const main = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'main.js'),
    'utf8'
  );
  assert.ok(!/require\(['"]electron['"]\)/.test(main));
  assert.ok(
    !/\.webContents\b/.test(main.replace(/details\.webContentsId/g, ''))
  );
});
