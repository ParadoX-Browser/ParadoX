'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const L = require('../src/logic');
const Ext = require('../src/extensions');
const { extractTags } = require('../samples/paradox-otapix/tags.js');

/* Minimal fake DOM: just enough for the extractor's
   querySelectorAll / querySelector / getAttribute /
   textContent / children surface. Real site DOMs are
   unverified; these fixtures pin the URL/meta shapes the
   extractor is written against. */
function el(tag, attrs, text, opts) {
  const o = opts || {};
  return {
    tagName: tag.toUpperCase(),
    attrs: attrs || {},
    textContent: text || '',
    children: o.children || [],
    inMain: !!o.inMain,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name)
        ? this.attrs[name]
        : null;
    }
  };
}

function matchCompound(node, compound) {
  let rest = compound.trim();
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest) {
    const m = /^\[([a-zA-Z-]+)(?:([*~^$]?=)"([^"]*)")?\]/.exec(rest);
    if (!m) return false;
    const value = node.getAttribute(m[1]);
    if (value == null) return false;
    if (m[2] === '=' && value !== m[3]) return false;
    if (m[2] === '*=' && !value.includes(m[3])) return false;
    if (m[2] === '~=' && !value.split(/\s+/).includes(m[3])) return false;
    if (m[2] === '^=' && !value.startsWith(m[3])) return false;
    if (m[2] === '$=' && !value.endsWith(m[3])) return false;
    rest = rest.slice(m[0].length);
  }
  return true;
}

function fakeDoc(elements) {
  const query = (list, selector) =>
    list.filter((node) =>
      selector.split(',').some((part) => matchCompound(node, part))
    );
  return {
    querySelectorAll: (selector) => query(elements, selector),
    querySelector: (selector) => {
      if (selector === 'main') {
        const main = elements.filter((e) => e.inMain);
        return main.length
          ? { querySelectorAll: (sel) => query(main, sel) }
          : null;
      }
      return query(elements, selector)[0] || null;
    }
  };
}

const loc = (hostname, href) => ({ hostname, href });

test('extractTags: pixiv tag links, meta keywords not mixed in', () => {
  const doc = fakeDoc([
    el('a', { href: 'https://www.pixiv.net/tags/%E3%82%AA%E3%83%AA%E3%82%B8%E3%83%8A%E3%83%AB/artworks' }, 'オリジナル'),
    el('a', { href: '/tags/風景/artworks' }, '風景'),
    el('a', { href: '/users/12345' }, '作者'),
    el('meta', { name: 'keywords', content: 'pixiv,イラスト' })
  ]);
  assert.deepEqual(
    extractTags(doc, loc('www.pixiv.net', 'https://www.pixiv.net/artworks/1')),
    ['オリジナル', '風景']
  );
});

test('extractTags: X hashtags scoped to main', () => {
  const doc = fakeDoc([
    el('a', { href: '/hashtag/%E7%8C%AB?src=hashtag_click' }, '#猫', { inMain: true }),
    el('a', { href: 'https://x.com/hashtag/Cat' }, '#Cat', { inMain: true }),
    el('a', { href: '/hashtag/cat' }, '#cat', { inMain: true }),
    el('a', { href: '/hashtag/他人' }, '#他人')
  ]);
  assert.deepEqual(
    extractTags(doc, loc('x.com', 'https://x.com/user/status/1')),
    ['猫', 'Cat']
  );
});

test('extractTags: YouTube hashtags, meta keywords, ytInitialData', () => {
  const doc = fakeDoc([
    el('a', { href: '/hashtag/音楽' }, '#音楽'),
    el('meta', { name: 'keywords', content: 'lofi, 作業用BGM' }),
    el('script', {}, 'var ytInitialData = {"keywords":["lofi","夜"]};')
  ]);
  assert.deepEqual(
    extractTags(doc, loc('m.youtube.com', 'https://m.youtube.com/watch?v=x')),
    ['音楽', 'lofi', '作業用BGM', '夜']
  );
});

test('extractTags: FANBOX tag links and tag chips', () => {
  const doc = fakeDoc([
    el('a', { href: 'https://www.fanbox.cc/@creator/tags/イラスト' }, 'イラスト'),
    el('span', { class: 'post-tag' }, 'メイキング'),
    el('span', { class: 'stage-light' }, '舞台'),
    el('div', { 'data-tag': '限定公開' })
  ]);
  assert.deepEqual(
    extractTags(doc, loc('www.fanbox.cc', 'https://www.fanbox.cc/@creator/posts/1')),
    ['イラスト', '限定公開', 'メイキング']
  );
});

test('extractTags: Patreon filters[tag] and /tags/ links', () => {
  const doc = fakeDoc([
    el('a', { href: 'https://www.patreon.com/c/creator/posts?filters%5Btag%5D=sketch' }, 'sketch'),
    el('a', { href: '/creator/tags/commission' }, 'commission')
  ]);
  assert.deepEqual(
    extractTags(doc, loc('www.patreon.com', 'https://www.patreon.com/posts/1')),
    ['sketch', 'commission']
  );
});

test('extractTags: poipiku tag links and chips', () => {
  const doc = fakeDoc([
    el('a', { href: 'https://poipiku.com/tags/落書き/' }, '落書き'),
    el('span', { class: 'tag-chip' }, 'らくがき')
  ]);
  assert.deepEqual(
    extractTags(doc, loc('poipiku.com', 'https://poipiku.com/illust/1')),
    ['落書き', 'らくがき']
  );
});

test('extractTags: generic fallback (article:tag, rel=tag, keywords)', () => {
  const doc = fakeDoc([
    el('meta', { property: 'article:tag', content: '旅行' }),
    el('meta', { property: 'article:tag', content: '温泉' }),
    el('a', { href: '/tag/onsen', rel: 'tag' }, 'onsen'),
    el('meta', { name: 'keywords', content: '旅行, 日本' })
  ]);
  assert.deepEqual(
    extractTags(doc, loc('example.com', 'https://example.com/post')),
    ['旅行', '温泉', 'onsen', '日本']
  );
});

test('extractTags: generic JSON-LD keywords; empty page yields []', () => {
  const doc = fakeDoc([
    el('script', { type: 'application/ld+json' }, '{"keywords":"alpha,beta"}')
  ]);
  assert.deepEqual(
    extractTags(doc, loc('example.org', 'https://example.org/')),
    ['alpha', 'beta']
  );
  assert.deepEqual(
    extractTags(fakeDoc([]), loc('example.org', 'https://example.org/')),
    []
  );
});

test('tags.js runs in the page wrapper form and returns tags', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'samples', 'paradox-otapix', 'tags.js'),
    'utf8'
  );
  const doc = fakeDoc([
    el('a', { href: '/tags/風景/artworks' }, '風景')
  ]);
  const context = {
    document: doc,
    location: loc('www.pixiv.net', 'https://www.pixiv.net/artworks/1'),
    window: {},
    URL,
    console
  };
  const result = vm.runInNewContext('(function(){' + src + '\n})()', context);
  assert.deepEqual([...result], ['風景']);
});

test('normalizeLibraryTags: cleaning, dedupe, caps', () => {
  assert.deepEqual(
    L.normalizeLibraryTags([
      '#猫 ',
      '猫',
      'CAT',
      'cat',
      'a b',
      '　全角　空白　',
      42,
      null,
      '',
      '#',
      'x'.repeat(150)
    ]),
    ['猫', 'CAT', 'a_b', '全角_空白', 'x'.repeat(100)]
  );
  const many = Array.from({ length: 40 }, (_, i) => 'tag' + i);
  assert.equal(L.normalizeLibraryTags(many).length, 30);
  assert.deepEqual(L.normalizeLibraryTags('not-an-array'), []);
  assert.deepEqual(L.normalizeLibraryTags(null), []);
});

test('appendTagsToMemo: keeps memo, no duplicates', () => {
  assert.equal(L.appendTagsToMemo('', ['猫', '犬']), '#猫 #犬');
  assert.equal(L.appendTagsToMemo('感想', ['猫']), '感想\n#猫');
  assert.equal(L.appendTagsToMemo('感想\n', ['猫']), '感想\n#猫');
  assert.equal(L.appendTagsToMemo('感想 #猫', ['猫', '犬']), '感想 #猫\n#犬');
  assert.equal(L.appendTagsToMemo('感想 #CAT', ['cat']), '感想 #CAT');
  assert.equal(L.appendTagsToMemo('感想', []), '感想');
  assert.equal(L.appendTagsToMemo('', []), '');
});

test('matchPatternMatches: Chrome match pattern semantics', () => {
  assert.equal(Ext.matchPatternMatches('<all_urls>', 'https://x.com/a'), true);
  assert.equal(Ext.matchPatternMatches('<all_urls>', 'about:blank'), false);
  assert.equal(
    Ext.matchPatternMatches('https://*.pixiv.net/*', 'https://www.pixiv.net/artworks/1'),
    true
  );
  assert.equal(
    Ext.matchPatternMatches('https://*.pixiv.net/*', 'https://pixiv.net/'),
    true
  );
  assert.equal(
    Ext.matchPatternMatches('https://*.pixiv.net/*', 'https://evilpixiv.net/'),
    false
  );
  assert.equal(
    Ext.matchPatternMatches('https://*.pixiv.net/*', 'http://www.pixiv.net/'),
    false
  );
  assert.equal(
    Ext.matchPatternMatches('*://*.x.com/hashtag/*', 'http://mobile.x.com/hashtag/cat'),
    true
  );
  assert.equal(
    Ext.matchPatternMatches('https://example.com/tags/*', 'https://example.com/other'),
    false
  );
  assert.equal(Ext.matchPatternMatches('not a pattern', 'https://x.com/'), false);
  assert.equal(Ext.matchPatternMatches('<all_urls>', 'not a url'), false);
});

test('libraryTagsHook: declaration parsing and validation', () => {
  assert.deepEqual(
    Ext.libraryTagsHook({
      paradox: { library_tags: { matches: ['<all_urls>'], js: 'tags.js' } }
    }),
    { matches: ['<all_urls>'], js: 'tags.js' }
  );
  assert.equal(
    Ext.libraryTagsHook({
      paradox: { library_tags: { matches: ['<all_urls>'], js: '../evil.js' } }
    }),
    null
  );
  assert.equal(
    Ext.libraryTagsHook({
      paradox: { library_tags: { matches: [], js: 'tags.js' } }
    }),
    null
  );
  assert.equal(Ext.libraryTagsHook({}), null);
  assert.equal(Ext.libraryTagsHook(null), null);
});

test('OtaPix manifest contract and confirmation summary', () => {
  const dir = path.join(__dirname, '..', 'samples', 'paradox-otapix');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  );
  assert.equal(manifest.name, 'OtaPix');
  assert.deepEqual(manifest.permissions, ['paradoxLibraryTags']);
  assert.deepEqual(manifest.paradox.library_tags, {
    matches: ['<all_urls>'],
    js: 'tags.js'
  });
  assert.equal(manifest.icons['16'], 'icons/icon16.png');
  assert.equal(manifest.action.default_icon['16'], 'icons/icon16.png');
  for (const file of ['tags.js', 'popup.html', 'popup.js', 'README.md']) {
    assert.ok(fs.existsSync(path.join(dir, file)), file);
  }
  const summary = Ext.permissionSummary(manifest);
  assert.ok(
    summary.permissions.some(
      (p) => p.name === 'paradoxLibraryTags' && p.label.includes('タグ')
    )
  );
  /* <all_urls> must be visible as a target site. */
  assert.ok(summary.sites.some((s) => s.label === 'すべてのサイト'));
  assert.equal(Ext.paradoxPermissions(manifest).libraryTags, true);
});

test('OtaPix installs and lists with the libraryTags hook', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'paradox-otapix-'));
  const userData = path.join(base, 'userData');
  const dir = path.join(__dirname, '..', 'samples', 'paradox-otapix');
  const installed = Ext.installFromPath(userData, dir);
  assert.equal(installed.name, 'OtaPix');
  assert.equal(installed.paradox.libraryTags, true);
  assert.deepEqual(installed.libraryTags, {
    matches: ['<all_urls>'],
    js: 'tags.js'
  });
  const list = Ext.listInstalled(userData);
  assert.equal(list.length, 1);
  assert.equal(list[0].paradox.libraryTags, true);
  assert.deepEqual(list[0].libraryTags.matches, ['<all_urls>']);
});
