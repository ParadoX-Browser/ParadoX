'use strict';
/* Darling Watchingの純ロジック。
   主経路はピクチャインピクチャ（PiP）です。タブを離れて
   hiddenになったら再生中の動画を小窓化し、戻ったら
   PiPを終了して元のプレイヤーへ戻します。
   PiPが使えない環境（Android WebView等）や
   requestPictureInPictureが拒否された場合だけ、
   フォールバックとしてページ側の可視性判定
   （document.hidden / visibilityState / hasFocus）を
   上書きし、visibilitychangeの伝播を止めます。
   Nodeテストでは偽のdocument/window/動画を渡して検証します。 */
(function (root) {
  function findDescriptor(obj, prop) {
    let cur = obj;
    while (cur) {
      const desc = Object.getOwnPropertyDescriptor(cur, prop);
      if (desc) return desc;
      cur = Object.getPrototypeOf(cur);
    }
    return null;
  }

  function realValue(doc, prop, desc) {
    if (!desc) return undefined;
    if (typeof desc.get === 'function') return desc.get.call(doc);
    return desc.value;
  }

  /* フォールバック用の可視性上書き。PiP不可時のみ有効化します。 */
  function installVisibilityOverride(doc, win) {
    let enabled = true;
    const hiddenDesc = findDescriptor(doc, 'hidden');
    const stateDesc = findDescriptor(doc, 'visibilityState');

    function blockVisibilityChange(event) {
      if (!enabled) return;
      event.stopImmediatePropagation();
      event.stopPropagation();
    }

    Object.defineProperty(doc, 'hidden', {
      configurable: true,
      get() {
        return enabled ? false : realValue(doc, 'hidden', hiddenDesc);
      }
    });
    Object.defineProperty(doc, 'visibilityState', {
      configurable: true,
      get() {
        return enabled
          ? 'visible'
          : realValue(doc, 'visibilityState', stateDesc);
      }
    });
    const realHasFocus =
      typeof doc.hasFocus === 'function' ? doc.hasFocus.bind(doc) : null;
    doc.hasFocus = function () {
      return enabled ? true : realHasFocus ? realHasFocus() : false;
    };

    if (doc.addEventListener) {
      doc.addEventListener('visibilitychange', blockVisibilityChange, true);
    }
    if (win && win.addEventListener) {
      win.addEventListener('visibilitychange', blockVisibilityChange, true);
    }

    return {
      setEnabled(value) {
        enabled = !!value;
      },
      isEnabled() {
        return enabled;
      },
      restore() {
        enabled = false;
        delete doc.hidden;
        delete doc.visibilityState;
        for (const [prop, desc] of [
          ['hidden', hiddenDesc],
          ['visibilityState', stateDesc]
        ]) {
          if (
            desc &&
            typeof desc.get !== 'function' &&
            Object.prototype.hasOwnProperty.call(doc, prop) === false &&
            desc.configurable !== false
          ) {
            try {
              Object.defineProperty(doc, prop, desc);
            } catch (_e) {}
          }
        }
        if (realHasFocus) doc.hasFocus = realHasFocus;
        if (doc.removeEventListener) {
          doc.removeEventListener(
            'visibilitychange',
            blockVisibilityChange,
            true
          );
        }
        if (win && win.removeEventListener) {
          win.removeEventListener(
            'visibilitychange',
            blockVisibilityChange,
            true
          );
        }
      }
    };
  }

  function videoArea(video) {
    const w = video.videoWidth || video.clientWidth || 0;
    const h = video.videoHeight || video.clientHeight || 0;
    return w * h;
  }

  function isPlaying(video) {
    return !!video && !video.paused && !video.ended &&
      (video.readyState === undefined || video.readyState >= 2);
  }

  /* PiP対象の動画を選びます。再生中を優先し、その中で
     一番大きいものを選びます。allowPausedのときは
     一時停止中でも一番大きいものを選びます（手動開始用）。 */
  function pickVideo(videos, options) {
    const allowPaused = !!(options && options.allowPaused);
    const list = Array.prototype.slice.call(videos || [])
      .filter((v) => v && !v.disablePictureInPicture);
    const playing = list.filter(isPlaying);
    const pool = playing.length ? playing : (allowPaused ? list : []);
    if (!pool.length) return null;
    return pool.reduce((best, v) =>
      videoArea(v) > videoArea(best) ? v : best);
  }

  function pipSupported(doc, video) {
    if (!video || video.disablePictureInPicture) return false;
    if (doc && doc.pictureInPictureEnabled &&
        typeof video.requestPictureInPicture === 'function') {
      return true;
    }
    /* Safari / WKWebView向けの旧APIです。 */
    return typeof video.webkitSetPresentationMode === 'function' &&
      typeof video.webkitSupportsPresentationMode === 'function' &&
      !!video.webkitSupportsPresentationMode('picture-in-picture');
  }

  function createController(env) {
    const doc = env.document;
    const win = env.window || null;
    const getVideos = env.getVideos ||
      (() => doc.querySelectorAll('video'));
    const onStatus = typeof env.onStatus === 'function'
      ? env.onStatus : () => {};

    let enabled = true;
    let autoPip = false;   /* hiddenで自動的にPiPへ入れた */
    let manualPip = false; /* ボタンで手動でPiPへ入れた */
    let currentVideo = null;
    let fallback = null;   /* 可視性上書き（PiP不可時のみ） */
    let lastError = null;

    function status(state) {
      onStatus(state);
      return state;
    }

    function isPipActive() {
      if (doc.pictureInPictureElement) return true;
      return !!(currentVideo &&
        currentVideo.webkitPresentationMode === 'picture-in-picture');
    }

    async function enterPip(video) {
      if (doc.pictureInPictureEnabled &&
          typeof video.requestPictureInPicture === 'function') {
        await video.requestPictureInPicture();
      } else if (pipSupported(doc, video)) {
        video.webkitSetPresentationMode('picture-in-picture');
      } else {
        const err = new Error('picture-in-picture is not supported');
        err.name = 'NotSupportedError';
        throw err;
      }
      currentVideo = video;
    }

    async function exitPip() {
      if (doc.pictureInPictureElement &&
          typeof doc.exitPictureInPicture === 'function') {
        await doc.exitPictureInPicture();
      } else if (currentVideo &&
          typeof currentVideo.webkitSetPresentationMode === 'function' &&
          currentVideo.webkitPresentationMode === 'picture-in-picture') {
        currentVideo.webkitSetPresentationMode('inline');
      }
      autoPip = false;
      manualPip = false;
    }

    function activateFallback(video) {
      if (!fallback) fallback = installVisibilityOverride(doc, win);
      fallback.setEnabled(true);
      /* YouTubeに止められていたら再生を戻します。 */
      if (video && video.paused && typeof video.play === 'function') {
        const p = video.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    }

    function deactivateFallback() {
      if (fallback) fallback.setEnabled(false);
    }

    async function handleVisibility(hidden) {
      if (!enabled) return status('disabled');
      if (hidden) {
        if (isPipActive()) return status('already-pip');
        const video = pickVideo(getVideos());
        if (!video) return status('no-video');
        try {
          await enterPip(video);
          autoPip = true;
          manualPip = false;
          lastError = null;
          deactivateFallback();
          return status('pip');
        } catch (err) {
          /* ジェスチャ要件などで拒否された／PiP不可のときだけ
             可視性上書きへフォールバックします。 */
          lastError = err;
          activateFallback(video);
          return status('fallback');
        }
      }
      /* visibleに戻ったとき */
      deactivateFallback();
      if (autoPip && isPipActive()) {
        try {
          await exitPip();
        } catch (_e) { /* 終了できなくても状態は戻します */ }
        autoPip = false;
        return status('returned');
      }
      return status('visible');
    }

    /* ページ内ボタン／ポップアップからの手動開始・終了です。
       ユーザージェスチャの中で呼ばれる想定です。 */
    async function manualToggle() {
      if (isPipActive()) {
        try { await exitPip(); } catch (_e) {}
        return status('exited');
      }
      const video = pickVideo(getVideos(), { allowPaused: true });
      if (!video) return status('no-video');
      if (!pipSupported(doc, video)) {
        /* PiP自体が無い環境（Android WebView等）では、
           ボタンでフォールバックのON/OFFを切り替えます。 */
        if (fallback && fallback.isEnabled()) {
          deactivateFallback();
          return status('fallback-off');
        }
        activateFallback(video);
        return status('fallback');
      }
      try {
        await enterPip(video);
        manualPip = true;
        autoPip = false;
        lastError = null;
        deactivateFallback();
        return status('manual-pip');
      } catch (err) {
        lastError = err;
        return status('rejected');
      }
    }

    function setEnabled(value) {
      enabled = !!value;
      if (!enabled) {
        deactivateFallback();
        if (autoPip && isPipActive()) {
          exitPip().catch(() => {});
        }
        autoPip = false;
      }
      return status(enabled ? 'enabled' : 'disabled');
    }

    return {
      handleVisibility,
      manualToggle,
      setEnabled,
      isEnabled: () => enabled,
      getState: () => ({
        enabled,
        autoPip,
        manualPip,
        pipActive: isPipActive(),
        fallbackActive: !!(fallback && fallback.isEnabled()),
        lastErrorName: lastError ? lastError.name : null
      })
    };
  }

  const api = {
    installVisibilityOverride,
    pickVideo,
    pipSupported,
    createController
  };
  root.ParadoxDarlingWatching = api;
  /* 旧名も残します（既存の参照を壊さないため）。 */
  root.ParadoxYoutubeBackground = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
