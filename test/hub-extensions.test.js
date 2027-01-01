'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const NoShorts = require('../samples/paradox-no-shorts/lib.js');
const YtBackground = require('../samples/paradox-youtube-background/lib.js');
const AdZapper = require('../samples/paradox-ad-zapper/lib.js');
const GameFit = require('../samples/paradox-game-fit/lib.js');

test('no-shorts: CSS hides shelves and guide entries, not the player', () => {
  const css = NoShorts.shortsCss();
  assert.ok(css.includes('ytd-rich-shelf-renderer[is-shorts]'));
  assert.ok(css.includes('ytd-guide-entry-renderer:has(a[href^="/shorts"])'));
  assert.ok(css.includes('display: none !important'));
  assert.ok(!css.includes('ytd-reel-video-renderer'));
});

test('no-shorts: chip text detection', () => {
  assert.equal(NoShorts.isShortsChipText('ショート'), true);
  assert.equal(NoShorts.isShortsChipText(' Shorts '), true);
  assert.equal(NoShorts.isShortsChipText('すべて'), false);
  assert.equal(NoShorts.isShortsChipText(''), false);
  assert.equal(NoShorts.isShortsChipText(null), false);
});

test('youtube-background: visibility override and restore', () => {
  const listeners = [];
  const doc = {
    hidden: true,
    visibilityState: 'hidden',
    hasFocus: () => false,
    addEventListener: (type, fn, capture) =>
      listeners.push({ type, fn, capture }),
    removeEventListener: () => {}
  };
  const win = { addEventListener: () => {}, removeEventListener: () => {} };
  const handle = YtBackground.installVisibilityOverride(doc, win);
  assert.equal(doc.hidden, false);
  assert.equal(doc.visibilityState, 'visible');
  assert.equal(doc.hasFocus(), true);

  let stopped = 0;
  const event = {
    stopImmediatePropagation: () => stopped++,
    stopPropagation: () => stopped++
  };
  listeners[0].fn(event);
  assert.equal(stopped, 2);

  handle.setEnabled(false);
  assert.equal(doc.hidden, true);
  assert.equal(doc.visibilityState, 'hidden');
  assert.equal(doc.hasFocus(), false);
  listeners[0].fn(event);
  assert.equal(stopped, 2);

  handle.restore();
  assert.equal(doc.hidden, true);
});

function fakeEl(tagName, opts = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    id: opts.id || '',
    className: opts.className || '',
    classList: (opts.className || '').split(/\s+/).filter(Boolean),
    parentElement: opts.parent || null,
    children: opts.children || []
  };
  if (el.parentElement && !el.parentElement.children.includes(el)) {
    el.parentElement.children.push(el);
  }
  return el;
}

test('ad-zapper: selector from stable id', () => {
  assert.equal(
    AdZapper.buildSelector(fakeEl('div', { id: 'ad-banner' })),
    '#ad-banner'
  );
  assert.equal(AdZapper.isStableId('ad-123456'), false);
  assert.equal(AdZapper.isStableId('123abc'), false);
});

test('ad-zapper: selector path with classes and nth-of-type', () => {
  const body = fakeEl('body');
  const wrap = fakeEl('div', { className: 'content', parent: body });
  const first = fakeEl('div', { className: 'ad-box', parent: wrap });
  const second = fakeEl('div', { className: 'ad-box', parent: wrap });
  assert.ok(first);
  assert.equal(
    AdZapper.buildSelector(second),
    'body > div.content > div.ad-box:nth-of-type(2)'
  );
});

test('ad-zapper: rule add / undo / clear are pure', () => {
  let rules = {};
  rules = AdZapper.addRule(rules, 'example.com', '#ad');
  rules = AdZapper.addRule(rules, 'example.com', '#ad');
  rules = AdZapper.addRule(rules, 'example.com', '.banner');
  assert.deepEqual(rules, { 'example.com': ['#ad', '.banner'] });

  const undone = AdZapper.removeLastRule(rules, 'example.com');
  assert.equal(undone.removed, '.banner');
  assert.deepEqual(undone.rules, { 'example.com': ['#ad'] });
  assert.deepEqual(rules, { 'example.com': ['#ad', '.banner'] });

  const cleared = AdZapper.clearHostRules(undone.rules, 'example.com');
  assert.equal(cleared.count, 1);
  assert.deepEqual(cleared.rules, {});

  assert.equal(AdZapper.rulesCss([]), '');
  assert.ok(AdZapper.rulesCss(['#ad']).includes('#ad'));
});

test('game-fit: fit scale keeps aspect ratio (KanColle 1200x720)', () => {
  assert.equal(GameFit.fitScale(1920, 1080, 1200, 720), 1.5);
  assert.equal(GameFit.fitScale(800, 600, 1200, 720), 800 / 1200);
  assert.equal(GameFit.fitScale(0, 600, 1200, 720), 1);
  assert.equal(GameFit.fitScale(800, 600, 0, 720), 1);
});

test('game-fit: candidate picking', () => {
  const picked = GameFit.pickCandidate([
    { kind: 'canvas', width: 300, height: 250 },
    { kind: 'iframe', width: 1200, height: 720 },
    { kind: 'canvas', width: 728, height: 90 }
  ]);
  assert.equal(picked.kind, 'iframe');
  assert.equal(GameFit.pickCandidate([]), null);
  assert.equal(
    GameFit.pickCandidate([{ kind: 'canvas', width: 100, height: 100 }]),
    null
  );
  const tie = GameFit.pickCandidate([
    { kind: 'iframe', width: 1200, height: 720 },
    { kind: 'canvas', width: 1200, height: 720 }
  ]);
  assert.equal(tie.kind, 'canvas');
});

test('game-fit: needsFit band', () => {
  assert.equal(GameFit.needsFit(1.0), false);
  assert.equal(GameFit.needsFit(1.5), true);
  assert.equal(GameFit.needsFit(0.5), true);
});
