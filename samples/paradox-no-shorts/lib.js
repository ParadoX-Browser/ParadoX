'use strict';
/* ショート動画非表示の純ロジック。Nodeテストと
   content script（ページ文脈・分離ワールド両方）で共用します。
   Android版はcontent scriptをファイルごとに包んで実行するため、
   受け渡しはglobalThis経由にしています。 */
(function (root) {
  /* YouTubeのDOM変更に備えてセレクタを複数用意します。
     ショート動画そのものの再生ページ（/shorts/…）は消しません。 */
  const SHORTS_SELECTORS = [
    /* ホーム・登録チャンネル等のShorts棚 */
    'ytd-rich-shelf-renderer[is-shorts]',
    'ytd-reel-shelf-renderer',
    'ytm-reel-shelf-renderer',
    'grid-shelf-view-model:has(a[href^="/shorts/"])',
    /* ホームのグリッドに混ざるShorts項目 */
    'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    /* 検索結果・関連動画のShorts */
    'ytd-video-renderer:has(a[href^="/shorts/"])',
    'ytd-compact-video-renderer:has(a[href^="/shorts/"])',
    'ytm-video-with-context-renderer:has(a[href^="/shorts/"])',
    /* 左ガイド・ミニガイド・モバイル下部ナビのShorts項目 */
    'ytd-guide-entry-renderer:has(a[href^="/shorts"])',
    'ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])',
    'ytm-pivot-bar-item-renderer:has(a[href^="/shorts"])'
  ];

  function shortsCss() {
    return SHORTS_SELECTORS.join(',\n') + ' { display: none !important; }';
  }

  /* フィルタチップ（「ショート」等）はCSSだけでは文字で選べないため、
     文字列判定を分けてテストできるようにしています。 */
  const CHIP_TEXTS = ['ショート', 'Shorts'];

  function isShortsChipText(text) {
    return CHIP_TEXTS.includes(String(text || '').trim());
  }

  const api = { SHORTS_SELECTORS, shortsCss, CHIP_TEXTS, isShortsChipText };
  root.ParadoxNoShorts = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
