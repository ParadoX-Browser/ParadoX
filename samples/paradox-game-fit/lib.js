'use strict';
/* ブラウザゲー画面フィットの純ロジック: 倍率計算と
   ゲーム領域候補の選択。Nodeテストで検証します。 */
(function (root) {
  const MIN_WIDTH = 480;
  const MIN_HEIGHT = 270;

  /* 縦横比を保ってウィンドウに収まる最大の倍率です。 */
  function fitScale(viewWidth, viewHeight, width, height) {
    if (!(viewWidth > 0) || !(viewHeight > 0)) return 1;
    if (!(width > 0) || !(height > 0)) return 1;
    return Math.min(viewWidth / width, viewHeight / height);
  }

  /* 候補 [{kind:'canvas'|'iframe', width, height}] から
     ゲーム領域らしいものを選びます。最小サイズ未満は除き、
     面積最大のものを返します（同面積ならcanvas優先）。 */
  function pickCandidate(candidates) {
    let best = null;
    for (const c of candidates || []) {
      if (!c || !(c.width >= MIN_WIDTH) || !(c.height >= MIN_HEIGHT)) {
        continue;
      }
      const area = c.width * c.height;
      if (
        !best ||
        area > best.area ||
        (area === best.area && c.kind === 'canvas' && best.kind !== 'canvas')
      ) {
        best = Object.assign({}, c, { area });
      }
    }
    return best;
  }

  /* 既にほぼウィンドウいっぱいなら触りません。 */
  function needsFit(scale) {
    return scale < 0.98 || scale > 1.02;
  }

  const api = { MIN_WIDTH, MIN_HEIGHT, fitScale, pickCandidate, needsFit };
  root.ParadoxGameFit = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
