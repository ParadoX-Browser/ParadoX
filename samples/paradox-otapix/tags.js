'use strict';
/* OtaPixのタグ抽出器です。
 *
 * ParadoX本体は書庫への保存時に、このファイルの中身を
 * 対象タブのページ文脈で (function(){ <このファイル> })()
 * の形で実行します。ファイルはタグ文字列の配列を return
 * します（末尾参照）。常駐するcontent scriptではなく、
 * 保存の瞬間だけ実行されます。通信は一切しません。
 *
 * extractTags(document, location) は純関数として切り出して
 * あり、Nodeのテストからは module.exports 経由で読みます。
 * ページ文脈では window があるため、サイト側が module を
 * 定義していても return 側へ進みます。
 *
 * 実サイトのDOMは未確認のため、サイトごとに複数の候補
 * （タグリンクのURL形式・meta・クラス名など）を試し、
 * どれも取れなければ汎用フォールバック
 * （article:tag、rel="tag"、meta keywords等）へ進みます。
 * 最終的な整形（重複除去・最大30件・各100文字など）は
 * 本体側が行います。ここでは候補を最大60件まで返します。
 */
function extractTags(doc, loc) {
  var out = [];
  var seen = {};
  var MAX_RAW = 60;
  var SKIP_TEXTS = { タグ: 1, Tag: 1, Tags: 1, tag: 1, tags: 1 };

  function add(raw) {
    if (typeof raw !== 'string' || out.length >= MAX_RAW) return;
    var tag = raw.trim().replace(/^#+/, '').trim();
    /* 件数表示「タグ名 (123)」の末尾を取り除きます。 */
    tag = tag.replace(/\s*[（(]\s*[\d,]+\s*[）)]\s*$/, '').trim();
    if (!tag || tag.length > 100) return;
    if (SKIP_TEXTS[tag]) return;
    if (tag.indexOf('://') !== -1 || tag.indexOf('/') !== -1) return;
    var key = tag.toLowerCase();
    if (seen[key]) return;
    seen[key] = 1;
    out.push(tag);
  }

  function addList(text) {
    if (typeof text !== 'string') return;
    var parts = text.split(/[,、\n]/);
    for (var i = 0; i < parts.length; i++) add(parts[i]);
  }

  function qsa(root, selector) {
    try {
      return Array.prototype.slice.call(root.querySelectorAll(selector) || []);
    } catch (_e) {
      return [];
    }
  }

  function attr(el, name) {
    try {
      if (el && typeof el.getAttribute === 'function') {
        var v = el.getAttribute(name);
        if (v != null) return v;
      }
    } catch (_e) {
      /* 属性が読めない要素は飛ばします */
    }
    return el ? el[name] : null;
  }

  function textOf(el) {
    return el && typeof el.textContent === 'string' ? el.textContent : '';
  }

  function decode(s) {
    try {
      return decodeURIComponent(s);
    } catch (_e) {
      return s;
    }
  }

  /* hrefからパス＋クエリを取り出します（相対URLでも判定
     できるよう、失敗時は文字列のまま扱います）。 */
  function pathAndQuery(href) {
    try {
      var u = new URL(href, (loc && loc.href) || undefined);
      return { path: u.pathname, params: u.searchParams };
    } catch (_e) {
      return { path: String(href || ''), params: null };
    }
  }

  /* タグリンクのURLからタグ名を取り出します。
     kinds: 'hashtag'（/hashtag/名前）、'tags'（/tags/名前・
     /tag/名前）、'query'（?tag=名前・?filters[tag]=名前）。 */
  function tagFromHref(href, kinds) {
    if (!href) return null;
    var pq = pathAndQuery(href);
    var m = null;
    if (kinds.hashtag) {
      m = /\/hashtag\/([^/?#]+)/.exec(pq.path);
      if (m) return decode(m[1]);
    }
    if (kinds.tags) {
      m = /\/(?:tags|tag)\/([^/?#]+)/.exec(pq.path);
      if (m) return decode(m[1]);
    }
    if (kinds.query && pq.params) {
      var q =
        pq.params.get('tag') ||
        pq.params.get('filters[tag]') ||
        pq.params.get('filters%5Btag%5D');
      if (q) return q;
    }
    return null;
  }

  function scanAnchors(root, kinds) {
    var anchors = qsa(root, 'a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var tag = tagFromHref(attr(anchors[i], 'href'), kinds);
      if (tag) add(tag);
    }
  }

  /* data-tag属性や、クラス名にtagを含む要素の文字を拾います。
     子要素を持つコンテナは、複数タグが連結した文字になる
     ため飛ばします。 */
  /* class名の部分一致だけでは stage / vintage 等も当たる
     ため、tag が語の切れ目にあるクラスだけを対象にします。 */
  function classLooksLikeTag(el) {
    var cls = attr(el, 'class');
    if (typeof cls !== 'string') return false;
    return cls.split(/\s+/).some(function (token) {
      return (
        /(^|[-_])tags?([-_]|$)/i.test(token) ||
        /^tags?[A-Z]/.test(token) ||
        /[a-z]Tags?([A-Z]|$)/.test(token)
      );
    });
  }

  function scanTagElements() {
    var els = qsa(doc, '[data-tag]');
    var i;
    for (i = 0; i < els.length; i++) add(attr(els[i], 'data-tag'));
    els = qsa(doc, 'a[class*="tag"], a[class*="Tag"]');
    for (i = 0; i < els.length; i++) {
      if (!classLooksLikeTag(els[i])) continue;
      var t = textOf(els[i]).trim();
      if (t && t.length <= 50) add(t);
    }
    els = qsa(doc, '[class*="tag"], [class*="Tag"]');
    for (i = 0; i < els.length; i++) {
      var el = els[i];
      if (!classLooksLikeTag(el)) continue;
      if (el.children && el.children.length) continue;
      var s = textOf(el).trim();
      if (s && s.length <= 50 && s.indexOf(':') === -1 && s.indexOf('：') === -1) {
        add(s);
      }
    }
  }

  function metaContents(selector) {
    return qsa(doc, selector)
      .map(function (el) {
        return attr(el, 'content');
      })
      .filter(function (v) {
        return typeof v === 'string' && v;
      });
  }

  /* script内の "keywords":[...]（YouTubeのytInitialDataや
     JSON-LD）を拾います。巨大なscriptを全部走査しないよう、
     文字列の有無を先に確認します。 */
  function scanScriptKeywords() {
    var scripts = qsa(doc, 'script');
    for (var i = 0; i < scripts.length; i++) {
      var src = textOf(scripts[i]);
      if (!src || src.indexOf('"keywords"') === -1) continue;
      var m = /"keywords"\s*:\s*\[((?:"(?:[^"\\]|\\.)*"\s*,?\s*)+)\]/.exec(src);
      if (m) {
        try {
          var arr = JSON.parse('[' + m[1] + ']');
          for (var j = 0; j < arr.length; j++) add(arr[j]);
          continue;
        } catch (_e) {
          /* 読めなければ文字列形式を試します */
        }
      }
      var s = /"keywords"\s*:\s*"([^"]*)"/.exec(src);
      if (s) addList(s[1]);
    }
  }

  var host = String((loc && loc.hostname) || '')
    .toLowerCase()
    .replace(/^(www\.|m\.)/, '');
  function isHost(domain) {
    return host === domain || host.slice(-(domain.length + 1)) === '.' + domain;
  }

  /* ---- サイト別抽出 ---- */
  if (isHost('pixiv.net')) {
    /* 作品ページのタグは /tags/タグ名/artworks 形式の
       リンクです（/en/tags/ 等の言語付きも同じ判定）。 */
    scanAnchors(doc, { tags: true });
    scanTagElements();
  } else if (isHost('x.com') || isHost('twitter.com')) {
    /* ハッシュタグは /hashtag/名前 形式のリンクです。
       タイムラインの他投稿を拾わないよう、まずmain内を
       見て、無ければページ全体へ広げます。 */
    var scope = null;
    try {
      scope =
        doc.querySelector('main') || doc.querySelector('[role="main"]');
    } catch (_e) {
      scope = null;
    }
    if (scope) scanAnchors(scope, { hashtag: true });
    if (!out.length) scanAnchors(doc, { hashtag: true });
  } else if (isHost('youtube.com') || isHost('youtu.be')) {
    /* 説明欄のハッシュタグ（/hashtag/名前）を先に、
       次に投稿者が付けたキーワード（meta keywordsと
       ytInitialDataのkeywords）を拾います。 */
    scanAnchors(doc, { hashtag: true });
    metaContents('meta[name="keywords"]').forEach(addList);
    scanScriptKeywords();
  } else if (
    isHost('fanbox.cc') ||
    isHost('patreon.com') ||
    isHost('poipiku.com')
  ) {
    /* FANBOX・Patreon・ポイピクはタグリンクの形式が
       サイトや画面で揺れるため、/tags/・/tag/・?tag=・
       ?filters[tag]= の全候補と、タグ要素の文字を試します。 */
    scanAnchors(doc, { tags: true, query: true, hashtag: true });
    scanTagElements();
  }

  /* ---- 汎用フォールバック ----
     サイト別で何も取れなかったとき（対応外サイトを含む）
     だけ使います。実タグに近い順に試します。 */
  if (!out.length) {
    metaContents('meta[property="article:tag"]').forEach(add);
    var relTags = qsa(doc, 'a[rel~="tag"]');
    for (var i = 0; i < relTags.length; i++) {
      var t = textOf(relTags[i]).trim();
      if (t) {
        add(t);
      } else {
        var pq = pathAndQuery(attr(relTags[i], 'href') || '');
        var seg = pq.path.replace(/\/+$/, '').split('/').pop();
        if (seg) add(decode(seg));
      }
    }
    metaContents('meta[name="keywords"]').forEach(addList);
    metaContents('meta[name="news_keywords"]').forEach(addList);
    var items = qsa(doc, '[itemprop="keywords"]');
    for (var j = 0; j < items.length; j++) {
      addList(attr(items[j], 'content') || textOf(items[j]));
    }
    scanAnchors(doc, { hashtag: true });
    scanScriptKeywords();
  }

  return out;
}

if (
  typeof module !== 'undefined' &&
  module.exports &&
  typeof window === 'undefined'
) {
  module.exports = { extractTags: extractTags };
} else {
  return extractTags(document, location);
}
