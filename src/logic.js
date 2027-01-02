'use strict';
/* Shared pure logic: worldline tree, expiry, search. Used by the renderer
   (window.ParadoxLogic) and by node tests (module.exports). */

/* UI strings are Japanese keys translated by i18n.js (the active
   language is set by the renderer / main process). */
const trLogic =
  typeof module !== 'undefined' && module.exports
    ? require('./i18n').tr
    : (s) => window.ParadoxI18n.tr(s);

const DAY_MS = 24 * 60 * 60 * 1000;
const WORLDLINE_RETENTION_MS = 3 * DAY_MS;

function uid(prefix) {
  return (
    (prefix || 'id') +
    '-' +
    Date.now().toString(36) +
    '-' +
    Math.random().toString(36).slice(2, 9)
  );
}

/* Retention days -> expiry timestamp.
   0 = today only (next local midnight). n>0 = now + n days. */
function expiryForDays(days, now) {
  const t = now instanceof Date ? now.getTime() : now || Date.now();
  const d = Math.max(0, Math.floor(Number(days) || 0));
  if (d === 0) {
    const dt = new Date(t);
    dt.setHours(24, 0, 0, 0);
    return dt.getTime();
  }
  return t + d * DAY_MS;
}

function createNode(url, title, parentId, now) {
  const t = now || Date.now();
  return {
    id: uid('node'),
    url: url || 'paradox://home',
    title: title || '',
    parentId: parentId || null,
    children: [],
    lastChildId: null,
    pinned: false,
    /* Retention overrides set from the worldline panel badge:
       permanent = never expires; retentionDays = keep this many days
       (0 = today only) instead of the default; retentionSetAt = when
       the override was chosen, so the countdown runs from then. */
    permanent: false,
    retentionDays: null,
    retentionSetAt: null,
    createdAt: t,
    lastOpenedAt: t
  };
}

/* Add a child node under parentId. Returns the new node. */
function addChild(nodes, parentId, url, title, now) {
  const node = createNode(url, title, parentId, now);
  nodes[node.id] = node;
  const parent = nodes[parentId];
  if (parent) {
    parent.children.push(node.id);
    parent.lastChildId = node.id;
  }
  return node;
}

/* Ids on the path from the root down to nodeId (inclusive). */
function pathTo(nodes, nodeId) {
  const path = [];
  let cur = nodes[nodeId];
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur.id);
    cur = cur.parentId ? nodes[cur.parentId] : null;
  }
  return path;
}

function subtreeIds(nodes, rootId) {
  const out = [];
  const stack = [rootId];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !nodes[id]) continue;
    seen.add(id);
    out.push(id);
    for (const c of nodes[id].children) stack.push(c);
  }
  return out;
}

/* The node most recently opened in this tab (max lastOpenedAt). */
function lastOpenedNodeId(nodes) {
  let best = null;
  let bestAt = -1;
  for (const id of Object.keys(nodes)) {
    const at = nodes[id].lastOpenedAt || nodes[id].createdAt || 0;
    if (at > bestAt) {
      bestAt = at;
      best = id;
    }
  }
  return best;
}

/* The "main line": from the root, always following the child that was
   opened last (lastChildId). Its leaf is where forward navigation
   leads, so it is not treated as temporary either. */
function mainlineIds(nodes, rootId) {
  const out = [];
  const seen = new Set();
  let cur = nodes[rootId];
  if (!cur) {
    // Fall back to the parentless node.
    cur = Object.values(nodes).find((n) => !n.parentId) || null;
  }
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur.id);
    cur = cur.lastChildId ? nodes[cur.lastChildId] : null;
  }
  return out;
}

/* Expiry timestamp for a node, or null when it never expires.
   A per-node retentionDays override counts from when it was set (or
   from the last open, whichever is later); 0 means today only. */
function nodeExpiry(node, retentionMs) {
  if (!node || node.permanent) return null;
  const retention = retentionMs == null ? WORLDLINE_RETENTION_MS : retentionMs;
  const base = Math.max(
    node.lastOpenedAt || node.createdAt || 0,
    node.retentionSetAt || 0
  );
  if (node.retentionDays != null) {
    return expiryForDays(node.retentionDays, base);
  }
  return base + retention;
}

/* Nodes that are not "temporary": they never expire and show no
   remaining-days badge. That is any node with children (a branch
   point), the most recently opened node, the main line, the path to
   the current node, pinned nodes and permanent nodes. Only a leaf
   outside all of those can expire. */
function protectedIds(nodes, currentId) {
  const keep = new Set(pathTo(nodes, currentId));
  const rootId = keep.size ? [...keep][0] : null;
  for (const id of mainlineIds(nodes, rootId)) keep.add(id);
  const last = lastOpenedNodeId(nodes);
  if (last) for (const a of pathTo(nodes, last)) keep.add(a);
  for (const id of Object.keys(nodes)) {
    const node = nodes[id];
    const hasChildren = (node.children || []).some((c) => nodes[c]);
    if (hasChildren || node.pinned || node.permanent) {
      for (const a of pathTo(nodes, id)) keep.add(a);
    }
  }
  return keep;
}

/* Prune expired worldline leaves. Protected nodes (see protectedIds)
   are kept regardless of age; a branch point whose leaves expire in
   this pass stays until a later pass finds it childless and expired.
   Returns the list of removed node ids. */
function pruneWorldline(nodes, currentId, now, retentionMs) {
  const t = now || Date.now();
  const keep = protectedIds(nodes, currentId);
  const removed = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      if (!node || keep.has(id)) continue;
      if ((node.children || []).some((c) => nodes[c])) continue; // leaf only
      const expiry = nodeExpiry(node, retentionMs);
      if (expiry != null && t > expiry) {
        const parent = node.parentId ? nodes[node.parentId] : null;
        if (parent) {
          parent.children = parent.children.filter((c) => c !== id);
          if (parent.lastChildId === id) {
            parent.lastChildId = parent.children.length
              ? parent.children[parent.children.length - 1]
              : null;
          }
        }
        delete nodes[id];
        removed.push(id);
        changed = true;
      }
    }
  }
  return removed;
}

/* Back target: the parent node, or null at the root. Pressing back at
   the root must be a no-op (it used to be able to multiply nodes via
   stray navigation events from the still-loaded background page). */
function backTarget(nodes, nodeId) {
  const node = nodes[nodeId];
  if (!node || !node.parentId || !nodes[node.parentId]) return null;
  return node.parentId;
}

/* One arrow-key step inside the mini tree's depth columns:
   up/down move within a column (wrapping), left/right move to
   the neighbouring column at the nearest row. Returns the node
   id focus lands on (unchanged when there is nowhere to go). */
function miniTreeMove(columns, nodeId, dir) {
  const colIndex = (columns || []).findIndex((c) =>
    (c.items || []).includes(nodeId)
  );
  if (colIndex < 0) return nodeId;
  const column = columns[colIndex];
  const row = column.items.indexOf(nodeId);
  if (dir === 'up' || dir === 'down') {
    const live = column.items.filter(Boolean);
    if (live.length < 2) return nodeId;
    const at = live.indexOf(nodeId);
    const step = dir === 'down' ? 1 : -1;
    return live[(at + step + live.length) % live.length];
  }
  if (dir === 'left' || dir === 'right') {
    const next = columns[colIndex + (dir === 'right' ? 1 : -1)];
    if (!next) return nodeId;
    /* Land on the anchor row (row 1: parent / current / next)
       when there is one, else the nearest live row. */
    if (next.items[1]) return next.items[1];
    let best = null;
    let bestDist = Infinity;
    next.items.forEach((id, i) => {
      if (!id) return;
      const d = Math.abs(i - row);
      if (d < bestDist) {
        bestDist = d;
        best = id;
      }
    });
    return best || nodeId;
  }
  return nodeId;
}

/* Up/down inside the mini tree: move among the focused node's
   siblings, wrapping from the top end to the bottom end and
   back. Returns the node id focus lands on (unchanged when the
   node has no siblings). */
function miniTreeSiblingMove(nodes, nodeId, dir) {
  const node = nodes[nodeId];
  if (!node) return nodeId;
  const parent = node.parentId ? nodes[node.parentId] : null;
  const siblings = parent
    ? (parent.children || []).filter((c) => nodes[c])
    : [nodeId];
  if (siblings.length < 2) return nodeId;
  const at = siblings.indexOf(nodeId);
  if (at < 0) return nodeId;
  const step = dir === 'down' ? 1 : -1;
  return siblings[(at + step + siblings.length) % siblings.length];
}

/* Columns for the spherical fisheye mini tree (approved design):
   left = before (parent) with the parent's siblings above/below,
   centre = now (the selected node) with its siblings, right =
   next (the forward child) with the child's siblings. Each
   column is a fixed 4-row window [above, anchor, below, below2]
   so the anchor always sits in the second row and all three
   columns share the same row heights; empty slots are null.
   Moving focus re-centres the neighbourhood on the new node.
   `more` counts siblings the window hid. */
function miniTreeColumns(nodes, nodeId, cap) {
  const cur = nodes[nodeId];
  if (!cur) return [];
  const windowOf = (siblings, anchorId) => {
    const live = (siblings || []).filter((id) => nodes[id]);
    const at = live.indexOf(anchorId);
    if (at < 0)
      return { items: [null, null, null, null], more: 0, anchorId: null };
    const items = [
      live[at - 1] || null,
      anchorId,
      live[at + 1] || null,
      live[at + 2] || null
    ];
    const shown = items.filter(Boolean).length;
    return { items, more: live.length - shown, anchorId };
  };
  const parent =
    cur.parentId && nodes[cur.parentId] ? nodes[cur.parentId] : null;
  const grand =
    parent && parent.parentId && nodes[parent.parentId]
      ? nodes[parent.parentId]
      : null;
  const orderOf = (parentId) =>
    (nodes[parentId].children || []).filter((id) => nodes[id]);
  const left = parent
    ? windowOf(grand ? orderOf(grand.id) : [parent.id], parent.id)
    : { items: [null, null, null, null], more: 0, anchorId: null };
  const centre = windowOf(parent ? orderOf(parent.id) : [cur.id], cur.id);
  const children = orderOf(cur.id);
  const nextId = children.length
    ? forwardTarget(nodes, cur.id) || children[0]
    : null;
  const right = nextId
    ? windowOf(children, nextId)
    : { items: [null, null, null, null], more: 0, anchorId: null };
  return [
    { depth: -1, ...left },
    { depth: 0, ...centre },
    { depth: 1, ...right }
  ];
}

/* Fisheye magnification by column/row distance from the anchor:
   1 at the selected node, gently compressed toward the rim. */
function miniFisheyeScale(columnDistance, rowDistance) {
  const d =
    Math.abs(columnDistance || 0) * 1.05 + Math.abs(rowDistance || 0) * 0.5;
  return Math.max(0.36, 1 / (1 + d * 0.38));
}

/* Shorten text to at most max characters, with an ellipsis. */
function truncateText(text, max) {
  const t = String(text || '');
  const m = Math.max(1, Math.floor(max) || 1);
  return t.length > m ? t.slice(0, m - 1) + '…' : t;
}

/* Compact URL label for the worldline panel: host-centred, with the
   path decoded and non-ASCII / long segments (e.g. a Japanese article
   title) collapsed to an ellipsis instead of percent-encoding. */
function shortUrlLabel(url, max) {
  const m = max || 28;
  try {
    const u = new URL(url);
    let label = u.host;
    const segments = u.pathname.split('/').filter(Boolean);
    for (const seg of segments) {
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch (_e) {
        /* keep raw */
      }
      if (/^[\x21-\x7e]+$/.test(decoded) && decoded.length <= 16) {
        label += '/' + decoded;
      } else {
        label += '/…';
        break;
      }
    }
    return truncateText(label, m);
  } catch (_e) {
    return truncateText(url, m);
  }
}

/* Forward target: the child most recently visited, else the first child. */
function forwardTarget(nodes, nodeId) {
  const node = nodes[nodeId];
  if (!node || !node.children.length) return null;
  if (node.lastChildId && nodes[node.lastChildId]) return node.lastChildId;
  return node.children[0];
}

/* Children of a node in the order the mini tree
   shows them: the forward target (the main line) first, then the
   other branches most recently opened first, so the likely
   destinations sit at the top. Missing nodes are skipped. */
function branchChildren(nodes, nodeId) {
  const node = nodes[nodeId];
  if (!node) return [];
  const kids = (node.children || []).filter((id) => nodes[id]);
  const main = forwardTarget(nodes, nodeId);
  const rest = kids
    .filter((id) => id !== main)
    .sort((a, b) => {
      const na = nodes[a];
      const nb = nodes[b];
      const ta = na.lastOpenedAt || na.createdAt || 0;
      const tb = nb.lastOpenedAt || nb.createdAt || 0;
      return tb - ta;
    });
  return main ? [main, ...rest] : rest;
}

/* True when two URLs differ only in the fragment (#hash). */
function hashOnlyChange(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    ua.hash = '';
    ub.hash = '';
    return ua.href === ub.href;
  } catch (_e) {
    return false;
  }
}

/* Decide what a navigation event means for the worldline. Every page
   move must be recorded, so the default is 'branch'; 'update' is only
   for moves that are not a new page:
   - 'ignore': background page while we sit on home, or junk input.
   - 'update': same URL (reload), hash-only change, our own jump/load
     arriving at its target (or redirecting from it), or a redirect
     continuing a navigation chain that was just recorded.
   - 'branch': any other move, including a redirect chain that starts
     from a settled page (e.g. clicking "log in" on YouTube, which
     302s through accounts.google.com and back: the first event we
     see is already the redirect target, and updating in place would
     overwrite and lose the page we came from), and SPA/in-page moves
     that change the path or query (e.g. the next YouTube video).

   opts: { currentUrl, url, inPage, redirect, expectedUrl, chainFresh }
   expectedUrl is the target of our own load (jump/address bar/tab
   activation) still awaiting its event; chainFresh means the current
   node was just created/updated by this navigation chain, so a
   redirect is its continuation rather than a new move. */
function navDecision(opts) {
  const o = opts || {};
  if (!o.url || o.url === 'about:blank') return 'ignore';
  if (!o.currentUrl) return 'ignore';
  if (o.currentUrl === 'paradox://home') {
    return o.expectedUrl ? 'update' : 'ignore';
  }
  if (o.url === o.currentUrl) return 'update';
  if (hashOnlyChange(o.currentUrl, o.url)) return 'update';
  if (o.expectedUrl) {
    if (o.url === o.expectedUrl || o.redirect) return 'update';
    if (o.inPage) return 'update'; // SPA routing during our own load
    /* A different, non-redirect navigation while our load was still
       pending: the user (or the page) moved somewhere else. Record
       it instead of swallowing it as our jump. */
    return 'branch';
  }
  if (o.inPage) return 'branch';
  if (o.redirect && o.chainFresh) return 'update';
  return 'branch';
}

/* Pick which tab to show when switching to a mode. Switching modes
   only changes what is displayed: a tab never moves between modes
   (that happens only via the explicit "move to normal tab" action).
   Preference: the tab last active in that mode, then a tab in the
   mode's active section, then any tab of the mode, else null (the
   caller creates a fresh tab in that mode). A remembered id that
   belongs to another mode is ignored, never adopted. */
function pickModeTab(tabs, mode, sectionId, rememberedId) {
  const inMode = (tabs || []).filter((t) => t.mode === mode);
  if (!inMode.length) return null;
  return (
    inMode.find((t) => t.id === rememberedId) ||
    inMode.find((t) => t.sectionId === sectionId) ||
    inMode[0]
  );
}

function splitTerms(query) {
  return String(query || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/* fields: array of strings to search in. mode: 'AND' | 'OR'. */
function searchMatch(query, fields, mode) {
  const terms = splitTerms(query).map((s) => s.toLowerCase());
  if (!terms.length) return false;
  const hay = fields.filter(Boolean).join('\n').toLowerCase();
  if (mode === 'OR') return terms.some((term) => hay.includes(term));
  return terms.every((term) => hay.includes(term));
}

/* Address-bar suggestions from local sources (bookmarks, library,
   history). Items are { kind, title, url, sub }. Ranking: title
   prefix match, then title substring, then URL substring; ties keep
   source order (bookmarks, library, history). Duplicate URLs keep
   the best-ranked item. History items are dropped entirely when
   includeHistory is false (secret mode). */
function suggestMatches(query, items, opts) {
  const o = opts || {};
  const limit = o.limit || 6;
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return [];
  const kindRank = { bookmark: 0, library: 1, history: 2 };
  const scored = [];
  (items || []).forEach((item, index) => {
    if (!item || !item.url) return;
    if (item.kind === 'history' && o.includeHistory === false) return;
    const title = String(item.title || '').toLowerCase();
    const url = String(item.url).toLowerCase();
    const sub = String(item.sub || '').toLowerCase();
    let score = -1;
    if (title.startsWith(q)) score = 0;
    else if (title.includes(q)) score = 1;
    else if (url.includes(q) || sub.includes(q)) score = 2;
    if (score < 0) return;
    scored.push({
      item,
      score,
      kind: kindRank[item.kind] != null ? kindRank[item.kind] : 3,
      index
    });
  });
  scored.sort(
    (a, b) => a.score - b.score || a.kind - b.kind || a.index - b.index
  );
  const seen = new Set();
  const out = [];
  for (const { item } of scored) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function formatRemaining(expiresAt, now) {
  if (!expiresAt) return '';
  const t = now || Date.now();
  const diff = expiresAt - t;
  if (diff <= 0) return trLogic('期限切れ');
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return trLogic('残り') + Math.max(1, mins) + trLogic('分');
  const hours = Math.floor(mins / 60);
  if (hours < 24) return trLogic('残り') + hours + trLogic('時間');
  const days = Math.ceil(diff / DAY_MS);
  return trLogic('残り') + days + trLogic('日');
}

/* Delete a section within one mode. The main section ('main') can
   never be deleted. Tabs in the deleted section are deleted with
   it (they do not move to main); the caller is responsible for
   closing their views and clearing temporary partitions. If the
   deleted section was active, main becomes active. Mutates
   sections/tabs/activeSection in place (tabs is spliced, so the
   caller's array stays the live one). Returns the removed tabs,
   or null when nothing was deleted. */
function deleteSection(sections, tabs, activeSection, mode, sectionId) {
  if (!sections || !sections[mode] || sectionId === 'main') return null;
  const list = sections[mode];
  const idx = list.findIndex((s) => s.id === sectionId);
  if (idx < 0) return null;
  if (!list.some((s) => s.id === 'main')) return null;
  list.splice(idx, 1);
  const removed = [];
  if (Array.isArray(tabs)) {
    for (let i = tabs.length - 1; i >= 0; i--) {
      if (tabs[i].mode === mode && tabs[i].sectionId === sectionId) {
        removed.unshift(tabs[i]);
        tabs.splice(i, 1);
      }
    }
  }
  if (activeSection && activeSection[mode] === sectionId) {
    activeSection[mode] = 'main';
  }
  return removed;
}

/* Automatic name for a section created without one: the smallest
   unused セクションN with N >= 2 (メイン counts as the first). */
function autoSectionName(sections) {
  const used = new Set((sections || []).map((s) => s.name));
  let n = 2;
  /* Check both languages so switching UI language cannot create
     a duplicate automatic name. */
  while (used.has('セクション' + n) || used.has('Section' + n)) n++;
  return trLogic('セクション') + n;
}

/* Delete one worldline node only: its children are re-parented to
   the deleted node's parent (in place, preserving order), so the
   rest of the tree stays intact. The root cannot be deleted this
   way. Returns true when a node was removed. */
function deleteNodeOnly(nodes, nodeId) {
  const node = nodes[nodeId];
  if (!node || !node.parentId) return false;
  const parent = nodes[node.parentId];
  if (!parent) return false;
  const idx = parent.children.indexOf(nodeId);
  const kids = (node.children || []).filter((c) => nodes[c]);
  for (const kid of kids) nodes[kid].parentId = parent.id;
  if (idx >= 0) parent.children.splice(idx, 1, ...kids);
  else parent.children.push(...kids);
  if (parent.lastChildId === nodeId) {
    parent.lastChildId =
      node.lastChildId && nodes[node.lastChildId]
        ? node.lastChildId
        : parent.children.length
          ? parent.children[parent.children.length - 1]
          : null;
  }
  delete nodes[nodeId];
  return true;
}

/* Delete a node and its whole subtree (branch delete). */
function deleteSubtree(nodes, nodeId) {
  const node = nodes[nodeId];
  if (!node || !node.parentId) return false;
  const parent = nodes[node.parentId];
  for (const id of subtreeIds(nodes, nodeId)) delete nodes[id];
  if (parent) {
    parent.children = parent.children.filter((c) => c !== nodeId);
    if (parent.lastChildId === nodeId) {
      parent.lastChildId = parent.children.length
        ? parent.children[parent.children.length - 1]
        : null;
    }
  }
  return true;
}

/* Clear tree history opened at/after `since` (0 = all periods).
   The root and the current node always survive; children of a
   removed node are re-parented upward, so the tree never breaks.
   Returns the removed node ids. */
function clearTreeHistory(nodes, rootId, currentId, since) {
  const removed = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of Object.keys(nodes)) {
      if (id === rootId || id === currentId) continue;
      const node = nodes[id];
      if (!node || !node.parentId) continue;
      const at = Math.max(node.createdAt || 0, node.lastOpenedAt || 0);
      if (at >= (since || 0) && deleteNodeOnly(nodes, id)) {
        removed.push(id);
        changed = true;
      }
    }
  }
  return removed;
}

/* Flatten the visible part of a worldline tree for display.
   collapsedIds is a Set (or array) of node ids whose children are
   hidden. Each row: {id, depth, parentId, hasChildren, collapsed,
   hiddenCount} where hiddenCount is the number of descendants a
   collapsed row is hiding. Cycles / dangling ids are skipped. */
function flattenTree(nodes, rootId, collapsedIds) {
  const collapsed =
    collapsedIds instanceof Set ? collapsedIds : new Set(collapsedIds || []);
  const rows = [];
  const seen = new Set();
  const walk = (id, depth) => {
    const node = nodes[id];
    if (!node || seen.has(id)) return;
    seen.add(id);
    const kids = (node.children || []).filter((c) => nodes[c]);
    const isCollapsed = kids.length > 0 && collapsed.has(id);
    rows.push({
      id,
      depth,
      parentId: node.parentId || null,
      hasChildren: kids.length > 0,
      collapsed: isCollapsed,
      hiddenCount: isCollapsed
        ? Math.max(0, subtreeIds(nodes, id).length - 1)
        : 0
    });
    if (!isCollapsed) for (const c of kids) walk(c, depth + 1);
  };
  if (nodes[rootId]) walk(rootId, 0);
  return rows;
}

/* Fold straight (branchless) runs in flattened tree rows into a
   single "…n" row, so a long lineage does not fill the panel.
   Branch points, leaves, the root and keepIds (current, pinned,
   permanent) always stay visible. A run needs at least two
   straight nodes to fold. expandedKeys (first node id of a run)
   shows that run in full, preceded by a fold-back row. The row
   after a fold gets displayParentId pointing at the fold row so
   connector lines still join up. */
function foldStraightRows(rows, nodes, keepIds, expandedKeys) {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds || []);
  const expanded =
    expandedKeys instanceof Set ? expandedKeys : new Set(expandedKeys || []);
  const kidsOf = (id) =>
    ((nodes[id] && nodes[id].children) || []).filter((c) => nodes[c]);
  const isKeep = (r) =>
    keep.has(r.id) || r.depth === 0 || kidsOf(r.id).length !== 1;
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    if (isKeep(r)) {
      out.push(r);
      i++;
      continue;
    }
    const run = [r];
    while (
      i + run.length < rows.length &&
      !isKeep(rows[i + run.length]) &&
      rows[i + run.length].parentId === run[run.length - 1].id
    ) {
      run.push(rows[i + run.length]);
    }
    if (run.length < 2) {
      out.push(r);
      i++;
      continue;
    }
    const key = 'fold:' + run[0].id;
    if (expanded.has(key)) {
      out.push({
        id: key,
        foldBack: true,
        key,
        count: run.length,
        depth: run[0].depth,
        parentId: run[0].parentId,
        ids: run.map((x) => x.id)
      });
      out.push(...run);
    } else {
      out.push({
        id: key,
        fold: true,
        key,
        count: run.length,
        depth: run[0].depth,
        parentId: run[0].parentId,
        ids: run.map((x) => x.id)
      });
      const next = rows[i + run.length];
      if (next && next.parentId === run[run.length - 1].id) {
        rows[i + run.length] = { ...next, displayParentId: key };
      }
    }
    i += run.length;
  }
  return out;
}

/* Small opened-at label for tree rows: "14:02" today, "12/20 14:02"
   on another day this year, "2025/12/20" before that. */
function formatOpenedTime(ts, now) {
  const t = Number(ts) || 0;
  if (!t) return '';
  const d = new Date(t);
  const n = new Date(now || Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  if (sameDay) return hh + ':' + mm;
  if (d.getFullYear() === n.getFullYear()) {
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + hh + ':' + mm;
  }
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
}

/* Origin key for the favicon cache: http(s) origins only, so
   paradox://home and data: pages never enter the cache. */
function originOfUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch (_e) {
    return null;
  }
}

/* Order favicon candidates a page declared: scalable / png first
   (crisp at tab size), then ico, then anything else http(s) or a
   small data:image. Duplicates and other schemes are dropped. */
function orderFaviconUrls(urls) {
  const seen = new Set();
  const scored = [];
  for (const raw of Array.isArray(urls) ? urls : []) {
    const url = String(raw || '');
    if (!url || seen.has(url)) continue;
    seen.add(url);
    let score = null;
    if (/^data:image\//i.test(url)) {
      score = url.length <= 96 * 1024 ? 3 : null;
    } else if (/^https?:\/\//i.test(url)) {
      const path = url.split(/[?#]/)[0].toLowerCase();
      score = path.endsWith('.svg')
        ? 0
        : path.endsWith('.png')
          ? 1
          : path.endsWith('.ico')
            ? 2
            : 3;
    }
    if (score != null) scored.push({ url, score, at: scored.length });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.at - b.at)
    .map((s) => s.url);
}

const FAVICON_CACHE_MAX_ENTRIES = 200;
const FAVICON_CACHE_MAX_CHARS = 2 * 1000 * 1000;
const FAVICON_ENTRY_MAX_CHARS = 128 * 1024;
const FAVICON_REFRESH_MS = 30 * DAY_MS;

/* Trim the persistent favicon cache ({origin: {data, updatedAt,
   lastUsedAt}}; data may be null for "site has no usable icon").
   Malformed / oversized entries go first, then the least recently
   used, until both caps hold. Mutates and returns the cache. */
function pruneFaviconCache(cache, opts) {
  const o = opts || {};
  const maxEntries = o.maxEntries || FAVICON_CACHE_MAX_ENTRIES;
  const maxChars = o.maxChars || FAVICON_CACHE_MAX_CHARS;
  const out = cache && typeof cache === 'object' ? cache : {};
  for (const origin of Object.keys(out)) {
    const e = out[origin];
    const okOrigin = originOfUrl(origin) === origin;
    const okData =
      e &&
      (e.data === null ||
        (typeof e.data === 'string' &&
          /^data:image\//i.test(e.data) &&
          e.data.length <= FAVICON_ENTRY_MAX_CHARS));
    if (!okOrigin || !okData) delete out[origin];
  }
  const size = () =>
    Object.values(out).reduce(
      (sum, e) => sum + (e.data ? e.data.length : 0),
      0
    );
  while (Object.keys(out).length > maxEntries || size() > maxChars) {
    let oldest = null;
    let oldestAt = Infinity;
    for (const origin of Object.keys(out)) {
      const e = out[origin];
      const at = Math.max(e.lastUsedAt || 0, e.updatedAt || 0);
      if (at < oldestAt) {
        oldestAt = at;
        oldest = origin;
      }
    }
    if (!oldest) break;
    delete out[oldest];
  }
  return out;
}

/* Customisable shortcuts. Each action has one primary combo
   ("ctrl+shift+t" form); state.shortcuts holds only the actions
   the user changed. A few fixed aliases (F5, Ctrl+K, Ctrl+N,
   Ctrl+PageUp/Down, Ctrl+1-9, numpad zoom) always work unless
   the combo is claimed as another action's primary. */
const SHORTCUT_ACTIONS = [
  ['new-tab', '新規タブ', 'ctrl+t'],
  ['restore-tab', '閉じたタブ復元', 'ctrl+shift+t'],
  ['close-tab', 'タブを閉じる', 'ctrl+w'],
  ['next-tab', '次のタブ', 'ctrl+tab'],
  ['prev-tab', '前のタブ', 'ctrl+shift+tab'],
  ['address', 'アドレス欄', 'ctrl+l'],
  ['reload', '再読み込み', 'ctrl+r'],
  ['reload-hard', 'キャッシュ無視で再読み込み', 'ctrl+shift+r'],
  ['bookmark', 'ブックマーク', 'ctrl+d'],
  ['back', '戻る', 'alt+arrowleft'],
  ['forward', '進む', 'alt+arrowright'],
  ['find', 'ページ内検索', 'ctrl+f'],
  ['find-next', '次を検索', 'f3'],
  ['find-prev', '前を検索', 'shift+f3'],
  ['zoom-in', '拡大', 'ctrl+='],
  ['zoom-out', '縮小', 'ctrl+-'],
  ['zoom-reset', 'ズームを戻す', 'ctrl+0'],
  ['secret-tab', 'シークレットタブ', 'ctrl+shift+n'],
  /* Escape hatch: if user CSS hides the UI, this turns it off
     even when the settings panel cannot be reached. */
  ['user-css-toggle', 'ユーザーCSSのオン／オフ', 'ctrl+shift+u'],
  ['muse-panel', 'Museサイドパネル', 'ctrl+shift+m']
];
const DEFAULT_SHORTCUTS = {};
for (const [action, , combo] of SHORTCUT_ACTIONS) {
  DEFAULT_SHORTCUTS[action] = combo;
}

/* Normalise one key name inside a combo. '+' itself is stored as
   '=' (the unshifted key), '_' as '-'. */
function normalizeShortcutKey(key) {
  let k = String(key || '').toLowerCase();
  if (k === '+') k = '=';
  if (k === '_') k = '-';
  if (k === ' ') k = 'space';
  if (k === 'esc') k = 'escape';
  return k;
}

/* Combo string for a keyboard input ({key, code, control, meta,
   alt, shift}), or null for a bare modifier / plain typing key
   with no modifier and not a function key. */
function comboFromInput(input) {
  if (!input) return null;
  let key = String(input.key || '');
  if (input.code === 'NumpadAdd') key = '=';
  else if (input.code === 'NumpadSubtract') key = '-';
  else if (input.code === 'Numpad0') key = '0';
  key = normalizeShortcutKey(key);
  if (!key || ['control', 'meta', 'alt', 'shift'].includes(key)) {
    return null;
  }
  const parts = [];
  if (input.control || input.meta) parts.push('ctrl');
  if (input.alt) parts.push('alt');
  if (input.shift) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

/* Effective bindings: defaults merged with the user's overrides.
   Overrides naming unknown actions or malformed combos are
   dropped; an override of '' unbinds the action. */
function effectiveShortcuts(overrides) {
  const out = { ...DEFAULT_SHORTCUTS };
  if (overrides && typeof overrides === 'object') {
    for (const action of Object.keys(DEFAULT_SHORTCUTS)) {
      if (!(action in overrides)) continue;
      const v = overrides[action];
      if (v === '') {
        out[action] = '';
        continue;
      }
      if (
        typeof v === 'string' &&
        /^[a-z0-9+=\-.,\/\\[\];'` ]+$/.test(v) &&
        v.length <= 40
      ) {
        out[action] = v
          .split('+')
          .map((part) =>
            ['ctrl', 'alt', 'shift'].includes(part)
              ? part
              : normalizeShortcutKey(part)
          )
          .join('+');
      }
    }
  }
  return out;
}

/* Which other action already uses this combo, or null. */
function shortcutConflict(overrides, action, combo) {
  const eff = effectiveShortcuts(overrides);
  for (const [other, used] of Object.entries(eff)) {
    if (other !== action && combo && used === combo) return other;
  }
  return null;
}

/* Human label: "ctrl+shift+t" -> "Ctrl+Shift+T". */
function shortcutLabel(combo) {
  if (!combo) return trLogic('なし');
  return combo
    .split('+')
    .map((part) => {
      if (part === 'ctrl') return 'Ctrl';
      if (part === 'alt') return 'Alt';
      if (part === 'shift') return 'Shift';
      if (part === 'arrowleft') return '←';
      if (part === 'arrowright') return '→';
      if (part === 'arrowup') return '↑';
      if (part === 'arrowdown') return '↓';
      if (part === '=') return '＋';
      if (part === '-') return '−';
      if (part.length === 1) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join('+');
}

/* Map a keyboard input to a browser shortcut action, or null.
   Shared by the main process (page focus) and tests. */
function shortcutAction(input, overrides) {
  if (!input) return null;
  const combo = comboFromInput(input);
  if (!combo) return null;
  const eff = effectiveShortcuts(overrides);
  for (const [action, used] of Object.entries(eff)) {
    if (used && used === combo) return action;
  }
  /* Fixed aliases, only when no primary binding claims the combo. */
  const claimed = new Set(Object.values(eff).filter(Boolean));
  if (claimed.has(combo)) return null;
  const key = String(input.key || '');
  const ctrl = !!(input.control || input.meta);
  if (key === 'F5') return input.shift ? 'reload-hard' : 'reload';
  if (!ctrl) return null;
  if (combo === 'ctrl+shift+=') return 'zoom-in';
  if (combo === 'ctrl+k') return 'address';
  if (combo === 'ctrl+n') return 'new-tab';
  if (combo === 'ctrl+pagedown') return 'next-tab';
  if (combo === 'ctrl+pageup') return 'prev-tab';
  if (/^[1-9]$/.test(key) && !input.alt && !input.shift) {
    return 'tab-' + key;
  }
  return null;
}

/* Safe arithmetic evaluator for the calculator widget: numbers,
   + - * / × ÷ % parentheses and unary minus. Returns a finite
   number, or null for anything malformed. No eval(). */
function evalExpression(src) {
  const s = String(src == null ? '' : src)
    .replace(/[×x]/gi, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/,/g, '');
  let i = 0;
  const peek = () => s[i];
  const skip = () => {
    while (s[i] === ' ') i++;
  };
  function parseExpr() {
    let v = parseTerm();
    for (;;) {
      skip();
      if (peek() === '+') {
        i++;
        v += parseTerm();
      } else if (peek() === '-') {
        i++;
        v -= parseTerm();
      } else return v;
    }
  }
  function parseTerm() {
    let v = parseFactor();
    for (;;) {
      skip();
      if (peek() === '*') {
        i++;
        v *= parseFactor();
      } else if (peek() === '/') {
        i++;
        v /= parseFactor();
      } else if (peek() === '%') {
        i++;
        v %= parseFactor();
      } else return v;
    }
  }
  function parseFactor() {
    skip();
    if (peek() === '-') {
      i++;
      return -parseFactor();
    }
    if (peek() === '+') {
      i++;
      return parseFactor();
    }
    if (peek() === '(') {
      i++;
      const v = parseExpr();
      skip();
      if (peek() !== ')') throw new Error('paren');
      i++;
      return v;
    }
    const m = /^\d*\.?\d+/.exec(s.slice(i));
    if (!m) throw new Error('number');
    i += m[0].length;
    return Number(m[0]);
  }
  try {
    if (!s.trim()) return null;
    const v = parseExpr();
    skip();
    if (i !== s.length || !Number.isFinite(v)) return null;
    return Math.round(v * 1e10) / 1e10;
  } catch (_e) {
    return null;
  }
}

/* ---------- 十語帳 / 千問帳 study widgets ----------
   Pure helpers shared by the renderer (picking) and the main
   process client (src/study-widgets.js). The study apps
   themselves are untouched: ParadoX reads their encrypted sync
   data, and only the widget's own settings (type / size /
   direction / set) ever enter ParadoX sync. Account tokens,
   data keys, decrypted caches and pending answer deltas live
   in a device-local store in the main process, never in state,
   so they cannot ride the sync payload. Both apps clamp
   points to -5..10 (千問帳 clamp(), 十語帳 CFG.PMIN/PMAX). */
const STUDY_WIDGET_TYPES = ['jugochou', 'senmoncho'];
const STUDY_POINTS_MIN = -5;
const STUDY_POINTS_MAX = 10;

function isStudyWidgetType(type) {
  return STUDY_WIDGET_TYPES.includes(type);
}

function clampStudyPoints(value) {
  const n = Number(value) || 0;
  return Math.max(STUDY_POINTS_MIN, Math.min(STUDY_POINTS_MAX, n));
}

/* The only fields of a study widget that may persist in state /
   sync. Anything else a payload (or a bug) attached — token,
   key, cache, pending deltas — is dropped here, at every sync
   boundary (extract / merge / apply). Other widget types pass
   through untouched. */
function sanitizeWidgetForSync(widget) {
  if (!widget || typeof widget !== 'object') return widget;
  if (widget.type === 'jugochou') {
    return {
      id: widget.id,
      type: 'jugochou',
      size: widget.size || '2x2',
      direction: widget.direction === 'ja-en' ? 'ja-en' : 'en-ja'
    };
  }
  if (widget.type === 'senmoncho') {
    return {
      id: widget.id,
      type: 'senmoncho',
      size: widget.size || '2x2',
      setId: typeof widget.setId === 'string' ? widget.setId : '',
      setName: typeof widget.setName === 'string' ? widget.setName : ''
    };
  }
  return widget;
}

function sanitizeWidgetsForSync(widgets) {
  return (Array.isArray(widgets) ? widgets : []).map((w) =>
    sanitizeWidgetForSync(w)
  );
}

/* Next item to show: lowest points first, shuffled within the
   same points, never the immediately previous item when any
   other item exists. rng is injectable for tests. */
function pickStudyItem(items, excludeId, rng) {
  const list = (Array.isArray(items) ? items : []).filter(
    (it) => it && it.id != null
  );
  if (!list.length) return null;
  let pool = list.filter((it) => String(it.id) !== String(excludeId));
  if (!pool.length) pool = list;
  const min = Math.min(...pool.map((it) => Number(it.points) || 0));
  const lowest = pool.filter((it) => (Number(it.points) || 0) === min);
  const rand = typeof rng === 'function' ? rng : Math.random;
  const idx = Math.min(
    lowest.length - 1,
    Math.max(0, Math.floor(rand() * lowest.length))
  );
  return lowest[idx];
}

/* One answer applied to one word/question in place: points
   +/-1 clamped, seen/right/wrong/lastSeen updated. Sessions
   and stats are never touched. */
function applyStudyDeltaToItem(item, delta, at) {
  if (!item || typeof item !== 'object') return item;
  const d = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  item.points = clampStudyPoints((Number(item.points) || 0) + d);
  item.seen = (Number(item.seen) || 0) + 1;
  if (d > 0) item.right = (Number(item.right) || 0) + 1;
  else if (d < 0) item.wrong = (Number(item.wrong) || 0) + 1;
  item.lastSeen = Number(at) || Date.now();
  return item;
}

/* Apply pending deltas ({id, delta, at}) onto decrypted app
   data in place, by id. Deltas whose item no longer exists
   are dropped (the item was deleted in the app meanwhile).
   Returns how many were applied. */
function applyStudyDeltasToData(app, data, deltas) {
  if (!data || typeof data !== 'object') return 0;
  const byId = new Map();
  if (app === 'jugochou') {
    for (const w of Array.isArray(data.words) ? data.words : []) {
      if (w && w.id != null) byId.set(String(w.id), w);
    }
  } else if (app === 'senmoncho') {
    for (const set of Array.isArray(data.sets) ? data.sets : []) {
      for (const q of (set && set.questions) || []) {
        if (q && q.id != null) byId.set(String(q.id), q);
      }
    }
  } else {
    return 0;
  }
  let applied = 0;
  for (const delta of Array.isArray(deltas) ? deltas : []) {
    const item = delta && byId.get(String(delta.id));
    if (!item) continue;
    applyStudyDeltaToItem(item, delta.delta, delta.at);
    applied++;
  }
  return applied;
}

function studyMeaningText(meaning) {
  if (typeof meaning === 'string') return meaning;
  if (!meaning || typeof meaning !== 'object') return '';
  return String(meaning.ja || meaning.text || meaning.meaning || '');
}

/* Display items for a tile, normalised from decrypted data.
   Only data: images survive (the chrome CSP allows data:
   images only, and a remote URL in synced data must not make
   the home screen phone home). */
function studyItemsOf(app, data) {
  if (!data || typeof data !== 'object') return [];
  if (app === 'jugochou') {
    return (Array.isArray(data.words) ? data.words : [])
      .filter((w) => w && w.id != null && (w.en || (w.meanings || []).length))
      .map((w) => ({
        id: String(w.id),
        en: String(w.en || ''),
        meanings: (Array.isArray(w.meanings) ? w.meanings : [])
          .map(studyMeaningText)
          .filter(Boolean),
        memo: typeof w.memo === 'string' ? w.memo : '',
        points: Number(w.points) || 0
      }));
  }
  if (app === 'senmoncho') {
    const out = [];
    for (const set of Array.isArray(data.sets) ? data.sets : []) {
      if (!set) continue;
      for (const q of Array.isArray(set.questions) ? set.questions : []) {
        if (!q || q.id == null) continue;
        out.push({
          id: String(q.id),
          setId: set.id != null ? String(set.id) : '',
          setName: String(set.name || ''),
          term: String(q.term || ''),
          question: String(q.question || ''),
          answer: String(q.answer || ''),
          explanation: String(q.explanation || ''),
          image:
            typeof q.image === 'string' && q.image.startsWith('data:image/')
              ? q.image
              : '',
          aliases: (Array.isArray(q.aliases) ? q.aliases : []).map(String),
          points: Number(q.points) || 0
        });
      }
    }
    return out;
  }
  return [];
}

function studySetsOf(data) {
  if (!data || !Array.isArray(data.sets)) return [];
  return data.sets
    .filter((s) => s && s.id != null)
    .map((s) => ({
      id: String(s.id),
      name: String(s.name || ''),
      count: Array.isArray(s.questions) ? s.questions.length : 0
    }));
}

/* A widget's chosen set, or '' (= all sets) when it is unset
   or the set has disappeared from the data. */
function resolveStudySetId(setId, sets) {
  const id = typeof setId === 'string' ? setId : '';
  if (!id) return '';
  return (sets || []).some((s) => String(s.id) === id) ? id : '';
}

/* Home tile order: bookmarks and widgets share one persisted order
   (state.tileOrder, an array of tile ids). Normalising drops ids
   that no longer exist, de-duplicates, and appends tiles that are
   not in the order yet (newly added ones land at the end). The
   initial migration order is whatever ids are passed in. */
function normalizeTileOrder(order, ids) {
  const known = new Set(ids || []);
  const out = [];
  for (const id of Array.isArray(order) ? order : []) {
    if (known.has(id) && !out.includes(id)) out.push(id);
  }
  for (const id of ids || []) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/* A short-lived 1.0.1 seed added a LINE tile pointing at
   web.line.me, but LINE has no ordinary web version and that host
   does not resolve. Drop that seeded tile from existing states on
   startup; other LINE pages and malformed bookmark URLs are kept. */
function removeSeededLineBookmarks(bookmarks) {
  return (Array.isArray(bookmarks) ? bookmarks : []).filter((bm) => {
    try {
      return new URL(bm && bm.url).hostname !== 'web.line.me';
    } catch (_e) {
      return true;
    }
  });
}

/* Move tile `id` so it sits just before (after=false) or just after
   (after=true) tile `targetId`. Returns a new array; unknown ids
   leave the order unchanged. */
function moveTileOrder(order, id, targetId, after) {
  const list = [...(order || [])];
  if (id === targetId || !list.includes(id) || !list.includes(targetId)) {
    return list;
  }
  list.splice(list.indexOf(id), 1);
  const at = list.indexOf(targetId) + (after ? 1 : 0);
  list.splice(at, 0, id);
  return list;
}

/* Local calendar-day key (YYYY-MM-DD) for the once-a-day splash. */
function dateKeyLocal(date) {
  const d = date instanceof Date ? date : new Date(date || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/* The startup motion plays only on the first launch of each local
   day: shown when the recorded day differs from today. */
function shouldShowSplash(lastShownKey, now) {
  return lastShownKey !== dateKeyLocal(now);
}

/* Browser identity presented to web pages.
 *
 * ParadoX is a Chromium browser, so it names itself the way other
 * Chromium browsers (Brave, Vivaldi) do: the User-Agent carries the
 * Chrome/<chromium-version> compatibility token, and the Client
 * Hints brand list carries "Chromium" plus our own "ParadoX" brand.
 * It never claims the "Google Chrome" brand. The UA, sec-ch-ua
 * headers and navigator.userAgentData are all derived from this
 * one object so they cannot disagree with each other.
 *
 * Exception: Google sign-in (accounts.google.com /
 * accounts.youtube.com). Measured across several Electron apps in
 * 2026, a plain Chrome-shaped UA is refused there ("this browser
 * or app may not be secure"): it claims Chrome while the rest of
 * the signals say Chromium/Electron, so Google runs its full
 * check and the window fails it. Presenting Electron's own plain
 * UA on those hosts only — app name, Chrome and Electron tokens,
 * no Client Hints dressing-up — instead reaches the password
 * screen and completes 2FA and OAuth callbacks. So while a tab's
 * main frame is on a Google accounts host, the honest Electron UA
 * (electronUserAgent below) is used for both the request header
 * and navigator.userAgent, and Client Hints are left untouched. */
function browserIdentity(platform, chromeVersion, appVersion) {
  const chrome = String(chromeVersion || '0.0.0.0');
  const chromeMajor = chrome.split('.')[0] || '0';
  const app = String(appVersion || '1.0.0');
  const appMajor = app.split('.')[0] || '1';
  const osPart =
    platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  const platformName =
    platform === 'win32'
      ? 'Windows'
      : platform === 'darwin'
        ? 'macOS'
        : 'Linux';
  return {
    userAgent:
      'Mozilla/5.0 (' +
      osPart +
      ') AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/' +
      chrome +
      ' Safari/537.36',
    brands: [
      { brand: 'Chromium', version: chromeMajor },
      { brand: 'ParadoX', version: appMajor }
    ],
    fullVersionList: [
      { brand: 'Chromium', version: chrome },
      { brand: 'ParadoX', version: app }
    ],
    platform: platformName,
    mobile: false
  };
}

/* Electron's own default User-Agent shape, with ParadoX named as
   the app: "Mozilla/5.0 (...) AppleWebKit/537.36 (KHTML, like
   Gecko) ParadoX/<app> Chrome/<chromium> Electron/<electron>
   Safari/537.36". Used only on Google accounts hosts (see the
   browserIdentity comment above). */
function electronUserAgent(
  platform,
  chromeVersion,
  electronVersion,
  appVersion
) {
  const osPart =
    platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return (
    'Mozilla/5.0 (' +
    osPart +
    ') AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) ParadoX/' +
    String(appVersion || '1.0.0') +
    ' Chrome/' +
    String(chromeVersion || '0.0.0.0') +
    ' Electron/' +
    String(electronVersion || '0.0.0') +
    ' Safari/537.36'
  );
}

/* Which UA a tab presents for a main-frame URL: the plain
   Electron UA on Google accounts hosts, the Chromium-browser
   identity everywhere else. */
function userAgentForUrl(url, identity, electronUa) {
  return isGoogleSignInUrl(url) ? electronUa : identity.userAgent;
}

function brandListHeader(brands) {
  return brands
    .map((b) => '"' + b.brand + '";v="' + b.version + '"')
    .join(', ');
}

/* Insert the ParadoX brand into a sec-ch-ua / full-version-list
   header value Chromium generated, keeping Chromium's own entries
   (including its GREASE "Not?A-Brand" entry) untouched. Returns the
   value unchanged when there is nothing to add. */
function addBrandToHeader(value, brand, version) {
  const entry = '"' + brand + '";v="' + version + '"';
  if (!value) return value;
  if (value.includes('"' + brand + '"')) return value;
  return value.replace(/("Chromium";v="[^"]*")/, '$1, ' + entry) === value
    ? value + ', ' + entry
    : value.replace(/("Chromium";v="[^"]*")/, '$1, ' + entry);
}

/* Make the Client Hints headers of an outgoing request match
   browserIdentity(). Electron's Chromium sends no sec-ch-ua
   headers at all (measured locally over https), and that absence
   is itself an embedded-browser signal next to a Chrome-token UA,
   so on https requests the low-entropy hints a Chromium browser
   sends by default are added when missing. High-entropy hints
   are only rewritten when Chromium already sent them (after an
   Accept-CH opt-in); they are never added unprompted. Plain http
   requests get no hints, as in Chrome. Header names are matched
   case-insensitively, original casing is kept. */
function applyClientHints(headers, identity, url) {
  const out = Object.assign({}, headers || {});
  /* Google accounts hosts get the plain Electron identity with
     no Client Hints processing at all (see browserIdentity). */
  if (isGoogleSignInUrl(url)) return out;
  const has = (name) => Object.keys(out).some((k) => k.toLowerCase() === name);
  if (/^https:/i.test(String(url || '')) && !has('sec-ch-ua')) {
    out['sec-ch-ua'] = brandListHeader(identity.brands);
    out['sec-ch-ua-mobile'] = identity.mobile ? '?1' : '?0';
    out['sec-ch-ua-platform'] = '"' + identity.platform + '"';
  }
  for (const name of Object.keys(out)) {
    const lower = name.toLowerCase();
    if (lower === 'sec-ch-ua') {
      const paradox = identity.brands.find((b) => b.brand === 'ParadoX');
      out[name] = addBrandToHeader(out[name], 'ParadoX', paradox.version);
    } else if (lower === 'sec-ch-ua-full-version-list') {
      const paradox = identity.fullVersionList.find(
        (b) => b.brand === 'ParadoX'
      );
      out[name] = addBrandToHeader(out[name], 'ParadoX', paradox.version);
    } else if (lower === 'sec-ch-ua-platform') {
      out[name] = '"' + identity.platform + '"';
    } else if (lower === 'sec-ch-ua-mobile') {
      out[name] = identity.mobile ? '?1' : '?0';
    }
  }
  return out;
}

/* Google accounts hosts. While a tab's main frame is on one of
   these, the tab presents the plain Electron UA and unprocessed
   Client Hints (see browserIdentity); everywhere else it uses
   the Chromium-browser identity. */
function isGoogleSignInUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'accounts.google.com' ||
        u.hostname === 'accounts.youtube.com')
    );
  } catch (_e) {
    return false;
  }
}

/* Storage partitions: cookies / login state are separated per
   section within a mode, so different sections can be signed in
   to different accounts of the same site. Sections can be
   grouped (the … menu's Cookie dialog): sections in the same
   cookie group share one partition, sections in different
   groups are isolated. By default every section is its own
   group (cookieGroup = its own section id).
 *
 * Migration: the main section — and any section grouped with
 * it — keeps the partition it always had
 * (persist:paradox-normal / persist:paradox-secret), so existing login
 * state survives untouched. A non-main group gets its own
 * partition (…-sec-<groupId>) and starts empty — tabs that were
 * sitting in a non-main section before this change therefore
 * start signed out there, while main keeps everything.
 *
 * Group changes never delete storage: joining another group
 * switches the section's tabs to that group's partition, and
 * the section's previous partition stays on disk untouched, so
 * leaving the group again brings its old cookies back.
 *
 * Temporary mode is grouped the same way: sections (and their
 * cookie groups) persist and never expire on their own — only
 * temp tabs do. A temp section/group partition lives while at
 * least one temp tab uses it; when the last such tab expires
 * or closes, its site data is wiped, but the section and the
 * group layout remain for the next tab. The temp main group
 * uses persist:paradox-temp. (Before this change temp tabs
 * each had a per-tab partition, persist:paradox-temp-<tabId>;
 * those are cleared when such a tab ends, and existing temp
 * logins do not carry into the section partition.)
 * Secret groups each get their own partition. Secret partitions
 * are persistent on disk — Electron refuses to load extensions
 * into an in-memory session, and extensions must work (and keep
 * their settings) in secret mode too — but their site data is
 * wiped whenever the last secret tab closes, and again at
 * startup in case a crash left some behind. Only extension
 * settings survive that wipe. */
function safePartitionId(id) {
  const s = String(id || '');
  if (/^[A-Za-z0-9_-]{1,64}$/.test(s)) return s;
  /* Deterministic escape for unexpected ids, so a crafted state
     file cannot smuggle path separators into a partition name. */
  let out = 'x';
  for (const ch of s) {
    out += ch.codePointAt(0).toString(16).padStart(4, '0');
  }
  return out.slice(0, 96);
}

/* The cookie group a section belongs to: its stored cookieGroup,
   or itself when unset (the default, independent). */
function cookieGroupOf(section) {
  if (!section) return 'main';
  return section.cookieGroup || section.id || 'main';
}

function sectionPartition(mode, sectionId, cookieGroup) {
  const group = cookieGroup || sectionId;
  const main = !group || group === 'main';
  if (mode === 'secret') {
    return main
      ? 'persist:paradox-secret'
      : 'persist:paradox-secret-sec-' + safePartitionId(group);
  }
  if (mode === 'temp') {
    return main
      ? 'persist:paradox-temp'
      : 'persist:paradox-temp-sec-' + safePartitionId(group);
  }
  return main
    ? 'persist:paradox-normal'
    : 'persist:paradox-normal-sec-' + safePartitionId(group);
}

function partitionForTab(tab) {
  return sectionPartition(tab.mode, tab.sectionId, tab.cookieGroup);
}

/* Legacy per-tab temp partition (pre section-grouping). Kept so
   ending such a tab still clears its old storage. */
function legacyTempPartition(tabId) {
  return 'persist:paradox-temp-' + safePartitionId(tabId);
}

function isParadoxPartition(name) {
  return (
    typeof name === 'string' &&
    /^(persist:paradox-(normal(-sec-[\w-]+)?|secret(-sec-[\w-]+)?|temp(-sec-[\w-]+)?|temp-[\w-]+)|paradox-secret(-sec-[\w-]+)?)$/.test(
      name
    )
  );
}

/* ---------- search engines ---------- */

/* Built-in engines. `suggest` names the suggestion endpoint the
   main process may query; engines without one (Brave, Yahoo!
   JAPAN, custom) get local candidates only, so typed text is
   never sent somewhere the user did not pick as their engine. */
const SEARCH_ENGINES = [
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    url: 'https://duckduckgo.com/?q=%s',
    suggest: 'duckduckgo'
  },
  {
    id: 'google',
    name: 'Google',
    url: 'https://www.google.com/search?q=%s',
    suggest: 'google'
  },
  {
    id: 'bing',
    name: 'Bing',
    url: 'https://www.bing.com/search?q=%s',
    suggest: 'bing'
  },
  {
    id: 'brave',
    name: 'Brave',
    url: 'https://search.brave.com/search?q=%s',
    suggest: null
  },
  {
    id: 'yahoo-jp',
    name: 'Yahoo! JAPAN',
    url: 'https://search.yahoo.co.jp/search?p=%s',
    suggest: null
  },
  { id: 'custom', name: 'カスタム', url: '', suggest: null }
];

function searchEngineById(id) {
  return SEARCH_ENGINES.find((e) => e.id === id) || SEARCH_ENGINES[0];
}

/* Search URL for a query. Custom templates use %s as the
   placeholder (a template without %s gets the query appended);
   an empty/invalid custom template falls back to DuckDuckGo
   rather than navigating somewhere broken. */
function searchUrl(engineId, customUrl, query) {
  const q = encodeURIComponent(String(query || ''));
  if (engineId === 'custom') {
    const tpl = String(customUrl || '').trim();
    if (/^https?:\/\//i.test(tpl)) {
      return tpl.includes('%s') ? tpl.split('%s').join(q) : tpl + q;
    }
    return searchUrl('duckduckgo', '', query);
  }
  return searchEngineById(engineId).url.split('%s').join(q);
}

function looksLikeUrl(text) {
  const t = String(text || '').trim();
  return /^https?:\/\//i.test(t) || /^[^\s]+\.[^\s]{2,}(\/\S*)?$/.test(t);
}

/* ---------- downloads ---------- */

/* Which mode a storage partition belongs to. Downloads are
   attributed by partition (the session that raised will-download),
   so secret / temp downloads can be kept out of the persistent
   download history even though every mode downloads the same way. */
function downloadModeForPartition(partition) {
  const p = String(partition || '');
  if (
    p === 'paradox-secret' ||
    p.startsWith('paradox-secret-') ||
    p === 'persist:paradox-secret' ||
    p.startsWith('persist:paradox-secret-')
  ) {
    return 'secret';
  }
  if (p === 'persist:paradox-temp' || p.startsWith('persist:paradox-temp-'))
    return 'temp';
  return 'normal';
}

/* A server-supplied filename must never escape the folder the
   user picked: strip any directory part (both separators),
   control characters and characters Windows forbids, and never
   return an empty or dot-only name. */
function sanitizeDownloadFilename(name) {
  let s = String(name == null ? '' : name);
  s = s.split(/[\\/]/).pop() || '';
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  s = s
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!s) s = 'download';
  /* Keep the name comfortably below filesystem limits, preserving
     a short extension when there is one. */
  if (s.length > 180) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    s = s.slice(0, 180 - ext.length) + ext;
  }
  return s;
}

/* "file.txt" -> "file (1).txt" -> "file (2).txt" ... until the
   name is not in `taken` (array or Set of existing names,
   compared case-insensitively for Windows). Downloads never
   silently overwrite an existing file. */
function uniqueDownloadFilename(name, taken) {
  const clean = sanitizeDownloadFilename(name);
  const used = new Set();
  for (const t of taken || []) used.add(String(t).toLowerCase());
  if (!used.has(clean.toLowerCase())) return clean;
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  for (let i = 1; i < 10000; i++) {
    const candidate = stem + ' (' + i + ')' + ext;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return stem + ' (' + Date.now() + ')' + ext;
}

/* ---------- sync payload ----------
   What ParadoX-to-ParadoX sync carries: bookmarks, library,
   settings, normal/temp section layout, widgets, tile order,
   shortcuts and normal-mode search history. Never carried:
   the password vault, cookies/login state, secret-mode data
   (sections included), temp tabs, open tabs/worldlines, or
   favicon cache. The payload is encrypted with the user's
   passphrase in the main process before it leaves the app;
   the sync server only ever stores ciphertext.
 *
 * Merge rule (conflict): item-wise union by id for bookmarks /
 * library / widgets / sections, so additions from both sides
 * survive; when the same id differs, the side whose document
 * is newer (updatedAt) wins that item. Settings, tile order,
 * shortcuts and search history come from the newer document.
 * Known limitation: deletions do not propagate — an item
 * deleted on one side can come back from the other side's
 * union until both sides have synced past the deletion. */
/* Sync passphrase strength gate for new/changed passphrases.
   The sync payload is encrypted client-side (scrypt +
   AES-256-GCM), so a weak passphrase is the practical attack
   surface if a server operator keeps the ciphertext and runs
   a dictionary attack offline. This is deliberately a light,
   practical check — length first, common passwords and obvious
   patterns rejected, long word phrases accepted — not a
   composition-rule maze. Existing stored passphrases are not
   re-judged here; callers only run this on new input. */
const WEAK_SYNC_PASSPHRASES = new Set([
  'password',
  'passphrase',
  'qwerty',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  'letmein',
  'admin',
  'administrator',
  'welcome',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'iloveyou',
  'sunshine',
  'princess',
  'superman',
  'batman',
  'computer',
  'internet',
  'shadow',
  'master',
  'freedom',
  'whatever',
  'trustnoone',
  'starwars',
  'pokemon',
  'naruto',
  'paradox',
  'pararel',
  'browser',
  'secret',
  'changeme',
  'default',
  'guest',
  'login',
  'helloworld',
  'japan',
  'tokyo',
  'sakura',
  'abcd1234',
  'abc123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  '111111',
  '000000'
]);

function assessSyncPassphrase(passphrase) {
  const value = String(passphrase == null ? '' : passphrase);
  const chars = Array.from(value);
  const weak = (reason) => ({ ok: false, strength: 'weak', reason });
  if (!value) return weak('パスフレーズを入力してください');
  if (chars.length < 12) {
    return weak('パスフレーズは12文字以上にしてください');
  }

  const folded = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't');
  const compactVariants = [
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ''),
    folded.replace(/[^a-z0-9]/g, '')
  ];
  for (const compact of compactVariants) {
    const compactCore = compact.replace(/[0-9]+$/g, '');
    for (const common of WEAK_SYNC_PASSPHRASES) {
      if (
        compact === common ||
        compactCore === common ||
        (compact.length <= common.length + 4 &&
          (compact.startsWith(common) || compact.endsWith(common)))
      ) {
        return weak('よく使われるパスフレーズは使えません');
      }
    }
  }

  const lowerChars = Array.from(value.normalize('NFKC').toLowerCase());
  const unique = new Set(lowerChars);
  let longestRun = 1;
  let run = 1;
  for (let i = 1; i < lowerChars.length; i++) {
    run = lowerChars[i] === lowerChars[i - 1] ? run + 1 : 1;
    longestRun = Math.max(longestRun, run);
  }
  let repeatedPattern = unique.size <= 2 || longestRun >= 8;
  for (let period = 1; period <= 4 && !repeatedPattern; period++) {
    let matches = 0;
    for (let i = period; i < lowerChars.length; i++) {
      if (lowerChars[i] === lowerChars[i - period]) matches++;
    }
    if (
      lowerChars.length >= period * 3 &&
      matches / (lowerChars.length - period) >= 0.85
    ) {
      repeatedPattern = true;
    }
  }
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (
    words.length >= 3 &&
    new Set(words.map((w) => w.toLowerCase())).size === 1
  ) {
    repeatedPattern = true;
  }
  if (repeatedPattern) {
    return weak('同じ文字や単語の繰り返しは使えません');
  }

  const sequenceRows = [
    '01234567890',
    'abcdefghijklmnopqrstuvwxyz',
    'qwertyuiop',
    'asdfghjkl',
    'zxcvbnm',
    'azertyuiop'
  ];
  const compactLower = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  let longestSequence = 1;
  for (const row of sequenceRows) {
    const reversed = Array.from(row).reverse().join('');
    for (const sequence of [row, reversed]) {
      let current = compactLower && sequence.includes(compactLower[0]) ? 1 : 0;
      for (let i = 1; i < compactLower.length; i++) {
        const prev = sequence.indexOf(compactLower[i - 1]);
        const next = sequence.indexOf(compactLower[i]);
        current = prev >= 0 && next === prev + 1 ? current + 1 : 1;
        longestSequence = Math.max(longestSequence, current);
      }
    }
  }
  if (
    longestSequence >= 10 ||
    (longestSequence >= 8 &&
      longestSequence / Math.max(1, compactLower.length) >= 0.65)
  ) {
    return weak('連続した文字や数字は使えません');
  }

  const classes = [
    /[a-z]/.test(value),
    /[A-Z]/.test(value),
    /[0-9]/.test(value),
    /\s/.test(value),
    /[^\p{L}\p{N}\s]/u.test(value),
    /[^\x00-\x7F]/.test(value)
  ].filter(Boolean).length;
  if (/^[0-9]+$/.test(value) && chars.length < 16) {
    return weak('数字だけの場合は16文字以上にしてください');
  }
  if (/^[A-Za-z]+$/.test(value) && chars.length < 16) {
    return weak('英字だけの場合は16文字以上にしてください');
  }
  if (/^[\p{L}\s]+$/u.test(value) && words.length < 3 && chars.length < 16) {
    return weak('単語を3つ以上つなぐか、16文字以上にしてください');
  }
  if (classes < 2 && chars.length < 16) {
    return weak('文字の種類を増やすか、16文字以上にしてください');
  }

  const strong =
    chars.length >= 20 ||
    words.length >= 4 ||
    (chars.length >= 16 && classes >= 3);
  return {
    ok: true,
    strength: strong ? 'strong' : 'fair',
    reason: ''
  };
}

/* Top-level sync fields this build does not understand (for
   example the Android client's "android" object, or a future
   client's data) are carried through untouched instead of
   being dropped, so syncing with another client never erases
   its data. The password vault ciphertext ("passwordVault",
   decided 2026-12-30 to sync encrypted) syncs as ciphertext
   inside the passphrase-encrypted payload (double encryption;
   the vault PIN is separate from the sync passphrase and
   neither is ever sent). The newer passwordVaultUpdatedAt
   wins, a non-null vault is never replaced by null, the
   Windows-only helloWrap never syncs, and entry deletions
   propagate via passwordVaultTombstones — the same rules the
   Android client (SyncClient.mergeData) already applies.
   Fields that must never sync are excluded even if a payload
   contains them. */
const SYNC_KNOWN_FIELDS = new Set([
  'syncVersion',
  'updatedAt',
  'bookmarks',
  'library',
  'widgets',
  'tileOrder',
  'sections',
  'activeSection',
  'settings',
  'shortcuts',
  'searchHistory',
  'seededWebApps',
  'passwordVault',
  'passwordVaultUpdatedAt',
  'passwordVaultTombstones'
]);
const SYNC_NEVER_FIELDS = new Set([
  'tabs',
  'cookies',
  'favicons',
  'secret',
  'mode',
  'activeTabId',
  'activeTabByMode',
  /* 十語帳 / 千問帳 account material: device-local only, never
     synced even if a payload somehow carries it. */
  'studyWidgets',
  'studyWidgetSecrets',
  'studySecrets',
  'jugochouSecrets',
  'senmonchoSecrets'
]);

function syncExtrasOf(data) {
  const extras = {};
  if (!data || typeof data !== 'object') return extras;
  for (const key of Object.keys(data)) {
    if (SYNC_KNOWN_FIELDS.has(key) || SYNC_NEVER_FIELDS.has(key)) continue;
    extras[key] = data[key];
  }
  return extras;
}

/* Vault ciphertext as it may travel: a deep copy without the
   Windows Hello wrap (DPAPI-bound to one PC; syncing it would
   be useless elsewhere and must not happen). */
function vaultForSync(vault) {
  if (!vault || typeof vault !== 'object') return null;
  const copy = JSON.parse(JSON.stringify(vault));
  delete copy.helloWrap;
  return copy;
}

/* Deletion tombstones ({id, deletedAt}) merge by id, newest
   deletion wins — same as Android's mergeTombstones. */
function mergeVaultTombstones(a, b) {
  const byId = new Map();
  for (const list of [a, b]) {
    for (const t of Array.isArray(list) ? list : []) {
      if (!t || typeof t.id !== 'string' || !t.id) continue;
      const at = Number(t.deletedAt) || 0;
      if (!byId.has(t.id) || at > byId.get(t.id)) byId.set(t.id, at);
    }
  }
  return [...byId.entries()]
    .map(([id, deletedAt]) => ({ id, deletedAt }))
    .sort((x, y) => x.deletedAt - y.deletedAt);
}

function extractSyncData(state, now) {
  const st = state || {};
  const clone = (v) => JSON.parse(JSON.stringify(v == null ? null : v));
  const extras = st.syncExtras || {};
  return {
    ...clone(syncExtrasOf(extras)),
    passwordVault: vaultForSync(
      st.passwordVault != null ? st.passwordVault : extras.passwordVault
    ),
    passwordVaultUpdatedAt:
      Number(
        st.passwordVaultUpdatedAt != null
          ? st.passwordVaultUpdatedAt
          : extras.passwordVaultUpdatedAt
      ) || 0,
    passwordVaultTombstones: mergeVaultTombstones(
      st.passwordVaultTombstones,
      extras.passwordVaultTombstones
    ),
    syncVersion: 1,
    updatedAt: now || Date.now(),
    bookmarks: clone(st.bookmarks || []),
    library: clone(st.library || []),
    widgets: clone(sanitizeWidgetsForSync(st.widgets || [])),
    tileOrder: clone(st.tileOrder || []),
    sections: {
      normal: clone((st.sections && st.sections.normal) || []),
      temp: clone((st.sections && st.sections.temp) || [])
    },
    activeSection: {
      normal: (st.activeSection && st.activeSection.normal) || 'main',
      temp: (st.activeSection && st.activeSection.temp) || 'main'
    },
    settings: clone(st.settings || {}),
    shortcuts: clone(st.shortcuts || {}),
    searchHistory: clone(st.searchHistory || []),
    seededWebApps: st.seededWebApps === true
  };
}

function mergeSyncItems(localItems, remoteItems, localNewer) {
  const byId = new Map();
  const order = [];
  const put = (item, overwrite) => {
    if (!item || typeof item !== 'object' || !item.id) return;
    if (!byId.has(item.id)) order.push(item.id);
    if (overwrite || !byId.has(item.id)) byId.set(item.id, item);
  };
  /* Older side first, newer side overwrites same-id items;
     order follows the newer side where possible. */
  const older = localNewer ? remoteItems : localItems;
  const newer = localNewer ? localItems : remoteItems;
  for (const item of older || []) put(item, false);
  for (const item of newer || []) put(item, true);
  const newerIds = (newer || []).filter((i) => i && i.id).map((i) => i.id);
  const rest = order.filter((id) => !newerIds.includes(id));
  return newerIds.concat(rest).map((id) => byId.get(id));
}

function mergeSyncData(local, remote) {
  if (!remote || typeof remote !== 'object') return local;
  if (!local || typeof local !== 'object') return remote;
  const localNewer = (local.updatedAt || 0) >= (remote.updatedAt || 0);
  const newer = localNewer ? local : remote;
  const older = localNewer ? remote : local;
  /* Vault: non-null always survives; when both sides have one,
     the newer passwordVaultUpdatedAt wins (payload age breaks
     ties) — Android's rule. helloWrap is stripped either way. */
  const localVaultAt = Number(local.passwordVaultUpdatedAt) || 0;
  const remoteVaultAt = Number(remote.passwordVaultUpdatedAt) || 0;
  const localVaultNewer =
    localVaultAt !== remoteVaultAt ? localVaultAt > remoteVaultAt : localNewer;
  const chosenVault =
    local.passwordVault != null && remote.passwordVault != null
      ? localVaultNewer
        ? local.passwordVault
        : remote.passwordVault
      : local.passwordVault != null
        ? local.passwordVault
        : remote.passwordVault;
  const merged = {
    // Unknown fields survive the merge (newer side wins), and a
    // non-null password vault is never replaced by null.
    ...syncExtrasOf(older),
    ...syncExtrasOf(newer),
    passwordVault: vaultForSync(chosenVault),
    passwordVaultUpdatedAt:
      chosenVault != null ? Math.max(localVaultAt, remoteVaultAt) : 0,
    passwordVaultTombstones: mergeVaultTombstones(
      local.passwordVaultTombstones,
      remote.passwordVaultTombstones
    ),
    syncVersion: 1,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
    bookmarks: mergeSyncItems(local.bookmarks, remote.bookmarks, localNewer),
    library: mergeSyncItems(local.library, remote.library, localNewer),
    widgets: sanitizeWidgetsForSync(
      mergeSyncItems(
        sanitizeWidgetsForSync(local.widgets || []),
        sanitizeWidgetsForSync(remote.widgets || []),
        localNewer
      )
    ),
    tileOrder: newer.tileOrder || [],
    sections: {
      normal: mergeSyncItems(
        local.sections && local.sections.normal,
        remote.sections && remote.sections.normal,
        localNewer
      ),
      temp: mergeSyncItems(
        local.sections && local.sections.temp,
        remote.sections && remote.sections.temp,
        localNewer
      )
    },
    activeSection: newer.activeSection || { normal: 'main', temp: 'main' },
    settings: newer.settings || {},
    shortcuts: newer.shortcuts || {},
    searchHistory: newer.searchHistory || [],
    seededWebApps: local.seededWebApps === true || remote.seededWebApps === true
  };
  for (const mode of ['normal', 'temp']) {
    if (!merged.sections[mode].some((sec) => sec.id === 'main')) {
      merged.sections[mode].unshift({ id: 'main', name: 'メイン' });
    }
  }
  return merged;
}

/* Apply a merged sync document onto local state in place.
   Secret sections/tabs and everything not in the payload are
   left untouched. */
function applySyncData(state, data) {
  if (!state || !data || typeof data !== 'object') return state;
  if (Array.isArray(data.bookmarks)) state.bookmarks = data.bookmarks;
  if (Array.isArray(data.library)) state.library = data.library;
  if (Array.isArray(data.widgets)) {
    state.widgets = sanitizeWidgetsForSync(data.widgets);
  }
  if (Array.isArray(data.tileOrder)) state.tileOrder = data.tileOrder;
  if (data.sections) {
    if (!state.sections) state.sections = {};
    for (const mode of ['normal', 'temp']) {
      if (Array.isArray(data.sections[mode]) && data.sections[mode].length) {
        state.sections[mode] = data.sections[mode];
      }
    }
  }
  if (data.activeSection) {
    if (!state.activeSection) state.activeSection = {};
    for (const mode of ['normal', 'temp']) {
      const id = data.activeSection[mode];
      if (id && (state.sections[mode] || []).some((sec) => sec.id === id)) {
        state.activeSection[mode] = id;
      }
    }
  }
  if (data.settings && typeof data.settings === 'object') {
    state.settings = data.settings;
  }
  if (data.shortcuts && typeof data.shortcuts === 'object') {
    state.shortcuts = data.shortcuts;
  }
  if (Array.isArray(data.searchHistory)) {
    state.searchHistory = data.searchHistory;
  }
  if (data.seededWebApps === true) state.seededWebApps = true;
  // Carry unknown fields (and the vault ciphertext) so the
  // next extract sends them back instead of erasing them.
  state.syncExtras = syncExtrasOf(data);
  if (data.passwordVault != null) {
    state.passwordVault = vaultForSync(data.passwordVault);
    state.passwordVaultUpdatedAt =
      Number(data.passwordVaultUpdatedAt) || 0;
  }
  if (Array.isArray(data.passwordVaultTombstones)) {
    state.passwordVaultTombstones = mergeVaultTombstones(
      state.passwordVaultTombstones,
      data.passwordVaultTombstones
    );
  }
  return state;
}

/* ---------- extension events (window.paradox.events) ----------
   Events are {id, type, at, mode, tabId?, payload}; id is a
   monotonically increasing sequence number within the session.
   The queue is an in-memory ring buffer in the renderer — never
   part of state, so it is neither persisted nor synced.
   Each event type belongs to one permission area; poll()
   silently drops types the extension was not granted. */
const EXT_EVENT_PERMISSIONS = {
  'library.saved': 'library',
  'library.updated': 'library',
  'library.removed': 'library',
  'bookmark.added': 'bookmarks',
  'bookmark.removed': 'bookmarks',
  'download.completed': 'downloads',
  'tab.created': 'read',
  'tab.closed': 'read',
  'tree.nodeAdded': 'read',
  'tree.jumped': 'read',
  'section.created': 'read',
  'section.renamed': 'read',
  'section.removed': 'read',
  'mode.switched': 'read'
};
const EXT_EVENT_QUEUE_MAX = 500;

/* Library tag hook (paradoxLibraryTags): an extension's tag
   extractor returns raw strings from the page; the browser
   normalises them before they reach the memo, so a buggy or
   hostile extractor cannot stuff the memo. Strings only,
   trimmed, leading '#' stripped, inner whitespace collapsed
   to '_' (a hashtag cannot contain a space, but dropping the
   tag would lose it), duplicates removed case-insensitively
   keeping the first spelling, at most 30 tags of at most 100
   characters each. */
const LIBRARY_TAGS_MAX = 30;
const LIBRARY_TAG_MAX_CHARS = 100;

function normalizeLibraryTags(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    let tag = value.trim().replace(/^#+/, '').trim();
    tag = tag.replace(/[\s　]+/g, '_');
    /* Characters that would break the "#tag" line or smuggle
       extra hashtags into the memo. */
    tag = tag.replace(/[#<>"'`\\]/g, '');
    if (tag.length > LIBRARY_TAG_MAX_CHARS) {
      tag = tag.slice(0, LIBRARY_TAG_MAX_CHARS);
    }
    if (!tag || tag === '_') continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= LIBRARY_TAGS_MAX) break;
  }
  return out;
}

/* Append "#tag1 #tag2" as a new last line of the memo.
   The existing memo is kept verbatim; tags already present
   as hashtags anywhere in it are not repeated. With nothing
   new to add the memo comes back unchanged. */
function appendTagsToMemo(memo, rawTags) {
  const base = typeof memo === 'string' ? memo : '';
  const existing = new Set();
  for (const m of base.matchAll(/#([^\s#]+)/g)) {
    existing.add(m[1].toLowerCase());
  }
  const fresh = normalizeLibraryTags(rawTags).filter(
    (t) => !existing.has(t.toLowerCase())
  );
  if (!fresh.length) return base;
  const line = fresh.map((t) => '#' + t).join(' ');
  if (!base) return line;
  return base.endsWith('\n') ? base + line : base + '\n' + line;
}

/* Append to the ring buffer, dropping the oldest events. */
function pushExtEvent(queue, event, max) {
  queue.push(event);
  const cap = Number.isFinite(max)
    ? Math.max(1, Math.floor(max))
    : EXT_EVENT_QUEUE_MAX;
  while (queue.length > cap) queue.shift();
  return queue;
}

/* Filter the queue for one poll() call.
   opts: {since, types, limit, mode, tabId, granted}
   - since: only events with id > since (default 0)
   - types: when a non-empty array, only those types
   - limit: default 100, capped at the queue size
   - granted: {read, write, library, bookmarks, downloads};
     write implies read. Ungranted types are excluded, not an
     error.
   Mode scope: library/bookmark events are returned from any
   mode (both are single shared lists). Everything else only
   when the event's mode matches the mode the extension page
   was opened from; in temp mode, tab/tree events only for the
   originating tab, and download events never (a download
   cannot be attributed to one temp tab).
   cursor is the id of the last event returned, or `since`
   when none matched, so callers store it and pass it back. */
function filterExtEvents(queue, opts) {
  const o = opts || {};
  const since = Number.isFinite(Number(o.since))
    ? Math.max(0, Math.floor(Number(o.since)))
    : 0;
  const rawLimit = Number(o.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(EXT_EVENT_QUEUE_MAX, Math.max(1, Math.floor(rawLimit)))
    : 100;
  const types =
    Array.isArray(o.types) && o.types.length ? new Set(o.types) : null;
  const granted = o.granted || {};
  const allowed = (area) =>
    area === 'read' ? !!(granted.read || granted.write) : !!granted[area];
  const inScope = (event) => {
    const area = EXT_EVENT_PERMISSIONS[event.type];
    if (!area || !allowed(area)) return false;
    if (area === 'library' || area === 'bookmarks') return true;
    if (event.mode !== o.mode) return false;
    if (o.mode === 'temp') {
      if (event.type.startsWith('download.')) return false;
      if (
        (event.type.startsWith('tab.') || event.type.startsWith('tree.')) &&
        event.tabId !== o.tabId
      ) {
        return false;
      }
    }
    return true;
  };
  const events = [];
  for (const event of queue || []) {
    if (!event || !(event.id > since)) continue;
    if (types && !types.has(event.type)) continue;
    if (!inScope(event)) continue;
    events.push(event);
    if (events.length >= limit) break;
  }
  return {
    events,
    cursor: events.length ? events[events.length - 1].id : since
  };
}

const ParadoxLogic = {
  DAY_MS,
  WORLDLINE_RETENTION_MS,
  uid,
  expiryForDays,
  createNode,
  addChild,
  pathTo,
  subtreeIds,
  lastOpenedNodeId,
  mainlineIds,
  nodeExpiry,
  protectedIds,
  pruneWorldline,
  forwardTarget,
  branchChildren,
  backTarget,
  miniTreeColumns,
  miniFisheyeScale,
  miniTreeMove,
  miniTreeSiblingMove,
  foldStraightRows,
  SEARCH_ENGINES,
  searchEngineById,
  searchUrl,
  looksLikeUrl,
  truncateText,
  shortUrlLabel,
  hashOnlyChange,
  navDecision,
  pickModeTab,
  splitTerms,
  searchMatch,
  suggestMatches,
  deleteSection,
  autoSectionName,
  deleteNodeOnly,
  deleteSubtree,
  clearTreeHistory,
  shortcutAction,
  SHORTCUT_ACTIONS,
  DEFAULT_SHORTCUTS,
  comboFromInput,
  effectiveShortcuts,
  shortcutConflict,
  shortcutLabel,
  formatRemaining,
  evalExpression,
  STUDY_WIDGET_TYPES,
  STUDY_POINTS_MIN,
  STUDY_POINTS_MAX,
  isStudyWidgetType,
  clampStudyPoints,
  sanitizeWidgetForSync,
  sanitizeWidgetsForSync,
  pickStudyItem,
  applyStudyDeltaToItem,
  applyStudyDeltasToData,
  studyItemsOf,
  studySetsOf,
  resolveStudySetId,
  normalizeTileOrder,
  removeSeededLineBookmarks,
  moveTileOrder,
  dateKeyLocal,
  shouldShowSplash,
  browserIdentity,
  electronUserAgent,
  userAgentForUrl,
  brandListHeader,
  addBrandToHeader,
  applyClientHints,
  isGoogleSignInUrl,
  safePartitionId,
  cookieGroupOf,
  sectionPartition,
  partitionForTab,
  legacyTempPartition,
  isParadoxPartition,
  flattenTree,
  formatOpenedTime,
  originOfUrl,
  orderFaviconUrls,
  pruneFaviconCache,
  FAVICON_CACHE_MAX_ENTRIES,
  FAVICON_CACHE_MAX_CHARS,
  FAVICON_ENTRY_MAX_CHARS,
  FAVICON_REFRESH_MS,
  downloadModeForPartition,
  sanitizeDownloadFilename,
  uniqueDownloadFilename,
  assessSyncPassphrase,
  extractSyncData,
  mergeSyncData,
  applySyncData,
  vaultForSync,
  mergeVaultTombstones,
  EXT_EVENT_PERMISSIONS,
  EXT_EVENT_QUEUE_MAX,
  pushExtEvent,
  filterExtEvents,
  LIBRARY_TAGS_MAX,
  LIBRARY_TAG_MAX_CHARS,
  normalizeLibraryTags,
  appendTagsToMemo
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ParadoxLogic;
}
if (typeof window !== 'undefined') {
  window.ParadoxLogic = ParadoxLogic;
}
