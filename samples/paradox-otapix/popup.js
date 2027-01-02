'use strict';
/* OtaPixのポップアップです。設定は無く、対応サイトと
   仕組みの案内だけを表示します。 */
(function () {
  var SITES = [
    'X（x.com / twitter.com）',
    'pixiv（pixiv.net）',
    'YouTube（youtube.com）',
    'FANBOX（fanbox.cc）',
    'Patreon（patreon.com）',
    'ポイピク（poipiku.com）',
    'その他、タグ情報のあるページ全般'
  ];
  var list = document.getElementById('sites');
  if (!list) return;
  SITES.forEach(function (name) {
    var li = document.createElement('li');
    li.textContent = name;
    list.appendChild(li);
  });
})();
