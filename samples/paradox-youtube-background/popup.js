'use strict';
(function () {
  const button = document.getElementById('toggle');
  const pipButton = document.getElementById('pip');
  const note = document.getElementById('note');
  let enabled = true;
  function render() {
    button.textContent = enabled ? '自動PiP: ON' : '自動PiP: OFF';
  }
  chrome.storage.local.get({ enabled: true }, (items) => {
    enabled = !items || items.enabled !== false;
    render();
  });
  button.addEventListener('click', () => {
    enabled = !enabled;
    chrome.storage.local.set({ enabled });
    render();
  });
  pipButton.addEventListener('click', () => {
    /* ページ側へ手動開始を伝えます。ブラウザのジェスチャ要件で
       拒否される場合は、YouTubeページ右下の「PiPで再生」
       ボタンで開始してください。 */
    chrome.storage.local.set({ manualPipAt: Date.now() });
  });
  if (typeof chrome === 'undefined' || !chrome.tabs) {
    note.textContent +=
      ' Android/iOS版では、YouTubeページ右下の「自動PiP」と「PiPで再生」ボタンで操作してください。';
  }
  render();
})();
