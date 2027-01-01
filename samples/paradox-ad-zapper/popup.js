'use strict';
(function () {
  const lib = globalThis.ParadoxAdZapper;
  const hostEl = document.getElementById('host');
  const note = document.getElementById('note');
  let host = '';
  let rules = {};

  function render() {
    const count = host && rules[host] ? rules[host].length : 0;
    hostEl.textContent =
      '対象サイト: ' + (host || '（ページを開いてください）') +
      '（ルール ' + count + ' 件）';
  }

  chrome.storage.local.get({ rules: {}, lastActiveHost: '' }, (items) => {
    rules = items.rules || {};
    host = items.lastActiveHost || '';
    render();
  });

  document.getElementById('pick').addEventListener('click', () => {
    chrome.storage.local.set({ pickerStartAt: Date.now() });
    window.close();
  });
  document.getElementById('undo').addEventListener('click', () => {
    if (!host) return;
    const result = lib.removeLastRule(rules, host);
    rules = result.rules;
    chrome.storage.local.set({ rules });
    render();
  });
  document.getElementById('clear').addEventListener('click', () => {
    if (!host) return;
    const result = lib.clearHostRules(rules, host);
    rules = result.rules;
    chrome.storage.local.set({ rules });
    render();
  });

  if (typeof chrome === 'undefined' || !chrome.tabs) {
    note.textContent +=
      ' Android版では、ページ右下の「GoodbyeAD」ボタンから操作してください（戻す・全消しも同じ場所にあります）。';
  }
  render();
})();
