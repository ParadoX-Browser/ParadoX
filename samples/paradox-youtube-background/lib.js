'use strict';
/* YouTubeバックグラウンド再生の純ロジック。
   ページ側の可視性判定（document.hidden / visibilityState /
   hasFocus）を上書きし、visibilitychangeの伝播を止めます。
   Nodeテストでは偽のdocument/windowを渡して検証します。 */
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
        /* 元が自前のデータプロパティだった場合（テスト等）は戻します。
           実ブラウザではプロトタイプ側のgetterが残ります。 */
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

  const api = { installVisibilityOverride };
  root.ParadoxYoutubeBackground = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
