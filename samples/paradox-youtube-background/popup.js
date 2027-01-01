'use strict';
(function () {
  const button = document.getElementById('toggle');
  const note = document.getElementById('note');
  let enabled = true;
  function render() {
    button.textContent = enabled ? 'ON（押すとOFF）' : 'OFF（押すとON）';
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
  if (typeof chrome === 'undefined' || !chrome.tabs) {
    note.textContent +=
      ' Android版では、YouTubeページ右下の「バックグラウンド再生」ボタンで切り替えてください。';
  }
  render();
})();
