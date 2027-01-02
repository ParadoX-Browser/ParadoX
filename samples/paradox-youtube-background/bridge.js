'use strict';
/* 設定（ON/OFF）と手動PiPをoverride.jsへ伝える橋渡しです。
   PC版は分離ワールドでchrome.storageが使えます。Android/iOS版は
   ページ文脈でchrome.storageが渡らないため、localStorageと
   ページ内ボタンでON/OFFします。
   ページ内「PiPで再生」ボタンは全OSで出します。
   requestPictureInPictureはユーザージェスチャが要る場合が
   あるため、確実な手動開始経路として置いています。 */
(function () {
  if (window.__paradoxDarlingWatchingBridgeLoaded) return;
  window.__paradoxDarlingWatchingBridgeLoaded = true;
  const LS_KEY = 'paradox-youtube-background-enabled';
  let enabled = true;
  let pipButton = null;
  let toggleButton = null;
  let noticeTimer = null;

  const BUTTON_STYLE =
    'position:fixed;right:12px;z-index:2147483647;' +
    'padding:6px 10px;border-radius:999px;border:1px solid rgba(0,0,0,.25);' +
    'background:rgba(255,255,255,.88);color:#111;font-size:12px;';

  function send() {
    document.dispatchEvent(
      new CustomEvent('paradox-yt-background-set', {
        detail: { enabled }
      })
    );
    if (toggleButton) {
      toggleButton.textContent =
        '自動PiP: ' + (enabled ? 'ON' : 'OFF');
    }
    if (pipButton) {
      pipButton.style.display = enabled ? '' : 'none';
    }
  }

  function manualPip() {
    document.dispatchEvent(new CustomEvent('paradox-yt-pip-manual'));
  }

  function showNotice(text) {
    if (!pipButton) return;
    pipButton.textContent = text;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      pipButton.textContent = 'PiPで再生';
    }, 4000);
  }

  document.addEventListener('paradox-yt-pip-status', (event) => {
    const state = event.detail && event.detail.state;
    if (state === 'fallback') {
      showNotice('PiP不可のため背景再生で継続中');
    } else if (state === 'rejected') {
      showNotice('PiPを開始できませんでした');
    } else if (state === 'no-video') {
      showNotice('再生中の動画がありません');
    }
  });

  function showInPageButtons(withToggle) {
    if (!document.body || pipButton) return;
    pipButton = document.createElement('button');
    pipButton.type = 'button';
    pipButton.textContent = 'PiPで再生';
    pipButton.style.cssText = BUTTON_STYLE + 'bottom:76px;';
    pipButton.addEventListener('click', manualPip);
    document.body.appendChild(pipButton);
    if (withToggle) {
      toggleButton = document.createElement('button');
      toggleButton.type = 'button';
      toggleButton.style.cssText = BUTTON_STYLE + 'bottom:112px;';
      toggleButton.addEventListener('click', () => {
        enabled = !enabled;
        try {
          localStorage.setItem(LS_KEY, enabled ? '1' : '0');
        } catch (_e) {}
        send();
      });
      document.body.appendChild(toggleButton);
    }
    send();
  }

  function whenBodyReady(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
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
        if (area !== 'local') return;
        if (changes.enabled) {
          enabled = changes.enabled.newValue !== false;
          send();
        }
        if (changes.manualPipAt) {
          /* ポップアップの「PiPで再生」です。ジェスチャの
             効力が切れて拒否される場合は、ページ内ボタンで
             開始してください（状態表示で案内します）。 */
          manualPip();
        }
      });
    }
    whenBodyReady(() => showInPageButtons(false));
  } else {
    try {
      enabled = localStorage.getItem(LS_KEY) !== '0';
    } catch (_e) {}
    send();
    whenBodyReady(() => showInPageButtons(true));
  }
})();
