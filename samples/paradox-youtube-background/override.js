'use strict';
/* ページ文脈（MAINワールド）で動く上書き本体です。
   PC版はmanifestのworld: "MAIN"、Android版はもともと
   ページ文脈で実行されるため、どちらでも同じ形で動きます。
   ON/OFFはbridge.jsからのCustomEventで受け取ります。 */
(function () {
  if (window.__paradoxYtBackgroundLoaded) return;
  window.__paradoxYtBackgroundLoaded = true;
  const lib = globalThis.ParadoxYoutubeBackground;
  if (!lib) return;
  const handle = lib.installVisibilityOverride(document, window);
  document.addEventListener('paradox-yt-background-set', (event) => {
    handle.setEnabled(!event.detail || event.detail.enabled !== false);
  });
})();
