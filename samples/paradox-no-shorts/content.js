'use strict';
/* ショート動画非表示: CSS注入＋チップの補助除去。
   PC版は分離ワールドでchrome.storageが使えます。Android版は
   ページ文脈で実行されchrome.storageが渡らないため、
   localStorageとページ内ボタンでON/OFFします。 */
(function () {
  if (window.__paradoxNoShortsLoaded) return;
  window.__paradoxNoShortsLoaded = true;
  const lib = globalThis.ParadoxNoShorts;
  const STYLE_ID = 'paradox-no-shorts-style';
  const LS_KEY = 'paradox-no-shorts-enabled';
  let enabled = true;
  let observer = null;
  let toggleButton = null;

  function hideChips() {
    const chips = document.querySelectorAll(
      'yt-chip-cloud-chip-renderer, ytm-chip-cloud-chip-renderer'
    );
    chips.forEach((chip) => {
      if (lib.isShortsChipText(chip.textContent)) {
        chip.setAttribute('data-paradox-no-shorts', '1');
        chip.style.display = 'none';
      }
    });
  }

  function restoreChips() {
    document
      .querySelectorAll('[data-paradox-no-shorts="1"]')
      .forEach((chip) => {
        chip.removeAttribute('data-paradox-no-shorts');
        chip.style.display = '';
      });
  }

  function apply() {
    let style = document.getElementById(STYLE_ID);
    if (enabled) {
      if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = lib.shortsCss();
        (document.head || document.documentElement).appendChild(style);
      }
      hideChips();
      if (!observer && document.documentElement) {
        let queued = false;
        observer = new MutationObserver(() => {
          if (queued || !enabled) return;
          queued = true;
          setTimeout(() => {
            queued = false;
            if (enabled) hideChips();
          }, 300);
        });
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true
        });
      }
    } else {
      if (style) style.remove();
      restoreChips();
    }
    if (toggleButton) {
      toggleButton.textContent =
        'ショート非表示: ' + (enabled ? 'ON' : 'OFF');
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
      apply();
    });
    document.body.appendChild(toggleButton);
    apply();
  }

  /* 既定ONで先に隠し、設定がOFFなら戻します（ちらつき防止）。 */
  apply();

  const hasStorage =
    typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  if (hasStorage) {
    chrome.storage.local.get({ enabled: true }, (items) => {
      enabled = !items || items.enabled !== false;
      apply();
    });
    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.enabled) {
          enabled = changes.enabled.newValue !== false;
          apply();
        }
      });
    }
  } else {
    try {
      enabled = localStorage.getItem(LS_KEY) !== '0';
    } catch (_e) {}
    apply();
    if (document.body) showInPageToggle();
    else {
      document.addEventListener('DOMContentLoaded', showInPageToggle, {
        once: true
      });
    }
  }
})();
