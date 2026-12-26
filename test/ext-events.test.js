'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic.js');

const ev = (id, type, mode, tabId) => {
  const e = { id, type, at: id * 1000, mode, payload: {} };
  if (tabId) e.tabId = tabId;
  return e;
};

const QUEUE = [
  ev(1, 'library.saved', 'secret', 'tab-s'),
  ev(2, 'bookmark.added', 'normal'),
  ev(3, 'tab.created', 'normal', 'tab-a'),
  ev(4, 'tab.created', 'secret', 'tab-s'),
  ev(5, 'tree.nodeAdded', 'temp', 'tab-t1'),
  ev(6, 'tree.nodeAdded', 'temp', 'tab-t2'),
  ev(7, 'download.completed', 'normal'),
  ev(8, 'download.completed', 'temp'),
  ev(9, 'mode.switched', 'secret'),
  ev(10, 'section.created', 'temp')
];
const ids = (res) => res.events.map((e) => e.id);

test('ext events: ring buffer drops the oldest', () => {
  const queue = [];
  for (let i = 1; i <= 505; i++) {
    L.pushExtEvent(queue, ev(i, 'tab.created', 'normal', 't'));
  }
  assert.equal(queue.length, 500);
  assert.equal(queue[0].id, 6);
  assert.equal(queue[queue.length - 1].id, 505);
});

test('ext events: permission areas are separate', () => {
  /* paradoxRead alone: no library/bookmark/download events. */
  let res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted: { read: true }
  });
  assert.deepEqual(ids(res), [3]);
  /* write implies read. */
  res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted: { write: true }
  });
  assert.deepEqual(ids(res), [3]);
  /* library only, from any mode (single shared list). */
  res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted: { library: true }
  });
  assert.deepEqual(ids(res), [1]);
  res = L.filterExtEvents(QUEUE, {
    mode: 'temp',
    tabId: 'tab-t1',
    granted: { bookmarks: true }
  });
  assert.deepEqual(ids(res), [2]);
  /* No permissions at all: empty, not an error. */
  res = L.filterExtEvents(QUEUE, { mode: 'normal', granted: {} });
  assert.deepEqual(res, { events: [], cursor: 0 });
});

test('ext events: mode scope and temp tab scope', () => {
  const granted = { read: true, downloads: true };
  /* Normal page: secret/temp tab, tree, mode, section and
     download events stay out. */
  let res = L.filterExtEvents(QUEUE, { mode: 'normal', granted });
  assert.deepEqual(ids(res), [3, 7]);
  /* Secret page: only secret-mode events. */
  res = L.filterExtEvents(QUEUE, { mode: 'secret', granted });
  assert.deepEqual(ids(res), [4, 9]);
  /* Temp page: own tab's tree events and temp sections, but
     never downloads (not attributable to one temp tab) and
     never another temp tab's tree. */
  res = L.filterExtEvents(QUEUE, {
    mode: 'temp',
    tabId: 'tab-t1',
    granted
  });
  assert.deepEqual(ids(res), [5, 10]);
});

test('ext events: since, types, limit and cursor', () => {
  const granted = {
    read: true,
    library: true,
    bookmarks: true,
    downloads: true
  };
  let res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted,
    types: ['library.saved', 'bookmark.added']
  });
  assert.deepEqual(ids(res), [1, 2]);
  assert.equal(res.cursor, 2);
  /* Polling again from the cursor returns only newer events. */
  res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted,
    since: res.cursor
  });
  assert.deepEqual(ids(res), [3, 7]);
  assert.equal(res.cursor, 7);
  /* Nothing new: cursor stays at since. */
  res = L.filterExtEvents(QUEUE, { mode: 'normal', granted, since: 99 });
  assert.deepEqual(res, { events: [], cursor: 99 });
  /* Limit truncates and the cursor points at the last returned. */
  res = L.filterExtEvents(QUEUE, { mode: 'normal', granted, limit: 2 });
  assert.deepEqual(ids(res), [1, 2]);
  assert.equal(res.cursor, 2);
  /* Unknown types match nothing. */
  res = L.filterExtEvents(QUEUE, {
    mode: 'normal',
    granted,
    types: ['nope.nope']
  });
  assert.deepEqual(res.events, []);
});

test('ext events: every documented type has a permission area', () => {
  assert.deepEqual(Object.keys(L.EXT_EVENT_PERMISSIONS).sort(), [
    'bookmark.added',
    'bookmark.removed',
    'download.completed',
    'library.removed',
    'library.saved',
    'library.updated',
    'mode.switched',
    'section.created',
    'section.removed',
    'section.renamed',
    'tab.closed',
    'tab.created',
    'tree.jumped',
    'tree.nodeAdded'
  ]);
});
