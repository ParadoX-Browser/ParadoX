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

test('youtube-background: visibility override and restore (fallback)', () => {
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

function fakeVideo(opts = {}) {
  return {
    paused: opts.paused !== undefined ? opts.paused : false,
    ended: !!opts.ended,
    readyState: opts.readyState !== undefined ? opts.readyState : 4,
    videoWidth: opts.width || 640,
    videoHeight: opts.height || 360,
    disablePictureInPicture: !!opts.disablePip,
    playCalls: 0,
    pipCalls: 0,
    play() { this.playCalls++; this.paused = false; return Promise.resolve(); },
    requestPictureInPicture() {
      this.pipCalls++;
      if (opts.pipError) return Promise.reject(opts.pipError);
      return Promise.resolve({});
    }
  };
}

function fakePipDoc(videos, opts = {}) {
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    hasFocus: () => true,
    pictureInPictureEnabled: opts.pipEnabled !== false,
    pictureInPictureElement: null,
    exitCalls: 0,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: () => videos,
    exitPictureInPicture() {
      doc.exitCalls++;
      doc.pictureInPictureElement = null;
      return Promise.resolve();
    }
  };
  for (const v of videos) {
    if (typeof v.requestPictureInPicture !== 'function') continue;
    const orig = v.requestPictureInPicture.bind(v);
    v.requestPictureInPicture = () =>
      orig().then((r) => { doc.pictureInPictureElement = v; return r; });
  }
  return doc;
}

test('darling-watching: pickVideo prefers playing and largest', () => {
  const small = fakeVideo({ width: 320, height: 180 });
  const big = fakeVideo({ width: 1280, height: 720 });
  const pausedBig = fakeVideo({ paused: true, width: 1920, height: 1080 });
  assert.equal(YtBackground.pickVideo([small, big, pausedBig]), big);
  assert.equal(YtBackground.pickVideo([pausedBig]), null);
  assert.equal(
    YtBackground.pickVideo([pausedBig], { allowPaused: true }), pausedBig);
  const noPip = fakeVideo({ disablePip: true, width: 1920, height: 1080 });
  assert.equal(YtBackground.pickVideo([noPip, small]), small);
  assert.equal(YtBackground.pickVideo([]), null);
});

test('darling-watching: hidden enters PiP, visible exits PiP', async () => {
  const video = fakeVideo();
  const doc = fakePipDoc([video]);
  const states = [];
  const c = YtBackground.createController({
    document: doc, window: { addEventListener: () => {} },
    onStatus: (s) => states.push(s)
  });
  assert.equal(await c.handleVisibility(true), 'pip');
  assert.equal(video.pipCalls, 1);
  assert.equal(doc.pictureInPictureElement, video);
  assert.equal(c.getState().autoPip, true);
  assert.equal(c.getState().fallbackActive, false);
  /* hiddenのまま再度呼ばれても二重に入らない */
  assert.equal(await c.handleVisibility(true), 'already-pip');
  assert.equal(video.pipCalls, 1);

  assert.equal(await c.handleVisibility(false), 'returned');
  assert.equal(doc.exitCalls, 1);
  assert.equal(doc.pictureInPictureElement, null);
  assert.deepEqual(states, ['pip', 'already-pip', 'returned']);
});

test('darling-watching: OFF does not auto-PiP', async () => {
  const video = fakeVideo();
  const doc = fakePipDoc([video]);
  const c = YtBackground.createController({ document: doc, window: null });
  c.setEnabled(false);
  assert.equal(await c.handleVisibility(true), 'disabled');
  assert.equal(video.pipCalls, 0);
});

test('darling-watching: no playing video does nothing', async () => {
  const video = fakeVideo({ paused: true });
  const doc = fakePipDoc([video]);
  const c = YtBackground.createController({ document: doc, window: null });
  assert.equal(await c.handleVisibility(true), 'no-video');
  assert.equal(video.pipCalls, 0);
  assert.equal(c.getState().fallbackActive, false);
});

test('darling-watching: PiP rejection falls back to visibility override', async () => {
  const err = new Error('gesture required');
  err.name = 'NotAllowedError';
  const video = fakeVideo({ pipError: err });
  const doc = fakePipDoc([video]);
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  const c = YtBackground.createController({
    document: doc,
    window: { addEventListener: () => {}, removeEventListener: () => {} }
  });
  assert.equal(await c.handleVisibility(true), 'fallback');
  assert.equal(c.getState().fallbackActive, true);
  assert.equal(c.getState().lastErrorName, 'NotAllowedError');
  /* フォールバック中は可視性判定が「見えている」になる */
  assert.equal(doc.hidden, false);
  assert.equal(doc.visibilityState, 'visible');
  /* 戻ったらフォールバックは切れる */
  assert.equal(await c.handleVisibility(false), 'visible');
  assert.equal(c.getState().fallbackActive, false);
  assert.equal(doc.hidden, true);
});

test('darling-watching: PiP unsupported environment falls back', async () => {
  const video = fakeVideo();
  delete video.requestPictureInPicture;
  const doc = fakePipDoc([video], { pipEnabled: false });
  const c = YtBackground.createController({
    document: doc,
    window: { addEventListener: () => {}, removeEventListener: () => {} }
  });
  assert.equal(await c.handleVisibility(true), 'fallback');
  assert.equal(c.getState().fallbackActive, true);
  /* 手動ボタンはフォールバックのON/OFF切り替えになる */
  assert.equal(await c.manualToggle(), 'fallback-off');
  assert.equal(await c.manualToggle(), 'fallback');
});

test('darling-watching: manual PiP is not auto-exited on visible', async () => {
  const video = fakeVideo({ paused: true });
  const doc = fakePipDoc([video]);
  const c = YtBackground.createController({ document: doc, window: null });
  assert.equal(await c.manualToggle(), 'manual-pip');
  assert.equal(doc.pictureInPictureElement, video);
  assert.equal(await c.handleVisibility(false), 'visible');
  assert.equal(doc.exitCalls, 0);
  assert.equal(await c.manualToggle(), 'exited');
  assert.equal(doc.pictureInPictureElement, null);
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
