'use strict';
/* 設定（ON/OFF）をoverride.jsへ伝える橋渡しです。
   PC版は分離ワールドでchrome.storageが使えます。Android版は
   ページ文脈でchrome.storageが渡らないため、localStorageと
   ページ内ボタンでON/OFFします。 */
(function () {
  if (window.__paradoxYtBackgroundBridgeLoaded) return;
  window.__paradoxYtBackgroundBridgeLoaded = true;
  const LS_KEY = 'paradox-youtube-background-enabled';
  let enabled = true;
  let toggleButton = null;

  function send() {
    document.dispatchEvent(
      new CustomEvent('paradox-yt-background-set', {
        detail: { enabled }
      })
    );
    if (toggleButton) {
      toggleButton.textContent =
        'バックグラウンド再生: ' + (enabled ? 'ON' : 'OFF');
    }
  }

  function showInPageToggle() {
    if (toggleButton || !document.body) return;
    toggleButton = document.createElement('button');
    toggleButton.type = 'button';
    toggleButton.style.cssText =
      'position:fixed;right:12px;bottom:76px;z-index:2147483647;' +
      'padding:6px 10px;border-radius:999px;border:1px solid rgba(0,0,0,.25);' +
      'background:rgba(255,255,255,.88);color:#111;font-size:12px;';
    toggleButton.addEventListener('click', () => {
      enabled = !enabled;
      try {
        localStorage.setItem(LS_KEY, enabled ? '1' : '0');
      } catch (_e) {}
      send();
    });
    document.body.appendChild(toggleButton);
    send();
  }

  const hasStorage =
    typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  if (hasStorage) {
    chrome.storage.local.get({ enabled: true }, (items) => {
      enabled = !items || items.enabled !== false;
      send();
    });
    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.enabled) {
          enabled = changes.enabled.newValue !== false;
          send();
        }
      });
    }
  } else {
    try {
      enabled = localStorage.getItem(LS_KEY) !== '0';
    } catch (_e) {}
    send();
    if (document.body) showInPageToggle();
    else {
      document.addEventListener('DOMContentLoaded', showInPageToggle, {
        once: true
      });
    }
  }
})();
