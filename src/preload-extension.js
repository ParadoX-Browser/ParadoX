'use strict';
/* Preload for extension pages (popup / options) opened by
   ParadoX. Exposes window.paradox — the ParadoX API for
   extensions — only on the page of the extension this window
   was opened for. The main process re-checks the caller and the
   manifest permissions (paradoxRead / paradoxWrite /
   paradoxLibrary / paradoxBookmarks / paradoxDownloads) on
   every call, and scopes tab/tree data to
   the mode the page was opened from (the library is a single
   shared list, so library.list is not mode-scoped),
   so this bridge alone grants nothing. */
const { contextBridge, ipcRenderer } = require('electron');

const argValue = (name) => {
  const arg = process.argv.find((a) => a.startsWith(name + '='));
  return arg ? arg.slice(name.length + 1) : '';
};
const electronId = argValue('--paradox-ext-electron-id');

const isOwnPage = (() => {
  try {
    return (
      location.protocol === 'chrome-extension:' &&
      electronId &&
      location.hostname === electronId
    );
  } catch (_e) {
    return false;
  }
})();

if (isOwnPage) {
  const call = async (method, args) => {
    const res = await ipcRenderer.invoke('paradox:ext-api', method, args || {});
    if (!res || !res.ok) {
      throw new Error((res && res.error) || 'ParadoX API error');
    }
    return res.result;
  };
  contextBridge.exposeInMainWorld('paradox', {
    version: () => call('version'),
    tabs: {
      list: () => call('tabs.list'),
      current: () => call('tabs.current'),
      open: (url, opts) => call('tabs.open', { url, ...(opts || {}) }),
      activate: (tabId) => call('tabs.activate', { tabId }),
      close: (tabId) => call('tabs.close', { tabId })
    },
    tree: {
      get: (tabId) => call('tree.get', { tabId }),
      jump: (tabId, nodeId) => call('tree.jump', { tabId, nodeId })
    },
    sections: {
      list: () => call('sections.list'),
      activate: (sectionId) => call('sections.activate', { sectionId })
    },
    library: {
      list: (opts) => call('library.list', opts || {})
    },
    events: {
      poll: (opts) => call('events.poll', opts || {})
    }
  });
}
