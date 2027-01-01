'use strict';
/* GoodbyeAD: 要素ピッカー＋サイトごとの非表示ルール。
   PC版はchrome.storage.localに {rules, lastActiveHost,
   pickerStartAt} を置き、popupとstorage.onChangedで連絡します
   （chrome.tabs.sendMessageは使いません）。
   Android版はページ文脈でchrome.storageが渡らないため、
   ルールをlocalStorageに置き、ページ内ボタンで操作します。 */
(function () {
  if (window.__paradoxAdZapperLoaded) return;
  window.__paradoxAdZapperLoaded = true;
  const lib = globalThis.ParadoxAdZapper;
  const STYLE_ID = 'paradox-ad-zapper-style';
  const LS_KEY = 'paradox-ad-zapper-rules';
  const host = location.hostname;
  const hasStorage =
    typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

  let rules = {}; /* {host: [selector]} PC用 */
  let localSelectors = []; /* Android用（このオリジンの分） */
  let picking = false;
  let highlighted = null;
  let highlightedOutline = '';

  function currentSelectors() {
    return hasStorage ? rules[host] || [] : localSelectors;
  }

  function applyRules() {
    let style = document.getElementById(STYLE_ID);
    const css = lib.rulesCss(currentSelectors());
    if (!css) {
      if (style) style.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = css;
  }

  function saveLocal() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(localSelectors));
    } catch (_e) {}
  }

  function addSelector(selector) {
    if (hasStorage) {
      chrome.storage.local.get({ rules: {} }, (items) => {
        const next = lib.addRule(items.rules || {}, host, selector);
        chrome.storage.local.set({ rules: next });
        rules = next;
        applyRules();
      });
    } else {
      if (!localSelectors.includes(selector)) {
        localSelectors.push(selector);
      }
      saveLocal();
      applyRules();
      renderInPageButtons();
    }
  }

  function isOwnUi(el) {
    return (
      el &&
      el.closest &&
      el.closest('[data-paradox-ad-zapper-ui="1"]')
    );
  }

  function clearHighlight() {
    if (highlighted) {
      highlighted.style.outline = highlightedOutline;
      highlighted = null;
    }
  }

  function onHover(event) {
    if (!picking) return;
    const el = event.target;
    if (!el || el === highlighted || isOwnUi(el)) return;
    clearHighlight();
    highlighted = el;
    highlightedOutline = el.style ? el.style.outline : '';
    if (el.style) el.style.outline = '2px solid #e33';
  }

  function stopPicker() {
    picking = false;
    clearHighlight();
    document.removeEventListener('mouseover', onHover, true);
    document.removeEventListener('click', onPick, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function onPick(event) {
    if (!picking) return;
    if (isOwnUi(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const selector = lib.buildSelector(event.target);
    stopPicker();
    if (selector) addSelector(selector);
  }

  function onKey(event) {
    if (picking && event.key === 'Escape') {
      event.preventDefault();
      stopPicker();
    }
  }

  function startPicker() {
    if (picking) return;
    picking = true;
    document.addEventListener('mouseover', onHover, true);
    document.addEventListener('click', onPick, true);
    document.addEventListener('keydown', onKey, true);
  }

  /* ---- Android用ページ内ボタン ---- */
  let buttonBox = null;
  function renderInPageButtons() {
    if (hasStorage || !document.body) return;
    if (!buttonBox) {
      buttonBox = document.createElement('div');
      buttonBox.setAttribute('data-paradox-ad-zapper-ui', '1');
      buttonBox.style.cssText =
        'position:fixed;right:12px;bottom:76px;z-index:2147483647;' +
        'display:flex;gap:6px;';
      document.body.appendChild(buttonBox);
    }
    buttonBox.textContent = '';
    const mk = (label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText =
        'padding:6px 10px;border-radius:999px;' +
        'border:1px solid rgba(0,0,0,.25);' +
        'background:rgba(255,255,255,.88);color:#111;font-size:12px;';
      b.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        fn();
      });
      buttonBox.appendChild(b);
    };
    mk('GoodbyeAD', startPicker);
    if (localSelectors.length) {
      mk('戻す', () => {
        localSelectors.pop();
        saveLocal();
        applyRules();
        renderInPageButtons();
      });
      mk('全消し', () => {
        localSelectors = [];
        saveLocal();
        applyRules();
        renderInPageButtons();
      });
    }
  }

  if (hasStorage) {
    const markActive = () => {
      if (document.visibilityState === 'visible') {
        chrome.storage.local.set({ lastActiveHost: host });
      }
    };
    chrome.storage.local.get({ rules: {} }, (items) => {
      rules = items.rules || {};
      applyRules();
    });
    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.rules) {
          rules = changes.rules.newValue || {};
          applyRules();
        }
        if (
          changes.pickerStartAt &&
          document.visibilityState === 'visible'
        ) {
          startPicker();
        }
      });
    }
    markActive();
    document.addEventListener('visibilitychange', markActive);
    window.addEventListener('focus', markActive);
  } else {
    try {
      const raw = localStorage.getItem(LS_KEY);
      localSelectors = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(localSelectors)) localSelectors = [];
    } catch (_e) {
      localSelectors = [];
    }
    applyRules();
    if (document.body) renderInPageButtons();
    else {
      document.addEventListener('DOMContentLoaded', renderInPageButtons, {
        once: true
      });
    }
  }
})();
