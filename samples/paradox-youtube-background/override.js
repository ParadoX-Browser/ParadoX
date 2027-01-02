'use strict';
/* ページ文脈（MAINワールド）で動くPiP制御本体です。
   PC版はmanifestのworld: "MAIN"、Android/iOS版はもともと
   ページ文脈で実行されるため、どちらでも同じ形で動きます。
   ON/OFFと手動PiPはbridge.jsからのCustomEventで受け取ります。
   状態はCustomEventでbridge.jsへ返し、ページ内ボタンの
   表示に使います。 */
(function () {
  if (window.__paradoxDarlingWatchingLoaded) return;
  window.__paradoxDarlingWatchingLoaded = true;
  const lib = globalThis.ParadoxDarlingWatching;
  if (!lib) return;

  const controller = lib.createController({
    document,
    window,
    onStatus(state) {
      document.dispatchEvent(
        new CustomEvent('paradox-yt-pip-status', { detail: { state } })
      );
    }
  });
  window.__paradoxDarlingWatching = controller;

  document.addEventListener('visibilitychange', () => {
    controller.handleVisibility(document.hidden);
  });
  document.addEventListener('paradox-yt-background-set', (event) => {
    controller.setEnabled(!event.detail || event.detail.enabled !== false);
  });
  document.addEventListener('paradox-yt-pip-manual', () => {
    controller.manualToggle();
  });
})();
