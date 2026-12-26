'use strict';
/* Pure helpers for the ParadoX Discord archive sample.
   Keyword extraction, Discord message formatting and webhook
   URL validation only — no DOM, no network, no page fetching.
   Loaded as a plain script in the popup (window.ParadoxDiscord)
   and required directly from Node tests (module.exports). */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ParadoxDiscord = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  /* Particles, auxiliaries and generic page words that make
     useless keywords. Single characters are dropped separately. */
  const STOPWORDS = new Set([
    'する', 'した', 'して', 'される', 'された', 'いる', 'いた',
    'ある', 'あった', 'なる', 'なった', 'こと', 'もの', 'ため',
    'これ', 'それ', 'あれ', 'この', 'その', 'あの', 'ここ', 'そこ',
    'について', 'による', 'として', 'から', 'まで', 'より', 'など',
    'だけ', 'ほど', 'くらい', 'ぐらい', 'という', 'といった',
    'そして', 'しかし', 'また', 'さらに', 'つまり', '例えば',
    '公式', 'サイト', 'ページ', '情報', '紹介', '概要', '詳細',
    '一覧', 'ホーム', 'トップ', '記事', 'こちら', 'あちら',
    'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are',
    'was', 'were', 'will', 'can', 'all', 'not', 'but', 'you',
    'your', 'our', 'its', 'into', 'over', 'after', 'before',
    'about', 'page', 'site', 'web', 'http', 'https', 'www', 'com'
  ]);

  function normalize(text) {
    return String(text || '')
      .normalize('NFKC')
      .toLowerCase();
  }

  /* Split text into word-like tokens. Intl.Segmenter knows
     Japanese word boundaries; without it, fall back to runs of
     the same script (kanji / katakana / hiragana / latin). */
  function tokenize(text) {
    const src = normalize(text);
    let parts = null;
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const seg = new Intl.Segmenter('ja', { granularity: 'word' });
        parts = [...seg.segment(src)]
          .filter((s) => s.isWordLike)
          .map((s) => s.segment);
      }
    } catch (_e) {
      parts = null;
    }
    if (!parts) {
      parts =
        src.match(
          /[a-z0-9][a-z0-9_-]*|[ァ-ヶー]+|[一-鿿々]+|[ぁ-ん]+/g
        ) || [];
    }
    return parts
      .map((t) => t.replace(/^[・\-_]+|[・\-_]+$/g, ''))
      .filter((t) => {
        if ([...t].length < 2) return false;
        if (/^[0-9]+$/.test(t)) return false;
        if (STOPWORDS.has(t)) return false;
        return true;
      });
  }

  /* Keywords from library metadata only (sectionPath / memo /
     title / description). Section segments and the user's own
     memo weigh most; description is the weakest signal.
     Returns at most `max` keywords (default 6), best first. */
  function extractKeywords(item, max) {
    const limit = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : 6;
    const scores = new Map(); // token -> {score, order}
    let order = 0;
    const add = (token, weight) => {
      const cur = scores.get(token);
      if (cur) cur.score += weight;
      else scores.set(token, { score: weight, order: order++ });
    };
    const addField = (text, weight) => {
      const counts = new Map();
      for (const token of tokenize(text)) {
        const n = (counts.get(token) || 0) + 1;
        counts.set(token, n);
        if (n <= 3) add(token, weight);
      }
    };

    const sections = String((item && item.sectionPath) || '')
      .split('/')
      .map((s) => normalize(s).trim())
      .filter(Boolean);
    for (const section of sections) {
      if ([...section].length <= 16 && !/\s/.test(section)) {
        if ([...section].length >= 2 && !STOPWORDS.has(section)) {
          add(section, 8);
        }
      } else {
        addField(section, 5);
      }
    }
    addField(item && item.memo, 4);
    addField(item && item.title, 3);
    addField(item && item.description, 1);

    return [...scores.entries()]
      .sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order)
      .slice(0, limit)
      .map(([token]) => token);
  }

  /* Editable keyword field: "a / b, c" -> ['a', 'b', 'c']. */
  function parseKeywords(text) {
    const seen = new Set();
    const out = [];
    for (const part of String(text || '').split(/[,、/／\s]+/)) {
      const kw = part.trim();
      if (!kw || seen.has(kw)) continue;
      seen.add(kw);
      out.push(kw);
      if (out.length >= 10) break;
    }
    return out;
  }

  function escapeMarkdown(text) {
    return String(text || '').replace(/([\\`*_~|])/g, '\\$1');
  }

  function oneLine(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* Discord message body. The URL stays last and intact when
     truncating to Discord's 2000-character limit: the memo is
     cut first, then the title, then the keyword line. */
  function formatMessage(item, keywords) {
    const url = oneLine(item && item.url);
    const kws = (keywords || []).map(oneLine).filter(Boolean);
    let title = escapeMarkdown(oneLine(item && item.title) || url);
    let kwLine = kws.length
      ? 'キーワード: ' + kws.map(escapeMarkdown).join(' / ')
      : '';
    let memo = oneLine(item && item.memo);
    memo = memo ? 'メモ: ' + escapeMarkdown(memo) : '';
    const build = () =>
      ['**' + title + '**', kwLine, memo, url].filter(Boolean).join('\n');
    let content = build();
    const cut = (line, excess) =>
      line.length > excess + 1 ? line.slice(0, line.length - excess - 1) + '…' : '';
    if (content.length > 2000 && memo) {
      memo = cut(memo, content.length - 2000);
      content = build();
    }
    if (content.length > 2000) {
      title = cut(title, content.length - 2000);
      content = build();
    }
    if (content.length > 2000 && kwLine) {
      kwLine = cut(kwLine, content.length - 2000);
      content = build();
    }
    if (content.length > 2000) content = content.slice(0, 1999) + '…';
    return content;
  }

  function buildPayload(item, keywords) {
    return {
      content: formatMessage(item, keywords),
      /* A title or memo containing @everyone must not ping. */
      allowed_mentions: { parse: [] }
    };
  }

  /* Only real Discord webhook URLs: https, discord.com or
     discordapp.com, /api/webhooks/<id>/<token>. Returns the
     normalized URL, or null. */
  function validateWebhookUrl(text) {
    let url;
    try {
      url = new URL(String(text || '').trim());
    } catch (_e) {
      return null;
    }
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'discord.com' && url.hostname !== 'discordapp.com') {
      return null;
    }
    const path = url.pathname.replace(/\/+$/, '');
    if (!/^\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(path)) return null;
    return 'https://' + url.hostname + path;
  }

  /* Content fingerprint (FNV-1a) so an edited library item
     counts as unsent again. savedAt/id are excluded. */
  function itemHash(item) {
    const src = JSON.stringify([
      (item && item.title) || '',
      (item && item.url) || '',
      (item && item.description) || '',
      (item && item.sectionPath) || '',
      (item && item.memo) || ''
    ]);
    let hash = 0x811c9dc5;
    for (let i = 0; i < src.length; i++) {
      hash ^= src.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16);
  }

  return {
    tokenize,
    extractKeywords,
    parseKeywords,
    escapeMarkdown,
    formatMessage,
    buildPayload,
    validateWebhookUrl,
    itemHash
  };
});
