'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('paradox', {
  platform: process.platform,
  noUserCss: process.argv.includes('--paradox-no-user-css'),
  loadState: () => ipcRenderer.invoke('paradox:load-state'),
  saveState: (state) => ipcRenderer.invoke('paradox:save-state', state),
  setLanguage: (lang) => ipcRenderer.invoke('paradox:set-language', lang),
  langPacks: () => ipcRenderer.invoke('paradox:lang-packs'),
  langImport: () => ipcRenderer.invoke('paradox:lang-import'),
  langSample: () => ipcRenderer.invoke('paradox:lang-sample'),
  langReload: () => ipcRenderer.invoke('paradox:lang-reload'),
  langRemoteList: (url) => ipcRenderer.invoke('paradox:lang-remote-list', url),
  langRemoteInstall: (req) =>
    ipcRenderer.invoke('paradox:lang-remote-install', req),
  langRemoteUpload: (url) =>
    ipcRenderer.invoke('paradox:lang-remote-upload', url),
  langDelete: (code) => ipcRenderer.invoke('paradox:lang-delete', code),
  setShortcuts: (overrides, capture) =>
    ipcRenderer.invoke('paradox:set-shortcuts', overrides, !!capture),
  viewCreate: (tab) => ipcRenderer.invoke('paradox:view-create', tab),
  viewLoad: (tab, url) => ipcRenderer.invoke('paradox:view-load', tab, url),
  viewReload: (tabId, hard) =>
    ipcRenderer.invoke('paradox:view-reload', tabId, !!hard),
  viewFind: (tabId, text, opts) =>
    ipcRenderer.invoke('paradox:view-find', tabId, text, opts),
  viewFindStop: (tabId) => ipcRenderer.invoke('paradox:view-find-stop', tabId),
  viewZoom: (tabId, factor) =>
    ipcRenderer.invoke('paradox:view-zoom', tabId, factor),
  clearBrowsingData: (req) =>
    ipcRenderer.invoke('paradox:clear-browsing-data', req),
  viewClose: (tabId) => ipcRenderer.invoke('paradox:view-close', tabId),
  openExternal: (url) => ipcRenderer.invoke('paradox:open-external', url),
  viewShow: (tabId) => ipcRenderer.invoke('paradox:view-show', tabId),
  viewOverlay: (rect) => ipcRenderer.invoke('paradox:view-overlay', rect),
  viewWheel: (wheel) => ipcRenderer.invoke('paradox:view-wheel', wheel),
  setMiniTreeKeyboard: (open) =>
    ipcRenderer.invoke('paradox:set-mini-tree-keyboard', !!open),
  setBookmarkBarOpen: (open) =>
    ipcRenderer.invoke('paradox:set-bookmark-bar-open', !!open),
  replayTab: () => ipcRenderer.invoke('paradox:replay-tab'),
  viewFocus: (tabId) => ipcRenderer.invoke('paradox:view-focus', tabId),
  chromeHeight: (h) => ipcRenderer.invoke('paradox:chrome-height', h),
  suggest: (q, engine) => ipcRenderer.invoke('paradox:suggest', q, engine),
  clearTemp: (tab, clearSectionStorage) =>
    ipcRenderer.invoke('paradox:clear-temp', tab, !!clearSectionStorage),
  clearSecret: () => ipcRenderer.invoke('paradox:clear-secret'),
  clearSection: (mode, sectionId, cookieGroup) =>
    ipcRenderer.invoke('paradox:clear-section', mode, sectionId, cookieGroup),
  pageMeta: (tabId) => ipcRenderer.invoke('paradox:page-meta', tabId),
  libraryTags: (tabId) => ipcRenderer.invoke('paradox:library-tags', tabId),
  faviconFetch: (tabId, urls) =>
    ipcRenderer.invoke('paradox:favicon-fetch', tabId, urls),
  faviconForUrl: (tab, url) =>
    ipcRenderer.invoke('paradox:favicon-for-url', tab, url),
  pwStatus: () => ipcRenderer.invoke('paradox:pw-status'),
  pwSetup: (pin) => ipcRenderer.invoke('paradox:pw-setup', pin),
  pwUnlock: (pin) => ipcRenderer.invoke('paradox:pw-unlock', pin),
  pwSetupHello: () => ipcRenderer.invoke('paradox:pw-setup-hello'),
  pwUnlockHello: () => ipcRenderer.invoke('paradox:pw-unlock-hello'),
  pwEnableHello: () => ipcRenderer.invoke('paradox:pw-enable-hello'),
  pwAddPin: (pin) => ipcRenderer.invoke('paradox:pw-add-pin', pin),
  pwLock: () => ipcRenderer.invoke('paradox:pw-lock'),
  pwList: () => ipcRenderer.invoke('paradox:pw-list'),
  pwSave: (origin, username, password) =>
    ipcRenderer.invoke('paradox:pw-save', origin, username, password),
  pwDelete: (id) => ipcRenderer.invoke('paradox:pw-delete', id),
  pwMatching: (origin) => ipcRenderer.invoke('paradox:pw-matching', origin),
  pwFill: (tabId, entryId) =>
    ipcRenderer.invoke('paradox:pw-fill', tabId, entryId),
  aiStatus: () => ipcRenderer.invoke('paradox:ai-status'),
  aiSetKey: (provider, key) =>
    ipcRenderer.invoke('paradox:ai-set-key', provider, key),
  aiClearKey: (provider) =>
    ipcRenderer.invoke('paradox:ai-clear-key', provider),
  aiPageText: (tabId) => ipcRenderer.invoke('paradox:ai-page-text', tabId),
  aiChat: (req) => ipcRenderer.invoke('paradox:ai-chat', req),
  extList: () => ipcRenderer.invoke('paradox:ext-list'),
  syncStatus: () => ipcRenderer.invoke('paradox:sync-status'),
  studyView: (app, force) =>
    ipcRenderer.invoke('paradox:study-view', app, !!force),
  studyLogin: (app, user, pass) =>
    ipcRenderer.invoke('paradox:study-login', app, user, pass),
  studyAnswer: (app, id, ok) =>
    ipcRenderer.invoke('paradox:study-answer', app, id, !!ok),
  studyFlush: (app) => ipcRenderer.invoke('paradox:study-flush', app),
  studyDisconnect: (app) =>
    ipcRenderer.invoke('paradox:study-disconnect', app),
  syncConfigure: (req) => ipcRenderer.invoke('paradox:sync-configure', req),
  syncNow: (localData) => ipcRenderer.invoke('paradox:sync-now', localData),
  syncRegisterChallenge: (registryUrl) =>
    ipcRenderer.invoke('paradox:sync-register-challenge', registryUrl || ''),
  syncRegister: (req) => ipcRenderer.invoke('paradox:sync-register', req),
  updateStatus: () => ipcRenderer.invoke('paradox:update-status'),
  updateConfigure: (req) => ipcRenderer.invoke('paradox:update-configure', req),
  updateCheck: () => ipcRenderer.invoke('paradox:update-check'),
  updateDownload: () => ipcRenderer.invoke('paradox:update-download'),
  githubUpdateCheck: () => ipcRenderer.invoke('paradox:github-update-check'),
  githubUpdateDownload: () =>
    ipcRenderer.invoke('paradox:github-update-download'),
  updateApply: () => ipcRenderer.invoke('paradox:update-apply'),
  updateRollback: () => ipcRenderer.invoke('paradox:update-rollback'),
  feedbackSend: (req) => ipcRenderer.invoke('paradox:feedback-send', req),
  musePanel: (req) => ipcRenderer.invoke('paradox:muse-panel', req),
  uiContextMenu: (req) => ipcRenderer.invoke('paradox:ui-context-menu', req),
  museReload: () => ipcRenderer.invoke('paradox:muse-reload'),
  museContext: () => ipcRenderer.invoke('paradox:muse-context'),
  extInstall: (kind) => ipcRenderer.invoke('paradox:ext-install', kind),
  extInstallConfirm: (token) =>
    ipcRenderer.invoke('paradox:ext-install-confirm', token),
  extInstallCancel: (token) =>
    ipcRenderer.invoke('paradox:ext-install-cancel', token),
  extSetEnabled: (id, enabled) =>
    ipcRenderer.invoke('paradox:ext-set-enabled', id, !!enabled),
  extRemove: (id) => ipcRenderer.invoke('paradox:ext-remove', id),
  extHubList: (registryUrl) =>
    ipcRenderer.invoke('paradox:ext-hub-list', registryUrl || ''),
  extHubInstall: (registryUrl, hubId) =>
    ipcRenderer.invoke('paradox:ext-hub-install', registryUrl || '', hubId),
  extOpen: (id, kind, tab) =>
    ipcRenderer.invoke('paradox:ext-open', id, kind, tab),
  bgPick: () => ipcRenderer.invoke('paradox:bg-pick'),
  bgData: (id) => ipcRenderer.invoke('paradox:bg-data', id),
  bgRemove: (id) => ipcRenderer.invoke('paradox:bg-remove', id),
  cssPick: () => ipcRenderer.invoke('paradox:css-pick'),
  downloadsList: (mode) => ipcRenderer.invoke('paradox:downloads-list', mode),
  downloadCancel: (id) => ipcRenderer.invoke('paradox:download-cancel', id),
  downloadOpen: (id) => ipcRenderer.invoke('paradox:download-open', id),
  downloadShow: (id) => ipcRenderer.invoke('paradox:download-show', id),
  downloadRemove: (id) => ipcRenderer.invoke('paradox:download-remove', id),
  downloadsClear: (mode) => ipcRenderer.invoke('paradox:downloads-clear', mode),
  translate: (tab, targetLang) =>
    ipcRenderer.invoke('paradox:translate', tab, targetLang),
  onTranslateProgress: (cb) =>
    ipcRenderer.on('paradox:translate-progress', (_e, p) => cb(p)),
  onNav: (cb) => ipcRenderer.on('paradox:nav', (_e, p) => cb(p)),
  onTitle: (cb) => ipcRenderer.on('paradox:title', (_e, p) => cb(p)),
  onFavicon: (cb) => ipcRenderer.on('paradox:favicon', (_e, p) => cb(p)),
  onLoading: (cb) => ipcRenderer.on('paradox:loading', (_e, p) => cb(p)),
  onOpenTab: (cb) => ipcRenderer.on('paradox:open-tab', (_e, p) => cb(p)),
  onShortcut: (cb) => ipcRenderer.on('paradox:shortcut', (_e, p) => cb(p)),
  onCredOffer: (cb) => ipcRenderer.on('paradox:cred-offer', (_e, p) => cb(p)),
  onLoginForm: (cb) => ipcRenderer.on('paradox:login-form', (_e, p) => cb(p)),
  onFindResult: (cb) => ipcRenderer.on('paradox:find-result', (_e, p) => cb(p)),
  onDownload: (cb) => ipcRenderer.on('paradox:download', (_e, p) => cb(p)),
  appInfo: () => ipcRenderer.invoke('paradox:app-info'),
  onExtApiRequest: (cb) =>
    ipcRenderer.on('paradox:ext-api-request', (_e, p) => cb(p)),
  extApiRespond: (requestId, payload) =>
    ipcRenderer.send('paradox:ext-api-response', { requestId, ...payload })
});
