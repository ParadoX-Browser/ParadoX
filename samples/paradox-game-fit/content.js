'use strict';
/* 艦ふぃっと: 最大のcanvas／ゲーム用iframeを
   検出し、縦横比を保ってウィンドウいっぱいに中央表示します。
   艦これ（DMM、1200×720のcanvasがiframe内）では、PC版は
   iframe内のcanvas、Android版はトップ側のiframe自体を
   拡大する形で成立します（Androidはiframe内へ注入できません）。
   PC版はchrome.storage、Android版はlocalStorage＋
   ページ内ボタンでON/OFFします。 */
(function () {
  if (window.__paradoxGameFitLoaded) return;
  window.__paradoxGameFitLoaded = true;
  const lib = globalThis.ParadoxGameFit;
  const LS_KEY = 'paradox-game-fit-enabled';
  const hasStorage =
    typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const inIframe = window.top !== window;

  let enabled = true;
  let fitted = null; /* {el, baseWidth, baseHeight, originalStyle} */
  let savedBodyOverflow = null;
  let savedHtmlBackground = null;
  let toggleButton = null;
  let pollTimer = null;

  function collectCandidates() {
    const list = [];
    document.querySelectorAll('canvas, iframe').forEach((el) => {
      if (fitted && el === fitted.el) {
        list.push({
          kind: el.tagName.toLowerCase(),
          width: fitted.baseWidth,
          height: fitted.baseHeight,
          el
        });
        return;
      }
      const rect = el.getBoundingClientRect();
      list.push({
        kind: el.tagName.toLowerCase(),
        width: rect.width,
        height: rect.height,
        el
      });
    });
    return list;
  }

  function restore() {
    if (fitted) {
      if (fitted.originalStyle == null) {
        fitted.el.removeAttribute('style');
      } else {
        fitted.el.setAttribute('style', fitted.originalStyle);
      }
      fitted = null;
    }
    if (savedBodyOverflow != null && document.body) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
    if (savedHtmlBackground != null) {
      document.documentElement.style.background = savedHtmlBackground;
      savedHtmlBackground = null;
    }
  }

  function updateToggleVisibility(hasCandidate) {
    if (!toggleButton) return;
    /* ゲーム領域が無いページでは、ページのボタンに被らないよう
       切替ボタンを出しません。 */
    toggleButton.style.display = hasCandidate ? '' : 'none';
  }

  function applyFit() {
    const candidate = lib.pickCandidate(collectCandidates());
    const hasCandidate = !!candidate && !(
      inIframe &&
      candidate.area < window.innerWidth * window.innerHeight * 0.5
    );
    updateToggleVisibility(hasCandidate && !document.fullscreenElement);
    if (!enabled || document.fullscreenElement) {
      restore();
      return;
    }
    if (!candidate) {
      restore();
      return;
    }
    /* iframe内では、フレームの大部分を占めるcanvasだけ対象に
       します（小さな埋め込み部品を拡大しないため）。 */
    if (
      inIframe &&
      candidate.area < window.innerWidth * window.innerHeight * 0.5
    ) {
      restore();
      return;
    }
    const el = candidate.el;
    if (!fitted || fitted.el !== el) {
      restore();
      fitted = {
        el,
        baseWidth: candidate.width,
        baseHeight: candidate.height,
        originalStyle: el.getAttribute('style')
      };
    }
    const scale = lib.fitScale(
      window.innerWidth,
      window.innerHeight,
      fitted.baseWidth,
      fitted.baseHeight
    );
    if (!lib.needsFit(scale)) {
      /* 既にぴったりなら元の表示のままにします。 */
      restore();
      return;
    }
    if (document.body && savedBodyOverflow == null) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    if (savedHtmlBackground == null) {
      savedHtmlBackground = document.documentElement.style.background;
      document.documentElement.style.background = '#000';
    }
    el.style.position = 'fixed';
    el.style.left = '50%';
    el.style.top = '50%';
    el.style.margin = '0';
    el.style.zIndex = '2147483646';
    el.style.transformOrigin = 'center center';
    el.style.transform =
      'translate(-50%, -50%) scale(' + scale + ')';
  }

  function startPolling() {
    applyFit();
    if (pollTimer) return;
    /* ゲーム領域は後から現れることが多いため、定期的に
       見直します（候補の出現・差し替え・サイズ変化）。 */
    pollTimer = setInterval(applyFit, 1000);
  }

  window.addEventListener('resize', applyFit);

  function showInPageToggle() {
    if (toggleButton || !document.body || inIframe) return;
    toggleButton = document.createElement('button');
    toggleButton.type = 'button';
    toggleButton.style.cssText =
      'position:fixed;right:12px;bottom:76px;z-index:2147483647;' +
      'padding:6px 10px;border-radius:999px;border:1px solid rgba(0,0,0,.25);' +
      'background:rgba(255,255,255,.88);color:#111;font-size:12px;display:none;';
    const render = () => {
      toggleButton.textContent =
        '画面フィット: ' + (enabled ? 'ON' : 'OFF');
    };
    toggleButton.addEventListener('click', () => {
      enabled = !enabled;
      try {
        localStorage.setItem(LS_KEY, enabled ? '1' : '0');
      } catch (_e) {}
      render();
      applyFit();
    });
    document.body.appendChild(toggleButton);
    render();
    applyFit();
  }

  if (hasStorage) {
    chrome.storage.local.get({ enabled: true }, (items) => {
      enabled = !items || items.enabled !== false;
      startPolling();
    });
    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.enabled) {
          enabled = changes.enabled.newValue !== false;
          applyFit();
        }
      });
    }
    startPolling();
  } else {
    try {
      enabled = localStorage.getItem(LS_KEY) !== '0';
    } catch (_e) {}
    startPolling();
    if (document.body) showInPageToggle();
    else {
      document.addEventListener('DOMContentLoaded', showInPageToggle, {
        once: true
      });
    }
  }
})();
