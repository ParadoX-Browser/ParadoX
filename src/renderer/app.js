'use strict';
/* ParadoX renderer: owns app state (tabs, worldlines, sections, bookmarks,
   library). The main process owns the actual WebContentsViews. */
const L = window.ParadoxLogic;
const Ai = window.ParadoxAi;
const api = window.paradox;
const I18n = window.ParadoxI18n;
/* Translate a UI string (Japanese source = key, see i18n.js). */
const tr = (s) => I18n.tr(s);
/* Windows renders in software (GPU hang workaround in main.js), so the
   stylesheet lightens the frosted-glass blur there. */
document.documentElement.classList.add(
  'platform-' + (api.platform || 'unknown')
);
const HOME = 'paradox://home';
/* Frosted-glass tiles: a thin tint film over the blurred wallpaper.
   The tint is the site's icon colour (sampled from its favicon when the
   bookmark is saved); well-known sites and a violet/blue palette are
   the fallbacks for bookmarks saved before colours were recorded. */
const TILE_TINTS = [
  [139, 92, 246],
  [59, 130, 246],
  [168, 85, 247],
  [99, 102, 241],
  [14, 165, 233],
  [167, 139, 250],
  [96, 165, 250],
  [217, 70, 239]
];
const SITE_COLORS = [
  [/archlinux/, [23, 147, 209]],
  [/wikipedia|wikimedia/, [120, 128, 145]],
  [/github/, [110, 118, 160]],
  [/youtube|youtu\.be/, [230, 60, 60]],
  [/pixiv/, [0, 150, 250]],
  [/(^|[/.])x\.com|twitter/, [90, 100, 130]],
  [/google/, [66, 133, 244]],
  [/amazon/, [255, 153, 0]],
  [/nicovideo|niconico/, [80, 90, 120]],
  [/steam/, [42, 110, 180]],
  [/line\.me/, [6, 199, 85]],
  [/discord\.com/, [88, 101, 242]],
  [/slack\.com/, [97, 31, 105]],
  [/telegram\.org/, [42, 171, 238]],
  [/whatsapp\.com/, [37, 211, 102]],
  [/instagram\.com/, [214, 41, 118]]
];

const $ = (sel) => document.querySelector(sel);

let state = null;

/* Extension event queue (window.paradox.events.poll). In-memory
   only: deliberately outside `state`, so it is never persisted
   by save() and never part of the sync payload. Emission is
   gated on extEventsReady (set at the end of init) so startup
   state restore, seeding and screenshot fixtures stay silent;
   sync merges apply state directly and never emit either —
   only the user-action sites below call emitExtEvent. */
const extEventQueue = [];
let extEventSeq = 0;
let extEventsReady = false;
function emitExtEvent(type, mode, tabId, payload) {
  if (!extEventsReady) return;
  const event = {
    id: ++extEventSeq,
    type,
    at: Date.now(),
    mode,
    payload: payload || {}
  };
  if (tabId) event.tabId = tabId;
  L.pushExtEvent(extEventQueue, event);
}
function libraryItemPayload(item) {
  return {
    id: item.id,
    title: item.title || '',
    url: item.url || '',
    description: item.description || '',
    sectionPath: item.sectionPath || '',
    memo: item.memo || '',
    savedAt: item.savedAt || null
  };
}
function bookmarkPayload(bm) {
  return { id: bm.id, title: bm.title || '', url: bm.url || '' };
}
function emitTabCreated(tab) {
  emitExtEvent('tab.created', tab.mode, tab.id, {
    tabId: tab.id,
    mode: tab.mode,
    sectionId: tab.sectionId
  });
}
function emitModeSwitched(from, to) {
  if (from && to && from !== to) {
    emitExtEvent('mode.switched', to, null, { from, to });
  }
}
let searchMode = 'AND';
let heldDigits = ''; // digits currently held down (for temp-tab retention)
const heldKeys = new Set();
let suppressNav = new Map(); // tabId -> expected url of our own load
let chainUntil = new Map(); // tabId -> time until redirects continue this chain
const PANEL_IDS = [
  'worldline-panel',
  'menu-panel',
  'dialog',
  'search-panel',
  'section-panel',
  'tab-menu-panel',
  'widget-menu-panel',
  'settings-panel',
  'ai-panel'
];
/* The widget gallery is a dedicated screen over the home area. */
let widgetGalleryOpen = false;
let splashOpen = false; // startup motion overlay (first launch of the day)
let onboardingOpen = false; // setup wizard overlay (full-screen, modal)
let widgetMenuTarget = null; // {kind: 'widget'|'bookmark', id}
/* Context each open panel was rendered for. render() compares these
   against the current state and refreshes (or closes) a panel whose
   contents would otherwise go stale — e.g. the section list must
   follow a mode switch made while it is open. */
let panelContext = {};
let tabMenuContext = null;
const closedTabs = []; // Ctrl+Shift+T restore stack (secret excluded)
/* Collapsed tree branches, per tab, for this session only. */
const collapsedByTab = new Map(); // tabId -> Set<nodeId>
const expandedFoldsByTab = new Map(); // tabId -> Set<fold key>
/* Favicons: normal mode keeps a persistent per-origin cache in
   state.favicons ({origin: {data, updatedAt, lastUsedAt}}, data
   null = site has no usable icon). Secret / temp icons live only
   in this in-memory map, keyed mode|origin, and are never saved.
   faviconPending dedupes fetches so one origin is fetched once. */
const sessionFavicons = new Map();
const faviconPending = new Set();
/* Installed Chrome extensions (metadata from the main process).
   They load in every mode, so their toolbar buttons always
   show. */
let extensionsCache = [];
/* Token of a staged extension install waiting on the
   confirmation screen; closing the dialog any other way
   cancels it (the staged copy is discarded in main). */
let pendingExtToken = null;

function cancelPendingExtInstall() {
  if (!pendingExtToken) return;
  const token = pendingExtToken;
  pendingExtToken = null;
  api.extInstallCancel(token).catch(() => {});
}

async function refreshExtensions() {
  try {
    extensionsCache = await api.extList();
  } catch (_e) {
    extensionsCache = [];
  }
  renderExtActions();
  return extensionsCache;
}

function renderExtActions() {
  const box = $('#ext-actions');
  if (!box) return;
  box.innerHTML = '';
  const tab = state ? activeTab() : null;
  box.hidden = !tab;
  if (box.hidden) return;
  for (const ext of extensionsCache) {
    if (!ext.enabled || ext.error || (!ext.popup && !ext.options)) {
      continue;
    }
    const b = el('button', 'icon-btn ext-action-btn');
    b.title = ext.name;
    if (ext.icon) {
      const img = document.createElement('img');
      img.src = ext.icon;
      img.alt = '';
      b.appendChild(img);
    } else {
      b.appendChild(icon('puzzle'));
    }
    b.onclick = async () => {
      const cur = activeTab();
      const res = await api.extOpen(
        ext.id,
        ext.popup ? 'popup' : 'options',
        cur ? viewTab(cur) : null
      );
      if (!res.ok) showToast(ext.name + '：' + res.error);
    };
    box.appendChild(b);
  }
}

function faviconFor(tab, url) {
  const origin = L.originOfUrl(url);
  if (!origin || !tab) return null;
  if (tab.mode === 'normal') {
    const entry = state.favicons && state.favicons[origin];
    return entry ? entry.data : null;
  }
  return sessionFavicons.get(tab.mode + '|' + origin) || null;
}

/* Ask the main process for this tab's current site icon, unless we
   already have a fresh one. Declared icon URLs come from
   page-favicon-updated; with none, main tries /favicon.ico. */
function ensureFavicon(tab, declaredUrls, isFallback) {
  if (!tab) return;
  const node = currentNode(tab);
  const origin = L.originOfUrl(node && node.url);
  if (!origin) return;
  /* No declared icons yet: page-favicon-updated usually follows
     navigation, so give it a moment before falling back to
     /favicon.ico — otherwise the fallback would win the cache
     slot over the icon the site actually declared. */
  if (!declaredUrls || !declaredUrls.length) {
    if (!isFallback) {
      setTimeout(() => {
        const t = tabById(tab.id);
        const n = t && currentNode(t);
        if (t && L.originOfUrl(n && n.url) === origin) {
          ensureFavicon(t, [], true);
        }
      }, 1500);
      return;
    }
  }
  const mode = tab.mode;
  const key = mode + '|' + origin;
  if (faviconPending.has(key)) return;
  const now = Date.now();
  if (mode === 'normal') {
    if (!state.favicons) state.favicons = {};
    const entry = state.favicons[origin];
    if (entry && now - (entry.updatedAt || 0) < L.FAVICON_REFRESH_MS) {
      if (now - (entry.lastUsedAt || 0) > L.DAY_MS) {
        entry.lastUsedAt = now;
        save();
      }
      return;
    }
  } else if (sessionFavicons.has(key)) {
    return;
  }
  faviconPending.add(key);
  api
    .faviconFetch(tab.id, declaredUrls || [])
    .then((data) => {
      faviconPending.delete(key);
      /* Keep the icon under the mode it was fetched in, even if the
       tab moved modes meanwhile: a secret/temp fetch must never
       land in the persistent cache. */
      if (mode === 'normal') {
        if (!state.favicons) state.favicons = {};
        state.favicons[origin] = {
          data: data || null,
          updatedAt: Date.now(),
          lastUsedAt: Date.now()
        };
        L.pruneFaviconCache(state.favicons);
        save();
      } else {
        sessionFavicons.set(key, data || null);
      }
      renderTabs();
      if (!$('#worldline-panel').hidden) renderWorldline();
    })
    .catch(() => {
      faviconPending.delete(key);
    });
}

/* Bookmark tile icon: fetch the site's favicon when the tile is
   shown and none is cached yet (hand-typed URLs and existing
   tiles included). Same cache rules as tab icons: normal mode
   persists per origin, secret/temp stay in memory only and are
   fetched through that mode's own session. A site with no
   usable icon keeps the letter glyph over the frosted tint.
   Fetches run at most three at a time so a home screen full of
   uncached tiles does not stampede every site at once. */
const tileFaviconQueue = [];
let tileFaviconRunning = 0;
function pumpTileFaviconQueue() {
  while (tileFaviconRunning < 3 && tileFaviconQueue.length) {
    const job = tileFaviconQueue.shift();
    tileFaviconRunning++;
    job().finally(() => {
      tileFaviconRunning--;
      pumpTileFaviconQueue();
    });
  }
}
function ensureTileFavicon(bm) {
  const tab = activeTab();
  if (!tab || !bm || !bm.url) return;
  const origin = L.originOfUrl(bm.url);
  if (!origin) return;
  const mode = tab.mode;
  const key = mode + '|' + origin;
  if (faviconPending.has(key)) return;
  const now = Date.now();
  if (mode === 'normal') {
    if (!state.favicons) state.favicons = {};
    const entry = state.favicons[origin];
    if (entry && now - (entry.updatedAt || 0) < L.FAVICON_REFRESH_MS) return;
  } else if (sessionFavicons.has(key)) {
    return;
  }
  faviconPending.add(key);
  const tabRef = viewTab(tab);
  tileFaviconQueue.push(async () => {
    try {
      const data = await api.faviconForUrl(tabRef, bm.url);
      if (mode === 'normal') {
        if (!state.favicons) state.favicons = {};
        state.favicons[origin] = {
          data: data || null,
          updatedAt: Date.now(),
          lastUsedAt: Date.now()
        };
        L.pruneFaviconCache(state.favicons);
        save();
      } else {
        sessionFavicons.set(key, data || null);
      }
      if (data) renderHome();
    } catch (_e) {
      /* letter glyph stays; a later home display retries */
    } finally {
      faviconPending.delete(key);
    }
  });
  pumpTileFaviconQueue();
}

/* Site icon element: the cached favicon when there is one, else a
   letter tile in the site's tint (home gets the home mark). */
function siteIcon(tab, url, cls) {
  const wrap = el('span', cls || 'site-icon');
  wrap.setAttribute('aria-hidden', 'true');
  if (!url || url === HOME) {
    wrap.classList.add('site-icon-home');
    wrap.appendChild(icon('home'));
    return wrap;
  }
  const data = faviconFor(tab, url);
  if (data) {
    const img = document.createElement('img');
    img.src = data;
    img.alt = '';
    img.draggable = false;
    wrap.appendChild(img);
    return wrap;
  }
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch (_e) {}
  wrap.classList.add('site-icon-letter');
  const tint = tileTint({ url }, 0);
  wrap.style.background =
    'rgba(' + tint[0] + ',' + tint[1] + ',' + tint[2] + ',.55)';
  wrap.textContent = (host[0] || '?').toUpperCase();
  return wrap;
}

/* Official web versions of common messaging / social services,
   seeded once as ordinary bookmark tiles: deletable and
   reorderable like any other tile, and never re-added after the
   user removes them (state.seededWebApps). */
const WEB_APP_BOOKMARKS = [
  { title: 'Discord', url: 'https://discord.com/app' },
  { title: 'Slack', url: 'https://app.slack.com/' },
  { title: 'Telegram', url: 'https://web.telegram.org/' },
  { title: 'WhatsApp', url: 'https://web.whatsapp.com/' },
  { title: 'X', url: 'https://x.com/' },
  { title: 'Instagram', url: 'https://www.instagram.com/' }
];
function webAppBookmarks() {
  return WEB_APP_BOOKMARKS.map((b) => ({
    id: L.uid('bm'),
    title: b.title,
    url: b.url,
    wide: false
  }));
}

function defaultState() {
  const tab = makeTab('normal', 'main');
  return {
    version: 1,
    mode: 'normal',
    activeTabId: tab.id,
    /* Last active tab per mode. Switching modes only changes which
       mode's tab set is shown; a tab itself never moves modes. */
    activeTabByMode: { normal: tab.id, secret: null, temp: null },
    sections: {
      normal: [{ id: 'main', name: 'メイン' }],
      secret: [{ id: 'main', name: 'メイン' }],
      temp: [{ id: 'main', name: 'メイン' }]
    },
    activeSection: { normal: 'main', secret: 'main', temp: 'main' },
    tabs: [tab],
    ui: { worldlinePanel: null, splashDate: null },
    tileOrder: [], // shared bookmark+widget order (tile ids)
    bookmarks: [
      {
        id: L.uid('bm'),
        title: 'ArchWiki',
        url: 'https://wiki.archlinux.jp/',
        wide: true
      },
      {
        id: L.uid('bm'),
        title: 'Wikipedia',
        url: 'https://ja.wikipedia.org/',
        wide: false
      },
      ...webAppBookmarks()
    ],
    seededWebApps: true,
    favicons: {}, // origin -> {data, updatedAt, lastUsedAt} (normal only)
    searchHistory: [], // [{q, at}] internal suggest data only, not shown
    pageHistory: [], // [{url, title, description, at}] normal mode only
    shortcuts: {}, // action -> combo overrides (see logic.js)
    library: [],
    widgets: [], // home tiles: {id, type: clock|calendar|memo, text}
    settings: Ai.defaultSettings()
  };
}

function makeTab(mode, sectionId, opts) {
  opts = opts || {};
  const root = L.createNode(HOME, 'ホーム', null);
  const nodes = {};
  nodes[root.id] = root;
  return {
    id: L.uid('tab'),
    mode,
    sectionId: sectionId || 'main',
    nodes,
    rootId: root.id,
    currentNodeId: root.id,
    expiresAt:
      mode === 'temp'
        ? L.expiryForDays(opts.days == null ? 3 : opts.days)
        : null,
    createdAt: Date.now()
  };
}

/* Stored default names stay Japanese in state (メイン section,
   ホーム node title) so switching language never rewrites user
   data; only the display is translated. */
function sectionDisplayName(sec) {
  if (!sec) return tr('メイン');
  return sec.id === 'main' && sec.name === 'メイン' ? tr('メイン') : sec.name;
}
function nodeDisplayTitle(node) {
  if (!node) return tr('ホーム');
  if (node.url === HOME) return tr('ホーム');
  return node.title || '';
}

function tabById(id) {
  return state.tabs.find((t) => t.id === id) || null;
}
function activeTab() {
  return tabById(state.activeTabId);
}

function rememberActive(tab) {
  if (!tab) return;
  if (!state.activeTabByMode) {
    state.activeTabByMode = { normal: null, secret: null, temp: null };
  }
  state.activeTabByMode[tab.mode] = tab.id;
}

/* Switch the displayed mode. Each mode keeps its own tab set and its
   own active tab; the open tab stays in its mode and is shown again
   when switching back. A mode with no tabs yet gets a fresh home tab
   in that mode. Tab mode changes only via the explicit menu action. */
function switchMode(mode) {
  if (!state.sections[mode]) return;
  const current = activeTab();
  if (current) rememberActive(current);
  if (mode === state.mode && current && current.mode === mode) {
    render();
    return;
  }
  const fromMode = state.mode;
  state.mode = mode;
  emitModeSwitched(fromMode, mode);
  document.body.classList.remove('mode-anim');
  void document.body.offsetWidth;
  document.body.classList.add('mode-anim');
  const remembered = state.activeTabByMode ? state.activeTabByMode[mode] : null;
  const target = L.pickModeTab(
    state.tabs,
    mode,
    state.activeSection[mode],
    remembered
  );
  if (target) activateTab(target.id);
  else newTab(mode, state.activeSection[mode]);
  /* The automatic GitHub update check waits for normal mode. */
  if (mode === 'normal' && typeof maybeCheckGithubUpdate === 'function') {
    if (pendingGithubUpdate) showGithubUpdateDialog(pendingGithubUpdate);
    else maybeCheckGithubUpdate(false);
  }
}
function currentNode(tab) {
  return tab ? tab.nodes[tab.currentNodeId] : null;
}
function isHome(tab) {
  const n = currentNode(tab);
  return !n || n.url === HOME;
}

let saveTimer = null;
function save() {
  scheduleAutoSync();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const persist = JSON.parse(JSON.stringify(state));
    persist.tabs = persist.tabs.filter((t) => t.mode !== 'secret');
    if (persist.activeTabByMode) persist.activeTabByMode.secret = null;
    if (!persist.tabs.some((t) => t.id === persist.activeTabId)) {
      persist.activeTabId = persist.tabs.length ? persist.tabs[0].id : null;
      persist.mode = persist.tabs.length ? persist.tabs[0].mode : 'normal';
    }
    api.saveState(persist);
  }, 250);
}

function sectionOf(tab) {
  return (
    (state.sections[tab.mode] || []).find((s) => s.id === tab.sectionId) || null
  );
}

function viewTab(tab) {
  return {
    id: tab.id,
    mode: tab.mode,
    sectionId: tab.sectionId,
    cookieGroup: L.cookieGroupOf(sectionOf(tab))
  };
}

/* Temp sections/groups persist; only temp tabs expire. A temp
   section/group partition is wiped only when its last temp tab
   ends (expiry, close, or mode move) — while another temp tab
   still uses the same partition, its cookies/cache stay. The
   section and group layout themselves always remain. */
function tempPartitionStillUsed(tab) {
  const partition = L.partitionForTab(viewTab(tab));
  return state.tabs.some(
    (t) =>
      t.id !== tab.id &&
      t.mode === 'temp' &&
      L.partitionForTab(viewTab(t)) === partition
  );
}

async function ensureView(tab) {
  if (!isHome(tab)) await api.viewCreate(viewTab(tab));
}

function overlayOpen() {
  return PANEL_IDS.some((id) => !document.getElementById(id).hidden);
}

/* Popups paint over the open page. The chrome UI is a
   full-size transparent view inside the one window; it is
   raised above the page view only while a popup (panel /
   mini tree / suggest / find bar / toast) is open, and the
   page view sits on top otherwise so clicks and scrolling
   reach the page directly. The page never shrinks or moves
   when a popup opens. Home / onboarding / splash cover the
   whole window. (A separate transparent overlay window was
   tried first; window shapes and child-window placement do
   not work on Wayland, which broke scrolling and hid the
   tab bar.) */
let shapeResyncTimer = null;
function syncVisibility() {
  const tab = activeTab();
  const showWeb =
    tab && !isHome(tab) && !widgetGalleryOpen && !splashOpen && !onboardingOpen;
  document.body.classList.toggle('page-open', !!showWeb);
  /* Home with the Muse panel open: the docked panel view
     stacks above the chrome view (its strip starts below the
     Muse header), so home and panel both stay clickable
     unless a popup raises the chrome view. */
  const museOnHome =
    museOpen &&
    tab &&
    isHome(tab) &&
    !widgetGalleryOpen &&
    !splashOpen &&
    !onboardingOpen;
  if (!showWeb && !museOnHome) {
    api.viewOverlay({ full: true });
  } else {
    const popupOpen = [
      ...PANEL_IDS,
      'mini-tree',
      'bookmark-bar',
      'suggest',
      'home-suggest',
      'findbar',
      'toast'
    ].some((id) => {
      const elx = document.getElementById(id);
      return elx && !elx.hidden;
    });
    const ids = [
      ...PANEL_IDS,
      'mini-tree',
      'bookmark-bar',
      'suggest',
      'home-suggest',
      'findbar',
      'toast',
      'muse-side'
    ];
    const rects = [];
    const chrome = document.getElementById('chrome');
    if (chrome) {
      const r = chrome.getBoundingClientRect();
      rects.push({ x: 0, y: 0, width: window.innerWidth, height: r.bottom });
    }
    if (museOnHome) {
      const home = document.getElementById('home');
      if (home) {
        const r = home.getBoundingClientRect();
        rects.push({ x: 0, y: r.y, width: r.width, height: r.height });
      }
    }
    for (const id of ids) {
      const elx = document.getElementById(id);
      if (!elx || elx.hidden) continue;
      let r = elx.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (id === 'muse-side') {
        /* Only the header and the resize strip belong to the
           overlay; the rest is the docked panel page itself. */
        rects.push({ x: r.x - 5, y: r.y, width: 10, height: r.height });
        r = { x: r.x, y: r.y, width: r.width, height: 44 };
      }
      /* Pad a little so opening animations and shadows are not
         clipped by the window shape. */
      rects.push({
        x: r.x - 10,
        y: r.y - 10,
        width: r.width + 20,
        height: r.height + 20
      });
    }
    api.viewOverlay({ full: false, popup: popupOpen, rects });
    /* Panels animate in (transform/opacity); re-report once the
       animation settles so the shape matches the final rect. */
    if (!shapeResyncTimer) {
      shapeResyncTimer = setTimeout(() => {
        shapeResyncTimer = null;
        syncVisibility();
      }, 240);
    }
  }
  api.viewShow(showWeb ? tab.id : null);
  $('#home').style.display =
    tab && (isHome(tab) || widgetGalleryOpen) ? '' : 'none';
}

function navigateTab(tab, url, opts) {
  opts = opts || {};
  widgetGalleryOpen = false;
  const cur = currentNode(tab);
  if (opts.newNode !== false && cur && cur.url !== url) {
    const node = L.addChild(tab.nodes, cur.id, url, '');
    tab.currentNodeId = node.id;
    emitExtEvent('tree.nodeAdded', tab.mode, tab.id, {
      tabId: tab.id,
      nodeId: node.id,
      parentId: node.parentId,
      title: node.title || '',
      url: node.url
    });
  } else if (cur) {
    cur.url = url;
    cur.lastOpenedAt = Date.now();
  }
  if (url === HOME) {
    suppressNav.delete(tab.id);
    /* Unload the page: a hidden-but-live page keeps firing navigation
       events, which used to multiply worldline nodes after going back
       to the first (home) node. */
    api.viewClose(tab.id);
    api.viewShow(null);
  } else {
    suppressNav.set(tab.id, url);
    api.viewLoad(viewTab(tab), url);
  }
  render();
}

function jumpToNode(tab, nodeId) {
  const node = tab.nodes[nodeId];
  if (!node) return;
  widgetGalleryOpen = false;
  const from = currentNode(tab);
  if (from && node.parentId === from.id) from.lastChildId = node.id;
  /* Whatever route we took, this node is now its parent's last opened
     child, so the main line (forward path) runs through it. */
  const parent = node.parentId ? tab.nodes[node.parentId] : null;
  if (parent) parent.lastChildId = node.id;
  const jumpedFrom = tab.currentNodeId;
  tab.currentNodeId = nodeId;
  node.lastOpenedAt = Date.now();
  if (jumpedFrom !== nodeId) {
    emitExtEvent('tree.jumped', tab.mode, tab.id, {
      tabId: tab.id,
      nodeId: node.id,
      parentId: node.parentId,
      title: node.title || '',
      url: node.url
    });
  }
  recordPageHistory(tab, node.url, node.title);
  if (node.url === HOME) {
    suppressNav.delete(tab.id);
    api.viewClose(tab.id); // stop the background page (see navigateTab)
    api.viewShow(null);
  } else {
    suppressNav.set(tab.id, node.url);
    api.viewLoad(viewTab(tab), node.url);
  }
  render();
}

function goBack() {
  closeMiniTree();
  const tab = activeTab();
  if (!tab) return;
  const target = L.backTarget(tab.nodes, tab.currentNodeId);
  if (target) jumpToNode(tab, target); // at the root: no-op
}

function goForward() {
  closeMiniTree();
  const tab = activeTab();
  const cur = currentNode(tab);
  if (!cur) return;
  const target = L.forwardTarget(tab.nodes, cur.id);
  if (target) jumpToNode(tab, target);
}

/* Mini tree (fisheye lens): pressing Tab shows
   the lineage through the current node as depth columns, with
   the focused node and its neighbours large and readable and
   distant nodes compressed, lens-style, so even a deep tree
   fits inside the window. Arrow keys move the lens centre;
   clicking a node jumps to it. Clicking ・ still opens the
   full tree panel. Back / forward buttons are plain clicks
   only.

   Tab conflict: plain Tab is only claimed when focus is not in
   a text field. In the chrome that means the address bar, home
   search, find bar and every panel/dialog input keep their
   normal Tab behaviour (panels also block opening entirely, so
   Tab still walks a dialog). In a page, the main process checks
   whether an editable element has focus before claiming Tab
   (see main.js) and replays the key into the page when one
   does, so page forms keep working. Shift+Tab is never
   claimed. While the keyboard-opened mini tree is up it takes
   the arrow keys, Enter, Esc and Tab (Tab again closes it);
   There is no hover opening. */
let miniTree = null; // {tabId, nodeId, focusId, keyboard, returnFocus}
const MINI_OPEN_DELAY_MS = 180;
const MINI_CLOSE_DELAY_MS = 180;
let miniFocusTimer = null;
let miniCloseAnimTimer = null;
let miniOpenTimer = null;
let miniCloseTimer = null;

function editableFocus() {
  const a = document.activeElement;
  if (!a || a === document.body) return false;
  if (a.isContentEditable) return true;
  if (/INPUT|TEXTAREA|SELECT/.test(a.tagName || '')) return true;
  const role = a.getAttribute && a.getAttribute('role');
  return ['textbox', 'searchbox', 'combobox', 'listbox', 'spinbutton'].includes(
    role
  );
}

function miniTreeAvailable() {
  const tab = state ? activeTab() : null;
  const cur = currentNode(tab);
  if (!tab || !cur || overlayOpen()) return false;
  if (widgetGalleryOpen || splashOpen || onboardingOpen) return false;
  if (!$('#findbar').hidden) return false;
  return true;
}

function openMiniTree(opts) {
  opts = opts || {};
  clearTimeout(miniCloseAnimTimer);
  miniCloseAnimTimer = null;
  $('#mini-tree').classList.remove('mini-closing');
  if (miniTree) {
    /* Hover already has it up; a Tab press adopts it as the
       keyboard one instead of reopening. */
    if (opts.keyboard && !miniTree.keyboard) {
      miniTree.keyboard = true;
      miniTree.focusId = miniTree.nodeId;
      renderMiniTree();
      miniTree.returnFocus = document.activeElement;
      if (api.setMiniTreeKeyboard) api.setMiniTreeKeyboard(true);
      focusMiniNode(miniTree.nodeId);
      return true;
    }
    return false;
  }
  if (!miniTreeAvailable()) return false;
  /* Never stack on the Alt bookmark bar: it would swallow
     Left/Right/Enter/Esc before the fisheye sees them. */
  closeBookmarkBar();
  hideSuggest();
  const tab = activeTab();
  miniTree = {
    tabId: tab.id,
    nodeId: tab.currentNodeId,
    focusId: tab.currentNodeId,
    keyboard: !!opts.keyboard,
    returnFocus: opts.keyboard ? document.activeElement : null
  };
  if (miniTree.keyboard && api.setMiniTreeKeyboard) {
    api.setMiniTreeKeyboard(true);
  }
  renderMiniTree();
  if (miniTree && miniTree.keyboard) focusMiniNode(miniTree.nodeId);
  return !!miniTree;
}

function closeMiniTree(opts) {
  opts = opts || {};
  clearTimeout(miniOpenTimer);
  clearTimeout(miniCloseTimer);
  clearTimeout(miniFocusTimer);
  miniOpenTimer = miniCloseTimer = miniFocusTimer = null;
  if (!miniTree) return;
  const { tabId, keyboard, returnFocus } = miniTree;
  miniTree = null;
  const box = $('#mini-tree');
  const reduced =
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || box.hidden) {
    box.hidden = true;
    box.innerHTML = '';
    box.classList.remove('mini-closing');
  } else {
    /* Quick, smooth lens-out; state is already closed, this only
       lets the glass settle away without delaying input. */
    box.classList.add('mini-closing');
    clearTimeout(miniCloseAnimTimer);
    miniCloseAnimTimer = setTimeout(() => {
      miniCloseAnimTimer = null;
      if (!miniTree) {
        box.hidden = true;
        box.innerHTML = '';
        box.classList.remove('mini-closing');
        syncVisibility();
      }
    }, 140);
  }
  $('#btn-worldline').setAttribute('aria-expanded', 'false');
  if (keyboard && api.setMiniTreeKeyboard) api.setMiniTreeKeyboard(false);
  syncVisibility();
  if (!keyboard || opts.restoreFocus === false) return;
  if (
    returnFocus &&
    returnFocus !== document.body &&
    returnFocus.isConnected &&
    returnFocus.focus
  ) {
    returnFocus.focus({ preventScroll: true });
  } else {
    const tab = tabById(tabId);
    if (tab && !isHome(tab) && api.viewFocus) api.viewFocus(tab.id);
  }
}

function focusMiniNode(nodeId) {
  const chip = $('#mini-tree').querySelector(
    `.mini-node[data-node-id="${nodeId}"]`
  );
  if (chip) {
    chip.focus({ preventScroll: true });
  }
  return !!chip;
}

function miniTreeKey(key) {
  if (!miniTree || !miniTree.keyboard) return false;
  const tab = tabById(miniTree.tabId);
  if (!tab) {
    closeMiniTree({ restoreFocus: false });
    return true;
  }
  const focusId = miniTree.focusId || miniTree.nodeId;
  const dirs = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down'
  };
  if (dirs[key]) {
    const dir = dirs[key];
    const columns = L.miniTreeColumns(tab.nodes, focusId);
    /* Up/down twice in quick succession at an edge moves to the
       previous/next tab's tree (up = previous, down = next,
       wrapping). With no siblings the edge is everywhere; with
       siblings it is the top/bottom end: the first press beyond
       the end arms the jump and, if no second press follows
       quickly, wraps to the other end after a short wait, so
       wrap-around still works with a single press. */
    const jumpOtherTab = () => {
      const tabs = state.tabs.filter(
        (t) =>
          t.mode === tab.mode && t.sectionId === state.activeSection[tab.mode]
      );
      if (tabs.length > 1) {
        const at = tabs.findIndex((t) => t.id === tab.id);
        const step = dir === 'down' ? 1 : -1;
        const nextTab = tabs[(at + step + tabs.length) % tabs.length];
        miniTree.tabId = nextTab.id;
        miniTree.nodeId = nextTab.currentNodeId;
        miniTree.focusId = nextTab.currentNodeId;
        activateTab(nextTab.id);
        renderMiniTree();
        focusMiniNode(miniTree.focusId);
      }
    };
    if (dir === 'up' || dir === 'down') {
      const node = tab.nodes[focusId];
      const parent = node && node.parentId ? tab.nodes[node.parentId] : null;
      const siblings = parent
        ? (parent.children || []).filter((c) => tab.nodes[c])
        : [focusId];
      const at = siblings.indexOf(focusId);
      const atEdge =
        siblings.length < 2 ||
        (dir === 'up' ? at <= 0 : at >= siblings.length - 1);
      if (atEdge) {
        const now = Date.now();
        const prev = miniTree.edgePress;
        if (
          prev &&
          prev.dir === dir &&
          prev.focusId === focusId &&
          now - prev.at < 600
        ) {
          clearTimeout(miniTree.edgeTimer);
          miniTree.edgePress = null;
          jumpOtherTab();
          return true;
        }
        clearTimeout(miniTree.edgeTimer);
        miniTree.edgePress = { dir, focusId, at: now };
        if (siblings.length >= 2) {
          const armed = miniTree.edgePress;
          miniTree.edgeTimer = setTimeout(() => {
            if (!miniTree || miniTree.edgePress !== armed) return;
            miniTree.edgePress = null;
            if ((miniTree.focusId || miniTree.nodeId) !== focusId) return;
            miniTree.focusId = L.miniTreeSiblingMove(tab.nodes, focusId, dir);
            renderMiniTree();
            focusMiniNode(miniTree.focusId);
          }, 550);
        }
        return true;
      }
    }
    clearTimeout(miniTree.edgeTimer);
    miniTree.edgePress = null;
    /* Up/down wraps among all siblings: top end -> bottom end
       and back. Left/right moves between columns. */
    miniTree.focusId =
      dir === 'up' || dir === 'down'
        ? L.miniTreeSiblingMove(tab.nodes, focusId, dir)
        : L.miniTreeMove(columns, focusId, dir);
    renderMiniTree();
    focusMiniNode(miniTree.focusId);
    return true;
  }
  if (key === 'Enter') {
    closeMiniTree({ restoreFocus: false });
    if (focusId !== tab.currentNodeId) jumpToNode(tab, focusId);
    return true;
  }
  if (key === 'Escape' || key === 'Tab') {
    closeMiniTree();
    return true;
  }
  return false;
}

function toggleMiniTree(fromPage) {
  if (miniTree && miniTree.keyboard) {
    closeMiniTree();
    return;
  }
  if (editableFocus() || !openMiniTree({ keyboard: true })) {
    /* The main process already swallowed this Tab in the page
       and optimistically marked the fisheye open; resync that
       flag and give the Tab back so focus still moves there. */
    if (api.setMiniTreeKeyboard) api.setMiniTreeKeyboard(false);
    if (fromPage && api.replayTab) api.replayTab();
  }
}

let miniHoverLockUntil = 0;

function renderMiniTree() {
  const tab = miniTree ? tabById(miniTree.tabId) : null;
  const box = $('#mini-tree');
  if (!miniTree) return;
  if (!tab || tab.currentNodeId !== miniTree.nodeId) {
    closeMiniTree();
    return;
  }
  /* Approved spherical design: left = before (parent) with its
     siblings, centre = now (selected) with its siblings, right =
     next (forward child) with its siblings. The selected node is
     always centre column, second row, and the largest; all three
     columns share the same row heights and the text sits in the
     upper part of the ball. Moving focus re-centres everything. */
  const focusId = miniTree.focusId || miniTree.nodeId;
  const columns = L.miniTreeColumns(tab.nodes, focusId);
  const chrome = $('#chrome').getBoundingClientRect();
  const diameter = Math.max(
    280,
    Math.min(450, window.innerWidth - 16, window.innerHeight - 90)
  );
  const radius = diameter / 2;
  const unit = diameter / 450;
  /* Row centres (fraction of diameter): text in the upper part,
     anchor row second from the top. */
  const rowY = [0.425, 0.525, 0.625, 0.71].map((f) => f * diameter);
  const colX = [0.2, 0.5, 0.8].map((f) => f * diameter);
  const colW = [0.28, 0.58, 0.28].map((f) => f * diameter);
  /* FLIP: remember where each node was so re-centring glides
     nodes to their new slots, like the ball rotating, instead
     of snapping. Quick (0.22s) and never delays input. */
  const reducedMotion =
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prevRects = new Map();
  if (!box.hidden && !reducedMotion) {
    box.querySelectorAll('.mini-node').forEach((n) => {
      prevRects.set(n.dataset.nodeId, n.getBoundingClientRect());
    });
  }
  box.innerHTML = '';
  /* Connection lines under the text: vertical sibling lines and
     the before -> now -> next spine through the anchor row. */
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'mini-lines');
  svg.setAttribute('viewBox', '0 0 ' + diameter + ' ' + diameter);
  /* Straight trunk lines through the node centres (behind the
     text): a vertical line joining each column's siblings and
     the horizontal before -> now -> next spine on the anchor
     row. No curves, so the trunk never hooks oddly. */
  const line = (x1, y1, x2, y2, cls) => {
    const l = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    l.setAttribute('d', 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2);
    l.setAttribute('class', cls);
    svg.appendChild(l);
  };
  columns.forEach((column, ci) => {
    const liveRows = column.items
      .map((id, ri) => (id ? ri : -1))
      .filter((ri) => ri >= 0);
    if (liveRows.length > 1) {
      line(
        colX[ci],
        rowY[liveRows[0]],
        colX[ci],
        rowY[liveRows[liveRows.length - 1]],
        'mini-line faint'
      );
    }
  });
  if (columns[0].anchorId) {
    line(colX[0], rowY[1], colX[1], rowY[1], 'mini-line');
  }
  if (columns[2].anchorId) {
    line(colX[1], rowY[1], colX[2], rowY[1], 'mini-line');
  }
  box.appendChild(svg);
  columns.forEach((column, ci) => {
    column.items.forEach((nodeId, ri) => {
      if (!nodeId) return;
      const node = tab.nodes[nodeId];
      if (!node) return;
      const selected = ci === 1 && ri === 1;
      const anchor = ri === 1;
      const scale = L.miniFisheyeScale(ci - 1, ri - 1);
      const chip = el(
        'button',
        'mini-node' +
          (nodeId === miniTree.nodeId ? ' current' : '') +
          (nodeId === focusId ? ' focused' : '') +
          (selected ? ' selected' : '')
      );
      chip.type = 'button';
      chip.setAttribute('role', 'menuitem');
      chip.dataset.nodeId = nodeId;
      const w = colW[ci];
      const h = (selected ? 74 : 40) * unit;
      chip.style.left = colX[ci] - w / 2 + 'px';
      chip.style.top = rowY[ri] - h / 2 + 'px';
      chip.style.width = w + 'px';
      chip.style.height = h + 'px';
      const fontPx = selected
        ? 22.5 * unit
        : ci === 1
          ? 15.5 * unit
          : anchor
            ? 15.5 * unit
            : 12.5 * unit;
      chip.style.fontSize = Math.max(9, fontPx) + 'px';
      chip.style.opacity = String(selected ? 1 : 0.62 + 0.38 * scale);
      chip.style.setProperty('--fish', String(scale));
      /* Spherical warp, kept gentle: side columns turn away
         (rotateY + horizontal compression + slight skew), rows
         away from the anchor tilt along the latitude. The
         selected node stays straight and largest. */
      const dx = (colX[ci] - radius) / radius;
      const dy = (rowY[ri] - radius) / radius;
      const rotY = -dx * 24;
      const rotX = dy * 13;
      const squeeze = 1 - Math.abs(dx) * 0.16 - Math.abs(ri - 1) * 0.02;
      chip.style.transform =
        'perspective(' +
        Math.round(620 * unit) +
        'px) rotateY(' +
        rotY.toFixed(1) +
        'deg) rotateX(' +
        rotX.toFixed(1) +
        'deg) scaleX(' +
        squeeze.toFixed(3) +
        ')';
      chip.appendChild(siteIcon(tab, node.url, 'site-icon fwd-icon'));
      const rawLabel =
        nodeDisplayTitle(node) ||
        (node.url === HOME ? tr('ホーム') : L.shortUrlLabel(node.url, 24));
      /* Long titles: selected gets two lines (~23 chars), centre
         siblings one line (~14), side columns only the first
         few chars plus the favicon; focus brings a node to the
         centre where it can be read. */
      const maxChars = selected ? 24 : ci === 1 ? 14 : 7;
      const label = L.truncateText(rawLabel, maxChars);
      const titleEl = el('span', 'mini-title', label);
      titleEl.title = (node.title ? node.title + '\n' : '') + node.url;
      chip.appendChild(titleEl);
      chip.addEventListener('mouseenter', () => {
        clearTimeout(miniFocusTimer);
        if (nodeId === (miniTree && miniTree.focusId)) return;
        if (Date.now() < miniHoverLockUntil) return;
        miniFocusTimer = setTimeout(() => {
          if (!miniTree || miniTree.focusId === nodeId) return;
          miniTree.focusId = nodeId;
          miniHoverLockUntil = Date.now() + 280;
          renderMiniTree();
        }, 90);
      });
      chip.addEventListener('click', () => {
        closeMiniTree({ restoreFocus: false });
        jumpToNode(tab, nodeId);
      });
      box.appendChild(chip);
      if (!reducedMotion && chip.animate) {
        const base = chip.style.transform;
        const prev = prevRects.get(nodeId);
        if (prev) {
          const now = chip.getBoundingClientRect();
          const dx = prev.left + prev.width / 2 - (now.left + now.width / 2);
          const dy = prev.top + prev.height / 2 - (now.top + now.height / 2);
          const sx = Math.max(
            0.4,
            Math.min(2.2, prev.width / Math.max(1, now.width))
          );
          const sy = Math.max(
            0.4,
            Math.min(2.2, prev.height / Math.max(1, now.height))
          );
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sx - 1) > 0.03) {
            chip.animate(
              [
                {
                  transform:
                    'translate(' +
                    dx +
                    'px,' +
                    dy +
                    'px) scale(' +
                    sx +
                    ',' +
                    sy +
                    ') ' +
                    base
                },
                { transform: base }
              ],
              { duration: 220, easing: 'cubic-bezier(.22,.9,.28,1)' }
            );
          }
        } else if (prevRects.size) {
          /* Newly entering node: fade/slide in from the rim. */
          chip.animate(
            [
              { opacity: 0, transform: 'translateY(8px) scale(.92) ' + base },
              { opacity: chip.style.opacity, transform: base }
            ],
            { duration: 200, easing: 'cubic-bezier(.22,.9,.28,1)' }
          );
        }
      }
    });
  });
  box.style.width = diameter + 'px';
  box.style.height = diameter + 'px';
  box.style.maxWidth = diameter + 'px';
  box.style.maxHeight = diameter + 'px';
  box.style.padding = '0';
  box.hidden = false;
  /* Horizontally centred; the top third tucks under the tab bar
     (the chrome paints above the ball, see styles.css). */
  box.style.left = Math.round((window.innerWidth - diameter) / 2) + 'px';
  box.style.top = Math.round(chrome.bottom - diameter / 3) + 'px';
  $('#btn-worldline').setAttribute('aria-expanded', 'true');
  syncVisibility();
}

function bindMiniTree() {
  const btn = $('#btn-worldline');
  const box = $('#mini-tree');
  /* No hover opening: the mini tree is Tab-only (clicking ・
     still opens the full tree panel). */
  box.addEventListener('mouseleave', () => {
    clearTimeout(miniFocusTimer);
    miniFocusTimer = null;
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && miniTreeAvailable()) {
      e.preventDefault();
      clearTimeout(miniOpenTimer);
      miniOpenTimer = null;
      openMiniTree({ keyboard: true });
    } else if (e.key === 'Escape' && miniTree) {
      closeMiniTree();
    }
  });
  box.addEventListener('keydown', (e) => {
    if (miniTree && miniTree.keyboard) {
      if (miniTreeKey(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMiniTree();
      btn.focus();
    }
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (miniTree && miniTree.keyboard) {
        /* Focus may sit on a chip (handled above) or have been
           handed back to the page; either way the open keyboard
           mini tree owns these keys. */
        if (box.contains(e.target)) return;
        if (miniTreeKey(e.key)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key === 'Escape' && miniTree) {
        /* Esc always closes the sphere, hover-opened too. */
        e.preventDefault();
        e.stopPropagation();
        closeMiniTree();
        return;
      }
      if (
        e.key === 'Tab' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !editableFocus() &&
        miniTreeAvailable()
      ) {
        e.preventDefault();
        e.stopPropagation();
        openMiniTree({ keyboard: true });
      }
    },
    true
  );
  /* Clicking anywhere unrelated closes the sphere and the tree
     panel (Esc still closes both too). The click itself is not
     swallowed: if it landed on another control, that control
     still works. While either is open the chrome view is raised
     over the page, so page-area clicks land here. */
  document.addEventListener(
    'pointerdown',
    (e) => {
      /* Every panel / popup closes on an outside click. The
         dialog panel is excluded: it carries PIN entry and
         confirmations (extension install, password vault) that
         must be answered or cancelled explicitly. The click is
         not swallowed; toggle buttons still work because
         togglePanel ignores the click that just closed its
         panel from outside (see outsideClosedPanel). */
      for (const id of PANEL_IDS) {
        if (id === 'dialog') continue;
        const panel = document.getElementById(id);
        if (panel && !panel.hidden && !panel.contains(e.target)) {
          outsideClosedPanel = { id, at: Date.now() };
          hidePanel(id);
        }
      }
      if (miniTree && !box.contains(e.target) && !btn.contains(e.target)) {
        closeMiniTree();
      }
    },
    true
  );
}

/* ---------- Alt bookmark bar ----------
   Alt tap (press and release alone) toggles a translucent
   horizontal strip of bookmarks whose top and bottom edges
   fade out. Left/Right choose, Enter short-press opens in this
   tab, Enter long-press (450ms) opens in a new tab, Esc or Alt
   again closes. Alt+other keys and editable fields are left
   alone. */
let bookmarkBar = null; // {index}
let bookmarkEnterTimer = null;
let bookmarkEnterFired = false;

function openBookmarkBar() {
  if (bookmarkBar) return;
  if (overlayOpen() || onboardingOpen || splashOpen) return;
  closeMiniTree();
  bookmarkBar = { index: 0 };
  if (api.setBookmarkBarOpen) api.setBookmarkBarOpen(true);
  renderBookmarkBar();
  syncVisibility();
}

function closeBookmarkBar() {
  if (!bookmarkBar) return;
  bookmarkBar = null;
  clearTimeout(bookmarkEnterTimer);
  bookmarkEnterTimer = null;
  $('#bookmark-bar').hidden = true;
  $('#bookmark-bar').innerHTML = '';
  if (api.setBookmarkBarOpen) api.setBookmarkBarOpen(false);
  syncVisibility();
}

function toggleBookmarkBar() {
  if (bookmarkBar) closeBookmarkBar();
  else openBookmarkBar();
}

function renderBookmarkBar() {
  const box = $('#bookmark-bar');
  if (!bookmarkBar) return;
  const items = state.bookmarks || [];
  bookmarkBar.index = Math.max(
    0,
    Math.min(items.length - 1, bookmarkBar.index)
  );
  box.innerHTML = '';
  if (!items.length) {
    box.appendChild(el('span', 'bookmark-bar-empty', tr('ブックマークなし')));
  }
  items.forEach((bm, i) => {
    const item = el(
      'button',
      'bookmark-bar-item' + (i === bookmarkBar.index ? ' selected' : '')
    );
    item.type = 'button';
    item.title = bm.title + '\n' + bm.url;
    const icon = faviconFor(activeTab(), bm.url);
    if (icon) {
      const img = document.createElement('img');
      img.className = 'site-icon';
      img.src = icon;
      img.alt = '';
      img.draggable = false;
      item.appendChild(img);
    } else {
      item.appendChild(
        el('span', 'bookmark-bar-glyph', (bm.title || '?').slice(0, 1))
      );
    }
    item.appendChild(el('span', 'bookmark-bar-label', bm.title));
    item.onclick = (e) => {
      bookmarkBar.index = i;
      openBookmarkBarItem(e.ctrlKey || e.metaKey);
    };
    item.onmouseenter = () => {
      if (bookmarkBar && bookmarkBar.index !== i) {
        bookmarkBar.index = i;
        renderBookmarkBar();
      }
    };
    box.appendChild(item);
    if (i === bookmarkBar.index) {
      requestAnimationFrame(() =>
        item.scrollIntoView({ block: 'nearest', inline: 'center' })
      );
    }
  });
  box.hidden = false;
}

function openBookmarkBarItem(newTabToo) {
  const bm = (state.bookmarks || [])[bookmarkBar ? bookmarkBar.index : -1];
  closeBookmarkBar();
  if (!bm) return;
  if (newTabToo) {
    newTab(state.mode, state.activeSection[state.mode], bm.url);
  } else {
    const tab = activeTab();
    if (tab) navigateTab(tab, bm.url);
  }
}

function bookmarkBarKey(action) {
  if (!bookmarkBar) return;
  const count = (state.bookmarks || []).length;
  if (action === 'bookmark-left' || action === 'bookmark-right') {
    if (!count) return;
    const step = action === 'bookmark-right' ? 1 : -1;
    bookmarkBar.index = (bookmarkBar.index + step + count) % count;
    renderBookmarkBar();
  } else if (action === 'bookmark-enter-down') {
    if (bookmarkEnterTimer) return;
    bookmarkEnterFired = false;
    bookmarkEnterTimer = setTimeout(() => {
      bookmarkEnterTimer = null;
      bookmarkEnterFired = true;
      openBookmarkBarItem(true);
    }, 450);
  } else if (action === 'bookmark-enter-up') {
    if (bookmarkEnterFired) {
      bookmarkEnterFired = false;
      return;
    }
    clearTimeout(bookmarkEnterTimer);
    bookmarkEnterTimer = null;
    openBookmarkBarItem(false);
  } else if (action === 'bookmark-escape') {
    closeBookmarkBar();
  }
}

function bindBookmarkBar() {
  let altTapCandidate = false;
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey) {
        if (!e.repeat) altTapCandidate = true;
        return;
      }
      if (e.altKey) altTapCandidate = false;
      if (!bookmarkBar) return;
      const map = {
        ArrowLeft: 'bookmark-left',
        ArrowRight: 'bookmark-right',
        Enter: 'bookmark-enter-down',
        Escape: 'bookmark-escape'
      };
      if (map[e.key] && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) bookmarkBarKey(map[e.key]);
      }
    },
    true
  );
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key === 'Enter' && bookmarkBar) {
        e.preventDefault();
        e.stopPropagation();
        bookmarkBarKey('bookmark-enter-up');
        return;
      }
      if (e.key !== 'Alt' || e.ctrlKey || e.metaKey) return;
      if (!altTapCandidate) return;
      altTapCandidate = false;
      if (bookmarkBar || !editableFocus()) {
        e.preventDefault();
        toggleBookmarkBar();
      }
    },
    true
  );
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (bookmarkBar && !$('#bookmark-bar').contains(e.target)) {
        closeBookmarkBar();
      }
    },
    true
  );
}

async function closeTab(tabId, opts) {
  opts = opts || {};
  const tab = tabById(tabId);
  if (!tab) return;
  if (!opts.noRestore && tab.mode !== 'secret') {
    closedTabs.push(JSON.parse(JSON.stringify(tab)));
    if (closedTabs.length > 25) closedTabs.shift();
  }
  const tempStillUsed = tab.mode === 'temp' && tempPartitionStillUsed(tab);
  state.tabs = state.tabs.filter((t) => t.id !== tabId);
  emitExtEvent('tab.closed', tab.mode, tab.id, {
    tabId: tab.id,
    mode: tab.mode,
    sectionId: tab.sectionId
  });
  if (tab.mode === 'temp') await api.clearTemp(viewTab(tab), !tempStillUsed);
  else await api.viewClose(tabId);
  if (tab.mode === 'secret' && !state.tabs.some((t) => t.mode === 'secret')) {
    await api.clearSecret();
  }
  if (state.activeTabByMode && state.activeTabByMode[tab.mode] === tabId) {
    state.activeTabByMode[tab.mode] = null;
  }
  const sectionEmpty =
    !state.tabs.some(
      (t) => t.mode === tab.mode && t.sectionId === tab.sectionId
    ) &&
    (state.activeTabId === tabId ||
      (state.mode === tab.mode &&
        state.activeSection[tab.mode] === tab.sectionId));
  if (sectionEmpty) {
    /* The section lost its last tab: add a home tab in the same
       section and show it. Never jump to another section/mode. */
    const fresh = makeTab(tab.mode, tab.sectionId);
    state.tabs.push(fresh);
    emitTabCreated(fresh);
    state.mode = tab.mode;
    state.activeSection[tab.mode] = tab.sectionId;
    state.activeTabId = fresh.id;
    rememberActive(fresh);
  } else if (state.activeTabId === tabId) {
    /* Stay in the closed tab's mode: show its next tab, or a fresh
       home tab in that mode when none is left. Never jump modes. */
    const next = L.pickModeTab(
      state.tabs,
      tab.mode,
      state.activeSection[tab.mode],
      null
    );
    if (next) {
      state.activeTabId = next.id;
      state.mode = next.mode;
      state.activeSection[next.mode] = next.sectionId;
      rememberActive(next);
    } else {
      const fresh = makeTab(tab.mode, tab.sectionId);
      state.tabs.push(fresh);
      emitTabCreated(fresh);
      state.mode = tab.mode;
      state.activeTabId = fresh.id;
      state.activeSection[tab.mode] = fresh.sectionId;
      rememberActive(fresh);
    }
  }
  if (!opts.skipRender) render();
}

function newTab(mode, sectionId, url, days) {
  const tab = makeTab(mode, sectionId || state.activeSection[mode], { days });
  const fromMode = state.mode;
  state.tabs.push(tab);
  emitTabCreated(tab);
  state.mode = mode;
  emitModeSwitched(fromMode, mode);
  state.activeTabId = tab.id;
  state.activeSection[mode] = tab.sectionId;
  rememberActive(tab);
  if (url) navigateTab(tab, url);
  else render();
  return tab;
}

function activateTab(tabId) {
  const tab = tabById(tabId);
  if (!tab) return;
  const fromMode = state.mode;
  state.activeTabId = tabId;
  state.mode = tab.mode;
  emitModeSwitched(fromMode, tab.mode);
  state.activeSection[tab.mode] = tab.sectionId;
  rememberActive(tab);
  ensureView(tab).then(() => {
    const node = currentNode(tab);
    if (node && node.url !== HOME) {
      suppressNav.set(tab.id, node.url);
      api.viewLoad(viewTab(tab), node.url);
    }
    render();
  });
  render();
}

async function checkExpiry() {
  const now = Date.now();
  let changed = false;
  for (const tab of [...state.tabs]) {
    L.pruneWorldline(tab.nodes, tab.currentNodeId, now);
    if (tab.mode === 'temp' && tab.expiresAt && tab.expiresAt <= now) {
      await closeTab(tab.id, { skipRender: true, noRestore: true });
      changed = true;
    }
  }
  if (changed) render();
  else renderTabs();
}

/* ---------- rendering ---------- */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* Simple stroke icons (same family as the book mark) so buttons and
   menus read as icon + short label instead of explanatory text.
   The full wording lives in each button's tooltip. */
const ICON_PATHS = {
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 0 4 5.5v14z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  books:
    '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 0 4 5.5v14z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/><path d="M9 7h6"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  key: '<circle cx="8" cy="15" r="4.5"/><path d="M11.2 11.8L20 3"/><path d="M16 7l3 3"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  swap: '<path d="M7 4L3.5 7.5 7 11"/><path d="M3.5 7.5H20"/><path d="M17 13l3.5 3.5L17 20"/><path d="M20.5 16.5H4"/>',
  sync: '<path d="M20 12a8 8 0 0 1-13.6 5.7L4 15"/><path d="M4 20v-5h5"/><path d="M4 12a8 8 0 0 1 13.6-5.7L20 9"/><path d="M20 4v5h-5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  trash:
    '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  pin: '<path d="M9 4h6l-1 7 3 3H7l3-3z"/><path d="M12 14v7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M4.5 12.5l5 5L19.5 7"/>',
  pencil:
    '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14.5 6.5l3 3"/>',
  tree: '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="19" r="2.2"/><path d="M6 7.2V17M6 12c4 0 6 1.5 8.5 4.6"/>',
  tab: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9.5h17"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
  sparkle:
    '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8L19 21.5l-.8-2.2-2.2-.8 2.2-.8z"/>',
  external:
    '<path d="M14 4h6v6"/><path d="M20 4L11 13"/><path d="M19 13.5V20H4V5h6.5"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/>',
  translate:
    '<path d="M4 5h9M8.5 3v2c0 3.5-2.3 6.8-5 8.5M5.5 8.5c1.2 2.6 3.4 4.8 6 6"/><path d="M12.5 21l4.5-9 4.5 9M14.2 17.5h5.6"/>',
  download:
    '<path d="M12 4v11"/><path d="M6.5 10.5L12 16l5.5-5.5"/><path d="M4 20h16"/>',
  folder:
    '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3A2.6 2.6 0 1 1 12 12.2V14"/><path d="M12 17.2h.01"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  puzzle:
    '<path d="M10 3.5h4v2.6a2.4 2.4 0 1 0 2.9 2.3h3.6v4h-2.6a2.4 2.4 0 1 0-2.3 2.9v5.2h-4v-2.6a2.4 2.4 0 1 0-2.9-2.3H3.5v-4h2.6a2.4 2.4 0 1 0 2.3-2.9z"/>',
  cookie:
    '<circle cx="12" cy="12" r="8.5"/><circle cx="9" cy="9.5" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="15" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="14" r="1" fill="currentColor" stroke="none"/>'
};
function icon(name) {
  const span = el('span', 'ui-icon');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ' +
    'stroke-linejoin="round">' +
    (ICON_PATHS[name] || '') +
    '</svg>';
  return span;
}
/* Fill a button/heading with icon + short label. */
function setIconLabel(elm, name, label) {
  elm.textContent = '';
  elm.appendChild(icon(name));
  if (label) elm.appendChild(el('span', 'icon-label-text', label));
  return elm;
}
function iconButton(cls, name, label, title) {
  const b = el('button', cls);
  setIconLabel(b, name, label);
  if (title) b.title = title;
  return b;
}

function render() {
  renderChrome();
  renderTabs();
  renderHome();
  refreshOpenPanels();
  syncVisibility();
  save();
}

/* Keep open popups in sync with the state they display. The tree
   panel is rebuilt outright; the section list and the menu are
   rebuilt when the mode / active tab they were rendered for has
   changed; the tab context menu is closed when its tab is no longer
   in the displayed mode/section; search results are rebuilt so tab
   changes show up. Dialogs carry their own captured target (a tab,
   node or section) and stay valid across a mode switch. */
function refreshOpenPanels() {
  if (miniTree) {
    const tab = activeTab();
    if (
      !tab ||
      tab.id !== miniTree.tabId ||
      tab.currentNodeId !== miniTree.nodeId
    ) {
      closeMiniTree();
    }
  }
  if (!$('#worldline-panel').hidden) renderWorldline();
  if (
    !$('#section-panel').hidden &&
    panelContext['section-panel'] !== sectionPanelSignature()
  ) {
    renderSectionPanel(true);
  }
  if (
    !$('#menu-panel').hidden &&
    panelContext['menu-panel'] !== menuPanelSignature()
  ) {
    renderMenu();
  }
  if (!$('#tab-menu-panel').hidden && tabMenuStale()) {
    hidePanel('tab-menu-panel');
  }
  if (!$('#search-panel').hidden) renderSearch();
  if (!$('#widget-menu-panel').hidden && widgetMenuStale()) {
    hidePanel('widget-menu-panel');
  }
}

function widgetMenuStale() {
  if (!widgetMenuTarget) return true;
  if (widgetMenuTarget.kind === 'widget') {
    return !(state.widgets || []).some((w) => w.id === widgetMenuTarget.id);
  }
  return !state.bookmarks.some((b) => b.id === widgetMenuTarget.id);
}

function sectionPanelSignature() {
  const secs = state.sections[state.mode] || [];
  return [
    state.mode,
    state.activeSection[state.mode],
    secs
      .map(
        (s) =>
          s.id +
          ':' +
          s.name +
          ':' +
          state.tabs.filter(
            (t) => t.mode === state.mode && t.sectionId === s.id
          ).length
      )
      .join(',')
  ].join('|');
}

function menuPanelSignature() {
  const tab = activeTab();
  const cur = currentNode(tab);
  return tab ? tab.id + '|' + tab.mode + '|' + (cur ? cur.url : '') : 'none';
}

function tabMenuStale() {
  if (!tabMenuContext) return true;
  const tab = tabById(tabMenuContext.tabId);
  if (!tab) return true;
  if (tabMenuContext.mode !== state.mode) return true;
  if (tab.mode !== tabMenuContext.mode) return true;
  if (tab.sectionId !== tabMenuContext.sectionId) return true;
  const secs = (state.sections[tab.mode] || [])
    .map((s) => s.id + ':' + s.name)
    .join(',');
  return secs !== tabMenuContext.sections;
}

function renderChrome() {
  const tab = activeTab();
  const cur = currentNode(tab);
  document.querySelectorAll('#modes button').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === state.mode);
  });
  const currentSection = (state.sections[state.mode] || []).find(
    (s) => s.id === state.activeSection[state.mode]
  );
  setIconLabel(
    $('#btn-sections'),
    'layers',
    sectionDisplayName(currentSection) + ' ▾'
  );
  const back = cur ? L.backTarget(tab.nodes, cur.id) : null;
  $('#btn-back').disabled = !back;
  $('#btn-back').title = tr('戻る');
  const fwd = cur ? L.forwardTarget(tab.nodes, cur.id) : null;
  $('#btn-forward').disabled = !fwd;
  $('#btn-forward').title = tr('進む');
  const branchCount = cur ? cur.children.length : 0;
  $('#btn-worldline').textContent = tr('・');
  $('#btn-worldline').classList.toggle('has-branch', branchCount > 1);
  const addr = $('#address');
  if (document.activeElement !== addr) {
    let shown = cur && cur.url !== HOME ? cur.url : '';
    try {
      shown = decodeURI(shown);
    } catch (_e) {
      /* keep raw */
    }
    addr.value = shown;
  }
  const star = $('#btn-bookmark');
  const bookmarked = !!(
    cur &&
    cur.url !== HOME &&
    state.bookmarks.some((b) => b.url === cur.url)
  );
  star.textContent = bookmarked ? '★' : '☆';
  star.classList.toggle('on', bookmarked);
  star.title = bookmarked
    ? tr('ブックマーク済み（押すと解除）')
    : tr('ブックマークに追加');
  star.disabled = !cur || cur.url === HOME;
  /* The book button mirrors the star's brightness in every state:
     dimmed (disabled) on the home page, highlighted when the
     current page is already saved in the library. */
  const book = $('#btn-library-save');
  const inLibrary = !!(
    cur &&
    cur.url !== HOME &&
    state.library.some((x) => x.url === cur.url)
  );
  book.classList.toggle('on', inLibrary);
  book.title = inLibrary
    ? tr('書庫に保存済み（押すと編集）')
    : tr('書庫へ保存');
  book.disabled = !cur || cur.url === HOME;
  renderExtActions();
}

const knownTabIds = new Set();
let tabsRenderedOnce = false;
function renderTabs() {
  const box = $('#tabs');
  box.innerHTML = '';
  const tabs = state.tabs.filter(
    (t) =>
      t.mode === state.mode && t.sectionId === state.activeSection[state.mode]
  );
  for (const tab of tabs) {
    const node = currentNode(tab);
    const chip = el('div', 'tab' + (tab.id === state.activeTabId ? ' on' : ''));
    if (tabsRenderedOnce && !knownTabIds.has(tab.id)) {
      chip.classList.add('tab-in');
    }
    knownTabIds.add(tab.id);
    chip.title = nodeDisplayTitle(node);
    chip.appendChild(siteIcon(tab, node && node.url, 'site-icon t-icon'));
    chip.appendChild(el('span', 't-title', nodeDisplayTitle(node)));
    if (tab.mode === 'temp' && tab.expiresAt) {
      chip.appendChild(el('span', 't-badge', L.formatRemaining(tab.expiresAt)));
    }
    const close = el('button', 't-close', '×');
    close.title = tr('タブを閉じる');
    close.onclick = (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    };
    chip.appendChild(close);
    chip.onclick = () => activateTab(tab.id);
    chip.onmousedown = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    };
    chip.oncontextmenu = (e) => {
      e.preventDefault();
      openTabMenu(tab, chip);
    };
    box.appendChild(chip);
  }
  tabsRenderedOnce = true;
  box.dataset.density =
    tabs.length > 20 ? 'dense' : tabs.length > 10 ? 'compact' : '';
  /* Keep the active tab reachable when the bar overflows. */
  const active = box.querySelector('.tab.on');
  if (active) {
    active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

/* Right-click menu for a tab chip: move to another section, move to
   another mode, and (temp tabs only) change the retention period.
   Shown with the same overlay-panel mechanism as the other popups,
   so it floats over the page. */
const MODE_LABELS = { normal: '通常', temp: '一時', secret: 'シークレット' };

function openTabMenu(tab, chip) {
  tabMenuContext = {
    tabId: tab.id,
    mode: tab.mode,
    sectionId: tab.sectionId,
    sections: (state.sections[tab.mode] || [])
      .map((s) => s.id + ':' + s.name)
      .join(',')
  };
  const panel = $('#tab-menu-panel');
  const body = $('#tab-menu-body');
  body.innerHTML = '';
  const node = currentNode(tab);
  body.appendChild(el('div', 'tab-menu-title', nodeDisplayTitle(node)));

  const secHead = el('div', 'tab-menu-head');
  setIconLabel(secHead, 'layers', tr('セクション'));
  body.appendChild(secHead);
  for (const sec of state.sections[tab.mode] || []) {
    const b = el(
      'button',
      'section-item' + (sec.id === tab.sectionId ? ' on' : ''),
      (sec.id === tab.sectionId ? '✓ ' : '') + sectionDisplayName(sec)
    );
    b.disabled = sec.id === tab.sectionId;
    b.onclick = () => moveTabToSection(tab, sec);
    body.appendChild(b);
  }

  const modeHead = el('div', 'tab-menu-head');
  setIconLabel(modeHead, 'swap', tr('モード'));
  body.appendChild(modeHead);
  for (const mode of ['normal', 'temp', 'secret']) {
    const b = el(
      'button',
      'section-item' + (mode === tab.mode ? ' on' : ''),
      (mode === tab.mode ? '✓ ' : '') + tr(MODE_LABELS[mode])
    );
    b.disabled = mode === tab.mode;
    b.onclick = () => moveTabToMode(tab, mode);
    body.appendChild(b);
  }

  if (tab.mode === 'temp') {
    const keepHead = el('div', 'tab-menu-head');
    setIconLabel(
      keepHead,
      'clock',
      tr('保持（') +
        (tab.expiresAt ? L.formatRemaining(tab.expiresAt) : '') +
        '）'
    );
    body.appendChild(keepHead);
    const wrap = el('div', 'retention');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '30';
    slider.step = '1';
    const number = document.createElement('input');
    number.type = 'number';
    number.min = '0';
    number.max = '365';
    const currentDays = tab.expiresAt
      ? Math.max(0, Math.round((tab.expiresAt - Date.now()) / L.DAY_MS))
      : 3;
    slider.value = String(Math.min(30, currentDays));
    number.value = String(currentDays);
    const apply = (days) => {
      tab.expiresAt = L.expiryForDays(days);
      slider.value = String(Math.min(30, days));
      number.value = String(days);
      renderTabs();
      save();
    };
    slider.oninput = () => apply(Number(slider.value));
    number.onchange = () => apply(Math.max(0, Number(number.value) || 0));
    wrap.appendChild(el('span', '', tr('今日中')));
    wrap.appendChild(slider);
    wrap.appendChild(el('span', '', tr('30日')));
    wrap.appendChild(number);
    wrap.appendChild(el('span', '', tr('日')));
    body.appendChild(wrap);
  }

  showPanel('tab-menu-panel');
  if (chip) {
    const r = chip.getBoundingClientRect();
    panel.style.left =
      Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8)) +
      'px';
    panel.style.top = r.bottom + 6 + 'px';
    syncVisibility();
  }
}

/* Explicit tab section move (context menu). Sections have
   separate storage (cookies / login state) in every mode,
   temp included, so the page reloads in the destination
   section's partition: the login state seen after the move is
   that section's, and the origin section's login stays behind
   untouched. */
async function moveTabToSection(tab, sec) {
  if (!tab || !sec || tab.sectionId === sec.id) return;
  const node = currentNode(tab);
  const url = node ? node.url : HOME;
  const wasActive = tab.id === state.activeTabId;
  hidePanel('tab-menu-panel');
  await api.viewClose(tab.id);
  tab.sectionId = sec.id;
  if (wasActive) {
    state.activeSection[tab.mode] = sec.id;
    if (url !== HOME) {
      suppressNav.set(tab.id, url);
      await api.viewLoad(viewTab(tab), url);
    }
  }
  showToast(tr('「') + sectionDisplayName(sec) + tr('」へ移動'));
  render();
}

/* Explicit tab mode move (context menu / menu action). Storage is
   not carried over, matching the existing temp -> normal move: the
   old partition is cleared/closed and the page reloads in the new
   mode's partition, so login state does not follow. Moving into
   secret also drops the recorded tree history (only the current
   page is kept) and the tab stops being persisted, so no history
   remains on disk. */
async function moveTabToMode(tab, newMode) {
  if (!tab || tab.mode === newMode) return;
  const oldMode = tab.mode;
  const node = currentNode(tab);
  const url = node ? node.url : HOME;
  const title = node ? node.title : '';
  const wasActive = tab.id === state.activeTabId;
  hidePanel('tab-menu-panel');
  hidePanel('menu-panel');
  if (oldMode === 'temp') {
    await api.clearTemp(viewTab(tab), !tempPartitionStillUsed(tab));
  } else await api.viewClose(tab.id);
  if (state.activeTabByMode && state.activeTabByMode[oldMode] === tab.id) {
    state.activeTabByMode[oldMode] = null;
  }
  tab.mode = newMode;
  if (!state.sections[newMode] || !state.sections[newMode].length) {
    state.sections[newMode] = [{ id: 'main', name: 'メイン' }];
  }
  tab.sectionId = state.activeSection[newMode] || 'main';
  tab.expiresAt = newMode === 'temp' ? L.expiryForDays(3) : null;
  if (newMode === 'secret') {
    const root = L.createNode(HOME, 'ホーム', null);
    tab.nodes = {};
    tab.nodes[root.id] = root;
    tab.rootId = root.id;
    tab.currentNodeId = root.id;
    if (url !== HOME) {
      const cur = L.addChild(tab.nodes, root.id, url, title);
      tab.currentNodeId = cur.id;
    }
  }
  if (oldMode === 'secret' && !state.tabs.some((t) => t.mode === 'secret')) {
    await api.clearSecret();
  }
  if (wasActive) {
    state.mode = newMode;
    emitModeSwitched(oldMode, newMode);
    state.activeSection[newMode] = tab.sectionId;
    rememberActive(tab);
    if (url !== HOME) {
      suppressNav.set(tab.id, url);
      await api.viewLoad(viewTab(tab), url);
    }
  }
  showToast(tr(MODE_LABELS[newMode]) + tr('へ移動'));
  render();
}

function tileTint(bm, index) {
  if (Array.isArray(bm.color) && bm.color.length === 3) return bm.color;
  for (const [re, rgb] of SITE_COLORS) if (re.test(bm.url)) return rgb;
  let hash = index;
  for (const ch of bm.url) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_TINTS[hash % TILE_TINTS.length];
}

function tileBackground(bm, index) {
  const [r, g, b] = tileTint(bm, index);
  const dark = [r, g, b].map((v) => Math.round(v * 0.62));
  const rgba = (c, a) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
  /* thin frost film + icon-colour tint; the wallpaper stays visible,
     clouded by the tile's backdrop blur */
  return (
    'linear-gradient(165deg, rgba(255,255,255,.30), rgba(255,255,255,.05) 46%, rgba(255,255,255,0) 62%),' +
    `linear-gradient(150deg, ${rgba([r, g, b], 0.42)}, ${rgba(dark, 0.34)} 78%)`
  );
}

/* ---------- home tiles: bookmarks + widgets ---------- */

/* Tile sizes on the home grid (columns x rows). Widgets and bookmark
   tiles share the same size mechanism; the choice is persisted. */
const TILE_SIZES = ['1x1', '2x1', '1x2', '2x2'];
function tileSizeClass(size) {
  return TILE_SIZES.includes(size) ? ' size-' + size : ' size-1x1';
}
function bookmarkSize(bm) {
  if (TILE_SIZES.includes(bm.size)) return bm.size;
  return bm.wide ? '2x1' : '1x1'; // pre-0.3.10 bookmarks
}

const WIDGET_TYPES = [
  {
    type: 'clock',
    label: '時計',
    glyph: '◷',
    desc: '時刻と日付。地域とアナログ表示を選べます',
    size: '1x1'
  },
  {
    type: 'calendar',
    label: 'カレンダー',
    glyph: '▦',
    desc: '今月のカレンダー',
    size: '1x1'
  },
  {
    type: 'memo',
    label: 'メモ',
    glyph: '✎',
    desc: '自由に書けるメモ',
    size: '1x1'
  },
  {
    type: 'todo',
    label: '今日の予定',
    glyph: '☑',
    desc: 'チェックリスト形式の予定',
    size: '2x2'
  },
  {
    type: 'stopwatch',
    label: 'ストップウォッチ',
    glyph: '◔',
    desc: '開始・停止・リセット',
    size: '1x1'
  },
  {
    type: 'timer',
    label: 'タイマー',
    glyph: '◑',
    desc: '分を指定してカウントダウン',
    size: '1x1'
  },
  {
    type: 'calculator',
    label: '計算機',
    glyph: '＋−',
    desc: '四則演算と括弧',
    size: '1x2'
  },
  {
    type: 'links',
    label: 'リンク集',
    glyph: '↗',
    desc: 'よく使うサイトへのリンク',
    size: '2x1'
  },
  {
    type: 'search',
    label: '検索ボックス',
    glyph: '⌕',
    desc: 'そのまま検索・移動',
    size: '2x1'
  },
  {
    type: 'jugochou',
    label: '十語帳',
    glyph: '十',
    desc: '単語を1つずつ',
    size: '2x2'
  },
  {
    type: 'senmoncho',
    label: '千問帳',
    glyph: '千',
    desc: '問題を1つずつ',
    size: '2x2'
  }
];
const WIDGET_LABELS = {};
for (const w of WIDGET_TYPES) WIDGET_LABELS[w.type] = w.label;

const CLOCK_TIMEZONES = [
  ['local', 'この端末の地域'],
  ['Asia/Tokyo', '東京'],
  ['Asia/Seoul', 'ソウル'],
  ['Asia/Shanghai', '上海'],
  ['Asia/Kolkata', 'インド'],
  ['Europe/London', 'ロンドン'],
  ['Europe/Paris', 'パリ'],
  ['America/New_York', 'ニューヨーク'],
  ['America/Chicago', 'シカゴ'],
  ['America/Denver', 'デンバー'],
  ['America/Los_Angeles', 'ロサンゼルス'],
  ['Pacific/Auckland', 'オークランド'],
  ['UTC', 'UTC']
];

function makeWidget(type) {
  const def = WIDGET_TYPES.find((w) => w.type === type) || WIDGET_TYPES[0];
  const base = { id: L.uid('widget'), type: def.type, size: def.size };
  if (type === 'clock') {
    return {
      ...base,
      tz: 'local',
      analog: false,
      seconds: false,
      hour12: false,
      dial: 'ticks',
      secondHand: true,
      showDate: true
    };
  }
  if (type === 'calendar') return { ...base, weekStart: 0 };
  if (type === 'memo') return { ...base, text: '' };
  if (type === 'todo') return { ...base, items: [], date: todayKey() };
  if (type === 'stopwatch') return { ...base, elapsed: 0, runningSince: null };
  if (type === 'timer')
    return { ...base, minutes: 5, endsAt: null, remaining: null, done: false };
  if (type === 'calculator') return { ...base, expr: '' };
  if (type === 'links') {
    return {
      ...base,
      links: [
        { title: 'Wikipedia', url: 'https://ja.wikipedia.org/' },
        { title: 'YouTube', url: 'https://www.youtube.com/' }
      ]
    };
  }
  if (type === 'search') return { ...base, engine: 'default' };
  if (type === 'jugochou') return { ...base, direction: 'en-ja' };
  if (type === 'senmoncho') return { ...base, setId: '', setName: '' };
  return base;
}

function todayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

/* Bookmarks and widgets share one home grid and one persisted order
   (state.tileOrder). The "+" add tile stays first; every other tile
   can be grabbed and dragged to reorder. */
function orderedTiles() {
  const widgets = state.widgets || [];
  const byId = new Map();
  for (const w of widgets) byId.set(w.id, { kind: 'widget', item: w });
  state.bookmarks.forEach((bm, i) =>
    byId.set(bm.id, { kind: 'bookmark', item: bm, index: i })
  );
  const migration = [
    ...widgets.map((w) => w.id),
    ...state.bookmarks.map((b) => b.id)
  ];
  const order = L.normalizeTileOrder(state.tileOrder, migration);
  if (JSON.stringify(order) !== JSON.stringify(state.tileOrder || [])) {
    state.tileOrder = order;
  }
  return order.map((id) => byId.get(id)).filter(Boolean);
}

function renderHome() {
  const gallery = $('#widget-gallery');
  $('#home-inner').hidden = widgetGalleryOpen;
  gallery.hidden = !widgetGalleryOpen;
  if (widgetGalleryOpen) {
    renderWidgetGallery();
    return;
  }
  const tiles = $('#tiles');
  tiles.innerHTML = '';
  const addTile = el('button', 'tile tile-add');
  addTile.title = tr('ブックマークを追加') + ' / ' + tr('ウィジェットを追加');
  addTile.appendChild(el('span', 'tile-glyph', '＋'));
  addTile.onclick = openAddTileDialog;
  tiles.appendChild(addTile);
  for (const entry of orderedTiles()) {
    if (entry.kind === 'widget') {
      tiles.appendChild(renderWidget(entry.item));
    } else {
      const bm = entry.item;
      const tile = el('button', 'tile' + tileSizeClass(bookmarkSize(bm)));
      tile.dataset.tileId = bm.id;
      tile.dataset.tileKind = 'bookmark';
      tile.title = tr('ドラッグで並べ替え／右クリックで編集');
      tile.style.background = tileBackground(bm, entry.index);
      if (isHome(activeTab())) ensureTileFavicon(bm);
      const tileIcon = faviconFor(activeTab(), bm.url);
      if (tileIcon) {
        const img = document.createElement('img');
        img.className = 'tile-icon';
        img.src = tileIcon;
        img.alt = '';
        img.draggable = false;
        tile.appendChild(img);
      } else {
        tile.appendChild(
          el('span', 'tile-glyph', (bm.title || '?').slice(0, 1))
        );
      }
      tile.appendChild(el('span', 'tile-label', bm.title));
      tile.onclick = () => {
        if (tileDragJustEnded) return;
        const tab = activeTab();
        if (tab) navigateTab(tab, bm.url);
      };
      tile.oncontextmenu = (e) => {
        if (e.target.closest('input, textarea, [contenteditable]')) return;
        e.preventDefault();
        openBookmarkMenu(bm, e.clientX, e.clientY);
      };
      attachTileDrag(tile);
      tiles.appendChild(tile);
    }
  }
  renderSearch();
}

/* Grab-and-drag reordering for home tiles (pointer events, so mouse
   and touch share one path). A short press is still a click; past a
   small threshold the tile lifts into a ghost that follows the
   pointer while the grid reflows live underneath. Interactive
   controls inside a widget (inputs, buttons, checkboxes) keep their
   own behaviour and never start a drag. The order is committed to
   state.tileOrder on release and persisted by save(). */
let tileDragJustEnded = false;
function attachTileDrag(tile) {
  tile.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || tileDragJustEnded) return;
    if (e.target.closest('input, textarea, select, label')) return;
    if (tile.classList.contains('widget') && e.target.closest('button, a'))
      return;
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = tile.getBoundingClientRect();
    let ghost = null;
    let dragging = false;
    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 7) return;
        dragging = true;
        ghost = tile.cloneNode(true);
        ghost.classList.add('tile-ghost');
        ghost.style.width = rect.width + 'px';
        ghost.style.height = rect.height + 'px';
        document.body.appendChild(ghost);
        tile.classList.add('tile-dragging');
      }
      ghost.style.left = ev.clientX - (startX - rect.left) + 'px';
      ghost.style.top = ev.clientY - (startY - rect.top) + 'px';
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const target =
        under && under.closest
          ? under.closest('#tiles .tile[data-tile-id]')
          : null;
      if (target && target !== tile) {
        const targetRect = target.getBoundingClientRect();
        const after =
          ev.clientX > targetRect.left + targetRect.width / 2 ||
          ev.clientY > targetRect.top + targetRect.height * 0.75;
        /* FLIP: record positions, reorder, then glide each tile
           from its old spot to the new one (transform only). */
        const tilesNow = [
          ...document.querySelectorAll('#tiles .tile[data-tile-id]')
        ];
        const before = new Map(
          tilesNow.map((t) => [t, t.getBoundingClientRect()])
        );
        target.parentNode.insertBefore(
          tile,
          after ? target.nextSibling : target
        );
        for (const t of tilesNow) {
          if (t === tile) continue;
          const b = before.get(t);
          const a = t.getBoundingClientRect();
          const dx = b.left - a.left;
          const dy = b.top - a.top;
          if (!dx && !dy) continue;
          t.animate(
            [
              { transform: 'translate(' + dx + 'px,' + dy + 'px)' },
              { transform: 'translate(0,0)' }
            ],
            { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' }
          );
        }
      }
    };
    const up = (ev) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      if (!dragging) return;
      if (ghost) ghost.remove();
      tile.classList.remove('tile-dragging');
      if (ev.type !== 'pointercancel') {
        const ids = [
          ...document.querySelectorAll('#tiles .tile[data-tile-id]')
        ].map((t) => t.dataset.tileId);
        state.tileOrder = L.normalizeTileOrder(
          ids,
          orderedTiles().map((t) => t.item.id)
        );
        save();
        showToast(tr('並べ替えました'));
      } else {
        renderHome();
      }
      /* Swallow the click that follows a drag (bookmark navigation,
         widget buttons) without eating the next real click. */
      tileDragJustEnded = true;
      setTimeout(() => {
        tileDragJustEnded = false;
      }, 120);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  });
}

/* Dedicated widget-picker screen: a catalogue of widget kinds over
   the home area, instead of a small menu choice. */
function renderWidgetGallery() {
  const grid = $('#widget-gallery-grid');
  grid.innerHTML = '';
  for (const def of WIDGET_TYPES) {
    const count = (state.widgets || []).filter(
      (w) => w.type === def.type
    ).length;
    const card = el('button', 'widget-card');
    card.appendChild(el('span', 'widget-card-glyph', def.glyph));
    card.title = tr(def.desc);
    card.appendChild(el('span', 'widget-card-name', tr(def.label)));
    const add = el('span', 'widget-card-add');
    setIconLabel(add, 'plus', count ? tr('追加（') + count + '）' : tr('追加'));
    card.appendChild(add);
    card.onclick = () => {
      if (!state.widgets) state.widgets = [];
      state.widgets.push(makeWidget(def.type));
      showToast(tr(def.label) + tr('を追加'));
      render();
    };
    grid.appendChild(card);
  }
}

function openWidgetGallery() {
  hidePanel('menu-panel');
  widgetGalleryOpen = true;
  render();
}

/* BCP-47 locale matching the UI language, for Intl formatting. */
function uiLocale() {
  const lang = I18n.getLanguage();
  return lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : lang;
}
function clockDateText(p) {
  return I18n.getLanguage() === 'ja'
    ? p.month + '月' + p.day + '日（' + p.weekday + '）'
    : p.weekday + ', ' + p.month + '/' + p.day;
}

function formatClockParts(widget, now) {
  const tz = widget.tz && widget.tz !== 'local' ? widget.tz : undefined;
  const parts = {};
  try {
    for (const p of new Intl.DateTimeFormat(uiLocale(), {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit'
    }).formatToParts(now))
      parts[p.type] = p.value;
  } catch (_e) {
    return formatClockParts({ ...widget, tz: 'local' }, now);
  }
  return parts;
}

function clockText(widget, now) {
  const p = formatClockParts(widget, now);
  let hour = Number(p.hour) % 24;
  let suffix = '';
  if (widget.hour12) {
    suffix = hour < 12 ? tr(' 午前') : tr(' 午後');
    hour = hour % 12 || 12;
  }
  const hh = widget.hour12 ? String(hour) : String(hour).padStart(2, '0');
  return hh + ':' + p.minute + (widget.seconds ? ':' + p.second : '') + suffix;
}

/* Analog face. widget.dial picks the dial furniture:
   'ticks' (marks only), 'numerals' (12/3/6/9), 'both', or 'none'
   (bare hands, no ring). Older widgets have no dial field and keep
   the original ticked face. */
function analogClockSvg(widget) {
  const dial = (widget && widget.dial) || 'ticks';
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', 'widget-analog');
  if (dial !== 'none') {
    const face = document.createElementNS(NS, 'circle');
    face.setAttribute('cx', '50');
    face.setAttribute('cy', '50');
    face.setAttribute('r', '46');
    face.setAttribute('class', 'analog-face');
    svg.appendChild(face);
  }
  if (dial === 'ticks' || dial === 'both') {
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      const tick = document.createElementNS(NS, 'line');
      const r1 = i % 3 === 0 ? 38 : 41;
      tick.setAttribute('x1', 50 + r1 * Math.sin(a));
      tick.setAttribute('y1', 50 - r1 * Math.cos(a));
      tick.setAttribute('x2', 50 + 44 * Math.sin(a));
      tick.setAttribute('y2', 50 - 44 * Math.cos(a));
      tick.setAttribute('class', 'analog-tick');
      svg.appendChild(tick);
    }
  }
  if (dial === 'numerals' || dial === 'both') {
    const spots = [
      [12, 50, 18],
      [3, 82, 50],
      [6, 50, 82],
      [9, 18, 50]
    ];
    for (const [num, x, y] of spots) {
      const text = document.createElementNS(NS, 'text');
      text.setAttribute('x', x);
      text.setAttribute('y', y);
      text.setAttribute('class', 'analog-numeral');
      text.textContent = String(num);
      svg.appendChild(text);
    }
  }
  const hands = ['analog-hour', 'analog-minute'];
  if (!widget || widget.secondHand !== false) hands.push('analog-second');
  for (const cls of hands) {
    const hand = document.createElementNS(NS, 'line');
    hand.setAttribute('x1', '50');
    hand.setAttribute('y1', '50');
    hand.setAttribute('x2', '50');
    hand.setAttribute('y2', '50');
    hand.setAttribute('class', cls);
    svg.appendChild(hand);
  }
  const pin = document.createElementNS(NS, 'circle');
  pin.setAttribute('cx', '50');
  pin.setAttribute('cy', '50');
  pin.setAttribute('r', '3');
  pin.setAttribute('class', 'analog-pin');
  svg.appendChild(pin);
  return svg;
}

function setAnalogHands(svg, widget, now) {
  const p = formatClockParts(widget, now);
  const h = Number(p.hour) % 24;
  const m = Number(p.minute);
  const s = Number(p.second);
  const set = (cls, angle, len) => {
    const hand = svg.querySelector('.' + cls);
    if (!hand) return;
    hand.setAttribute('x2', 50 + len * Math.sin(angle));
    hand.setAttribute('y2', 50 - len * Math.cos(angle));
  };
  set('analog-hour', (((h % 12) + m / 60) * Math.PI) / 6, 24);
  set('analog-minute', ((m + s / 60) * Math.PI) / 30, 34);
  set('analog-second', (s * Math.PI) / 30, 38);
}

function stopwatchElapsed(widget, now) {
  return (
    (widget.elapsed || 0) +
    (widget.runningSince ? now - widget.runningSince : 0)
  );
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

function timerRemaining(widget, now) {
  if (widget.endsAt) return widget.endsAt - now;
  if (widget.remaining != null) return widget.remaining;
  return (widget.minutes || 5) * 60 * 1000;
}

/* ---------- 十語帳 / 千問帳 widgets ----------
   The tile is a thin view over the main process client
   (src/study-widgets.js): account token, data key, decrypted
   cache and pending deltas never enter renderer state, so
   they cannot be persisted or synced. What the renderer
   holds is only the current view (items to show) and, per
   widget, which item is up and whether its answer is shown —
   session memory, dropped on reload. A study widget that
   arrives via ParadoX sync therefore shows as 未接続 here
   until this device logs in. */
const studyViews = { jugochou: null, senmoncho: null };
const studyViewAt = { jugochou: 0, senmoncho: 0 };
const studyViewLoading = new Set();
const studyRefreshTimers = {};
const studySessions = new Map(); // widgetId -> {itemId,lastId,revealed,configKey}

function studyErrorText(code) {
  if (code === 'not-enabled') {
    return tr('先にアプリで同期を有効化してください');
  }
  if (code === 'bad-credentials') {
    return tr('ユーザー名かパスワードが違います');
  }
  if (code === 'decrypt-failed' || code === 'bad-data') {
    return tr('データを読めませんでした');
  }
  return tr('接続できませんでした');
}

/* Fetch (or re-fetch) one app's view from main. Main throttles
   the network refresh to 120s and retries pending write-backs;
   the renderer additionally avoids an IPC per render. */
function ensureStudyView(app, force) {
  if (!L.isStudyWidgetType(app)) return Promise.resolve(null);
  if (studyViewLoading.has(app)) return Promise.resolve(studyViews[app]);
  const nowMs = Date.now();
  if (!force && studyViews[app] && nowMs - studyViewAt[app] < 15000) {
    return Promise.resolve(studyViews[app]);
  }
  studyViewLoading.add(app);
  studyViewAt[app] = nowMs;
  return api
    .studyView(app, !!force)
    .then((res) => {
      if (res && res.ok) studyViews[app] = res.view;
      else if (!studyViews[app]) {
        studyViews[app] = {
          app,
          connected: false,
          user: '',
          pending: 0,
          items: [],
          sets: [],
          lastError: (res && res.error) || 'network'
        };
      }
      return studyViews[app];
    })
    .catch(() => studyViews[app])
    .finally(() => {
      studyViewLoading.delete(app);
      if (state && activeTab() && isHome(activeTab()) && !widgetGalleryOpen) {
        renderHome();
      }
    });
}

function clearStudySessions(app) {
  for (const w of state.widgets || []) {
    if (!app || w.type === app) studySessions.delete(w.id);
  }
}

function openStudyLogin(app) {
  const label = tr(WIDGET_LABELS[app] || '');
  openDialog(
    label,
    (body) => {
      body.appendChild(
        el('div', 'clear-note', tr('アプリと同じアカウント'))
      );
      const user = document.createElement('input');
      user.type = 'text';
      user.autocomplete = 'username';
      user.placeholder = tr('ユーザー名');
      user.setAttribute('aria-label', tr('ユーザー名'));
      const known =
        (studyViews[app] && studyViews[app].user) ||
        (studyViews.jugochou && studyViews.jugochou.user) ||
        (studyViews.senmoncho && studyViews.senmoncho.user) ||
        '';
      user.value = known;
      const pass = document.createElement('input');
      pass.type = 'password';
      pass.autocomplete = 'current-password';
      pass.placeholder = tr('パスワード');
      pass.setAttribute('aria-label', tr('パスワード'));
      const error = el('div', 'study-login-error', '');
      error.hidden = true;
      body.append(user, pass, error);
      const row = el('div', 'dialog-actions');
      const cancel = el('button', '', tr('キャンセル'));
      cancel.onclick = () => hidePanel('dialog');
      const ok = iconButton('primary', 'key', tr('ログイン'));
      const submit = async () => {
        const username = user.value.trim();
        const password = pass.value;
        pass.value = '';
        if (!username || !password) {
          error.textContent = tr('ユーザー名かパスワードが違います');
          error.hidden = false;
          return;
        }
        ok.disabled = true;
        setIconLabel(ok, 'key', tr('接続中…'));
        const res = await api.studyLogin(app, username, password);
        ok.disabled = false;
        setIconLabel(ok, 'key', tr('ログイン'));
        if (res && res.ok) {
          studyViews[app] = res.view;
          studyViewAt[app] = Date.now();
          clearStudySessions(app);
          hidePanel('dialog');
          showToast(label + tr('に接続しました'));
          renderHome();
        } else {
          error.textContent = studyErrorText(res && res.error);
          error.hidden = false;
          pass.focus();
        }
      };
      ok.onclick = submit;
      for (const input of [user, pass]) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') submit();
        });
      }
      row.append(cancel, ok);
      body.appendChild(row);
      setTimeout(() => (known ? pass : user).focus(), 0);
    },
    'book'
  );
}

function studySessionFor(widget, items) {
  const configKey =
    widget.type === 'jugochou'
      ? widget.direction || 'en-ja'
      : widget.setId || '';
  let session = studySessions.get(widget.id);
  if (!session || session.configKey !== configKey) {
    session = { itemId: null, lastId: null, revealed: false, configKey };
    studySessions.set(widget.id, session);
  }
  let item = items.find((it) => it.id === session.itemId) || null;
  if (!item) {
    item = L.pickStudyItem(items, session.lastId);
    session.itemId = item ? item.id : null;
    session.revealed = false;
  }
  return { session, item };
}

function renderStudyWidget(tile, widget, label) {
  const app = widget.type;
  ensureStudyView(app, false);
  const view = studyViews[app];
  label();
  if (!view) {
    tile.appendChild(el('div', 'widget-empty', tr('接続中…')));
    return;
  }
  if (!view.connected) {
    const btn = el('button', 'study-connect');
    btn.appendChild(
      el('span', 'study-connect-glyph', app === 'jugochou' ? '十' : '千')
    );
    btn.appendChild(el('span', '', tr('ログイン')));
    btn.title = tr('ログイン');
    btn.onclick = () => openStudyLogin(app);
    tile.appendChild(btn);
    return;
  }
  let items = view.items || [];
  if (app === 'senmoncho') {
    const setId = L.resolveStudySetId(widget.setId, view.sets || []);
    if (widget.setId && !setId) {
      /* The chosen set is gone: fall back to all sets. */
      widget.setId = '';
      widget.setName = '';
      save();
    }
    if (setId) items = items.filter((it) => it.setId === setId);
  }
  if (!items.length) {
    tile.appendChild(
      el(
        'div',
        'widget-empty',
        tr(app === 'jugochou' ? '単語なし' : '問題なし')
      )
    );
    const retry = el('button', 'widget-btn', tr('再読み込み'));
    retry.onclick = () => ensureStudyView(app, true);
    tile.appendChild(retry);
    return;
  }
  const { session, item } = studySessionFor(widget, items);
  if (!item) return;

  const promptText =
    app === 'jugochou'
      ? widget.direction === 'ja-en'
        ? item.meanings.join('、')
        : item.en
      : item.question || item.term;
  const answerText =
    app === 'jugochou'
      ? widget.direction === 'ja-en'
        ? item.en
        : item.meanings.join('、')
      : item.answer;
  const subText =
    app === 'senmoncho' && item.question && item.term ? item.term : '';

  const main = el('button', 'study-main');
  main.title = session.revealed ? '' : tr('答えを見る');
  if (subText) main.appendChild(el('div', 'study-sub', subText));
  main.appendChild(el('div', 'study-prompt', promptText));
  if (item.image) {
    const img = document.createElement('img');
    img.className = 'study-image';
    img.src = item.image;
    img.alt = '';
    img.draggable = false;
    main.appendChild(img);
  }
  if (session.revealed) {
    main.appendChild(el('div', 'study-answer', answerText));
    const extra =
      app === 'jugochou'
        ? item.memo
        : [item.aliases && item.aliases.length ? item.aliases.join('、') : '',
           item.explanation]
            .filter(Boolean)
            .join('\n');
    if (extra) main.appendChild(el('div', 'study-extra', extra));
  } else {
    main.appendChild(el('div', 'study-hint', tr('答えを見る')));
  }
  main.onclick = () => {
    if (tileDragJustEnded || session.revealed) return;
    session.revealed = true;
    renderHome();
  };
  tile.appendChild(main);

  if (session.revealed) {
    const row = el('div', 'widget-btn-row study-answer-row');
    const judge = (ok) => {
      /* Reflect locally at once; main records the pending
         delta and writes it back debounced. */
      item.points = L.clampStudyPoints(item.points + (ok ? 1 : -1));
      view.pending = (view.pending || 0) + 1;
      session.lastId = item.id;
      const next = L.pickStudyItem(items, item.id);
      session.itemId = next ? next.id : null;
      session.revealed = false;
      renderHome();
      api.studyAnswer(app, item.id, ok).then((res) => {
        if (res && !res.ok) showToast(studyErrorText(res.error));
      });
      /* Main writes back debounced; refresh shortly after so
         the 未送信 count and points settle to the server's. */
      clearTimeout(studyRefreshTimers[app]);
      studyRefreshTimers[app] = setTimeout(
        () => ensureStudyView(app, true),
        2800
      );
    };
    const good = el(
      'button',
      'widget-btn study-good',
      app === 'senmoncho' ? '○' : tr('わかった')
    );
    good.title = tr('わかった');
    good.onclick = () => judge(true);
    const bad = el(
      'button',
      'widget-btn study-bad',
      app === 'senmoncho' ? '×' : tr('まだ')
    );
    bad.title = tr('まだ');
    bad.onclick = () => judge(false);
    row.append(good, bad);
    tile.appendChild(row);
  }
  if (view.pending) {
    tile.appendChild(
      el('span', 'study-pending', tr('未送信') + ' ' + view.pending)
    );
  }
}

function renderWidget(widget) {
  const tile = el(
    'div',
    'tile widget widget-' + widget.type + tileSizeClass(widget.size)
  );
  tile.dataset.widgetId = widget.id;
  tile.dataset.tileId = widget.id;
  tile.dataset.tileKind = 'widget';
  tile.title = tr('ドラッグで並べ替え／右クリックで編集');
  tile.oncontextmenu = (e) => {
    if (e.target.closest('input, textarea, [contenteditable]')) return;
    e.preventDefault();
    openWidgetMenu(widget, e.clientX, e.clientY);
  };
  attachTileDrag(tile);
  const label = () =>
    tile.appendChild(
      el(
        'span',
        'tile-label widget-label',
        tr(WIDGET_LABELS[widget.type] || '')
      )
    );

  if (widget.type === 'clock') {
    const p = formatClockParts(widget, new Date());
    const dateText = clockDateText(p);
    if (widget.analog) {
      const svg = analogClockSvg(widget);
      setAnalogHands(svg, widget, new Date());
      tile.appendChild(svg);
      if (widget.showDate !== false) {
        tile.appendChild(el('div', 'widget-date', dateText));
      }
    } else {
      const time = el('div', 'widget-time', clockText(widget, new Date()));
      tile.appendChild(time);
      if (widget.showDate !== false) {
        tile.appendChild(el('div', 'widget-date', dateText));
      }
    }
    const tzLabel = (CLOCK_TIMEZONES.find(([v]) => v === widget.tz) || [])[1];
    if (widget.tz && widget.tz !== 'local' && tzLabel) {
      tile.appendChild(el('span', 'widget-tz', tr(tzLabel)));
    }
  } else if (widget.type === 'calendar') {
    const now = new Date();
    tile.appendChild(
      el(
        'div',
        'widget-cal-title',
        now.toLocaleDateString(uiLocale(), {
          year: 'numeric',
          month: 'long'
        })
      )
    );
    const grid = el('div', 'widget-cal');
    const heads = [
      tr('日曜'),
      tr('月曜'),
      tr('火曜'),
      tr('水曜'),
      tr('木曜'),
      tr('金曜'),
      tr('土曜')
    ];
    const start = widget.weekStart === 1 ? 1 : 0;
    for (let i = 0; i < 7; i++) {
      grid.appendChild(el('span', 'widget-cal-head', heads[(start + i) % 7]));
    }
    const first = new Date(now.getFullYear(), now.getMonth(), 1).getDay();
    const lead = (first - start + 7) % 7;
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    for (let i = 0; i < lead; i++) grid.appendChild(el('span', '', ''));
    for (let d = 1; d <= days; d++) {
      grid.appendChild(
        el('span', d === now.getDate() ? 'widget-cal-today' : '', String(d))
      );
    }
    tile.appendChild(grid);
  } else if (widget.type === 'memo') {
    const area = document.createElement('textarea');
    area.className = 'widget-memo';
    area.setAttribute('aria-label', tr('メモ'));
    area.value = widget.text || '';
    area.addEventListener('input', () => {
      widget.text = area.value;
      save();
    });
    tile.appendChild(area);
    label();
  } else if (widget.type === 'todo') {
    if (widget.date !== todayKey()) {
      /* New day: finished items drop off, unfinished carry over. */
      widget.items = (widget.items || []).filter((it) => !it.done);
      widget.date = todayKey();
    }
    const list = el('div', 'widget-todo-list');
    for (const item of widget.items || []) {
      const row = el('label', 'widget-todo-item' + (item.done ? ' done' : ''));
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!item.done;
      box.onchange = () => {
        item.done = box.checked;
        render();
      };
      row.append(box, el('span', '', item.text));
      list.appendChild(row);
    }
    if (!(widget.items || []).length) {
      list.appendChild(el('div', 'widget-empty', tr('予定なし')));
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'widget-input';
    input.placeholder = tr('＋ 予定');
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      widget.items = widget.items || [];
      widget.items.push({
        id: L.uid('todo'),
        text: input.value.trim(),
        done: false
      });
      render();
    });
    tile.append(list, input);
    label();
  } else if (widget.type === 'stopwatch') {
    const disp = el(
      'div',
      'widget-time widget-sw-display',
      formatDuration(stopwatchElapsed(widget, Date.now()))
    );
    const row = el('div', 'widget-btn-row');
    const toggle = el('button', 'widget-btn', widget.runningSince ? '❚❚' : '▶');
    toggle.title = widget.runningSince ? tr('停止') : tr('開始');
    toggle.onclick = () => {
      if (widget.runningSince) {
        widget.elapsed = stopwatchElapsed(widget, Date.now());
        widget.runningSince = null;
      } else {
        widget.runningSince = Date.now();
      }
      render();
    };
    const reset = el('button', 'widget-btn', '↺');
    reset.title = tr('リセット');
    reset.onclick = () => {
      widget.elapsed = 0;
      widget.runningSince = null;
      render();
    };
    row.append(toggle, reset);
    tile.append(disp, row);
    label();
  } else if (widget.type === 'timer') {
    const remain = timerRemaining(widget, Date.now());
    const disp = el(
      'div',
      'widget-time widget-timer-display' +
        (widget.done ? ' widget-timer-done' : ''),
      widget.done ? tr('完了') : formatDuration(remain)
    );
    const row = el('div', 'widget-btn-row');
    const toggle = el('button', 'widget-btn', widget.endsAt ? '❚❚' : '▶');
    toggle.title = widget.endsAt ? tr('一時停止') : tr('開始');
    toggle.onclick = () => {
      if (widget.endsAt) {
        widget.remaining = Math.max(0, widget.endsAt - Date.now());
        widget.endsAt = null;
      } else {
        const ms =
          widget.done || timerRemaining(widget, Date.now()) <= 0
            ? (widget.minutes || 5) * 60 * 1000
            : timerRemaining(widget, Date.now());
        widget.endsAt = Date.now() + ms;
        widget.remaining = null;
        widget.done = false;
      }
      render();
    };
    const reset = el('button', 'widget-btn', '↺');
    reset.title = tr('リセット');
    reset.onclick = () => {
      widget.endsAt = null;
      widget.remaining = null;
      widget.done = false;
      render();
    };
    row.append(toggle, reset);
    tile.append(disp, row);
    label();
  } else if (widget.type === 'calculator') {
    const disp = el('div', 'widget-calc-display', widget.expr || '0');
    const keys = el('div', 'widget-calc-keys');
    const press = (key) => {
      if (key === 'C') widget.expr = '';
      else if (key === '⌫') widget.expr = (widget.expr || '').slice(0, -1);
      else if (key === '=') {
        const v = L.evalExpression(widget.expr || '');
        widget.expr = v == null ? '' : String(v);
        if (v == null) showToast(tr('計算不可'));
      } else widget.expr = (widget.expr || '') + key;
      render();
    };
    for (const key of [
      '7',
      '8',
      '9',
      '÷',
      '4',
      '5',
      '6',
      '×',
      '1',
      '2',
      '3',
      '−',
      '0',
      '.',
      '=',
      '＋',
      'C',
      '⌫',
      '(',
      ')'
    ]) {
      const b = el('button', 'widget-calc-key', key);
      b.onclick = () => press(key === '＋' ? '+' : key);
      keys.appendChild(b);
    }
    tile.append(disp, keys);
    label();
  } else if (widget.type === 'links') {
    const list = el('div', 'widget-links');
    for (const link of widget.links || []) {
      const b = el('button', 'widget-link', link.title || link.url);
      b.title = link.url;
      b.onclick = () => {
        const tab = activeTab();
        if (tab) navigateTab(tab, normalizeAddress(link.url) || link.url);
      };
      list.appendChild(b);
    }
    if (!(widget.links || []).length) {
      list.appendChild(el('div', 'widget-empty', tr('リンクなし')));
    }
    tile.appendChild(list);
    label();
  } else if (widget.type === 'search') {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'widget-input widget-search-input';
    input.setAttribute('aria-label', tr('検索'));
    const go = () => {
      const q = input.value.trim();
      if (!q) return;
      const tab = activeTab();
      if (!tab) return;
      let url = normalizeAddress(q);
      if (
        url &&
        !L.looksLikeUrl(q) &&
        widget.engine &&
        widget.engine !== 'default'
      ) {
        url = L.searchUrl(widget.engine, settings().searchCustomUrl, q);
      }
      navigateTab(tab, url);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    const row = el('div', 'widget-btn-row');
    const btn = iconButton('widget-btn', 'search', '', tr('検索'));
    btn.onclick = go;
    row.appendChild(btn);
    tile.append(input, row);
    label();
  } else if (L.isStudyWidgetType(widget.type)) {
    renderStudyWidget(tile, widget, label);
  }
  return tile;
}

/* Per-second refresh of time-based widgets without a full re-render
   (which would drop input focus). */
function tickWidgets() {
  const now = new Date();
  for (const widget of state.widgets || []) {
    if (
      widget.type === 'timer' &&
      widget.endsAt &&
      widget.endsAt <= now.getTime() &&
      !widget.done
    ) {
      widget.done = true;
      widget.endsAt = null;
      widget.remaining = 0;
      showToast(tr('タイマー完了'));
      if (activeTab() && isHome(activeTab()) && !widgetGalleryOpen) {
        renderHome();
      } else {
        save();
      }
      continue;
    }
    const tile = document.querySelector(
      '.tile.widget[data-widget-id="' + widget.id + '"]'
    );
    if (!tile) continue;
    if (widget.type === 'clock') {
      if (widget.analog) {
        const svg = tile.querySelector('.widget-analog');
        if (svg) setAnalogHands(svg, widget, now);
      } else {
        const time = tile.querySelector('.widget-time');
        if (time) time.textContent = clockText(widget, now);
      }
      const date = tile.querySelector('.widget-date');
      if (date) {
        const p = formatClockParts(widget, now);
        date.textContent = clockDateText(p);
      }
    } else if (widget.type === 'stopwatch' && widget.runningSince) {
      const disp = tile.querySelector('.widget-sw-display');
      if (disp) {
        disp.textContent = formatDuration(
          stopwatchElapsed(widget, now.getTime())
        );
      }
    } else if (widget.type === 'timer' && widget.endsAt) {
      const disp = tile.querySelector('.widget-timer-display');
      if (disp) {
        disp.textContent = formatDuration(
          timerRemaining(widget, now.getTime())
        );
      }
    }
  }
}

/* ---------- widget / bookmark right-click editing ---------- */

function sizeSelector(current, onPick) {
  const wrap = el('div', 'widget-size-row');
  for (const size of TILE_SIZES) {
    const b = el(
      'button',
      'widget-size-btn' + (size === current ? ' on' : ''),
      size.replace('x', '×')
    );
    b.title = tr('タイルの大きさ ') + size.replace('x', '×');
    b.onclick = () => onPick(size);
    wrap.appendChild(b);
  }
  return wrap;
}

function editRow(labelText, control) {
  const row = el('div', 'widget-edit-row');
  row.appendChild(el('label', '', labelText));
  row.appendChild(control);
  return row;
}

function editSelect(options, value, onChange) {
  const sel = document.createElement('select');
  for (const [v, text] of options) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = text;
    if (String(v) === String(value)) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.onchange = () => onChange(sel.value);
  return sel;
}

function editCheck(checked, onChange) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = !!checked;
  box.onchange = () => onChange(box.checked);
  return box;
}

/* Two-or-more-way segmented switch (clearer than a lone checkbox
   for e.g. digital/analog, and impossible to misread). */
function editSegment(options, value, onChange) {
  const wrap = el('div', 'widget-segment');
  for (const [v, text] of options) {
    const b = el(
      'button',
      'widget-segment-btn' + (String(v) === String(value) ? ' on' : ''),
      text
    );
    b.type = 'button';
    b.onclick = () => {
      if (String(v) !== String(value)) onChange(v);
    };
    wrap.appendChild(b);
  }
  return wrap;
}

function positionWidgetMenu(x, y) {
  const panel = $('#widget-menu-panel');
  showPanel('widget-menu-panel');
  panel.style.left =
    Math.max(8, Math.min(x, window.innerWidth - panel.offsetWidth - 8)) + 'px';
  panel.style.right = 'auto';
  panel.style.top =
    Math.max(8, Math.min(y, window.innerHeight - panel.offsetHeight - 8)) +
    'px';
  syncVisibility();
}

function openWidgetMenu(widget, x, y) {
  widgetMenuTarget = { kind: 'widget', id: widget.id };
  setIconLabel(
    $('#widget-menu-title'),
    'grid',
    tr(WIDGET_LABELS[widget.type] || tr('ウィジェット'))
  );
  const body = $('#widget-menu-body');
  body.innerHTML = '';
  const refresh = () => {
    render();
    openWidgetMenu(widget, x, y);
  };

  body.appendChild(
    editRow(
      tr('大きさ'),
      sizeSelector(widget.size || '1x1', (size) => {
        widget.size = size;
        refresh();
      })
    )
  );

  if (widget.type === 'clock') {
    body.appendChild(
      editRow(
        tr('表示'),
        editSegment(
          [
            ['digital', tr('デジタル')],
            ['analog', tr('アナログ')]
          ],
          widget.analog ? 'analog' : 'digital',
          (v) => {
            widget.analog = v === 'analog';
            refresh();
          }
        )
      )
    );
    body.appendChild(
      editRow(
        tr('地域'),
        editSelect(
          CLOCK_TIMEZONES.map(([v, label]) => [v, tr(label)]),
          widget.tz || 'local',
          (v) => {
            widget.tz = v;
            refresh();
          }
        )
      )
    );
    if (widget.analog) {
      body.appendChild(
        editRow(
          tr('文字盤'),
          editSelect(
            [
              ['ticks', tr('目盛り')],
              ['numerals', tr('数字')],
              ['both', tr('目盛り＋数字')],
              ['none', tr('なし')]
            ],
            widget.dial || 'ticks',
            (v) => {
              widget.dial = v;
              refresh();
            }
          )
        )
      );
      body.appendChild(
        editRow(
          tr('秒針'),
          editCheck(widget.secondHand !== false, (v) => {
            widget.secondHand = v;
            refresh();
          })
        )
      );
    } else {
      body.appendChild(
        editRow(
          tr('秒'),
          editCheck(widget.seconds, (v) => {
            widget.seconds = v;
            refresh();
          })
        )
      );
      body.appendChild(
        editRow(
          tr('12時間表示'),
          editCheck(widget.hour12, (v) => {
            widget.hour12 = v;
            refresh();
          })
        )
      );
    }
    body.appendChild(
      editRow(
        tr('日付'),
        editCheck(widget.showDate !== false, (v) => {
          widget.showDate = v;
          refresh();
        })
      )
    );
  } else if (widget.type === 'calendar') {
    body.appendChild(
      editRow(
        tr('週始め'),
        editSelect(
          [
            ['0', tr('日曜')],
            ['1', tr('月曜')]
          ],
          String(widget.weekStart || 0),
          (v) => {
            widget.weekStart = Number(v);
            refresh();
          }
        )
      )
    );
  } else if (widget.type === 'memo') {
    const area = document.createElement('textarea');
    area.className = 'widget-edit-text';
    area.rows = 5;
    area.value = widget.text || '';
    area.addEventListener('input', () => {
      widget.text = area.value;
      save();
      renderHome();
    });
    body.appendChild(editRow(tr('メモ'), area));
  } else if (widget.type === 'todo') {
    const list = el('div', 'widget-edit-list');
    for (const item of widget.items || []) {
      const row = el('div', 'widget-edit-item');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!item.done;
      box.onchange = () => {
        item.done = box.checked;
        refresh();
      };
      const text = document.createElement('input');
      text.type = 'text';
      text.value = item.text;
      text.onchange = () => {
        item.text = text.value;
        save();
        renderHome();
      };
      const del = el('button', 'section-delete', '×');
      del.title = tr('この予定を削除');
      del.onclick = () => {
        widget.items = widget.items.filter((it) => it.id !== item.id);
        refresh();
      };
      row.append(box, text, del);
      list.appendChild(row);
    }
    body.appendChild(list);
    const add = iconButton(
      'primary-wide',
      'plus',
      tr('予定'),
      tr('予定を追加')
    );
    add.onclick = () => {
      widget.items = widget.items || [];
      widget.items.push({ id: L.uid('todo'), text: '', done: false });
      refresh();
    };
    body.appendChild(add);
    const clearDone = iconButton(
      'primary-wide',
      'check',
      tr('完了分を消す'),
      tr('完了した予定を消す')
    );
    clearDone.onclick = () => {
      widget.items = (widget.items || []).filter((it) => !it.done);
      refresh();
    };
    body.appendChild(clearDone);
  } else if (widget.type === 'stopwatch') {
    const reset = iconButton('primary-wide', 'clock', tr('リセット'));
    reset.onclick = () => {
      widget.elapsed = 0;
      widget.runningSince = null;
      refresh();
    };
    body.appendChild(reset);
  } else if (widget.type === 'timer') {
    const mins = document.createElement('input');
    mins.type = 'number';
    mins.min = '1';
    mins.max = '999';
    mins.value = String(widget.minutes || 5);
    mins.onchange = () => {
      widget.minutes = Math.max(1, Number(mins.value) || 5);
      widget.endsAt = null;
      widget.remaining = null;
      widget.done = false;
      refresh();
    };
    body.appendChild(editRow(tr('分数'), mins));
  } else if (widget.type === 'calculator') {
    const clear = iconButton('primary-wide', 'x', tr('式を消す'));
    clear.onclick = () => {
      widget.expr = '';
      refresh();
    };
    body.appendChild(clear);
  } else if (widget.type === 'links') {
    const list = el('div', 'widget-edit-list');
    (widget.links || []).forEach((link, idx) => {
      const row = el('div', 'widget-edit-item widget-edit-link');
      const title = document.createElement('input');
      title.type = 'text';
      title.placeholder = tr('名前');
      title.value = link.title || '';
      title.onchange = () => {
        link.title = title.value;
        save();
        renderHome();
      };
      const url = document.createElement('input');
      url.type = 'text';
      url.placeholder = 'URL';
      url.value = link.url || '';
      url.onchange = () => {
        link.url = url.value;
        save();
        renderHome();
      };
      const del = el('button', 'section-delete', '×');
      del.title = tr('このリンクを削除');
      del.onclick = () => {
        widget.links.splice(idx, 1);
        refresh();
      };
      row.append(title, url, del);
      list.appendChild(row);
    });
    body.appendChild(list);
    const add = iconButton(
      'primary-wide',
      'plus',
      tr('リンク'),
      tr('リンクを追加')
    );
    add.onclick = () => {
      widget.links = widget.links || [];
      widget.links.push({ title: '', url: '' });
      refresh();
    };
    body.appendChild(add);
  } else if (widget.type === 'search') {
    body.appendChild(
      editRow(
        tr('検索先'),
        editSelect(
          [
            ['default', tr('設定に従う')],
            ...L.SEARCH_ENGINES.map((e) => [e.id, tr(e.name)])
          ],
          widget.engine || 'default',
          (v) => {
            widget.engine = v;
            refresh();
          }
        )
      )
    );
  } else if (L.isStudyWidgetType(widget.type)) {
    const app = widget.type;
    if (!studyViews[app]) {
      /* Sets / connection state come from main's cache; reopen
         once they land so the menu is not stuck on 全部のみ. */
      ensureStudyView(app, false).then(() => {
        if (
          widgetMenuTarget &&
          widgetMenuTarget.kind === 'widget' &&
          widgetMenuTarget.id === widget.id &&
          !$('#widget-menu-panel').hidden
        ) {
          openWidgetMenu(widget, x, y);
        }
      });
    }
    if (app === 'jugochou') {
      body.appendChild(
        editRow(
          tr('方向'),
          editSegment(
            [
              ['en-ja', tr('英→日')],
              ['ja-en', tr('日→英')]
            ],
            widget.direction === 'ja-en' ? 'ja-en' : 'en-ja',
            (v) => {
              widget.direction = v;
              studySessions.delete(widget.id);
              refresh();
            }
          )
        )
      );
    } else {
      const view = studyViews[app];
      const sets = (view && view.sets) || [];
      const current = L.resolveStudySetId(widget.setId, sets);
      body.appendChild(
        editRow(
          tr('問題集'),
          editSelect(
            [['', tr('全部')], ...sets.map((set) => [set.id, set.name])],
            current,
            (v) => {
              widget.setId = v;
              const set = sets.find((entry) => entry.id === v);
              widget.setName = set ? set.name : '';
              studySessions.delete(widget.id);
              refresh();
            }
          )
        )
      );
    }
    const view = studyViews[app];
    body.appendChild(
      editRow(
        tr('接続'),
        el(
          'span',
          'study-conn-state',
          view && view.connected ? view.user : tr('未接続')
        )
      )
    );
    const loginBtn = iconButton(
      'primary-wide',
      'key',
      view && view.connected ? tr('再接続') : tr('ログイン')
    );
    loginBtn.onclick = () => {
      hidePanel('widget-menu-panel');
      openStudyLogin(app);
    };
    body.appendChild(loginBtn);
    if (view && view.connected) {
      const syncBtn = iconButton('primary-wide', 'sync', tr('同期'));
      syncBtn.onclick = async () => {
        syncBtn.disabled = true;
        const res = await api.studyFlush(app);
        if (res && res.ok) studyViews[app] = res.view;
        await ensureStudyView(app, true);
        clearStudySessions(app);
        refresh();
      };
      body.appendChild(syncBtn);
      const disconnectBtn = iconButton(
        'primary-wide',
        'x',
        tr('切断'),
        tr('この端末の接続とキャッシュを消す')
      );
      disconnectBtn.onclick = async () => {
        const res = await api.studyDisconnect(app);
        if (res && res.ok) studyViews[app] = res.view;
        studyViewAt[app] = Date.now();
        clearStudySessions(app);
        refresh();
      };
      body.appendChild(disconnectBtn);
    }
  }

  const del = iconButton(
    'primary-wide widget-delete',
    'trash',
    tr('削除'),
    tr('このウィジェットを削除')
  );
  del.onclick = () => {
    studySessions.delete(widget.id);
    state.widgets = state.widgets.filter((w) => w.id !== widget.id);
    hidePanel('widget-menu-panel');
    render();
  };
  body.appendChild(del);
  positionWidgetMenu(x, y);
}

function openBookmarkMenu(bm, x, y) {
  widgetMenuTarget = { kind: 'bookmark', id: bm.id };
  setIconLabel($('#widget-menu-title'), 'star', tr('ブックマーク'));
  const body = $('#widget-menu-body');
  body.innerHTML = '';
  const refresh = () => {
    render();
    openBookmarkMenu(bm, x, y);
  };
  body.appendChild(
    editRow(
      tr('大きさ'),
      sizeSelector(bookmarkSize(bm), (size) => {
        bm.size = size;
        bm.wide = size.startsWith('2x');
        refresh();
      })
    )
  );
  const title = document.createElement('input');
  title.type = 'text';
  title.value = bm.title || '';
  title.onchange = () => {
    bm.title = title.value;
    save();
    renderHome();
  };
  body.appendChild(editRow(tr('名前'), title));
  const url = document.createElement('input');
  url.type = 'text';
  url.value = bm.url || '';
  url.onchange = () => {
    bm.url = url.value;
    save();
    renderHome();
  };
  body.appendChild(editRow('URL', url));
  const del = iconButton(
    'primary-wide widget-delete',
    'trash',
    tr('削除'),
    tr('このブックマークを削除')
  );
  del.onclick = () => {
    state.bookmarks = state.bookmarks.filter((b) => b.id !== bm.id);
    emitExtEvent('bookmark.removed', state.mode, null, bookmarkPayload(bm));
    hidePanel('widget-menu-panel');
    render();
  };
  body.appendChild(del);
  positionWidgetMenu(x, y);
}

let toastTimer = null;
function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.remove('show');
  void toast.offsetWidth; // restart the animation
  toast.classList.add('show');
  syncVisibility();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    syncVisibility();
  }, 2600);
}

/* The library is not shown on the home screen; it is browsed from
   the menu (書庫を開く) and searched from タブ・書庫を検索. */
function renderLibrary(box, onChange) {
  box.innerHTML = '';
  if (!state.library.length) {
    box.appendChild(el('div', 'lib-memo', tr('空です')));
    return;
  }
  const groups = new Map();
  for (const item of state.library) {
    const key = item.sectionPath || tr('未分類');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [pathName, items] of [...groups.entries()].sort()) {
    box.appendChild(el('div', 'lib-section', pathName));
    for (const item of items) {
      const row = el('div', 'lib-item');
      const link = el('a', '', item.title || item.url);
      link.href = '#';
      link.onclick = (e) => {
        e.preventDefault();
        hidePanel('dialog');
        const tab = activeTab();
        if (tab) navigateTab(tab, item.url);
      };
      row.appendChild(link);
      row.appendChild(el('span', 'lib-url', item.url));
      if (item.memo) row.appendChild(el('span', 'lib-memo', item.memo));
      const del = iconButton('', 'trash', '', tr('書庫から削除'));
      del.onclick = () => {
        state.library = state.library.filter((x) => x.id !== item.id);
        emitExtEvent(
          'library.removed',
          state.mode,
          null,
          libraryItemPayload(item)
        );
        if (onChange) onChange();
        render();
      };
      row.appendChild(del);
      box.appendChild(row);
    }
  }
}

function openLibraryDialog() {
  openDialog(tr('書庫'), (body) => {
    const box = el('div', 'library-list');
    body.appendChild(box);
    renderLibrary(box, openLibraryDialog);
  });
}

function searchFields(kind, obj) {
  const fields = [];
  if ($('#field-content').checked) fields.push(obj.content);
  if ($('#field-link').checked) fields.push(obj.link);
  if ($('#field-memo').checked) fields.push(obj.memo);
  return fields;
}

function renderSearch() {
  const q = $('#search-input').value;
  const box = $('#search-results');
  box.innerHTML = '';
  if (!q.trim()) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const scope = $('#search-scope').value;
  const results = [];
  if (scope === 'both' || scope === 'tabs') {
    for (const tab of state.tabs) {
      for (const node of Object.values(tab.nodes)) {
        if (node.url === HOME) continue;
        const obj = { content: node.title, link: node.url, memo: '' };
        if (L.searchMatch(q, searchFields('tab', obj), searchMode)) {
          results.push({
            kind: tr('タブ'),
            tab,
            node,
            title: node.title || node.url,
            sub: node.url
          });
        }
      }
    }
  }
  if (scope === 'both' || scope === 'library') {
    for (const item of state.library) {
      const obj = {
        content: (item.title || '') + ' ' + (item.description || ''),
        link: item.url,
        memo: item.memo || ''
      };
      if (L.searchMatch(q, searchFields('library', obj), searchMode)) {
        results.push({
          kind: tr('書庫'),
          item,
          title: item.title || item.url,
          sub: (item.sectionPath || '') + ' ' + item.url
        });
      }
    }
  }
  if (!results.length) {
    box.appendChild(el('div', 'result', tr('なし')));
    return;
  }
  for (const r of results.slice(0, 50)) {
    const row = el('div', 'result');
    row.appendChild(el('span', 'r-kind', r.kind));
    row.appendChild(el('span', '', r.title));
    row.appendChild(el('div', 'r-sub', r.sub));
    row.onclick = () => {
      hidePanel('search-panel');
      if (r.kind === tr('タブ')) {
        activateTab(r.tab.id);
        jumpToNode(r.tab, r.node.id);
      } else {
        const tab = activeTab();
        if (tab) navigateTab(tab, r.item.url);
      }
    };
    box.appendChild(row);
  }
}

/* Tree panel: one 46px row per visible node — collapse toggle,
   favicon, title over host + opened time, retention badge, and
   pin/delete actions that appear on hover or keyboard focus.
   Connector lines are drawn in an SVG behind the rows: thin elbows
   for every parent->child edge, and the path from the root to the
   current node overdrawn thick, so the main line reads at a
   glance against the branches. */
const WL_ROW_H = 46;
const WL_INDENT = 18;
function wlIconCenterX(depth) {
  /* row padding 8 + toggle 20 + gap 4 + half the 18px icon */
  return 8 + depth * WL_INDENT + 20 + 4 + 9;
}

function renderWorldline() {
  const tab = activeTab();
  const box = $('#worldline-tree');
  box.innerHTML = '';
  if (!tab) return;
  const protectedSet = L.protectedIds(tab.nodes, tab.currentNodeId);
  const currentPath = new Set(L.pathTo(tab.nodes, tab.currentNodeId));
  if (!collapsedByTab.has(tab.id)) collapsedByTab.set(tab.id, new Set());
  const collapsed = collapsedByTab.get(tab.id);
  if (!expandedFoldsByTab.has(tab.id)) {
    expandedFoldsByTab.set(tab.id, new Set());
  }
  const expandedFolds = expandedFoldsByTab.get(tab.id);
  /* Straight branchless runs fold into a "…n" row; branch
     points, the current node, the root, pinned and permanent
     nodes always stay visible. */
  const keepIds = new Set([tab.rootId, tab.currentNodeId]);
  for (const n of Object.values(tab.nodes)) {
    if (n.pinned || n.permanent) keepIds.add(n.id);
  }
  const rows = L.foldStraightRows(
    L.flattenTree(tab.nodes, tab.rootId, collapsed),
    tab.nodes,
    keepIds,
    expandedFolds
  );
  const rowIndex = new Map(rows.map((r, i) => [r.id, i]));

  const inner = el('div', 'wl-inner');
  inner.style.height = rows.length * WL_ROW_H + 'px';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'wl-lines');
  svg.setAttribute('aria-hidden', 'true');
  const edge = (r, cls) => {
    const pi = rowIndex.get(r.displayParentId || r.parentId);
    if (pi == null) return;
    const px = wlIconCenterX(rows[pi].depth);
    const py = pi * WL_ROW_H + WL_ROW_H / 2;
    const cx = wlIconCenterX(r.depth);
    const cy = rowIndex.get(r.id) * WL_ROW_H + WL_ROW_H / 2;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', 'M' + px + ' ' + py + ' V' + cy + ' H' + cx);
    line.setAttribute('class', cls);
    svg.appendChild(line);
  };
  for (const r of rows) if (r.parentId) edge(r, 'wl-edge');
  for (const r of rows) {
    const onCurrent =
      currentPath.has(r.id) ||
      (r.ids && r.ids.some((id) => currentPath.has(id)));
    if (r.parentId && onCurrent && currentPath.has(r.parentId)) {
      edge(r, 'wl-edge wl-edge-current');
    }
  }
  inner.appendChild(svg);

  for (const r of rows) {
    if (r.fold || r.foldBack) {
      const row = el('div', 'wl-node wl-fold');
      row.style.paddingLeft = 8 + r.depth * WL_INDENT + 'px';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', r.foldBack ? 'true' : 'false');
      row.appendChild(el('span', 'wl-toggle', r.foldBack ? '▾' : '▸'));
      row.appendChild(
        el(
          'span',
          'wl-fold-label',
          r.foldBack ? tr('畳む') : '…' + r.count + tr('件')
        )
      );
      const toggleFold = () => {
        if (r.foldBack) expandedFolds.delete(r.key);
        else expandedFolds.add(r.key);
        renderWorldline();
      };
      row.onclick = toggleFold;
      row.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleFold();
        }
      };
      inner.appendChild(row);
      continue;
    }
    const node = tab.nodes[r.id];
    const isCurrent = r.id === tab.currentNodeId;
    const onPath = currentPath.has(r.id);
    const row = el(
      'div',
      'wl-node' + (isCurrent ? ' current' : '') + (onPath ? ' on-path' : '')
    );
    row.style.paddingLeft = 8 + r.depth * WL_INDENT + 'px';
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    if (isCurrent) row.setAttribute('aria-current', 'true');

    if (r.hasChildren) {
      const toggle = el('button', 'wl-toggle', r.collapsed ? '▸' : '▾');
      toggle.title = r.collapsed ? tr('枝を開く') : tr('枝を折りたたむ');
      toggle.setAttribute('aria-expanded', String(!r.collapsed));
      toggle.setAttribute('aria-label', toggle.title);
      toggle.onclick = (e) => {
        e.stopPropagation();
        if (collapsed.has(r.id)) collapsed.delete(r.id);
        else collapsed.add(r.id);
        renderWorldline();
      };
      row.appendChild(toggle);
    } else {
      row.appendChild(el('span', 'wl-toggle-spacer'));
    }

    row.appendChild(siteIcon(tab, node.url, 'site-icon wl-icon'));

    const main = el('span', 'wl-main');
    const label =
      nodeDisplayTitle(node) ||
      (node.url === HOME ? tr('ホーム') : L.shortUrlLabel(node.url, 30));
    const titleEl = el('span', 'wl-title', label);
    titleEl.title = (node.title ? node.title + '\n' : '') + node.url;
    main.appendChild(titleEl);
    const sub = el('span', 'wl-sub');
    if (node.url !== HOME) {
      sub.appendChild(el('span', 'wl-url', L.shortUrlLabel(node.url, 30)));
    }
    const opened = L.formatOpenedTime(
      node.lastOpenedAt || node.createdAt,
      Date.now()
    );
    if (opened) sub.appendChild(el('span', 'wl-time', opened));
    if (r.collapsed && r.hiddenCount) {
      const holdsCurrent = onPath && !isCurrent;
      sub.appendChild(
        el(
          'span',
          'wl-hidden-count',
          '+' + r.hiddenCount + (holdsCurrent ? tr('・現在地') : '')
        )
      );
    }
    main.appendChild(sub);
    row.appendChild(main);

    /* Remaining-days badge only on temporary leaves: nodes with
       children, the last opened node, the main line, the current
       path and pinned nodes are not temporary and show no badge.
       Permanent nodes show a 永久 badge instead. Clicking either
       badge opens the retention editor. */
    if (node.permanent || !protectedSet.has(r.id)) {
      const badge = el(
        'button',
        'wl-exp',
        node.permanent ? tr('永久') : L.formatRemaining(L.nodeExpiry(node))
      );
      badge.title = tr('保持期間を変更');
      badge.onclick = (e) => {
        e.stopPropagation();
        openRetentionDialog(tab, node);
      };
      row.appendChild(badge);
    }

    /* Pin / delete stay out of the way until the row is hovered or
       reached by keyboard (focus-within reveals them). A pinned
       node's pin stays visible in gold so the state still reads. */
    /* Delete first, pin last: the pin sits at the row's right edge
       whether or not the actions are revealed, so a pinned node's
       gold pin does not jump when hovered. */
    const actions = el('span', 'wl-actions');
    if (r.id !== tab.rootId) {
      const del = iconButton('wl-icon-btn', 'trash', '', tr('履歴を削除'));
      del.setAttribute('aria-label', tr('履歴を削除'));
      del.onclick = (e) => {
        e.stopPropagation();
        confirmDeleteNode(tab, node);
      };
      actions.appendChild(del);
    }
    const pin = iconButton(
      'wl-icon-btn' + (node.pinned ? ' on' : ''),
      'pin',
      '',
      node.pinned ? tr('固定中（押すと解除）') : tr('固定')
    );
    pin.setAttribute('aria-label', pin.title);
    pin.onclick = (e) => {
      e.stopPropagation();
      node.pinned = !node.pinned;
      render();
    };
    actions.appendChild(pin);
    row.appendChild(actions);

    row.onclick = () => {
      hidePanel('worldline-panel');
      jumpToNode(tab, r.id);
    };
    row.onkeydown = (e) => {
      if (e.target !== row) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        hidePanel('worldline-panel');
        jumpToNode(tab, r.id);
      } else if (e.key === 'ArrowRight' && r.collapsed) {
        collapsed.delete(r.id);
        renderWorldline();
      } else if (e.key === 'ArrowLeft' && r.hasChildren && !r.collapsed) {
        collapsed.add(r.id);
        renderWorldline();
      }
    };
    inner.appendChild(row);
  }
  box.appendChild(inner);
}

/* Delete one tree history entry.  This history only: children are
   re-parented to the deleted node's parent.  Whole branch: the
   subtree goes too.  If the current node is deleted, the parent
   becomes current. */
function confirmDeleteNode(tab, node) {
  const hasKids = (node.children || []).some((c) => tab.nodes[c]);
  const label = L.truncateText(
    nodeDisplayTitle(node) || L.shortUrlLabel(node.url, 26),
    28
  );
  openDialog(tr('削除'), (body) => {
    body.appendChild(el('div', '', label));
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => showPanel('worldline-panel');
    row.appendChild(cancel);
    const finish = (removedCurrent) => {
      hidePanel('dialog');
      if (removedCurrent) {
        const parent = tab.nodes[node.parentId] || tab.nodes[tab.rootId];
        if (parent) jumpToNode(tab, parent.id);
        else render();
      } else {
        render();
      }
      showPanel('worldline-panel');
      showToast(tr('削除しました'));
    };
    const one = iconButton(
      '',
      'trash',
      tr('この履歴だけ'),
      tr('子は親に付け替えます')
    );
    one.onclick = () => {
      const wasCurrent = tab.currentNodeId === node.id;
      if (L.deleteNodeOnly(tab.nodes, node.id)) finish(wasCurrent);
    };
    row.appendChild(one);
    if (hasKids) {
      const branch = iconButton(
        'primary',
        'tree',
        tr('分岐ごと'),
        tr('子以下もすべて削除')
      );
      branch.onclick = () => {
        const gone = L.subtreeIds(tab.nodes, node.id).includes(
          tab.currentNodeId
        );
        if (L.deleteSubtree(tab.nodes, node.id)) finish(gone);
      };
      row.appendChild(branch);
    }
    body.appendChild(row);
  });
}

/* ---------- panels, menu, dialogs ---------- */

function showPanel(id) {
  closeMiniTree();
  if (id !== 'dialog') cancelPendingExtInstall();
  for (const p of PANEL_IDS) {
    const elm = document.getElementById(p);
    clearTimeout(elm._closeTimer);
    elm.classList.remove('panel-closing');
    elm.hidden = p !== id;
  }
  if (id === 'worldline-panel') renderWorldline();
  if (id === 'section-panel') renderSectionPanel();
  syncVisibility();
}

/* Sections are chosen/created from the セクション button popup next
   to the mode switch; the button itself shows the current section. */
function selectSection(secId) {
  state.activeSection[state.mode] = secId;
  hidePanel('section-panel');
  const cur = activeTab();
  if (cur && cur.mode === state.mode && cur.sectionId === secId) {
    render();
    return;
  }
  const first = state.tabs.find(
    (t) => t.mode === state.mode && t.sectionId === secId
  );
  if (first) activateTab(first.id);
  else newTab(state.mode, secId);
}

function renderSectionPanel(preserveInput) {
  const box = $('#section-list');
  box.innerHTML = '';
  for (const sec of state.sections[state.mode]) {
    const count = state.tabs.filter(
      (t) => t.mode === state.mode && t.sectionId === sec.id
    ).length;
    const current = sec.id === state.activeSection[state.mode];
    const row = el('div', 'section-row');
    const b = el('button', 'section-item' + (current ? ' on' : ''));
    b.appendChild(
      el('span', '', (current ? '✓ ' : '') + sectionDisplayName(sec))
    );
    b.appendChild(el('span', 'section-count', count + tr('タブ')));
    b.onclick = () => selectSection(sec.id);
    row.appendChild(b);
    if (sec.id !== 'main') {
      const ren = el('button', 'section-rename', '✎');
      ren.title = tr('改名');
      ren.onclick = () => startSectionRename(row, sec);
      row.appendChild(ren);
    }
    if (sec.id !== 'main') {
      const del = el('button', 'section-delete', '×');
      del.title = tr('セクション「') + sectionDisplayName(sec) + tr('」を削除');
      del.onclick = () => deleteSectionNow(sec);
      row.appendChild(del);
    }
    box.appendChild(row);
  }
  if (!preserveInput) $('#section-new-name').value = '';
  panelContext['section-panel'] = sectionPanelSignature();
}

/* Section deletion is immediate: no confirmation dialog. The tabs
   inside the section are deleted with it (temporary partitions are
   cleared, views closed; nothing moves to main and nothing is put
   on the closed-tab restore stack). Only the toast reports the
   deletion. If the deleted section was active, main becomes active
   and a home tab is added there when it has none. The section
   popup stays open with the updated list. */
async function deleteSectionNow(sec) {
  const mode = state.mode;
  const wasActive = state.activeSection[mode] === sec.id;
  const removed = L.deleteSection(
    state.sections,
    state.tabs,
    state.activeSection,
    mode,
    sec.id
  );
  if (!removed) return;
  emitExtEvent('section.removed', mode, null, {
    sectionId: sec.id,
    name: sec.name,
    mode
  });
  for (const tab of removed) {
    emitExtEvent('tab.closed', tab.mode, tab.id, {
      tabId: tab.id,
      mode: tab.mode,
      sectionId: tab.sectionId
    });
  }
  for (let i = closedTabs.length - 1; i >= 0; i--) {
    if (closedTabs[i].mode === mode && closedTabs[i].sectionId === sec.id) {
      closedTabs.splice(i, 1);
    }
  }
  if (
    state.activeTabByMode &&
    removed.some((t) => t.id === state.activeTabByMode[mode])
  ) {
    state.activeTabByMode[mode] = null;
  }
  save();
  showToast(
    tr('セクション「') + sectionDisplayName(sec) + tr('」を削除しました。')
  );
  for (const tab of removed) {
    /* Temp: close the view and clear only the legacy per-tab
       partition here; the section/group partition is handled
       below, once, like every other mode. */
    if (tab.mode === 'temp') await api.clearTemp(viewTab(tab), false);
    else await api.viewClose(tab.id);
  }
  /* The section's storage (cookies / login state) goes with it,
     unless another section still shares that cookie group — then
     the storage stays for them. This applies to temp sections
     too; deleting a section is the explicit way its storage
     ends before the last tab would have expired. */
  const groupId = L.cookieGroupOf(sec);
  const stillShared = (state.sections[mode] || []).some(
    (s) => L.cookieGroupOf(s) === groupId
  );
  if (!stillShared) await api.clearSection(mode, sec.id, groupId);
  if (mode === 'secret' && !state.tabs.some((t) => t.mode === 'secret')) {
    await api.clearSecret();
  }
  if (wasActive && mode === state.mode) {
    const first = state.tabs.find(
      (t) => t.mode === mode && t.sectionId === 'main'
    );
    if (first) activateTab(first.id);
    else newTab(mode, 'main');
    if (!$('#section-panel').hidden) renderSectionPanel(true);
  } else {
    render();
  }
}
/* Rename from the section picker: the row swaps to an inline
   input; Enter or blur saves (blank keeps the old name), Esc
   cancels. Main keeps its translated default name. */
function startSectionRename(row, sec) {
  row.innerHTML = '';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'section-rename-input';
  input.value = sec.name;
  input.maxLength = 60;
  let done = false;
  const finish = (saveIt) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (saveIt && name && name !== sec.name) {
      sec.name = name;
      emitExtEvent('section.renamed', state.mode, null, {
        sectionId: sec.id,
        name: sec.name,
        mode: state.mode
      });
      save();
    }
    renderSectionPanel(true);
    renderTabs();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  row.appendChild(input);
  input.focus();
  input.select();
}
function createSection() {
  const input = $('#section-new-name');
  /* A name is optional: blank gets an automatic セクションN. */
  const name =
    input.value.trim() || L.autoSectionName(state.sections[state.mode]);
  const sec = { id: L.uid('sec'), name };
  state.sections[state.mode].push(sec);
  emitExtEvent('section.created', state.mode, null, {
    sectionId: sec.id,
    name: sec.name,
    mode: state.mode
  });
  selectSection(sec.id);
}
function hidePanel(id) {
  if (id === 'dialog') cancelPendingExtInstall();
  const panel = document.getElementById(id);
  if (panel.hidden) {
    syncVisibility();
    return;
  }
  /* Smooth close: fade/slide out (transform+opacity only, cheap on
     Windows software rendering), then actually hide. The page view
     is restored immediately so it does not lag behind. */
  panel.classList.add('panel-closing');
  syncVisibility();
  clearTimeout(panel._closeTimer);
  panel._closeTimer = setTimeout(() => {
    panel.hidden = true;
    panel.classList.remove('panel-closing');
    syncVisibility();
  }, 170);
}
let outsideClosedPanel = null;
function togglePanel(id) {
  const p = document.getElementById(id);
  if (
    p.hidden &&
    outsideClosedPanel &&
    outsideClosedPanel.id === id &&
    Date.now() - outsideClosedPanel.at < 400
  ) {
    /* This click is the outside click that just closed the
       panel (its toggle button sits outside it); do not reopen. */
    outsideClosedPanel = null;
    return;
  }
  if (p.hidden) showPanel(id);
  else hidePanel(id);
}

function renderMenu() {
  const tab = activeTab();
  panelContext['menu-panel'] = menuPanelSignature();
  const body = $('#menu-body');
  body.innerHTML = '';
  if (!tab) return;
  /* Sync is a headline feature, not an advanced setting: it
     sits at the very top of the menu, big and obvious. */
  const syncHero = el('button', 'menu-sync-hero');
  syncHero.type = 'button';
  const syncStatus = syncStatusCache || {};
  const syncSub = syncStatus.enabled
    ? syncStatus.lastSyncAt
      ? tr('最終同期：') +
        new Date(syncStatus.lastSyncAt).toLocaleString(uiLocale())
      : tr('有効')
    : syncStatus.hasToken
      ? tr('同期が無効です')
      : tr('まだ同期していません');
  syncHero.appendChild(icon('sync'));
  const syncText = el('span', 'menu-sync-text');
  syncText.appendChild(el('span', 'menu-sync-label', tr('同期')));
  syncText.appendChild(el('span', 'menu-sync-sub', syncSub));
  syncHero.appendChild(syncText);
  syncHero.title = tr('…メニュー→同期。暗号化して同期');
  syncHero.onclick = () => {
    hidePanel('menu-panel');
    openSyncDialog();
  };
  body.appendChild(syncHero);
  if (tab.mode === 'temp') {
    const row = el('div', 'menu-row');
    const keepLabel = el('label', 'menu-keep-label');
    setIconLabel(
      keepLabel,
      'clock',
      tr('保持（') +
        (tab.expiresAt ? L.formatRemaining(tab.expiresAt) : '') +
        '）'
    );
    row.appendChild(keepLabel);
    const wrap = el('div', 'retention');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '30';
    slider.step = '1';
    const number = document.createElement('input');
    number.type = 'number';
    number.min = '0';
    number.max = '365';
    const currentDays = tab.expiresAt
      ? Math.max(0, Math.round((tab.expiresAt - Date.now()) / L.DAY_MS))
      : 3;
    slider.value = String(Math.min(30, currentDays));
    number.value = String(currentDays);
    const apply = (days) => {
      tab.expiresAt = L.expiryForDays(days);
      slider.value = String(Math.min(30, days));
      number.value = String(days);
      renderTabs();
      save();
      setIconLabel(
        row.querySelector('label'),
        'clock',
        tr('保持（') + L.formatRemaining(tab.expiresAt) + '）'
      );
    };
    slider.oninput = () => apply(Number(slider.value));
    number.onchange = () => apply(Math.max(0, Number(number.value) || 0));
    wrap.appendChild(el('span', '', tr('今日中')));
    wrap.appendChild(slider);
    wrap.appendChild(el('span', '', tr('30日')));
    wrap.appendChild(number);
    wrap.appendChild(el('span', '', tr('日')));
    row.appendChild(wrap);
    body.appendChild(row);
  }
  const actions = el('div', 'menu-actions');
  const addAction = (iconName, label, title, fn) => {
    const b = iconButton('menu-action', iconName, label, title);
    b.onclick = fn;
    actions.appendChild(b);
  };
  if (tab.mode === 'temp') {
    addAction(
      'swap',
      tr('通常へ移動'),
      tr('このタブだけ通常タブへ移動'),
      async () => {
        const node = currentNode(tab);
        const url = node ? node.url : HOME;
        await api.clearTemp(viewTab(tab), !tempPartitionStillUsed(tab));
        /* The one explicit mode move: this tab only, temp -> normal. */
        if (state.activeTabByMode && state.activeTabByMode.temp === tab.id) {
          state.activeTabByMode.temp = null;
        }
        tab.mode = 'normal';
        tab.sectionId = state.activeSection.normal;
        tab.expiresAt = null;
        state.mode = 'normal';
        rememberActive(tab);
        hidePanel('menu-panel');
        if (url !== HOME) {
          suppressNav.set(tab.id, url);
          await api.viewLoad(viewTab(tab), url);
        }
        render();
      }
    );
  }
  if (tab.mode === 'normal') {
    /* One entry only: autofill for the current site lives at the
       top of the password dialog. Two menu items both started with
       the same vault unlock/setup dialog and looked identical. */
    addAction(
      'lock',
      tr('パスワード'),
      tr('自動入力・保存済みパスワード'),
      () => {
        hidePanel('menu-panel');
        openPasswordManager(null, tab);
      }
    );
  }
  addAction('search', tr('検索'), tr('タブ・書庫を検索'), () => {
    showPanel('search-panel');
    renderSearch();
    setTimeout(() => $('#search-input').focus(), 0);
  });
  if (!isHome(tab)) {
    addAction(
      'translate',
      tr('翻訳'),
      tr('このページ／PDFを翻訳'),
      async () => {
        hidePanel('menu-panel');
        const res = api.translate
          ? await api.translate(viewTab(tab), settings().translateTargetLang)
          : null;
        if (!res || !res.ok) showToast(tr('翻訳できませんでした'));
      }
    );
  }
  addAction('clock', tr('履歴'), tr('開いたページの履歴'), () => {
    hidePanel('menu-panel');
    openPageHistoryDialog(tab);
  });
  addAction('books', tr('書庫'), tr('書庫を開く'), () => {
    hidePanel('menu-panel');
    openLibraryDialog();
  });
  addAction('cookie', 'Cookie', tr('セクション同士のCookie共有'), () => {
    hidePanel('menu-panel');
    openCookieGroupsDialog();
  });
  addAction('puzzle', tr('拡張機能'), tr('Chrome拡張機能の追加・管理'), () => {
    hidePanel('menu-panel');
    openExtensionsDialog();
  });
  addAction(
    'download',
    tr('ダウンロード'),
    tr('ダウンロードの進捗・履歴'),
    () => {
      hidePanel('menu-panel');
      openDownloadsDialog(tab.mode);
    }
  );
  addAction('tab', tr('ショートカット'), tr('キーボードショートカット'), () => {
    hidePanel('menu-panel');
    openShortcutsDialog();
  });
  addAction('gear', tr('設定'), tr('設定を開く'), () => {
    hidePanel('menu-panel');
    openSettings();
  });
  addAction('help', tr('ヘルプ'), tr('主要機能の説明'), () => {
    hidePanel('menu-panel');
    openHelpDialog();
  });
  addAction('mail', tr('問い合わせ'), tr('バージョン情報と連絡先'), () => {
    hidePanel('menu-panel');
    openContactDialog();
  });
  body.appendChild(actions);
}

/* Help: icon + short label + one line each. The full manual
   lives in the README; this is the in-app cheat sheet. */
/* Privacy policy: one text, shown in the setup wizard (consent
   required to continue) and at the bottom of Help. Keep it true
   to the implementation: local storage by default, encrypted
   sync only to a server the user configures, environment info
   attached to feedback, AI/search/update traffic only as
   configured. */
function privacyPolicyEl() {
  const box = el('div', 'privacy-body');
  const paras = [
    tr(
      '閲覧履歴・ブックマーク・書庫・パスワード・Cookie等は、原則としてこの端末内に保存されます。パスワードは暗号化して保存され、平文では保存されません。'
    ),
    tr(
      '同期を設定した場合、ブックマーク・書庫・設定等はこの端末で暗号化されてから、指定したサーバーへ送られます。パスワード・Cookie・シークレット／一時モードのデータは同期されません。'
    ),
    tr(
      '問い合わせ・要望の送信では、本文・返信用メールアドレス・添付画像に加えて、バージョン・OS等の環境情報が自動で添付されます。閲覧履歴・ブックマーク・パスワード等のデータ本体は送られません。'
    ),
    tr(
      'AI機能を使う場合、入力した文章と、添付をオンにしたページ内容が、選んだAI提供者へ送られます。検索候補・更新確認・言語パックの取得では、設定した検索エンジンやサーバーへ必要な情報が送られます。'
    ),
    tr(
      '翻訳は端末内で行われ、ページやPDFの本文はサーバーへ送られません。初回のみ、翻訳モデルをMozillaの公式レジストリからダウンロードします。'
    ),
    tr(
      'ウェブサイトへのアクセスでは、通常のブラウザと同様に、接続先のサイトへIPアドレス等の情報が伝わります。'
    )
  ];
  for (const text of paras) box.appendChild(el('p', '', text));
  return box;
}

function openHelpDialog() {
  openDialog(tr('ヘルプ'), (body) => {
    const items = [
      [
        'tree',
        tr('ツリー'),
        tr('← ・ →。戻っても分岐は消えない。・で全体ツリー')
      ],
      [
        'grid',
        tr('ミニツリー'),
        tr(
          'Tabで魚眼ミニツリー。中心の周りは大きく読みやすく、遠くは圧縮されて全体が収まる。矢印キーで中心を動かし、Enterで移動、Escで閉じる。兄弟がいないとき上下キー2回連打で他のタブのツリーへ'
        )
      ],
      [
        'star',
        tr('ブックマークバー'),
        tr(
          'Altキーでブックマークバー。左右キーで選び、Enter短押しでこのタブ、長押しで新しいタブ、Escで閉じる'
        )
      ],
      [
        'pencil',
        tr('右クリック'),
        tr(
          'ページ・リンク・画像・入力欄でコピー／貼り付け等。タブ・タイルは編集'
        )
      ],
      [
        'star',
        tr('ブックマークタイル'),
        tr(
          'ブックマークタイルにサイトのアイコン（favicon）を表示。取れなければ頭文字'
        )
      ],
      [
        'layers',
        tr('ポップアップ'),
        tr(
          'メニュー・ミニツリー・通知はページの上に重なって表示（ページは縮まない）'
        )
      ],
      [
        'layers',
        tr('モード'),
        tr('シークレット／通常／一時。一時は期限で消える')
      ],
      [
        'cookie',
        tr('セクション'),
        tr('Cookie・ログイン状態が分かれる。「…」→Cookieで共有もできる')
      ],
      [
        'books',
        tr('書庫'),
        tr('メタ情報とメモだけ保存。タブと一緒に検索できる')
      ],
      [
        'puzzle',
        tr('拡張機能'),
        tr('フォルダ／zip／CRXを追加。ParadoX APIも使える')
      ],
      [
        'translate',
        tr('翻訳'),
        tr('「…」→翻訳。ページもPDFも端末内で翻訳。もう一度押すと原文')
      ],
      [
        'gear',
        tr('言語'),
        tr(
          '設定→言語。17言語＋自動（OSの設定）。Pararel形式の言語パックも読み込める'
        )
      ],
      [
        'gear',
        tr('カラーテーマ'),
        tr(
          '設定→テーマ。紫〜青／青〜水色／緑〜青／暖色／モノクロ。ライト／ダークとは別に選べる'
        )
      ],
      ['sync', tr('同期'), tr('…メニュー→同期。暗号化して同期')],
      [
        'download',
        tr('更新'),
        tr(
          '設定→高度な設定→更新。確認・ダウンロード・自動適用（旧版へ戻すこともできる）'
        )
      ],
      [
        'sparkle',
        tr('Museサイドパネル'),
        tr(
          '右上のMuseボタン／Ctrl+Shift+M。muse.aiを横に開き、URLや選択テキストをコピーして渡せる'
        )
      ],
      [
        'search',
        tr('検索エンジン'),
        tr('設定→検索。カスタムURL（%s）も登録できる')
      ],
      [
        'mail',
        tr('問い合わせ'),
        tr(
          '…メニュー→問い合わせ。不具合・要望・質問を種別・本文・画像添付・返信用メールで送信できる'
        )
      ],
      [
        'pencil',
        tr('ユーザーCSS'),
        tr(
          '設定→高度な設定。ParadoX自身のUIだけを上書き（ウェブページには効かない）。Ctrl+Shift+Uでオン／オフ。例：#chrome { border-radius: 0 0 18px 18px; }'
        )
      ]
    ];
    for (const [iconName, label, desc] of items) {
      const row = el('div', 'help-row');
      const head = el('span', 'help-head');
      setIconLabel(head, iconName, label);
      row.appendChild(head);
      row.appendChild(el('span', 'help-desc', desc));
      body.appendChild(row);
    }
    const shortcuts = iconButton(
      'primary-wide',
      'tab',
      tr('ショートカット一覧'),
      tr('キーボードショートカット')
    );
    shortcuts.onclick = () => openShortcutsDialog();
    body.appendChild(shortcuts);
    const privacy = el('div', 'help-privacy');
    privacy.appendChild(
      el('div', 'help-privacy-head', tr('プライバシーポリシー'))
    );
    privacy.appendChild(privacyPolicyEl());
    body.appendChild(privacy);
  });
}

/* Contact / feedback: kind, body, optional image and a required
   reply address, sent to paradoxbrowser@gmail.com (via the
   configured server's /v1/feedback, or a mail draft when no
   server is set — see the main-process handler). What is
   sent is covered by the privacy policy (onboarding / help).
   An https contact URL in advanced
   settings adds a contact-page link on top. */
const DEFAULT_CONTACT_EMAIL = 'paradoxbrowser@gmail.com';
async function openContactDialog() {
  const info = api.appInfo ? await api.appInfo().catch(() => null) : null;
  openDialog(tr('問い合わせ'), (body) => {
    const s = settings();
    const envText = info
      ? [
          'ParadoX ' + (info.displayVersion || info.version),
          'OS: ' + info.platform + ' ' + info.arch,
          'Electron: ' + info.electron,
          'Chromium: ' + info.chrome
        ].join('\n')
      : 'ParadoX';
    body.appendChild(
      el('div', 'setting-note', tr('送信先：') + DEFAULT_CONTACT_EMAIL)
    );
    body.appendChild(el('div', 'setting-head', tr('種別')));
    let kind = 'request';
    const kindRow = el('div', 'feedback-kind');
    for (const [id, label] of [
      ['bug', tr('不具合')],
      ['request', tr('要望')],
      ['question', tr('質問')],
      ['other', tr('その他')]
    ]) {
      const b = el('button', id === kind ? 'on' : '', label);
      b.type = 'button';
      b.onclick = () => {
        kind = id;
        for (const other of kindRow.children) {
          other.classList.toggle('on', other === b);
        }
      };
      kindRow.appendChild(b);
    }
    body.appendChild(kindRow);
    body.appendChild(el('div', 'setting-head', tr('本文')));
    const text = document.createElement('textarea');
    text.className = 'feedback-body';
    text.placeholder = tr('内容を書いてください');
    body.appendChild(text);
    body.appendChild(
      el('div', 'setting-head', tr('返信用メールアドレス（必須）'))
    );
    const mailInput = document.createElement('input');
    mailInput.type = 'email';
    mailInput.className = 'feedback-mail';
    mailInput.placeholder = 'you@example.com';
    body.appendChild(mailInput);
    body.appendChild(
      el('div', 'setting-head', tr('画像添付（任意・5MBまで）'))
    );
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
    body.appendChild(fileInput);
    const fileNote = el('div', 'setting-note', '');
    body.appendChild(fileNote);
    fileInput.onchange = () => {
      const f = fileInput.files && fileInput.files[0];
      fileNote.textContent = f ? f.name : '';
    };
    const send = iconButton(
      'primary-wide',
      'mail',
      tr('送信'),
      DEFAULT_CONTACT_EMAIL
    );
    send.onclick = async () => {
      send.disabled = true;
      try {
        let image = null;
        const f = fileInput.files && fileInput.files[0];
        if (f) {
          if (f.size > 5 * 1024 * 1024) {
            showToast(tr('画像は5MBまでです'));
            return;
          }
          const buf = await f.arrayBuffer();
          let binary = '';
          const bytes = new Uint8Array(buf);
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(
              null,
              bytes.subarray(i, i + 0x8000)
            );
          }
          image = { name: f.name, mime: f.type, dataBase64: btoa(binary) };
        }
        const res = await api
          .feedbackSend({
            kind,
            body: text.value,
            replyTo: mailInput.value,
            image
          })
          .catch(() => null);
        if (res && res.ok) {
          showToast(
            res.via === 'mailto'
              ? tr('メール作成画面を開きました')
              : tr('送信しました。ありがとうございます')
          );
          hidePanel('dialog');
        } else {
          showToast(
            tr('送信できません：') + ((res && res.error) || tr('不明'))
          );
        }
      } finally {
        send.disabled = false;
      }
    };
    body.appendChild(send);
    body.appendChild(el('div', 'setting-head', tr('バージョン情報')));
    const pre = el('pre', 'contact-env', envText);
    body.appendChild(pre);
    const copy = iconButton(
      'primary-wide',
      'check',
      tr('コピー'),
      tr('環境情報をコピー')
    );
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(envText);
        showToast(tr('コピーしました'));
      } catch (_e) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        showToast(tr('選択しました。Ctrl+Cでコピーしてください'));
      }
    };
    body.appendChild(copy);
    if (/^https:\/\//i.test(s.contactUrl || '')) {
      const open = iconButton(
        'primary-wide',
        'external',
        tr('問い合わせページを開く'),
        s.contactUrl
      );
      open.onclick = () => {
        const tab = activeTab();
        hidePanel('dialog');
        if (tab) navigateTab(tab, s.contactUrl);
      };
      body.appendChild(open);
    }
  });
}

function openDialog(title, buildBody, iconName) {
  setIconLabel($('#dialog-title'), iconName || 'pencil', title);
  const body = $('#dialog-body');
  body.innerHTML = '';
  buildBody(body);
  showPanel('dialog');
}

/* Cookie sharing groups, from the … menu's Cookie item.
   Sections in the same frame share cookies / login state;
   different frames are isolated. Drag a section chip between
   frames, or click a chip to select it and then click the
   destination frame (dragging is not the only way). Dropping
   on ＋新しいグループ makes it independent again. The main
   section itself never moves: its frame is the legacy storage
   existing logins live in, other sections join it. Temporary
   mode is grouped the same way: its sections and group layout
   persist, only the tabs (and, with the last tab, the site
   data) expire. */
function openCookieGroupsDialog() {
  let mode = state.mode;
  let selectedId = null;
  openDialog('Cookie', (body) => {
    const note = el(
      'div',
      'clear-note',
      tr('同じ枠のセクション同士だけ、Cookie・ログイン状態を共有します')
    );
    body.appendChild(note);
    const seg = el('div', 'cookie-mode-seg');
    body.appendChild(seg);
    const groupsBox = el('div', 'cookie-groups');
    body.appendChild(groupsBox);
    const closeRow = el('div', 'dialog-actions');
    const close = el('button', 'primary', tr('閉じる'));
    close.onclick = () => hidePanel('dialog');
    closeRow.appendChild(close);
    body.appendChild(closeRow);

    const moveSection = async (sec, groupId) => {
      if (!sec || sec.id === 'main') return;
      if (L.cookieGroupOf(sec) === groupId) return;
      /* Joining a group switches this section's tabs to that
         group's storage; leaving to a new group returns to its
         own. The previous storage is never deleted, so moving
         back restores the old cookies. Open tabs reload in the
         new storage (active tab immediately, others on next
         activation). */
      if (groupId === sec.id) delete sec.cookieGroup;
      else sec.cookieGroup = groupId;
      selectedId = null;
      save();
      for (const tab of state.tabs) {
        if (tab.mode !== mode || tab.sectionId !== sec.id) continue;
        await api.viewClose(tab.id);
        if (tab.id === state.activeTabId) {
          const node = currentNode(tab);
          if (node && node.url !== HOME) {
            suppressNav.set(tab.id, node.url);
            await api.viewLoad(viewTab(tab), node.url);
          }
        }
      }
      render();
      draw();
    };

    const draw = () => {
      seg.innerHTML = '';
      for (const m of ['normal', 'secret', 'temp']) {
        const b = el(
          'button',
          'cookie-mode-btn' + (m === mode ? ' on' : ''),
          tr(MODE_LABELS[m])
        );
        b.onclick = () => {
          mode = m;
          selectedId = null;
          draw();
        };
        seg.appendChild(b);
      }
      groupsBox.innerHTML = '';
      const sections = state.sections[mode] || [];
      const groups = new Map();
      for (const sec of sections) {
        const g = L.cookieGroupOf(sec);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(sec);
      }
      const ordered = [...groups.entries()].sort((a, b) =>
        a[0] === 'main' ? -1 : b[0] === 'main' ? 1 : 0
      );
      for (const [groupId, secs] of ordered) {
        const box = el('div', 'cookie-group');
        box.appendChild(
          el(
            'div',
            'cookie-group-head',
            groupId === 'main'
              ? tr('メインと共有')
              : secs.length > 1
                ? tr('共有中')
                : tr('独立')
          )
        );
        const chips = el('div', 'cookie-chips');
        for (const sec of secs) {
          const chip = el(
            'button',
            'cookie-chip' +
              (sec.id === selectedId ? ' selected' : '') +
              (sec.id === 'main' ? ' fixed' : ''),
            sectionDisplayName(sec)
          );
          chip.draggable = sec.id !== 'main';
          chip.title =
            sec.id === 'main'
              ? tr('メインは移動できません')
              : tr('ドラッグ、または選んで移動先の枠を押す');
          chip.ondragstart = (e) => {
            e.dataTransfer.setData('text/plain', sec.id);
            e.dataTransfer.effectAllowed = 'move';
          };
          chip.onclick = (e) => {
            e.stopPropagation();
            if (sec.id === 'main') return;
            selectedId = selectedId === sec.id ? null : sec.id;
            draw();
          };
          chips.appendChild(chip);
        }
        box.appendChild(chips);
        box.ondragover = (e) => {
          e.preventDefault();
          box.classList.add('drop');
        };
        box.ondragleave = () => box.classList.remove('drop');
        box.ondrop = (e) => {
          e.preventDefault();
          box.classList.remove('drop');
          const id = e.dataTransfer.getData('text/plain');
          const sec = sections.find((s) => s.id === id);
          moveSection(sec, groupId);
        };
        box.onclick = () => {
          if (!selectedId) return;
          const sec = sections.find((s) => s.id === selectedId);
          moveSection(sec, groupId);
        };
        groupsBox.appendChild(box);
      }
      const fresh = el(
        'div',
        'cookie-group cookie-group-new',
        tr('＋ 新しいグループ')
      );
      fresh.ondragover = (e) => {
        e.preventDefault();
        fresh.classList.add('drop');
      };
      fresh.ondragleave = () => fresh.classList.remove('drop');
      fresh.ondrop = (e) => {
        e.preventDefault();
        fresh.classList.remove('drop');
        const id = e.dataTransfer.getData('text/plain');
        const sec = sections.find((s) => s.id === id);
        if (sec) moveSection(sec, sec.id);
      };
      fresh.onclick = () => {
        if (!selectedId) return;
        const sec = sections.find((s) => s.id === selectedId);
        if (sec) moveSection(sec, sec.id);
      };
      groupsBox.appendChild(fresh);
    };
    draw();
  });
}

/* ---------- downloads ----------
   The main process owns the actual downloads and pushes every
   state change here. The list dialog shows the current mode's
   downloads only: normal mode has a persistent history, secret /
   temp downloads exist in memory for this session and are never
   written to disk (the dialog says so). */
let downloadsCache = []; // entries for downloadsDialogMode
let downloadsDialogMode = null; // mode while the dialog is open
const downloadStatesSeen = new Map(); // id -> last state (toasts)

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  return (x >= 100 ? Math.round(x) : x.toFixed(1)) + ' ' + units[i];
}

function downloadStateLabel(entry) {
  switch (entry.state) {
    case 'choosing':
      return tr('保存先を選択中');
    case 'progressing': {
      if (entry.total > 0) {
        const pct = Math.min(
          100,
          Math.floor((entry.received * 100) / entry.total)
        );
        return (
          pct +
          '%（' +
          formatBytes(entry.received) +
          ' / ' +
          formatBytes(entry.total) +
          '）'
        );
      }
      return formatBytes(entry.received);
    }
    case 'completed':
      return tr('完了（') + formatBytes(entry.received || entry.total) + '）';
    case 'cancelled':
      return tr('キャンセル');
    case 'interrupted':
      return tr('失敗');
    default:
      return entry.state;
  }
}

function openDownloadsDialog(mode) {
  downloadsDialogMode = mode;
  openDialog(tr('ダウンロード'), (body) => {
    if (mode !== 'normal') {
      body.appendChild(
        el(
          'div',
          'clear-note',
          tr('このモードのダウンロードは履歴に残りません') +
            tr('（このセッション中だけ表示）。')
        )
      );
    }
    const listBox = el('div', 'dl-list');
    listBox.id = 'dl-list';
    body.appendChild(listBox);
    const row = el('div', 'dialog-actions');
    const clear = iconButton(
      '',
      'trash',
      tr('履歴を消去'),
      tr('完了・失敗したダウンロードを一覧から消す')
    );
    clear.onclick = async () => {
      downloadsCache = await api.downloadsClear(mode);
      drawDownloadsList();
    };
    const close = el('button', 'primary', tr('閉じる'));
    close.onclick = () => hidePanel('dialog');
    row.appendChild(clear);
    row.appendChild(close);
    body.appendChild(row);
    drawDownloadsList();
    api
      .downloadsList(mode)
      .then((list) => {
        if (downloadsDialogMode !== mode) return;
        downloadsCache = list;
        drawDownloadsList();
      })
      .catch(() => {});
  });
}

function drawDownloadsList() {
  const listBox = $('#dl-list');
  if (!listBox || $('#dialog').hidden) return;
  listBox.innerHTML = '';
  if (!downloadsCache.length) {
    listBox.appendChild(
      el('div', 'clear-note', tr('まだダウンロードはありません'))
    );
    return;
  }
  for (const entry of downloadsCache) {
    const row = el('div', 'dl-row');
    const main = el('div', 'dl-main');
    const name = el('div', 'dl-name', entry.filename);
    name.title = entry.path || entry.url || entry.filename;
    main.appendChild(name);
    const meta = el(
      'div',
      'dl-meta',
      downloadStateLabel(entry) +
        (entry.startedAt ? '　' + L.formatOpenedTime(entry.startedAt) : '')
    );
    main.appendChild(meta);
    if (entry.state === 'progressing' || entry.state === 'choosing') {
      const bar = el('div', 'dl-bar');
      const fill = el('div', 'dl-bar-fill');
      fill.style.width =
        entry.total > 0
          ? Math.min(100, (entry.received * 100) / entry.total) + '%'
          : '15%';
      bar.appendChild(fill);
      main.appendChild(bar);
    }
    row.appendChild(main);
    const actions = el('div', 'dl-actions');
    if (entry.state === 'progressing' || entry.state === 'choosing') {
      const cancel = iconButton(
        '',
        'x',
        tr('キャンセル'),
        tr('このダウンロードをキャンセル')
      );
      cancel.onclick = () => api.downloadCancel(entry.id);
      actions.appendChild(cancel);
    } else {
      if (entry.state === 'completed' && entry.path) {
        const open = iconButton(
          '',
          'external',
          tr('開く'),
          tr('ダウンロードしたファイルを開く')
        );
        open.onclick = async () => {
          if (!(await api.downloadOpen(entry.id))) {
            showToast(tr('ファイルが見つかりません'));
          }
        };
        const show = iconButton(
          '',
          'folder',
          tr('フォルダ'),
          tr('フォルダで表示')
        );
        show.onclick = async () => {
          if (!(await api.downloadShow(entry.id))) {
            showToast(tr('ファイルが見つかりません'));
          }
        };
        actions.appendChild(open);
        actions.appendChild(show);
      }
      const del = iconButton('', 'trash', '', tr('この履歴を削除'));
      del.onclick = async () => {
        await api.downloadRemove(entry.id);
        downloadsCache = downloadsCache.filter((d) => d.id !== entry.id);
        drawDownloadsList();
      };
      actions.appendChild(del);
    }
    row.appendChild(actions);
    listBox.appendChild(row);
  }
}

/* Push updates from main: keep the open dialog current and toast
   the outcome. Secret / temp entries toast the same way but are
   never persisted (main-process side). */
function onDownloadUpdate(entry) {
  const prev = downloadStatesSeen.get(entry.id);
  downloadStatesSeen.set(entry.id, entry.state);
  if (entry.state === 'completed' && prev !== 'completed') {
    /* entry.mode comes from the partition the download started
       in (main process), so secret/temp downloads stay scoped
       to their mode. The local save path is never included. */
    emitExtEvent('download.completed', entry.mode, null, {
      filename: entry.filename,
      url: entry.url || '',
      totalBytes: entry.total || entry.received || 0,
      state: entry.state
    });
    showToast(tr('ダウンロード完了：') + entry.filename);
  } else if (entry.state === 'interrupted' && prev !== 'interrupted') {
    showToast(tr('ダウンロード失敗：') + entry.filename);
  }
  if (
    downloadsDialogMode === entry.mode &&
    !$('#dialog').hidden &&
    $('#dl-list')
  ) {
    const at = downloadsCache.findIndex((d) => d.id === entry.id);
    if (at >= 0) downloadsCache[at] = entry;
    else downloadsCache.unshift(entry);
    drawDownloadsList();
  }
}

/* Chrome extensions, from the … menu. The user picks a
   folder / zip / CRX explicitly; extensions load in every
   mode and keep their settings across all of them. */
function openExtensionsDialog() {
  openDialog(tr('拡張機能'), (body) => {
    const errorBox = el('div', 'ext-error');
    errorBox.hidden = true;
    body.appendChild(errorBox);
    const listBox = el('div', 'ext-list');
    body.appendChild(listBox);
    const addRow = el('div', 'dialog-actions ext-add-row');
    const addFolder = iconButton(
      '',
      'plus',
      tr('フォルダから追加'),
      tr('manifest.jsonのあるフォルダを選ぶ')
    );
    const addFile = iconButton(
      '',
      'plus',
      tr('zip / CRXから追加'),
      tr('zipまたはCRXファイルを選ぶ')
    );
    addRow.appendChild(addFolder);
    addRow.appendChild(addFile);
    body.appendChild(addRow);
    /* ParadoX Hub: published extensions from the registry.
       入れる downloads + verifies in main, then joins the same
       confirmation screen as a picked file. A failed fetch
       only empties this section. */
    const hubHead = el('div', 'ext-confirm-head');
    setIconLabel(hubHead, 'globe', 'ParadoX Hub');
    body.appendChild(hubHead);
    const hubSearch = document.createElement('input');
    hubSearch.type = 'search';
    hubSearch.className = 'hub-search';
    hubSearch.placeholder = tr('Hubを検索');
    body.appendChild(hubSearch);
    const hubBox = el('div', 'ext-list ext-hub-list');
    body.appendChild(hubBox);
    const closeRow = el('div', 'dialog-actions');
    const close = el('button', 'primary', tr('閉じる'));
    close.onclick = () => hidePanel('dialog');
    closeRow.appendChild(close);
    body.appendChild(closeRow);

    const showError = (message) => {
      errorBox.textContent = message || '';
      errorBox.hidden = !message;
    };

    const draw = (list) => {
      extensionsCache = list;
      renderExtActions();
      listBox.innerHTML = '';
      if (!list.length) {
        listBox.appendChild(
          el('div', 'clear-note', tr('まだ拡張機能はありません'))
        );
        return;
      }
      for (const ext of list) {
        const row = el('div', 'ext-row' + (ext.enabled ? '' : ' off'));
        if (ext.icon) {
          const img = document.createElement('img');
          img.className = 'ext-icon';
          img.src = ext.icon;
          img.alt = '';
          row.appendChild(img);
        } else {
          const span = icon('puzzle');
          span.classList.add('ext-icon');
          row.appendChild(span);
        }
        const main = el('div', 'ext-main');
        main.appendChild(
          el(
            'div',
            'ext-name',
            ext.name + (ext.version ? '  v' + ext.version : '')
          )
        );
        if (ext.description) {
          main.appendChild(el('div', 'ext-desc', ext.description));
        }
        if (ext.warnings && ext.warnings.length) {
          main.appendChild(
            el(
              'div',
              'ext-warn',
              tr('未対応API：') +
                ext.warnings.join('、') +
                tr('（動かない場合があります）')
            )
          );
        }
        if (ext.error) {
          main.appendChild(
            el('div', 'ext-warn', tr('読み込みエラー：') + ext.error)
          );
        }
        row.appendChild(main);
        const controls = el('div', 'ext-controls');
        const toggleLabel = el('label', 'ext-toggle');
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = !!ext.enabled;
        toggle.onchange = async () => {
          toggle.disabled = true;
          const res = await api.extSetEnabled(ext.id, toggle.checked);
          if (!res.ok) showError(res.error);
          draw(res.list);
        };
        toggleLabel.appendChild(toggle);
        toggleLabel.appendChild(el('span', '', tr('有効')));
        controls.appendChild(toggleLabel);
        if (ext.popup) {
          const b = el('button', '', tr('ポップアップ'));
          b.disabled = !ext.enabled;
          b.onclick = async () => {
            const tab = activeTab();
            const res = await api.extOpen(
              ext.id,
              'popup',
              tab ? viewTab(tab) : null
            );
            if (!res.ok) showError(res.error);
          };
          controls.appendChild(b);
        }
        if (ext.options) {
          const b = el('button', '', tr('オプション'));
          b.disabled = !ext.enabled;
          b.onclick = async () => {
            const tab = activeTab();
            const res = await api.extOpen(
              ext.id,
              'options',
              tab ? viewTab(tab) : null
            );
            if (!res.ok) showError(res.error);
          };
          controls.appendChild(b);
        }
        const del = iconButton(
          '',
          'trash',
          tr('削除'),
          tr('この拡張機能を削除')
        );
        del.onclick = async () => {
          const res = await api.extRemove(ext.id);
          if (!res.ok) showError(res.error);
          else showError('');
          draw(res.list);
        };
        controls.appendChild(del);
        row.appendChild(controls);
        listBox.appendChild(row);
      }
    };

    const install = async (kind) => {
      showError('');
      addFolder.disabled = true;
      addFile.disabled = true;
      try {
        const res = await api.extInstall(kind);
        if (res.ok && res.pending) {
          /* Staged only; nothing is enabled until 追加する. */
          openExtensionConfirm(res.pending);
          return;
        }
        if (!res.ok && !res.canceled) {
          showError(tr('追加できませんでした：') + res.error);
        }
        draw(res.list);
      } finally {
        addFolder.disabled = false;
        addFile.disabled = false;
      }
    };
    addFolder.onclick = () => install('folder');
    addFile.onclick = () => install('file');

    const hubRegistryUrl = () =>
      (state.settings && state.settings.hubRegistryUrl) || '';
    /* Hub cards, same shape as Android / the Hub web page:
       photo, big name and a small summary on the surface;
       tapping expands the detail (platforms, audit,
       permissions, install). Install still goes through the
       hash verification + confirmation screen in main. */
    let hubEntries = [];
    const hubExpanded = new Set();
    const PLATFORM_LABELS = {
      windows: 'Windows',
      linux: 'Linux',
      android: 'Android',
      ios: 'iOS'
    };
    const drawHub = () => {
      const query = hubSearch.value.trim().toLowerCase();
      const entries = hubEntries.filter((entry) => {
        if (!query) return true;
        return [entry.name, entry.summary, entry.description, entry.author]
          .filter(Boolean)
          .some((text) => text.toLowerCase().includes(query));
      });
      hubBox.innerHTML = '';
      if (!entries.length) {
        hubBox.appendChild(
          el(
            'div',
            'clear-note',
            query ? tr('見つかりませんでした') : tr('Hubに拡張機能はありません')
          )
        );
        return;
      }
      for (const entry of entries) {
        const card = el('div', 'hub-card');
        const head = el('button', 'hub-card-head');
        head.type = 'button';
        const photo = entry.icon || (entry.screenshots || [])[0];
        if (photo) {
          const img = document.createElement('img');
          img.className = 'hub-card-photo';
          img.src = photo;
          img.alt = '';
          img.loading = 'lazy';
          head.appendChild(img);
        } else {
          const span = icon('puzzle');
          span.classList.add('hub-card-photo', 'hub-card-photo-fallback');
          head.appendChild(span);
        }
        const titles = el('div', 'hub-card-titles');
        titles.appendChild(el('div', 'hub-card-name', entry.name));
        const summary = entry.summary || entry.description;
        if (summary) {
          titles.appendChild(el('div', 'hub-card-summary', summary));
        }
        head.appendChild(titles);
        head.appendChild(
          el('div', 'hub-card-chevron', hubExpanded.has(entry.id) ? '▾' : '▸')
        );
        head.onclick = () => {
          if (hubExpanded.has(entry.id)) hubExpanded.delete(entry.id);
          else hubExpanded.add(entry.id);
          drawHub();
        };
        card.appendChild(head);
        if (hubExpanded.has(entry.id)) {
          const detail = el('div', 'hub-card-detail');
          if (entry.description && entry.description !== summary) {
            detail.appendChild(el('div', 'ext-desc', entry.description));
          }
          const meta = [
            entry.version ? 'v' + entry.version : '',
            entry.author,
            (entry.platforms || [])
              .map((p) => PLATFORM_LABELS[p] || p)
              .join(' / '),
            entry.tier === 'verified' || entry.audit === 'verified'
              ? tr('審査済み')
              : tr('リンクのみ・自己責任'),
            entry.license
          ]
            .filter(Boolean)
            .join(' / ');
          if (meta) detail.appendChild(el('div', 'ext-desc', meta));
          if (entry.permissions && entry.permissions.length) {
            detail.appendChild(
              el('div', 'ext-desc', tr('権限：') + entry.permissions.join(', '))
            );
          }
          if (entry.network) {
            detail.appendChild(
              el('div', 'ext-desc', tr('通信：') + entry.network)
            );
          }
          const controls = el('div', 'dialog-actions hub-card-actions');
          const b = el(
            'button',
            entry.state === 'installed' ? '' : 'primary',
            entry.state === 'installed'
              ? tr('導入済み')
              : entry.state === 'update'
                ? tr('更新')
                : tr('入れる')
          );
          b.disabled = entry.state === 'installed';
          b.onclick = async () => {
            b.disabled = true;
            showError('');
            try {
              const res = await api.extHubInstall(hubRegistryUrl(), entry.id);
              if (res.ok && res.pending) {
                openExtensionConfirm(res.pending);
                return;
              }
              showError(tr('追加できませんでした：') + res.error);
              draw(res.list);
            } catch (_e) {
              showError(tr('追加できませんでした'));
            } finally {
              b.disabled = entry.state === 'installed';
            }
          };
          controls.appendChild(b);
          detail.appendChild(controls);
          card.appendChild(detail);
        }
        hubBox.appendChild(card);
      }
    };
    hubSearch.oninput = () => drawHub();
    const loadHub = async () => {
      hubBox.innerHTML = '';
      hubBox.appendChild(el('div', 'clear-note', tr('読み込み中…')));
      try {
        const res = await api.extHubList(hubRegistryUrl());
        if (res.ok) {
          hubEntries = res.entries || [];
          drawHub();
        } else {
          hubBox.innerHTML = '';
          hubBox.appendChild(
            el('div', 'clear-note', tr('Hubを取得できませんでした'))
          );
        }
      } catch (_e) {
        hubBox.innerHTML = '';
        hubBox.appendChild(
          el('div', 'clear-note', tr('Hubを取得できませんでした'))
        );
      }
    };
    loadHub();

    listBox.appendChild(el('div', 'clear-note', tr('読み込み中…')));
    refreshExtensions()
      .then(draw)
      .catch(() => draw([]));
  });
}

/* Pre-install confirmation: name, permissions (plain labels),
   target sites. Short labels only. 追加する commits in main and
   loads the extension; キャンセル discards the staged copy. */
function openExtensionConfirm(pending) {
  pendingExtToken = pending.token;
  openDialog(tr('拡張機能を追加'), (body) => {
    const row = el('div', 'ext-row');
    if (pending.icon) {
      const img = document.createElement('img');
      img.className = 'ext-icon';
      img.src = pending.icon;
      img.alt = '';
      row.appendChild(img);
    } else {
      const span = icon('puzzle');
      span.classList.add('ext-icon');
      row.appendChild(span);
    }
    const main = el('div', 'ext-main');
    main.appendChild(
      el(
        'div',
        'ext-name',
        pending.name +
          (pending.version ? '  v' + pending.version : '') +
          (pending.isUpdate ? tr('（更新）') : '')
      )
    );
    if (pending.description) {
      main.appendChild(el('div', 'ext-desc', pending.description));
    }
    if (pending.warnings && pending.warnings.length) {
      main.appendChild(
        el(
          'div',
          'ext-warn',
          tr('未対応API：') +
            pending.warnings.join('、') +
            tr('（動かない場合があります）')
        )
      );
    }
    row.appendChild(main);
    body.appendChild(row);

    const section = (iconName, title, items, allLabel) => {
      const head = el('div', 'ext-confirm-head');
      setIconLabel(head, iconName, title);
      body.appendChild(head);
      const list = el('ul', 'ext-confirm-list');
      if (!items.length) {
        list.appendChild(el('li', 'ext-confirm-none', tr('なし')));
      }
      for (const item of items) {
        const li = el(
          'li',
          item.label === allLabel ? 'ext-confirm-all' : '',
          item.label + (item.optional ? tr('（任意）') : '')
        );
        list.appendChild(li);
      }
      body.appendChild(list);
    };
    section('lock', tr('権限'), pending.permissions || [], null);
    section(
      'globe',
      tr('対象サイト'),
      pending.sites || [],
      tr('すべてのサイト')
    );

    const errorBox = el('div', 'ext-error');
    errorBox.hidden = true;
    body.appendChild(errorBox);
    const actions = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    const ok = el('button', 'primary', tr('追加する'));
    cancel.onclick = async () => {
      cancel.disabled = true;
      ok.disabled = true;
      const token = pendingExtToken;
      pendingExtToken = null;
      try {
        await api.extInstallCancel(token);
      } catch (_e) {}
      openExtensionsDialog();
    };
    ok.onclick = async () => {
      cancel.disabled = true;
      ok.disabled = true;
      const token = pendingExtToken;
      pendingExtToken = null;
      let res;
      try {
        res = await api.extInstallConfirm(token);
      } catch (_e) {
        res = { ok: false, error: tr('追加できませんでした') };
      }
      if (res.ok) {
        extensionsCache = res.list;
        renderExtActions();
        openExtensionsDialog();
      } else {
        errorBox.textContent = tr('追加できませんでした：') + res.error;
        errorBox.hidden = false;
        cancel.disabled = false;
        cancel.textContent = tr('閉じる');
        cancel.onclick = () => openExtensionsDialog();
      }
    };
    actions.appendChild(cancel);
    actions.appendChild(ok);
    body.appendChild(actions);
  });
}

function dialogActions(body, okLabel, onOk) {
  const row = el('div', 'dialog-actions');
  const cancel = el('button', '', tr('キャンセル'));
  cancel.onclick = () => hidePanel('dialog');
  const ok = el('button', 'primary', okLabel);
  ok.onclick = () => {
    onOk();
    hidePanel('dialog');
  };
  row.appendChild(cancel);
  row.appendChild(ok);
  body.appendChild(row);
}

/* Retention editor for one worldline node, opened from its
   残り○日 / 永久 badge. Days count from now; 永久 means no expiry.
   Returning goes back to the worldline panel. */
function openRetentionDialog(tab, node) {
  openDialog(tr('保持期間'), (body) => {
    body.appendChild(
      el(
        'div',
        '',
        L.truncateText(
          nodeDisplayTitle(node) || L.shortUrlLabel(node.url, 26),
          28
        )
      )
    );
    const wrap = el('div', 'retention');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '30';
    slider.step = '1';
    const number = document.createElement('input');
    number.type = 'number';
    number.min = '0';
    number.max = '365';
    const expiry = L.nodeExpiry(node);
    const currentDays =
      node.retentionDays != null
        ? node.retentionDays
        : expiry
          ? Math.max(0, Math.round((expiry - Date.now()) / L.DAY_MS))
          : 3;
    slider.value = String(Math.min(30, currentDays));
    number.value = String(currentDays);
    slider.oninput = () => {
      number.value = slider.value;
    };
    number.onchange = () => {
      const days = Math.max(0, Number(number.value) || 0);
      number.value = String(days);
      slider.value = String(Math.min(30, days));
    };
    wrap.appendChild(el('span', '', tr('今日中')));
    wrap.appendChild(slider);
    wrap.appendChild(el('span', '', tr('30日')));
    wrap.appendChild(number);
    wrap.appendChild(el('span', '', tr('日')));
    body.appendChild(wrap);
    const permLabel = el('label', 'retention-permanent');
    const perm = document.createElement('input');
    perm.type = 'checkbox';
    perm.checked = !!node.permanent;
    const syncPerm = () => {
      slider.disabled = perm.checked;
      number.disabled = perm.checked;
    };
    perm.onchange = syncPerm;
    syncPerm();
    permLabel.appendChild(perm);
    permLabel.appendChild(el('span', '', tr('永久')));
    body.appendChild(permLabel);
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => showPanel('worldline-panel');
    const ok = el('button', 'primary', tr('保存'));
    ok.onclick = () => {
      if (perm.checked) {
        node.permanent = true;
        node.retentionDays = null;
        node.retentionSetAt = null;
      } else {
        node.permanent = false;
        node.retentionDays = Math.max(0, Number(number.value) || 0);
        node.retentionSetAt = Date.now();
      }
      render();
      showPanel('worldline-panel');
    };
    row.appendChild(cancel);
    row.appendChild(ok);
    body.appendChild(row);
  });
}

/* Home ＋ tile: choose bookmark or widget (the … menu no
   longer carries either entry). */
function openAddTileDialog() {
  openDialog(tr('追加'), (body) => {
    const bm = iconButton(
      'primary-wide',
      'star',
      tr('ブックマーク'),
      tr('ブックマークを追加')
    );
    bm.onclick = () => openBookmarkDialog();
    body.appendChild(bm);
    const wg = iconButton(
      'primary-wide',
      'grid',
      tr('ウィジェット'),
      tr('ウィジェットを追加')
    );
    wg.onclick = () => {
      hidePanel('dialog');
      openWidgetGallery();
    };
    body.appendChild(wg);
  });
}

function openBookmarkDialog() {
  const tab = activeTab();
  const node = currentNode(tab);
  const onWebPage = tab && node && node.url !== HOME;
  openDialog(tr('ブックマーク'), (body) => {
    if (onWebPage) {
      const cur = iconButton(
        'primary-wide',
        'plus',
        L.truncateText(node.title || node.url, 28),
        tr('現在のページを追加')
      );
      cur.onclick = async () => {
        hidePanel('dialog');
        await addBookmark();
      };
      body.appendChild(cur);
    }
    body.appendChild(el('label', '', 'URL'));
    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.placeholder = 'https://example.com/';
    body.appendChild(urlInput);
    body.appendChild(el('label', '', tr('名前')));
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    body.appendChild(titleInput);
    dialogActions(body, tr('追加'), () => {
      const url = normalizeAddress(urlInput.value);
      if (!url) return;
      if (state.bookmarks.some((b) => b.url === url)) return;
      let title = titleInput.value.trim();
      if (!title) {
        try {
          title = new URL(url).host;
        } catch (_e) {
          title = url;
        }
      }
      const bm = {
        id: L.uid('bm'),
        title,
        url,
        color: null,
        wide: state.bookmarks.length % 3 === 0
      };
      state.bookmarks.push(bm);
      emitExtEvent('bookmark.added', state.mode, null, bookmarkPayload(bm));
      render();
    });
    setTimeout(() => urlInput.focus(), 0);
  });
}

async function addBookmark() {
  const tab = activeTab();
  const node = currentNode(tab);
  if (!tab || !node || node.url === HOME) return false;
  if (state.bookmarks.some((b) => b.url === node.url)) return false;
  const meta = await api.pageMeta(tab.id);
  const title = (meta && meta.title) || node.title || node.url;
  const bm = {
    id: L.uid('bm'),
    title,
    url: node.url,
    color: meta && Array.isArray(meta.iconColor) ? meta.iconColor : null,
    wide: state.bookmarks.length % 3 === 0
  };
  state.bookmarks.push(bm);
  emitExtEvent('bookmark.added', tab.mode, null, bookmarkPayload(bm));
  render();
  return true;
}

/* Star button: toggles the bookmark, with the filled star, colour,
   a pop animation and a toast so the state is obvious. */
async function toggleBookmark() {
  const tab = activeTab();
  const node = currentNode(tab);
  if (!tab || !node || node.url === HOME) return;
  const star = $('#btn-bookmark');
  star.classList.remove('pop');
  void star.offsetWidth;
  star.classList.add('pop');
  const existing = state.bookmarks.find((b) => b.url === node.url);
  if (existing) {
    state.bookmarks = state.bookmarks.filter((b) => b.id !== existing.id);
    emitExtEvent('bookmark.removed', tab.mode, null, bookmarkPayload(existing));
    render();
    showToast(tr('ブックマーク解除'));
  } else if (await addBookmark()) {
    showToast(tr('ブックマークに追加しました'));
  }
}

async function saveToLibrary() {
  const tab = activeTab();
  const node = currentNode(tab);
  if (!tab || !node || node.url === HOME) return;
  /* Library tag hook: extensions with paradoxLibraryTags may
     supply the page's tags; they prefill the memo as a
     "#tag" line the user can see and edit before saving.
     Failure (or no such extension) keeps the old behaviour. */
  const [meta, tags] = await Promise.all([
    api.pageMeta(tab.id),
    (typeof api.libraryTags === 'function'
      ? api.libraryTags(tab.id)
      : Promise.resolve([])
    ).catch(() => [])
  ]);
  const existing = state.library.find((x) => x.url === node.url);
  openDialog(tr('書庫'), (body) => {
    body.appendChild(
      el('div', '', (meta && meta.title) || node.title || node.url)
    );
    body.appendChild(el('div', 'lib-url', node.url));
    const secLabel = el('label', '', tr('セクション'));
    const secInput = document.createElement('input');
    secInput.title = tr('/で分割（例：開発/ブラウザ）');
    secInput.type = 'text';
    secInput.value = existing ? existing.sectionPath || '' : '';
    const memoLabel = el('label', '', tr('メモ'));
    const memoInput = document.createElement('textarea');
    memoInput.rows = 3;
    memoInput.value = L.appendTagsToMemo(
      existing ? existing.memo || '' : '',
      Array.isArray(tags) ? tags : []
    );
    body.append(secLabel, secInput, memoLabel, memoInput);
    dialogActions(body, tr('保存'), () => {
      const item = existing || { id: L.uid('lib'), savedAt: Date.now() };
      item.title = (meta && meta.title) || node.title || node.url;
      item.url = node.url;
      item.description = (meta && meta.description) || '';
      item.sectionPath = secInput.value.trim();
      item.memo = memoInput.value;
      if (!existing) state.library.push(item);
      emitExtEvent(
        existing ? 'library.updated' : 'library.saved',
        tab.mode,
        tab.id,
        { ...libraryItemPayload(item), mode: tab.mode }
      );
      render();
    });
  });
}

/* ---------- passwords (Hello / PIN vault, normal mode only) ---------- */

function pinDialog(title, hint, onPin) {
  openDialog(title, (body) => {
    body.appendChild(el('div', '', hint));
    const input = document.createElement('input');
    input.type = 'password';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.placeholder = 'PIN';
    body.appendChild(input);
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => hidePanel('dialog');
    const ok = el('button', 'primary', 'OK');
    const submit = async () => {
      const pin = input.value.trim();
      input.value = '';
      await onPin(pin);
    };
    ok.onclick = submit;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    row.append(cancel, ok);
    body.appendChild(row);
    setTimeout(() => input.focus(), 0);
  });
}

/* Offer Windows Hello on Windows unconditionally: gating the
   button (or the attempt) on CheckAvailability meant the prompt
   was never even requested when availability reported anything
   else. Failures show their reason in the dialog instead. */
function helloAvailable(_status) {
  return api.platform === 'win32';
}

/* Reportable failure detail (result / availability / debug lines /
   exit code / stderr), shown inside the Hello dialog so the user
   can relay it without opening paradox.log. */
function helloErrorDetail(body, res) {
  if (!res) return;
  const lines = [tr('結果: ') + (res.result || res.error || tr('不明'))];
  if (res.availability) lines.push('availability: ' + res.availability);
  for (const line of res.debug || []) lines.push(line);
  if (res.exitCode != null) lines.push('exit: ' + res.exitCode);
  if (res.stderr) lines.push('stderr: ' + res.stderr);
  const box = el('div', 'hello-error-detail', lines.join('\n'));
  body.appendChild(box);
}

function helloErrorToast(res) {
  if (res && res.result === 'Canceled') {
    showToast(tr('キャンセルしました'));
  } else if (
    res &&
    (res.error === 'hello-unavailable' ||
      res.result === 'NotConfiguredForUser' ||
      res.result === 'DeviceNotPresent')
  ) {
    showToast(tr('Windows Hello不可'));
  } else {
    showToast(tr('解錠できませんでした'));
  }
}

/* First-time setup on Windows: Windows Hello (Windows PIN /
   biometrics) is the primary unlock; the app PIN is the fallback
   for environments where Hello is unavailable. */
function helloSetupDialog(onReady, errorRes) {
  openDialog('Windows Hello', (body) => {
    body.appendChild(el('div', '', tr('WindowsのPIN／生体認証で解錠')));
    helloErrorDetail(body, errorRes);
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => hidePanel('dialog');
    const pinBtn = iconButton(
      '',
      'lock',
      tr('アプリPIN'),
      tr('アプリ専用PINで設定')
    );
    pinBtn.onclick = () => pinSetupDialog(onReady);
    const helloBtn = iconButton(
      'primary',
      'key',
      tr('Helloで設定'),
      tr('Windows Helloで設定する')
    );
    helloBtn.onclick = async () => {
      helloBtn.disabled = true;
      setIconLabel(helloBtn, 'key', tr('確認中…'));
      showToast(tr('Windows Hello確認中…'));
      const res = await api.pwSetupHello();
      if (res.ok) {
        hidePanel('dialog');
        showToast(tr('Hello解錠を設定'));
        onReady();
      } else {
        helloErrorToast(res);
        helloSetupDialog(onReady, res);
      }
    };
    row.append(cancel, pinBtn, helloBtn);
    body.appendChild(row);
  });
}

function pinSetupDialog(onReady) {
  pinDialog(
    tr('アプリPIN設定'),
    tr('全サイト共通、PINは1つだけ。WindowsのPINとは別。忘れると復元不可。'),
    async (pin) => {
      if (!/^\d{4,12}$/.test(pin)) {
        showToast(tr('PINは数字4〜12桁'));
        return;
      }
      const res = await api.pwSetup(pin);
      if (res.ok) {
        hidePanel('dialog');
        onReady();
      } else showToast(tr('PIN設定不可'));
    }
  );
}

function helloUnlockDialog(status, onReady, errorRes) {
  openDialog('Windows Hello', (body) => {
    body.appendChild(el('div', '', tr('WindowsのPIN／生体認証で解錠')));
    helloErrorDetail(body, errorRes);
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => hidePanel('dialog');
    row.appendChild(cancel);
    if (status.hasPin) {
      const pinBtn = iconButton(
        '',
        'lock',
        tr('アプリPIN'),
        tr('アプリ専用PINで解錠')
      );
      pinBtn.onclick = () => pinUnlockDialog(status, onReady);
      row.appendChild(pinBtn);
    }
    const helloBtn = iconButton(
      'primary',
      'key',
      tr('Helloで解錠'),
      tr('Windows Helloで解錠')
    );
    helloBtn.onclick = async () => {
      helloBtn.disabled = true;
      setIconLabel(helloBtn, 'key', tr('確認中…'));
      showToast(tr('Windows Hello確認中…'));
      const res = await api.pwUnlockHello();
      if (res.ok) {
        hidePanel('dialog');
        onReady();
      } else {
        helloErrorToast(res);
        helloUnlockDialog(status, onReady, res);
      }
    };
    row.appendChild(helloBtn);
    body.appendChild(row);
  });
}

function pinUnlockDialog(status, onReady) {
  pinDialog(tr('アプリPIN'), '', async (pin) => {
    const res = await api.pwUnlock(pin);
    if (res.ok) {
      hidePanel('dialog');
      /* One-time hint: an existing PIN vault on Windows can be
           migrated to Hello unlock from the password manager. */
      if (
        helloAvailable(status) &&
        !status.hasHello &&
        !localStorage.getItem('paradox-hello-hint')
      ) {
        localStorage.setItem('paradox-hello-hint', '1');
        showToast(tr('メニュー→パスワードでHello解錠可'));
      }
      onReady();
    } else if (res.error === 'rate-limited') {
      showToast(tr('試行過多。少し待って'));
    } else showToast(tr('PINが違います'));
  });
}

/* Ensure the vault exists and is unlocked, prompting for Windows
   Hello or PIN setup/entry as needed. Calls onReady only when
   unlocked. */
async function ensureVaultUnlocked(onReady) {
  const status = await api.pwStatus();
  if (status.unlocked) {
    onReady();
    return;
  }
  if (!status.configured) {
    if (helloAvailable(status)) helloSetupDialog(onReady);
    else pinSetupDialog(onReady);
    return;
  }
  if (api.platform === 'win32' && status.hasHello) {
    helloUnlockDialog(status, onReady);
  } else {
    pinUnlockDialog(status, onReady);
  }
}

async function autofillLogin(tab) {
  const node = currentNode(tab);
  if (!tab || tab.mode !== 'normal' || !node || node.url === HOME) {
    showToast(tr('通常モードのみ'));
    return;
  }
  let origin = null;
  try {
    origin = new URL(node.url).origin;
  } catch (_e) {
    /* ignore */
  }
  if (!origin) return;
  ensureVaultUnlocked(async () => {
    const matches = await api.pwMatching(origin);
    if (!matches || !matches.length) {
      showToast(tr('保存済みなし'));
      return;
    }
    const fill = async (entryId) => {
      const res = await api.pwFill(tab.id, entryId);
      showToast(res.ok ? tr('自動入力') : tr('入力欄なし'));
    };
    if (matches.length === 1) {
      fill(matches[0].id);
      return;
    }
    openDialog(tr('アカウント'), (body) => {
      for (const m of matches) {
        const b = el(
          'button',
          'primary-wide',
          m.username || tr('(ユーザー名なし)')
        );
        b.onclick = () => {
          hidePanel('dialog');
          fill(m.id);
        };
        body.appendChild(b);
      }
    });
  });
}

function openPasswordManager(errorRes, tab) {
  ensureVaultUnlocked(async () => {
    const entries = await api.pwList();
    const status = await api.pwStatus();
    openDialog(tr('パスワード'), (body) => {
      helloErrorDetail(body, errorRes);
      const node = tab ? currentNode(tab) : null;
      if (tab && tab.mode === 'normal' && node && node.url !== HOME) {
        let origin = null;
        try {
          origin = new URL(node.url).origin;
        } catch (_e) {
          /* ignore */
        }
        if (origin) {
          const fillBtn = iconButton(
            'primary-wide',
            'key',
            tr('このサイトで自動入力'),
            origin + tr(' のログイン情報を自動入力')
          );
          fillBtn.onclick = () => {
            hidePanel('dialog');
            autofillLogin(tab);
          };
          body.appendChild(fillBtn);
        }
      }
      if (
        api.platform === 'win32' &&
        !status.hasHello &&
        helloAvailable(status)
      ) {
        const b = iconButton(
          'primary-wide',
          'key',
          tr('Hello解錠を有効化'),
          tr('Windows Helloで解錠できるようにする')
        );
        b.onclick = async () => {
          b.disabled = true;
          setIconLabel(b, 'key', tr('確認中…'));
          showToast(tr('Windows Hello確認中…'));
          const res = await api.pwEnableHello();
          if (res.ok) {
            showToast(tr('Hello解錠を有効化'));
            openPasswordManager(null, tab);
          } else {
            helloErrorToast(res);
            openPasswordManager(res, tab);
          }
        };
        body.appendChild(b);
      }
      if (!status.hasPin) {
        const b = iconButton(
          'primary-wide',
          'lock',
          tr('予備PIN'),
          tr('予備のアプリ専用PINを設定')
        );
        b.onclick = () => {
          pinDialog(
            tr('予備PIN'),
            tr('Hello不可時の予備。WindowsのPINとは別。'),
            async (pin) => {
              if (!/^\d{4,12}$/.test(pin)) {
                showToast(tr('PINは数字4〜12桁'));
                return;
              }
              const res = await api.pwAddPin(pin);
              if (res.ok) {
                showToast(tr('予備PINを設定'));
                openPasswordManager(null, tab);
              } else showToast(tr('PIN設定不可'));
            }
          );
        };
        body.appendChild(b);
      }
      if (!entries || !entries.length) {
        body.appendChild(el('div', '', tr('保存済みなし')));
      }
      for (const entry of entries || []) {
        const row = el('div', 'pw-row');
        row.appendChild(el('span', '', entry.origin));
        row.appendChild(el('span', 'lib-url', entry.username));
        const del = iconButton('', 'trash', '', tr('削除'));
        del.onclick = async () => {
          await api.pwDelete(entry.id);
          openPasswordManager(null, tab);
        };
        row.appendChild(del);
        body.appendChild(row);
      }
      body.appendChild(el('label', '', 'URL'));
      const urlInput = document.createElement('input');
      urlInput.type = 'text';
      urlInput.placeholder = 'https://example.com/';
      body.appendChild(urlInput);
      body.appendChild(el('label', '', tr('アドレス')));
      const userInput = document.createElement('input');
      userInput.type = 'text';
      body.appendChild(userInput);
      body.appendChild(el('label', '', tr('パスワード')));
      const pwInput = document.createElement('input');
      pwInput.type = 'password';
      body.appendChild(pwInput);
      const row = el('div', 'dialog-actions');
      const lock = iconButton('', 'lock', tr('ロック'), tr('今すぐロック'));
      lock.onclick = async () => {
        await api.pwLock();
        hidePanel('dialog');
        showToast(tr('ロック'));
      };
      const add = iconButton('primary', 'plus', tr('追加'), tr('手動で追加'));
      add.onclick = async () => {
        let origin = null;
        try {
          origin = new URL(normalizeAddress(urlInput.value)).origin;
        } catch (_e) {
          /* ignore */
        }
        if (!origin || !pwInput.value) {
          showToast(tr('URLとパスワード必須'));
          return;
        }
        await api.pwSave(origin, userInput.value.trim(), pwInput.value);
        pwInput.value = '';
        showToast(tr('保存'));
        openPasswordManager(null, tab);
      };
      row.append(lock, add);
      body.appendChild(row);
    });
  });
}

/* A login form was submitted in a normal-mode tab: offer to save. */
function offerSaveCredential(offer) {
  const tab = tabById(offer.tabId);
  if (!tab || tab.mode !== 'normal') return;
  openDialog(tr('ログイン保存？'), (body) => {
    body.appendChild(el('div', '', offer.origin));
    body.appendChild(el('div', 'lib-url', offer.username || ''));
    const row = el('div', 'dialog-actions');
    const no = iconButton('', 'x', tr('保存しない'));
    no.onclick = () => hidePanel('dialog');
    const yes = iconButton('primary', 'check', tr('保存'));
    yes.onclick = () => {
      hidePanel('dialog');
      ensureVaultUnlocked(async () => {
        const res = await api.pwSave(
          offer.origin,
          offer.username,
          offer.password
        );
        showToast(res.ok ? tr('ログイン保存') : tr('保存不可'));
      });
    };
    row.append(no, yes);
    body.appendChild(row);
  });
}

function normalizeAddress(text) {
  const t = text.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[^\s]+\.[^\s]{2,}(\/\S*)?$/.test(t)) return 'https://' + t;
  const s = state && state.settings ? state.settings : {};
  return L.searchUrl(s.searchEngine, s.searchCustomUrl, t);
}

/* ---------- address-bar / home-search suggestions ----------
   Local candidates (bookmarks, library, history) appear instantly;
   The chosen engine's search suggestions merge in after a short
   debounce (engines without a suggestion endpoint get local
   candidates only).
   Secret mode gets neither history-derived candidates nor remote
   suggestions (typed text never leaves the app there). The home
   search field shares this exact machinery and rules; only the
   input element and dropdown box differ (suggestInput/suggestBox). */

let suggestItems = [];
let suggestIndex = -1;
let suggestTimer = null;
let suggestSeq = 0;
let suggestTyped = '';
let suggestInput = null; // input the dropdown is attached to
let suggestBox = null; // its dropdown element

const SUGGEST_KIND_LABELS = {
  bookmark: 'ブックマーク',
  library: '書庫',
  history: '履歴',
  search: '検索'
};

function localSuggestions(query) {
  const items = [];
  for (const bm of state.bookmarks) {
    items.push({ kind: 'bookmark', title: bm.title, url: bm.url });
  }
  for (const item of state.library) {
    items.push({
      kind: 'library',
      title: item.title || item.url,
      url: item.url,
      sub: [item.sectionPath, item.memo].filter(Boolean).join(' ')
    });
  }
  for (const tab of state.tabs) {
    if (tab.mode === 'secret') continue;
    for (const node of Object.values(tab.nodes)) {
      if (node.url === HOME) continue;
      items.push({
        kind: 'history',
        title: node.title || node.url,
        url: node.url
      });
    }
  }
  return L.suggestMatches(query, items, {
    includeHistory: state.mode !== 'secret',
    limit: 6
  });
}

function renderSuggest() {
  const box = suggestBox || $('#suggest');
  box.innerHTML = '';
  if (!suggestItems.length) {
    box.hidden = true;
    syncVisibility();
    return;
  }
  suggestItems.forEach((item, i) => {
    const row = el('div', 'suggest-item' + (i === suggestIndex ? ' on' : ''));
    const kind = el('span', 'suggest-kind');
    kind.title = tr(SUGGEST_KIND_LABELS[item.kind] || '');
    kind.appendChild(
      icon(
        {
          bookmark: 'star',
          library: 'book',
          history: 'clock',
          search: 'search'
        }[item.kind] || 'search'
      )
    );
    row.appendChild(kind);
    row.appendChild(el('span', 'suggest-title', item.title));
    if (item.url) {
      let shown = item.url;
      try {
        shown = decodeURI(shown);
      } catch (_e) {
        /* keep raw */
      }
      row.appendChild(el('span', 'suggest-url', shown));
    }
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      pickSuggest(i);
    });
    row.addEventListener('mousemove', () => {
      if (suggestIndex !== i) {
        suggestIndex = i;
        renderSuggest();
      }
    });
    box.appendChild(row);
  });
  box.hidden = false;
  syncVisibility();
}

function hideSuggest() {
  suggestItems = [];
  suggestIndex = -1;
  clearTimeout(suggestTimer);
  for (const box of [$('#suggest'), $('#home-suggest')]) {
    if (box) box.hidden = true;
  }
  syncVisibility();
}

function pickSuggest(index) {
  const item = suggestItems[index];
  const tab = activeTab();
  hideSuggest();
  if (!item || !tab) {
    syncVisibility();
    return;
  }
  const url = item.url || normalizeAddress(item.title);
  if (url) {
    if (item.kind === 'search') recordSearch(tab, item.title);
    navigateTab(tab, url);
    if (suggestInput) {
      if (suggestInput.id === 'home-search-input') suggestInput.value = '';
      suggestInput.blur();
    }
  }
  syncVisibility();
}

function updateSuggest(input, box) {
  const addr = input || $('#address');
  suggestInput = addr;
  suggestBox = box || $('#suggest');
  const query = addr.value.trim();
  suggestTyped = addr.value;
  suggestIndex = -1;
  clearTimeout(suggestTimer);
  if (!query) {
    hideSuggest();
    syncVisibility();
    return;
  }
  const local = localSuggestions(query);
  suggestItems = local;
  renderSuggest();
  if (state.mode === 'secret' || L.looksLikeUrl(query)) return;
  const engine = L.searchEngineById(settings().searchEngine);
  if (!engine.suggest) return; // local candidates only
  const seq = ++suggestSeq;
  suggestTimer = setTimeout(async () => {
    const remote = await api.suggest(query, engine.id).catch(() => []);
    if (seq !== suggestSeq) return;
    if (!suggestInput || suggestInput.value.trim() !== query) return;
    const searchItems = (remote || [])
      .filter((s) => s.toLowerCase() !== query.toLowerCase())
      .map((s) => ({ kind: 'search', title: s }));
    suggestItems = local.concat(searchItems).slice(0, 9);
    suggestIndex = -1;
    renderSuggest();
  }, 200);
}

function moveSuggest(delta) {
  if (!suggestItems.length) return;
  const addr = suggestInput || $('#address');
  suggestIndex += delta;
  if (suggestIndex >= suggestItems.length) suggestIndex = -1;
  if (suggestIndex < -1) suggestIndex = suggestItems.length - 1;
  addr.value =
    suggestIndex >= 0 ? suggestItems[suggestIndex].title : suggestTyped;
  renderSuggest();
}

/* ---------- history clearing ---------- */

function openClearHistoryDialog() {
  openDialog(tr('履歴削除'), (body) => {
    const periods = [
      ['hour', tr('直近1時間')],
      ['today', tr('今日')],
      ['all', tr('全期間')]
    ];
    let period = 'hour';
    const periodRow = el('div', 'clear-periods');
    const periodBtns = periods.map(([value, label]) => {
      const b = el(
        'button',
        'clear-period' + (value === period ? ' on' : ''),
        label
      );
      b.onclick = () => {
        period = value;
        periodBtns.forEach((x) => x.classList.toggle('on', x === b));
      };
      periodRow.appendChild(b);
      return b;
    });
    body.appendChild(periodRow);
    const targets = [
      ['tree', 'tree', tr('ツリー'), true],
      ['history', 'clock', tr('閲覧履歴'), true],
      ['cache', 'grid', tr('キャッシュ'), false],
      ['cookies', 'key', 'Cookie', false]
    ];
    const checks = {};
    for (const [key, iconName, label, on] of targets) {
      const row = el('label', 'clear-target');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = on;
      checks[key] = box;
      const lab = el('span', 'clear-target-label');
      setIconLabel(lab, iconName, label);
      row.append(box, lab);
      body.appendChild(row);
    }
    body.appendChild(el('div', 'clear-note', tr('キャッシュ・Cookieは全期間')));
    const row = el('div', 'dialog-actions');
    const cancel = el('button', '', tr('キャンセル'));
    cancel.onclick = () => hidePanel('dialog');
    const del = iconButton('primary', 'trash', tr('削除'));
    del.onclick = async () => {
      const now = Date.now();
      const since =
        period === 'hour'
          ? now - 60 * 60 * 1000
          : period === 'today'
            ? new Date().setHours(0, 0, 0, 0)
            : 0;
      if (checks.tree.checked) {
        for (const tab of state.tabs) {
          L.clearTreeHistory(tab.nodes, tab.rootId, tab.currentNodeId, since);
        }
      }
      /* Every section's storage in every mode, plus any legacy
         per-tab temp partitions left from before grouping. */
      const partitions = [];
      for (const mode of ['normal', 'secret', 'temp']) {
        for (const sec of state.sections[mode] || []) {
          partitions.push(
            L.sectionPartition(mode, sec.id, L.cookieGroupOf(sec))
          );
        }
      }
      for (const tab of state.tabs) {
        if (tab.mode === 'temp') {
          partitions.push(L.legacyTempPartition(tab.id));
        }
      }
      await api.clearBrowsingData({
        partitions,
        cache: checks.cache.checked,
        cookies: checks.cookies.checked,
        history: checks.history.checked
      });
      /* Favicons are browsing-derived cache: they go with the
         history / cache deletion, persistent and session alike. */
      if (checks.history.checked || checks.cache.checked) {
        state.favicons = {};
        sessionFavicons.clear();
      }
      if (checks.history.checked) state.pageHistory = [];
      hidePanel('dialog');
      render();
      showToast(tr('削除しました'));
    };
    row.append(cancel, del);
    body.appendChild(row);
  });
}

/* Internal search-term data for suggestions, normal mode only.
   Not shown as a history list (that is page history above).
   Secret and temp searches are never recorded. */
function recordSearch(tab, rawText) {
  if (!tab || tab.mode !== 'normal') return;
  const q = String(rawText || '').trim();
  if (!q) return;
  if (L.looksLikeUrl(q)) return;
  if (!Array.isArray(state.searchHistory)) state.searchHistory = [];
  state.searchHistory = state.searchHistory.filter((h) => h.q !== q);
  state.searchHistory.unshift({ q, at: Date.now() });
  state.searchHistory = state.searchHistory.slice(0, 100);
  save();
}

/* Page history: pages opened in normal mode only (secret/temp
   never recorded). This is the only user-visible history list;
   search terms are kept separately as internal suggest data
   (state.searchHistory) and are not shown anywhere. */
function recordPageHistory(tab, url, title, description) {
  if (!tab || tab.mode !== 'normal') return;
  if (!url || url === HOME || !/^https?:\/\//i.test(url)) return;
  if (!Array.isArray(state.pageHistory)) state.pageHistory = [];
  const prev = state.pageHistory.find((h) => h.url === url);
  state.pageHistory = state.pageHistory.filter((h) => h.url !== url);
  state.pageHistory.unshift({
    url,
    title: title || (prev && prev.title) || '',
    /* Page summary (meta description), when the page has one;
       kept across revisits until a fresh one is fetched. */
    description: String(description || (prev && prev.description) || '').slice(
      0,
      300
    ),
    at: Date.now()
  });
  state.pageHistory = state.pageHistory.slice(0, 500);
}

/* Once a normal-mode page settles, pick up its summary for the
   history list. Pages without one simply show no summary. */
async function refreshHistorySummary(tab) {
  if (!tab || tab.mode !== 'normal' || !api.pageMeta) return;
  const cur = currentNode(tab);
  if (!cur || cur.url === HOME) return;
  const meta = await api.pageMeta(tab.id).catch(() => null);
  if (!meta || !meta.description) return;
  const now = currentNode(tab);
  if (!now || now.url !== cur.url) return;
  recordPageHistory(tab, cur.url, meta.title || cur.title, meta.description);
  save();
}

function openPageHistoryDialog(tab) {
  openDialog(tr('履歴'), (body) => {
    const list = Array.isArray(state.pageHistory) ? state.pageHistory : [];
    /* History and history clearing live in one place: the
       clearing dialog (period x tree/history/cache/Cookie) is
       reached from here, not from a separate menu entry. */
    const clearRow = el('div', 'dialog-actions');
    const clearBtn = iconButton(
      '',
      'trash',
      tr('履歴削除'),
      tr('履歴・キャッシュ・Cookieを削除')
    );
    clearBtn.onclick = () => openClearHistoryDialog();
    clearRow.appendChild(clearBtn);
    body.appendChild(clearRow);
    if (!list.length) {
      body.appendChild(el('div', '', tr('履歴なし')));
      return;
    }
    for (const item of list) {
      const row = el('div', 'pw-row');
      const run = el('button', 'search-history-q', item.title || item.url);
      run.title = item.url;
      run.onclick = () => {
        hidePanel('dialog');
        const target =
          tab && tabById(tab.id) && tab.mode === 'normal' ? tab : activeTab();
        if (target) navigateTab(target, item.url);
      };
      const main = el('div', 'history-main');
      main.appendChild(run);
      if (item.description) {
        main.appendChild(el('div', 'history-summary', item.description));
      }
      main.appendChild(
        el('div', 'lib-url', item.url + ' · ' + L.formatOpenedTime(item.at))
      );
      row.appendChild(main);
      const del = iconButton('', 'trash', '', tr('この履歴を削除'));
      del.onclick = () => {
        state.pageHistory = state.pageHistory.filter((h) => h !== item);
        save();
        openPageHistoryDialog(tab);
      };
      row.appendChild(del);
      body.appendChild(row);
    }
    const row = el('div', 'dialog-actions');
    const clear = iconButton('', 'trash', tr('全削除'), tr('履歴を全て削除'));
    clear.onclick = () => {
      state.pageHistory = [];
      save();
      openPageHistoryDialog(tab);
    };
    row.appendChild(clear);
    body.appendChild(row);
  });
}

/* Shortcut settings: one primary combo per action, changeable
   here. While capturing, main-process dispatch is paused
   (api.setShortcuts capture flag) so the pressed combo reaches
   this dialog. A combo already used by another action is
   rejected with the conflicting action named. Fixed aliases
   (F5, Ctrl+K, Ctrl+N, Ctrl+1〜9 等) keep working. */
function openShortcutsDialog() {
  if (!state.shortcuts || typeof state.shortcuts !== 'object') {
    state.shortcuts = {};
  }
  const applyShortcuts = () => {
    if (api.setShortcuts) api.setShortcuts(state.shortcuts, false);
    save();
  };
  openDialog(tr('ショートカット'), (body) => {
    body.appendChild(
      el(
        'div',
        'lib-url',
        tr('「変更」を押してキーを入力。Escで取消。') +
          tr(
            'Ctrl+1〜9（タブ選択）、F5、Tab（ミニツリー）、Alt（ブックマークバー）は固定。'
          )
      )
    );
    const table = el('div', 'shortcut-list');
    const eff = L.effectiveShortcuts(state.shortcuts);
    const labels = {};
    for (const [action, label] of L.SHORTCUT_ACTIONS) {
      labels[action] = label;
    }
    for (const [action, label, defaultCombo] of L.SHORTCUT_ACTIONS) {
      const row = el('div', 'shortcut-row');
      const kbd = el('kbd', '', L.shortcutLabel(eff[action]));
      if (eff[action] !== defaultCombo) kbd.classList.add('changed');
      row.appendChild(kbd);
      row.appendChild(el('span', 'shortcut-label', tr(label)));
      const change = el('button', 'shortcut-btn', tr('変更'));
      change.onclick = () => {
        change.textContent = tr('キー入力…');
        change.disabled = true;
        if (api.setShortcuts) api.setShortcuts(state.shortcuts, true);
        const onKey = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;
          document.removeEventListener('keydown', onKey, true);
          if (api.setShortcuts) {
            api.setShortcuts(state.shortcuts, false);
          }
          if (e.key === 'Escape') {
            openShortcutsDialog();
            return;
          }
          const combo = L.comboFromInput({
            key: e.key,
            code: e.code,
            control: e.ctrlKey,
            meta: e.metaKey,
            alt: e.altKey,
            shift: e.shiftKey
          });
          if (!combo) {
            openShortcutsDialog();
            return;
          }
          const conflict = L.shortcutConflict(state.shortcuts, action, combo);
          if (conflict) {
            showToast(
              L.shortcutLabel(combo) +
                tr('は「') +
                tr(labels[conflict]) +
                tr('」と競合')
            );
            openShortcutsDialog();
            return;
          }
          if (combo === defaultCombo) delete state.shortcuts[action];
          else state.shortcuts[action] = combo;
          applyShortcuts();
          openShortcutsDialog();
        };
        document.addEventListener('keydown', onKey, true);
      };
      row.appendChild(change);
      if (eff[action] !== defaultCombo) {
        const reset = el('button', 'shortcut-btn', tr('戻す'));
        reset.title =
          tr('既定（') + L.shortcutLabel(defaultCombo) + tr('）に戻す');
        reset.onclick = () => {
          delete state.shortcuts[action];
          applyShortcuts();
          openShortcutsDialog();
        };
        row.appendChild(reset);
      }
      table.appendChild(row);
    }
    body.appendChild(table);
    const row = el('div', 'dialog-actions');
    const allReset = el('button', '', tr('全て既定に戻す'));
    allReset.onclick = () => {
      state.shortcuts = {};
      applyShortcuts();
      openShortcutsDialog();
    };
    row.appendChild(allReset);
    body.appendChild(row);
  });
}

/* ---------- find in page / zoom / shortcut dispatch ---------- */

let findTabId = null;
function openFindBar() {
  const tab = activeTab();
  if (!tab || isHome(tab)) {
    showToast(tr('ページで使えます'));
    return;
  }
  findTabId = tab.id;
  const bar = $('#findbar');
  bar.hidden = false;
  const input = $('#find-input');
  input.focus();
  input.select();
  if (input.value) runFind(true, false);
  syncVisibility();
}
function closeFindBar() {
  $('#findbar').hidden = true;
  $('#find-count').textContent = '';
  if (findTabId) api.viewFindStop(findTabId);
  findTabId = null;
  syncVisibility();
}
function runFind(forward, findNext) {
  const tab = activeTab();
  if (!tab || isHome(tab)) return;
  findTabId = tab.id;
  api.viewFind(tab.id, $('#find-input').value, { forward, findNext });
}

const ZOOM_STEPS = [
  0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3
];
const zoomByTab = new Map();
async function applyZoom(action) {
  const tab = activeTab();
  const key = tab ? tab.id : 'chrome';
  let factor = zoomByTab.get(key) || 1;
  if (action === 'zoom-reset') factor = 1;
  else if (action === 'zoom-in') {
    factor = ZOOM_STEPS.find((z) => z > factor + 0.001) || factor;
  } else {
    factor =
      [...ZOOM_STEPS].reverse().find((z) => z < factor - 0.001) || factor;
  }
  zoomByTab.set(key, factor);
  const pct = await api.viewZoom(tab && !isHome(tab) ? tab.id : null, factor);
  showToast(pct + '%');
}

function visibleTabs() {
  return state.tabs.filter(
    (t) =>
      t.mode === state.mode && t.sectionId === state.activeSection[state.mode]
  );
}

function handleShortcut(action) {
  const tab = activeTab();
  if (action === 'mini-toggle') toggleMiniTree(true);
  else if (action === 'bookmark-bar-toggle') toggleBookmarkBar();
  else if (action.startsWith('bookmark-')) bookmarkBarKey(action);
  else if (action.startsWith('mini-')) {
    const keys = {
      'mini-left': 'ArrowLeft',
      'mini-right': 'ArrowRight',
      'mini-up': 'ArrowUp',
      'mini-down': 'ArrowDown',
      'mini-enter': 'Enter',
      'mini-escape': 'Escape'
    };
    if (keys[action] && !miniTreeKey(keys[action])) {
      /* Main thought the fisheye was open but it is not (flag
         desync): resync so page keys are not eaten. */
      if (api.setMiniTreeKeyboard) api.setMiniTreeKeyboard(false);
    }
  } else if (action === 'muse-panel') toggleMusePanel();
  else if (action === 'back') goBack();
  else if (action === 'forward') goForward();
  else if (action === 'new-tab') {
    let days = 3;
    if (state.mode === 'temp' && heldDigits !== '') {
      days = Number(heldDigits);
    }
    newTab(state.mode, state.activeSection[state.mode], null, days);
  } else if (action === 'user-css-toggle') {
    const s = settings();
    s.userCssEnabled = !s.userCssEnabled;
    applySettings();
    save();
    showToast(
      tr('ユーザーCSSを') +
        (s.userCssEnabled ? tr('オン') : tr('オフ')) +
        tr('にしました')
    );
  } else if (action === 'secret-tab') {
    newTab('secret', state.activeSection.secret);
  } else if (action === 'close-tab') {
    if (tab) closeTab(tab.id);
  } else if (action === 'restore-tab') {
    const snap = closedTabs.pop();
    if (!snap) {
      showToast(tr('復元なし'));
      return;
    }
    if (
      !state.sections[snap.mode] ||
      !state.sections[snap.mode].some((x) => x.id === snap.sectionId)
    ) {
      snap.sectionId = 'main';
    }
    if (state.tabs.some((t) => t.id === snap.id)) snap.id = L.uid('tab');
    state.tabs.push(snap);
    emitTabCreated(snap);
    activateTab(snap.id);
  } else if (action === 'next-tab' || action === 'prev-tab') {
    const tabs = visibleTabs();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === state.activeTabId);
    const next =
      tabs[(i + (action === 'next-tab' ? 1 : -1) + tabs.length) % tabs.length];
    activateTab(next.id);
  } else if (/^tab-[1-9]$/.test(action)) {
    const tabs = visibleTabs();
    const n = Number(action.slice(4));
    const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (target) activateTab(target.id);
  } else if (action === 'address') {
    const addr = $('#address');
    addr.focus();
    addr.select();
  } else if (action === 'reload' || action === 'reload-hard') {
    if (tab && !isHome(tab)) {
      api.viewReload(tab.id, action === 'reload-hard');
    }
  } else if (action === 'bookmark') {
    if (tab && !isHome(tab)) toggleBookmark();
  } else if (action === 'find') {
    openFindBar();
  } else if (action === 'find-next' || action === 'find-prev') {
    if ($('#findbar').hidden) openFindBar();
    else runFind(action === 'find-next', true);
  } else if (action.startsWith('zoom-')) {
    applyZoom(action);
  }
}

/* ---------- events ---------- */

/* ---------- settings, AI feature, backgrounds (1.0.1) ---------- */

function settings() {
  if (!state.settings) state.settings = Ai.defaultSettings();
  return state.settings;
}

/* User CSS: a <style> element appended after the built-in
   stylesheet, so its rules win at equal specificity. It applies
   to ParadoX's own UI (this renderer) only, never to web pages.
   Broken CSS is simply ignored by the CSS parser, so it cannot
   stop the app from starting; Ctrl+Shift+U toggles it off even
   if it hides the settings UI, and --no-user-css skips it at
   launch (see main.js). */
function applyUserCss() {
  const s = settings();
  let styleEl = document.getElementById('paradox-user-css');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'paradox-user-css';
    document.head.appendChild(styleEl);
  }
  const css =
    s.userCssEnabled && !(api && api.noUserCss) ? s.userCss || '' : '';
  if (styleEl.textContent !== css) styleEl.textContent = css;
}

/* Static HTML strings carry their Japanese source in data-i18n*
   attributes; re-apply them whenever the language changes.
   Dynamic UI is rebuilt by render() with tr() at build time. */
function applyStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    node.textContent = tr(node.dataset.i18n);
  });
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    document.querySelectorAll('[data-i18n-' + attr + ']').forEach((node) => {
      node.setAttribute(attr, tr(node.getAttribute('data-i18n-' + attr)));
    });
  }
  document.querySelectorAll('[data-i18n-quick]').forEach((node) => {
    node.dataset.aiQuick = tr(node.dataset.i18nQuick);
  });
}

/* Resolve the language setting (auto = OS locale), switch the
   translator, refresh static strings and tell the main process
   so its dialogs and error messages follow. */
function applyLanguage() {
  const s = settings();
  const resolved = I18n.resolveLanguage(s.language || 'ja', navigator.language);
  I18n.setLanguage(resolved);
  document.documentElement.lang = resolved;
  document.documentElement.dir = I18n.isRtl(resolved) ? 'rtl' : 'ltr';
  applyStaticI18n();
  if (api.setLanguage) api.setLanguage(resolved).catch(() => {});
  return resolved;
}

/* Register language packs handed over by the main process
   (bundled src/languages/*.json plus custom packs from the
   userData languages folder; ParadoX and Pararel pack forms
   both load, and a custom pack merges over a bundled pack with
   the same code). Accepts the pack array or the main process's
   {packs, errors} result; skipped broken/oversized pack files
   are remembered so Settings can report them. */
let langPackErrors = [];
function registerLanguagePacks(result) {
  const packs = Array.isArray(result) ? result : result && result.packs;
  langPackErrors =
    result && !Array.isArray(result) && Array.isArray(result.errors)
      ? result.errors
      : [];
  I18n.clearCustomPacks();
  for (const pack of packs || []) {
    I18n.registerPack(pack, { custom: !!pack.custom });
  }
}
function langPackErrorNote() {
  if (!langPackErrors.length) return '';
  return (
    tr('言語パックとして読めませんでした') +
    ': ' +
    langPackErrors.map((e) => e.file).join(', ')
  );
}

/* Community language packs from the self-hosted server. Listing
   and downloading go through the main process; when no server is
   configured or it cannot be reached, the bundled packs simply
   remain and nothing blocks. */
let appVersionCache = '';
async function communityPackRows(container, after) {
  const s = settings();
  container.innerHTML = '';
  if (!s.langPackServerUrl || !api.langRemoteList) return;
  if (!appVersionCache && api.appInfo) {
    try {
      appVersionCache = (await api.appInfo()).version || '';
    } catch (_e) {}
  }
  const res = await api.langRemoteList(s.langPackServerUrl);
  container.innerHTML = '';
  if (!res || res.error) {
    container.appendChild(
      el('div', 'setting-note', tr('コミュニティパックを取得できませんでした'))
    );
    return;
  }
  if (!res.packs.length) {
    container.appendChild(
      el('div', 'setting-note', tr('コミュニティパックはありません'))
    );
    return;
  }
  for (const meta of res.packs) {
    const row = el('div', 'setting-row');
    const installed = I18n.PACKS[meta.code];
    const compatible = I18n.packCompatible(meta, appVersionCache);
    const label =
      meta.name +
      ' (' +
      meta.code +
      ') v' +
      (meta.packVersion || '1.0.0') +
      (meta.author ? ' — ' + meta.author : '') +
      (compatible ? '' : ' / ' + tr('対応バージョン外です'));
    row.appendChild(el('span', 'setting-label', label));
    const btn = el(
      'button',
      '',
      installed &&
        I18n.compareVersions(
          meta.packVersion || '0',
          installed.packVersion || '0'
        ) <= 0
        ? tr('インストール済み')
        : installed
          ? tr('パックを更新')
          : tr('インストール')
    );
    btn.type = 'button';
    btn.onclick = async () => {
      const r = await api.langRemoteInstall({
        url: s.langPackServerUrl,
        code: meta.code,
        sha256: meta.sha256
      });
      if (!r || r.error) {
        showToast(
          (r && r.error) || tr('コミュニティパックを取得できませんでした')
        );
        return;
      }
      registerLanguagePacks(r);
      s.language = r.code;
      applySettings();
      save();
      render();
      showToast(
        r.compatible === false
          ? tr('対応バージョン外です')
          : tr('言語パックを取り込みました')
      );
      if (after) after();
    };
    row.appendChild(btn);
    if (installed && installed.custom && api.langDelete) {
      const del = el('button', '', tr('削除'));
      del.type = 'button';
      del.onclick = async () => {
        const r = await api.langDelete(meta.code);
        registerLanguagePacks(r);
        if (s.language === meta.code) s.language = 'ja';
        applySettings();
        save();
        render();
        if (after) after();
      };
      row.appendChild(del);
    }
    container.appendChild(row);
  }
}

/* Language picker shared by settings and the setup wizard.
   Switching applies immediately and re-renders dynamic UI. */
function languagePicker(after) {
  const s = settings();
  const sel = document.createElement('select');
  sel.className = 'lang-select';
  for (const l of I18n.listLanguages()) {
    const opt = document.createElement('option');
    opt.value = l.id;
    opt.textContent = tr(l.label);
    if (l.id === (s.language || 'ja')) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.onchange = () => {
    s.language = sel.value;
    applySettings();
    save();
    render();
    if (after) after();
  };
  return sel;
}

/* Apply theme + colour theme + user CSS + AI button visibility +
   backgrounds. Called on init and whenever a setting changes;
   cheap enough to run often. */
function applySettings() {
  const s = settings();
  applyLanguage();
  document.documentElement.dataset.theme = s.theme;
  document.documentElement.dataset.color = s.colorTheme || 'violet';
  applyUserCss();
  const aiBtn = $('#btn-ai');
  if (aiBtn) aiBtn.hidden = !s.aiEnabled;
  const avatar = $('#ai-avatar');
  if (avatar) avatar.hidden = !s.aiAvatar;
  applyBackgrounds();
}

/* --- background images: tab bar (#chrome) and home (#home) ---
   Each target has two stacked layers that crossfade (opacity only).
   Slideshow advances on a timer with the configured interval. */
const bgRuntime = {
  chrome: { index: -1, timer: null, layer: 0, signature: '' },
  home: { index: -1, timer: null, layer: 0, signature: '' }
};
const bgDataCache = new Map(); // image id -> data URL

async function bgDataUrl(id) {
  if (bgDataCache.has(id)) return bgDataCache.get(id);
  const url = await api.bgData(id);
  if (url) bgDataCache.set(id, url);
  return url;
}

async function showBgImage(target, index) {
  const cfg = settings().backgrounds[target];
  const rt = bgRuntime[target];
  const host = document.getElementById(
    target === 'chrome' ? 'chrome-bg' : 'home-bg'
  );
  if (!host || !cfg.images.length) return;
  const img = cfg.images[index % cfg.images.length];
  const url = await bgDataUrl(img.id);
  if (!url) return;
  const layers = host.querySelectorAll('.bg-layer');
  const next = layers[1 - rt.layer];
  const prev = layers[rt.layer];
  next.style.backgroundImage = 'url("' + url + '")';
  next.classList.add('on');
  prev.classList.remove('on');
  rt.layer = 1 - rt.layer;
  rt.index = index % cfg.images.length;
}

function applyBackgrounds() {
  for (const target of Ai.BG_TARGETS) {
    const cfg = settings().backgrounds[target];
    const rt = bgRuntime[target];
    const signature = JSON.stringify(cfg);
    if (signature === rt.signature) continue;
    rt.signature = signature;
    clearInterval(rt.timer);
    rt.timer = null;
    rt.index = -1;
    const host = document.getElementById(
      target === 'chrome' ? 'chrome-bg' : 'home-bg'
    );
    if (host) {
      host.classList.toggle('active', cfg.mode !== 'default');
      if (cfg.mode === 'default') {
        host.querySelectorAll('.bg-layer').forEach((l) => {
          l.classList.remove('on');
          l.style.backgroundImage = '';
        });
      }
    }
    document.body.classList.toggle(
      'has-home-bg',
      settings().backgrounds.home.mode !== 'default'
    );
    if (cfg.mode === 'default' || !cfg.images.length) continue;
    showBgImage(target, 0);
    if (cfg.mode === 'slideshow' && cfg.images.length > 1) {
      rt.timer = setInterval(() => {
        showBgImage(target, Ai.nextSlideIndex(rt.index, cfg.images.length));
      }, cfg.intervalSec * 1000);
    }
  }
}

/* --- small building blocks shared by settings + onboarding --- */

function segmentControl(options, value, onPick) {
  const wrap = el('div', 'seg-control');
  for (const [val, label] of options) {
    const b = el('button', 'seg-btn' + (val === value ? ' on' : ''), label);
    b.type = 'button';
    b.onclick = () => {
      wrap
        .querySelectorAll('.seg-btn')
        .forEach((x) => x.classList.toggle('on', x === b));
      onPick(val);
    };
    wrap.appendChild(b);
  }
  return wrap;
}

function settingRow(labelText, control) {
  const row = el('div', 'setting-row');
  row.appendChild(el('span', 'setting-label', labelText));
  row.appendChild(control);
  return row;
}

function providerSelect(value, onChange) {
  const sel = document.createElement('select');
  for (const [id, meta] of Object.entries(Ai.AI_PROVIDERS)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = tr(meta.label);
    if (id === value) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.onchange = () => onChange(sel.value);
  return sel;
}

/* API key entry for one provider. The key itself is only ever sent
   to the main process (encrypted there); the field starts empty and
   shows whether a key is already saved. */
function apiKeyRow(provider, status, onSaved) {
  const wrap = el('div', 'api-key-row');
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder =
    status && status.keys[provider]
      ? tr('保存済み（変更する場合だけ入力）')
      : tr('APIキー');
  const saveBtn = el('button', 'primary', tr('保存'));
  saveBtn.type = 'button';
  saveBtn.onclick = async () => {
    const key = input.value.trim();
    if (!key) return;
    const res = await api.aiSetKey(provider, key);
    input.value = '';
    if (res && res.ok) {
      showToast(tr('APIキーを保存しました'));
      if (onSaved) onSaved();
    } else {
      showToast(tr('APIキーを保存できませんでした'));
    }
  };
  wrap.append(input, saveBtn);
  if (status && status.keys[provider]) {
    const del = el('button', '', tr('削除'));
    del.type = 'button';
    del.onclick = async () => {
      await api.aiClearKey(provider);
      showToast(tr('APIキーを削除しました'));
      if (onSaved) onSaved();
    };
    wrap.appendChild(del);
  }
  return wrap;
}

function aiSettingsFields(body, status, rerender) {
  const s = settings();
  const enableCheck = document.createElement('input');
  enableCheck.type = 'checkbox';
  enableCheck.checked = s.aiEnabled;
  enableCheck.onchange = () => {
    s.aiEnabled = enableCheck.checked;
    applySettings();
    save();
    rerender();
  };
  body.appendChild(settingRow(tr('AI機能を使う'), enableCheck));
  if (!s.aiEnabled) return;
  body.appendChild(
    settingRow(
      tr('サービス'),
      providerSelect(s.aiProvider, (v) => {
        s.aiProvider = v;
        save();
        rerender();
      })
    )
  );
  const model = document.createElement('input');
  model.type = 'text';
  model.value = s.aiModel;
  model.placeholder =
    Ai.AI_PROVIDERS[s.aiProvider].defaultModel || tr('モデル名');
  model.onchange = () => {
    s.aiModel = model.value.trim();
    save();
  };
  body.appendChild(settingRow(tr('モデル'), model));
  if (s.aiProvider === 'muse') {
    const endpoint = document.createElement('input');
    endpoint.type = 'text';
    endpoint.value = s.aiEndpoint;
    endpoint.placeholder = 'https://…/v1/chat/completions';
    endpoint.onchange = () => {
      s.aiEndpoint = endpoint.value.trim();
      save();
    };
    body.appendChild(settingRow(tr('エンドポイント'), endpoint));
    body.appendChild(
      el(
        'div',
        'setting-note',
        tr('MuseはOpenAI互換のエンドポイントURLとAPIキーで接続します。')
      )
    );
  }
  body.appendChild(
    settingRow(tr('APIキー'), apiKeyRow(s.aiProvider, status, rerender))
  );
  const avatarCheck = document.createElement('input');
  avatarCheck.type = 'checkbox';
  avatarCheck.checked = s.aiAvatar;
  avatarCheck.onchange = () => {
    s.aiAvatar = avatarCheck.checked;
    applySettings();
    save();
  };
  body.appendChild(settingRow(tr('AI機能におけるアバターの使用'), avatarCheck));
}

function backgroundFields(body, target, label, rerender) {
  const cfg = settings().backgrounds[target];
  body.appendChild(el('div', 'setting-head', label));
  body.appendChild(
    settingRow(
      tr('表示'),
      segmentControl(
        [
          ['default', tr('デフォルト')],
          ['image', tr('画像')],
          ['slideshow', tr('スライドショー')]
        ],
        cfg.mode,
        (v) => {
          cfg.mode = v;
          if (v !== 'default' && !cfg.images.length) {
            pickBackgroundImages(target, rerender);
          }
          applySettings();
          save();
          rerender();
        }
      )
    )
  );
  if (cfg.mode === 'default') return;
  const list = el('div', 'bg-list');
  cfg.images.forEach((img, i) => {
    const row = el('div', 'bg-item');
    const thumb = document.createElement('img');
    thumb.alt = '';
    bgDataUrl(img.id).then((url) => {
      if (url) thumb.src = url;
    });
    row.appendChild(thumb);
    row.appendChild(el('span', 'bg-name', img.name));
    const del = el('button', '', '×');
    del.title = tr('この画像を外す');
    del.onclick = () => {
      cfg.images.splice(i, 1);
      if (!cfg.images.length) cfg.mode = 'default';
      else if (cfg.mode === 'slideshow' && cfg.images.length === 1) {
        cfg.mode = 'image';
      }
      applySettings();
      save();
      rerender();
    };
    row.appendChild(del);
    list.appendChild(row);
  });
  body.appendChild(list);
  const add = el('button', 'primary-wide', tr('画像を追加'));
  add.onclick = () => pickBackgroundImages(target, rerender);
  body.appendChild(add);
  if (cfg.mode === 'slideshow') {
    const interval = document.createElement('input');
    interval.type = 'number';
    interval.min = '3';
    interval.max = '3600';
    interval.value = String(cfg.intervalSec);
    interval.onchange = () => {
      cfg.intervalSec = Math.max(
        3,
        Math.min(3600, Number(interval.value) || 30)
      );
      interval.value = String(cfg.intervalSec);
      applySettings();
      save();
    };
    const wrap = el('span', 'interval-wrap');
    wrap.append(interval, el('span', '', tr('秒')));
    body.appendChild(settingRow(tr('切り替え間隔'), wrap));
  }
}

async function pickBackgroundImages(target, rerender) {
  const picked = await api.bgPick();
  if (!picked || !picked.length) return;
  const cfg = settings().backgrounds[target];
  for (const img of picked) {
    if (!cfg.images.some((i) => i.id === img.id)) cfg.images.push(img);
  }
  if (cfg.mode === 'default') {
    cfg.mode = cfg.images.length > 1 ? 'slideshow' : 'image';
  }
  applySettings();
  save();
  rerender();
}

/* ---------- ParadoX-to-ParadoX sync ----------
   Self-hosted sync server; payload is encrypted in the main
   process with the user's passphrase, so the server only ever
   holds ciphertext. Bookmarks / library / settings / sections
   (normal+temp) / widgets / tile order / shortcuts / normal
   search history sync, and the password vault syncs as
   ciphertext inside the payload (main injects/adopts it;
   helloWrap never leaves this PC). Cookies and secret/temp
   data never sync (logic.extractSyncData). */
let syncStatusCache = null;
let syncTimer = null;
let lastSyncedHash = null;
let syncRunning = false;

function syncDataHash(data) {
  const copy = Object.assign({}, data);
  delete copy.updatedAt;
  return JSON.stringify(copy);
}

async function refreshSyncStatus() {
  try {
    syncStatusCache = await api.syncStatus();
  } catch (_e) {
    syncStatusCache = null;
  }
  return syncStatusCache;
}

function scheduleAutoSync() {
  if (!syncStatusCache || !syncStatusCache.enabled) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    runSync(false);
  }, 5000);
}

async function runSync(manual) {
  if (syncRunning) return null;
  const status = syncStatusCache || (await refreshSyncStatus());
  if (!status || !status.enabled) return null;
  const data = L.extractSyncData(state);
  const hash = syncDataHash(data);
  if (!manual && hash === lastSyncedHash) return null;
  syncRunning = true;
  try {
    const res = await api.syncNow(data);
    if (res && res.status) syncStatusCache = res.status;
    if (!res || !res.ok) {
      if (manual) {
        showToast(
          tr('同期失敗：') + ((res && res.error) || tr('不明なエラー'))
        );
      }
      return res;
    }
    if (res.merged) {
      L.applySyncData(state, res.merged);
      state.settings = Ai.normalizeSettings(state.settings);
      if (api.setShortcuts) api.setShortcuts(state.shortcuts, false);
      applySettings();
      lastSyncedHash = syncDataHash(L.extractSyncData(state));
      save();
      render();
    }
    if (manual) showToast(tr('同期しました'));
    return res;
  } catch (_e) {
    if (manual) showToast(tr('同期失敗'));
    return null;
  } finally {
    syncRunning = false;
  }
}

function syncSettingsFields(body, rerender) {
  const status = syncStatusCache || {};
  const url = document.createElement('input');
  url.type = 'text';
  url.value = status.serverUrl || '';
  url.placeholder = 'https://pararel-paradox.tenemiyo.runs-on.dev';
  body.appendChild(settingRow(tr('サーバーURL'), url));
  if (status.serverName) {
    body.appendChild(
      el('div', 'setting-note', tr('サーバー：') + status.serverName)
    );
  }
  const token = document.createElement('input');
  token.type = 'password';
  token.placeholder = status.hasToken
    ? tr('設定済み（変更時のみ入力）')
    : tr('トークン');
  body.appendChild(settingRow(tr('トークン'), token));
  const pass = document.createElement('input');
  pass.type = 'password';
  pass.placeholder = status.hasPassphrase
    ? tr('設定済み（変更時のみ入力）')
    : tr('パスフレーズ');
  body.appendChild(settingRow(tr('同期パスフレーズ'), pass));
  const passStrength = el('div', 'setting-note', '');
  passStrength.hidden = true;
  body.appendChild(passStrength);
  const assessedPassphrase = () =>
    pass.value ? L.assessSyncPassphrase(pass.value) : null;
  const refreshPassStrength = () => {
    const assessed = assessedPassphrase();
    if (!assessed) {
      passStrength.hidden = true;
      passStrength.textContent = '';
      return;
    }
    passStrength.hidden = false;
    passStrength.textContent =
      assessed.strength === 'weak'
        ? tr('強さ：弱い') + '（' + tr(assessed.reason) + '）'
        : assessed.strength === 'strong'
          ? tr('強さ：強い')
          : tr('強さ：普通');
  };
  pass.addEventListener('input', refreshPassStrength);
  /* When a passphrase is already stored, the typed value may
     be that same passphrase re-entered; the main process lets
     that through and judges only an actual change. With
     nothing stored yet, block a weak one here as well. */
  const weakPassphraseBlocks = () => {
    const assessed = assessedPassphrase();
    if (!assessed || assessed.ok || status.hasPassphrase) return false;
    refreshPassStrength();
    showToast(tr(assessed.reason));
    pass.focus();
    return true;
  };
  body.appendChild(
    el(
      'div',
      'setting-note',
      tr('ブックマーク・書庫・設定・セクション・ウィジェットを、') +
        tr('同期パスフレーズで暗号化して自前サーバー経由で同期します。') +
        tr('パスワード保管庫のPINとは別のものです。') +
        tr('パスワード保管庫・クッキー・シークレット／一時モードの') +
        tr('データは同期しません。')
    )
  );
  const enableCheck = document.createElement('input');
  enableCheck.type = 'checkbox';
  enableCheck.checked = status.enabled === true;
  body.appendChild(settingRow(tr('同期を使う'), enableCheck));
  const statusLine = el(
    'div',
    'setting-note',
    status.lastError
      ? tr('エラー：') + status.lastError
      : status.lastSyncAt
        ? tr('最終同期：') +
          new Date(status.lastSyncAt).toLocaleString(uiLocale())
        : tr('まだ同期していません')
  );
  body.appendChild(statusLine);
  const actions = el('div', 'dialog-actions');
  const saveBtn = el('button', 'primary', tr('保存'));
  saveBtn.onclick = async () => {
    if (weakPassphraseBlocks()) return;
    const res = await api
      .syncConfigure({
        serverUrl: url.value,
        token: token.value,
        passphrase: pass.value,
        enabled: enableCheck.checked
      })
      .catch(() => null);
    if (!res || !res.ok) {
      showToast(
        tr('同期設定を保存できません：') +
          ((res && res.error) || tr('不明なエラー'))
      );
      return;
    }
    syncStatusCache = res.status;
    showToast(tr('同期設定を保存しました'));
    rerender();
    if (syncStatusCache.enabled) runSync(false);
  };
  const nowBtn = el('button', '', tr('今すぐ同期'));
  nowBtn.disabled = status.enabled !== true;
  nowBtn.onclick = async () => {
    nowBtn.disabled = true;
    await runSync(true);
    await refreshSyncStatus();
    await refreshUpdateStatus();
    rerender();
  };
  /* Automatic registration: ask the server whether it wants a
     confirmation question. If it does, the user answers it by
     hand (never solved automatically); if it does not,
     registration runs at once. Either way the main process
     generates the account name and stores the issued token. */
  const registerArea = el('div', '');
  const autoBtn = el('button', '', tr('自動で登録'));
  const showIssuedToken = async (done) => {
    syncStatusCache = done.status;
    if (!url.value) url.value = done.status.serverUrl || '';
    token.value = '';
    token.placeholder = tr('設定済み（変更時のみ入力）');
    enableCheck.checked = done.status.enabled === true;
    nowBtn.disabled = done.status.enabled !== true;
    registerArea.innerHTML = '';
    if (done.server && (done.server.name || done.server.url)) {
      registerArea.appendChild(
        el(
          'div',
          'setting-note',
          tr('サーバー：') +
            (done.server.name
              ? done.server.name + '（' + done.server.url + '）'
              : done.server.url)
        )
      );
    }
    registerArea.appendChild(
      el(
        'div',
        'setting-note',
        tr(
          'トークンを発行しました。別の端末ではこのトークンと同じパスフレーズを入力してください。'
        )
      )
    );
    const tokenOut = document.createElement('input');
    tokenOut.type = 'text';
    tokenOut.readOnly = true;
    tokenOut.value = done.token;
    registerArea.appendChild(settingRow(tr('トークン'), tokenOut));
    const copyRow = el('div', 'dialog-actions');
    const copyBtn = el('button', '', tr('コピー'));
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(done.token);
        showToast(tr('コピーしました'));
      } catch (_e) {
        tokenOut.select();
      }
    };
    copyRow.appendChild(copyBtn);
    registerArea.appendChild(copyRow);
    if (!done.status.hasPassphrase && !pass.value) {
      registerArea.appendChild(
        el(
          'div',
          'setting-note',
          tr(
            'パスフレーズを決めて「同期を使う」にチェックし、保存してください。'
          )
        )
      );
    } else if (pass.value && !done.status.hasPassphrase) {
      const saved = await api
        .syncConfigure({
          serverUrl: url.value,
          token: '',
          passphrase: pass.value,
          enabled: true
        })
        .catch(() => null);
      if (saved && saved.ok) {
        syncStatusCache = saved.status;
        enableCheck.checked = true;
        nowBtn.disabled = false;
        runSync(false);
      } else if (saved && saved.error) {
        showToast(saved.error);
        refreshPassStrength();
        pass.focus();
      }
    } else if (done.status.enabled) {
      runSync(false);
    }
  };
  const hubRegistryUrl =
    (state.settings && state.settings.hubRegistryUrl) || '';
  const doRegister = async (challenge, answerValue) => {
    const done = await api
      .syncRegister(
        challenge
          ? {
              challengeId: challenge.challengeId,
              answer: answerValue,
              registryUrl: hubRegistryUrl
            }
          : { registryUrl: hubRegistryUrl }
      )
      .catch(() => null);
    if (done && done.needChallenge && done.challenge) {
      /* A fallback server asked a confirmation question. */
      presentRegisterConfirm(done.challenge, done.server);
      return false;
    }
    if (!done || !done.ok) {
      showToast(
        tr('登録できません：') + ((done && done.error) || tr('不明なエラー'))
      );
      return false;
    }
    await showIssuedToken(done);
    return true;
  };
  const presentRegisterConfirm = (challenge, server) => {
    registerArea.innerHTML = '';
    if (server && (server.name || server.url)) {
      registerArea.appendChild(
        el(
          'div',
          'setting-note',
          tr('サーバー：') +
            (server.name ? server.name + '（' + server.url + '）' : server.url)
        )
      );
    }
    if (status.hasToken) {
      registerArea.appendChild(
        el(
          'div',
          'setting-note',
          tr('登録すると今のトークンは新しいものに置き換わります。')
        )
      );
    }
    let answer = null;
    if (challenge) {
      answer = document.createElement('input');
      answer.type = 'text';
      answer.inputMode = 'numeric';
      answer.autocomplete = 'off';
      registerArea.appendChild(
        settingRow(tr('確認：') + challenge.question, answer)
      );
    }
    const row = el('div', 'dialog-actions');
    const cancelBtn = el('button', '', tr('キャンセル'));
    cancelBtn.onclick = () => {
      registerArea.innerHTML = '';
    };
    const registerBtn = el('button', 'primary', tr('登録'));
    registerBtn.onclick = async () => {
      registerBtn.disabled = true;
      const ok = await doRegister(
        challenge,
        answer ? Number(answer.value) : null
      );
      registerBtn.disabled = false;
      if (!ok && challenge) autoBtn.onclick();
    };
    row.appendChild(cancelBtn);
    row.appendChild(registerBtn);
    registerArea.appendChild(row);
    if (answer) answer.focus();
  };
  autoBtn.onclick = async () => {
    if (weakPassphraseBlocks()) return;
    autoBtn.disabled = true;
    registerArea.innerHTML = '';
    const res = await api
      .syncRegisterChallenge(hubRegistryUrl)
      .catch(() => null);
    autoBtn.disabled = false;
    if (!res || !res.ok) {
      showToast(
        tr('登録できません：') + ((res && res.error) || tr('不明なエラー'))
      );
      return;
    }
    const challenge = res.challenge || null;
    if (!challenge && !status.hasToken) {
      /* No confirmation question: register right away. The
         main process picks a server from the Hub list. */
      autoBtn.disabled = true;
      await doRegister(null, null);
      autoBtn.disabled = false;
      return;
    }
    presentRegisterConfirm(challenge, res.server);
  };
  if (!status.serverUrl) {
    body.appendChild(
      el(
        'div',
        'setting-note',
        tr('自動で登録は、Hubの同期サーバーリストから1つ選んで登録します。')
      )
    );
  }
  actions.appendChild(saveBtn);
  actions.appendChild(nowBtn);
  actions.appendChild(autoBtn);
  body.appendChild(actions);
  body.appendChild(registerArea);
}

/* Sync dialog: the one home for sync settings, opened from
   the top of the … menu (and mirrored in onboarding). */
async function openSyncDialog() {
  await refreshSyncStatus();
  openDialog(
    tr('同期'),
    (body) => {
      const rerender = () => openSyncDialog();
      syncSettingsFields(body, rerender);
    },
    'sync'
  );
}

/* ---------- update check (separate from sync) ---------- */
let updateStatusCache = null;
let lastUpdateFound = null; // {version, notes} from the last check
async function refreshUpdateStatus() {
  try {
    updateStatusCache = await api.updateStatus();
  } catch (_e) {
    updateStatusCache = null;
  }
  return updateStatusCache;
}
async function checkUpdate(manual) {
  const status = updateStatusCache || (await refreshUpdateStatus());
  if (!status || !status.serverUrl) {
    if (manual) showToast(tr('更新サーバー未設定'));
    return null;
  }
  const res = await api.updateCheck().catch(() => null);
  if (!res || !res.ok) {
    if (manual)
      showToast(tr('更新確認失敗：') + ((res && res.error) || tr('不明')));
    return res;
  }
  lastUpdateFound = res.update
    ? { version: res.update.version, notes: res.update.notes || '' }
    : null;
  if (res.update) {
    showToast(
      tr('新しい版 ') +
        res.update.version +
        tr(' があります（設定→高度な設定→更新）')
    );
  } else if (manual) {
    showToast(tr('最新版です（') + status.version + '）');
  }
  return res;
}
/* GitHub release announcement, mirroring Android: automatic
   check once per launch (normal mode only, not during
   onboarding), "あとで" snoozes that version until tomorrow,
   failures stay silent and retry once after a minute, and
   the download is SHA-256-verified in main before staging. */
let githubUpdateChecked = false;
let githubUpdateRetryDone = false;
let githubUpdateRunning = false;
let pendingGithubUpdate = null;

function githubUpdateSnoozed(label) {
  const status = updateStatusCache || {};
  if (!label || status.githubSnoozedLabel !== label) return false;
  const at = new Date(status.githubSnoozedAt || 0);
  const now = new Date();
  return (
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate()
  );
}

async function snoozeGithubUpdate(label) {
  pendingGithubUpdate = null;
  await api.updateConfigure({ githubSnoozeLabel: label }).catch(() => null);
  await refreshUpdateStatus();
}

function showGithubUpdateDialog(update) {
  const status = updateStatusCache || {};
  openDialog(tr('アップデートが来ました！'), (body) => {
    const lines = [
      tr('新しいバージョン ') +
        update.label +
        tr(' があります（現在 ') +
        (status.versionLabel || status.version || '') +
        tr('）。'),
      tr('ダウンロードしますか？')
    ];
    if (update.size > 0) {
      lines.push(tr('サイズ: ') + formatBytes(update.size));
    }
    lines.push(
      update.sha256
        ? tr('ダウンロード後にSHA-256を照合します。')
        : tr('公開ハッシュが無いため、照合なしでダウンロードします。')
    );
    body.appendChild(el('div', 'setting-note', lines.join('\n')));
    const actions = el('div', 'dialog-actions');
    const later = el('button', '', tr('あとで'));
    later.onclick = async () => {
      hidePanel('dialog');
      await snoozeGithubUpdate(update.label);
    };
    actions.appendChild(later);
    if (update.notesUrl) {
      const notes = el('button', '', tr('リリースノート'));
      notes.onclick = () => {
        pendingGithubUpdate = null;
        hidePanel('dialog');
        const tab = newTab('normal', state.activeSection.normal);
        navigateTab(tab, update.notesUrl);
      };
      actions.appendChild(notes);
    }
    const download = el('button', 'primary', tr('ダウンロードする'));
    download.onclick = async () => {
      download.disabled = true;
      later.disabled = true;
      download.textContent = tr('ダウンロード中…');
      const res = await api.githubUpdateDownload().catch(() => null);
      pendingGithubUpdate = null;
      if (!res || !res.ok) {
        showToast(tr('失敗：') + ((res && res.error) || tr('不明なエラー')));
        hidePanel('dialog');
        return;
      }
      await refreshUpdateStatus();
      openDialog(tr('アップデートが来ました！'), (doneBody) => {
        doneBody.appendChild(el('div', 'setting-note', res.guide));
        const doneActions = el('div', 'dialog-actions');
        const close = el('button', '', tr('あとで'));
        close.onclick = () => hidePanel('dialog');
        doneActions.appendChild(close);
        const apply = el('button', 'primary', tr('更新して再起動'));
        apply.onclick = async () => {
          apply.disabled = true;
          const r = await api.updateApply().catch(() => null);
          showToast(
            r && r.ok
              ? tr('更新を適用して再起動します')
              : tr('失敗：') +
                  ((r && (r.error || r.guide)) || tr('不明')) +
                  (r && r.guide && r.error ? ' ' + r.guide : '')
          );
          if (!r || !r.ok) hidePanel('dialog');
        };
        doneActions.appendChild(apply);
        doneBody.appendChild(doneActions);
      });
    };
    actions.appendChild(download);
    body.appendChild(actions);
  });
}

async function maybeCheckGithubUpdate(manual) {
  if (githubUpdateRunning) {
    if (manual) showToast(tr('アップデートを確認しています…'));
    return null;
  }
  const status = updateStatusCache || (await refreshUpdateStatus());
  if (!status) return null;
  if (!manual) {
    if (status.githubCheckEnabled === false) return null;
    if (githubUpdateChecked) return null;
    /* Secret/temp: no automatic network check; it runs when
       back in normal mode or on the next launch. */
    if (state.mode !== 'normal' || onboardingOpen) return null;
    githubUpdateChecked = true;
  }
  githubUpdateRunning = true;
  if (manual) showToast(tr('アップデートを確認しています…'));
  try {
    const res = await api.githubUpdateCheck().catch(() => null);
    if (!res || !res.ok) {
      if (manual) {
        showToast(
          tr('アップデートを確認できませんでした') +
            (res && res.error ? '\n' + res.error : '')
        );
      } else if (!githubUpdateRetryDone) {
        /* One quiet retry a minute later (the main process
           already fell back from the API to the atom feed). */
        githubUpdateRetryDone = true;
        githubUpdateChecked = false;
        setTimeout(() => maybeCheckGithubUpdate(false), 60000);
      }
      return res;
    }
    if (!res.update) {
      if (manual) {
        showToast(
          tr('最新版です（') +
            (status.versionLabel || status.version || '') +
            '）'
        );
      }
      return res;
    }
    if (!manual && githubUpdateSnoozed(res.update.label)) return res;
    pendingGithubUpdate = res.update;
    if (!manual && (state.mode !== 'normal' || onboardingOpen)) {
      return res;
    }
    showGithubUpdateDialog(res.update);
    return res;
  } finally {
    githubUpdateRunning = false;
  }
}

function updateSettingsFields(body, rerender) {
  const status = updateStatusCache || {};
  /* GitHub release check (Android-style): automatic at
     startup, manual button here, can be turned off. */
  body.appendChild(
    settingRow(
      tr('起動時にアップデートを確認'),
      editCheck(status.githubCheckEnabled !== false, async (checked) => {
        await api
          .updateConfigure({ githubCheckEnabled: checked })
          .catch(() => null);
        await refreshUpdateStatus();
      })
    )
  );
  const githubActions = el('div', 'dialog-actions');
  const githubCheckBtn = el('button', '', tr('アップデートを確認'));
  githubCheckBtn.onclick = async () => {
    githubCheckBtn.disabled = true;
    await maybeCheckGithubUpdate(true);
    githubCheckBtn.disabled = false;
  };
  githubActions.appendChild(githubCheckBtn);
  body.appendChild(githubActions);
  body.appendChild(
    el(
      'div',
      'setting-note',
      tr('GitHubのリリースを確認し、新しい版があれば案内します。') +
        tr('現在の版：') +
        (status.versionLabel || status.version || '')
    )
  );
  const url = document.createElement('input');
  url.type = 'text';
  url.value = status.serverUrl || '';
  url.placeholder = 'https://example.com/paradox-sync';
  body.appendChild(settingRow(tr('更新サーバーURL'), url));
  body.appendChild(
    el(
      'div',
      'setting-note',
      tr('同期を設定していなくても更新確認だけ使えます。') +
        tr('ダウンロードしたファイルはSHA-256を検証してから保持します。') +
        tr(
          '「更新して再起動」で自動で入れ替わり、旧版は1世代残ります（起動に失敗したら自動で戻ります）。'
        ) +
        tr('現在の版：') +
        (status.version || '')
    )
  );
  const notesBox = el('div', 'setting-note update-notes', '');
  const showNotes = (found) => {
    notesBox.textContent = found
      ? tr('新しい版 ') +
        found.version +
        (found.notes ? '\n' + tr('変更メモ') + '：' + found.notes : '')
      : '';
    notesBox.hidden = !found;
  };
  showNotes(lastUpdateFound);
  body.appendChild(notesBox);
  const actions = el('div', 'dialog-actions');
  const saveBtn = el('button', 'primary', tr('保存'));
  saveBtn.onclick = async () => {
    const res = await api
      .updateConfigure({ serverUrl: url.value })
      .catch(() => null);
    if (!res || !res.ok) {
      showToast(tr('保存できません：') + ((res && res.error) || tr('不明')));
      return;
    }
    await refreshUpdateStatus();
    showToast(tr('更新サーバーを保存しました'));
    rerender();
  };
  const checkBtn = el('button', '', tr('更新を確認'));
  checkBtn.onclick = async () => {
    checkBtn.disabled = true;
    const res = await checkUpdate(true);
    await refreshUpdateStatus();
    showNotes(lastUpdateFound);
    if (res && res.ok && res.update && res.update.file) {
      const dl = el(
        'button',
        'primary',
        res.update.version + tr(' をダウンロード')
      );
      dl.onclick = async () => {
        dl.disabled = true;
        const r = await api.updateDownload().catch(() => null);
        showToast(
          r && r.ok
            ? tr('ダウンロード完了。') + r.guide
            : tr('失敗：') + ((r && r.error) || tr('不明'))
        );
        await refreshUpdateStatus();
        rerender();
      };
      actions.appendChild(dl);
    }
    checkBtn.disabled = false;
  };
  actions.appendChild(saveBtn);
  actions.appendChild(checkBtn);
  if (status.stagedVersion) {
    const applyBtn = el(
      'button',
      'primary',
      status.stagedVersion + tr(' に更新して再起動')
    );
    applyBtn.onclick = async () => {
      applyBtn.disabled = true;
      const r = await api.updateApply().catch(() => null);
      showToast(
        r && r.ok
          ? tr('更新を適用して再起動します')
          : tr('失敗：') +
              ((r && (r.error || r.guide)) || tr('不明')) +
              (r && r.guide && r.error ? ' ' + r.guide : '')
      );
      applyBtn.disabled = false;
    };
    actions.appendChild(applyBtn);
  }
  if (status.hasBackup) {
    const rollbackBtn = el(
      'button',
      '',
      tr('旧版に戻す') +
        (status.backupVersion ? '（' + status.backupVersion + '）' : '')
    );
    rollbackBtn.onclick = async () => {
      rollbackBtn.disabled = true;
      const r = await api.updateRollback().catch(() => null);
      showToast(
        r && r.ok
          ? tr('旧版に戻して再起動します')
          : tr('失敗：') +
              ((r && (r.error || r.guide)) || tr('不明')) +
              (r && r.guide && r.error ? ' ' + r.guide : '')
      );
      rollbackBtn.disabled = false;
    };
    actions.appendChild(rollbackBtn);
  }
  body.appendChild(actions);
  if (status.rolledBack && status.failedVersion) {
    body.appendChild(
      el(
        'div',
        'setting-note',
        tr('前回の更新（') +
          status.failedVersion +
          tr('）は起動できなかったため、旧版に戻しました。')
      )
    );
  }
  if (status.lastError) {
    body.appendChild(
      el('div', 'setting-note', tr('エラー：') + status.lastError)
    );
  }
}

async function openSettings() {
  const body = $('#settings-body');
  body.innerHTML = '';
  body.appendChild(el('div', 'setting-note', tr('読み込み中…')));
  showPanel('settings-panel');
  const status = await api.aiStatus().catch(() => null);
  await refreshSyncStatus();
  const rerender = () => {
    openSettingsBody(status);
  };
  openSettingsBody(status, rerender);
}

/* Colour theme picker: swatch cards, applied the moment one is
   picked. Independent of the light/dark choice above it. */
function colorThemePicker() {
  const s = settings();
  const grid = el('div', 'color-theme-grid');
  for (const theme of Ai.COLOR_THEMES) {
    const btn = el(
      'button',
      'color-theme-btn' + (s.colorTheme === theme.id ? ' on' : '')
    );
    btn.type = 'button';
    btn.setAttribute(
      'aria-pressed',
      s.colorTheme === theme.id ? 'true' : 'false'
    );
    btn.appendChild(el('span', 'color-swatch color-swatch-' + theme.id));
    btn.appendChild(el('span', '', tr(theme.label)));
    btn.onclick = () => {
      s.colorTheme = theme.id;
      grid
        .querySelectorAll('.color-theme-btn')
        .forEach((x) => x.classList.toggle('on', x === btn));
      applySettings();
      save();
    };
    grid.appendChild(btn);
  }
  return grid;
}

function userCssSample() {
  return [
    tr('/* ParadoX自身のUIだけに効きます（ウェブページには効きません） */'),
    '#chrome { border-radius: 0 0 18px 18px; }',
    '.tab { border-radius: 10px 10px 0 0; }',
    '#home-logo { letter-spacing: .04em; }',
    tr('/* 色変数を上書きすると全体の色味も変えられます */'),
    '/* :root { --accent-rgb: 16,185,129; } */'
  ].join('\n');
}

/* User CSS editor (advanced settings). Typing applies live and
   saves; a file can be imported instead. Broken CSS is ignored
   by the parser, and Ctrl+Shift+U / --no-user-css turn it off
   even if it hides this panel. */
function userCssFields(body, rerender) {
  const s = settings();
  const enableCheck = document.createElement('input');
  enableCheck.type = 'checkbox';
  enableCheck.checked = s.userCssEnabled === true;
  enableCheck.onchange = () => {
    s.userCssEnabled = enableCheck.checked;
    applySettings();
    save();
  };
  body.appendChild(settingRow(tr('ユーザーCSSを使う'), enableCheck));
  body.appendChild(
    el(
      'div',
      'setting-note',
      tr(
        'ParadoX自身のUI（ツールバー・タイル・パネル等）だけを上書きします。'
      ) +
        tr(
          'ウェブページ側には適用されません。壊れたCSSは無視されるので起動不能にはなりません。'
        ) +
        tr(
          'UIが見えなくなったらCtrl+Shift+Uでオフ、または --no-user-css 付きで起動してください。'
        )
    )
  );
  if (api && api.noUserCss) {
    body.appendChild(
      el(
        'div',
        'setting-note',
        tr(
          'いまは --no-user-css で起動しているため、ユーザーCSSは適用されていません。'
        )
      )
    );
  }
  const area = document.createElement('textarea');
  area.className = 'user-css-input';
  area.spellcheck = false;
  area.placeholder = userCssSample();
  area.value = s.userCss || '';
  let saveTimer = null;
  area.oninput = () => {
    s.userCss = area.value.slice(0, Ai.USER_CSS_MAX);
    if (area.value.length > Ai.USER_CSS_MAX) area.value = s.userCss;
    applySettings();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  };
  body.appendChild(area);
  const actions = el('div', 'user-css-actions');
  const fileBtn = el('button', '', tr('CSSファイルを選ぶ'));
  fileBtn.type = 'button';
  fileBtn.onclick = async () => {
    if (!api.cssPick) return;
    const picked = await api.cssPick().catch(() => null);
    if (!picked) return;
    if (picked.error) {
      showToast(picked.error);
      return;
    }
    s.userCss = String(picked.css || '').slice(0, Ai.USER_CSS_MAX);
    s.userCssEnabled = true;
    applySettings();
    save();
    showToast(tr('ユーザーCSSを読み込みました（') + picked.name + '）');
    rerender();
  };
  const sampleBtn = el('button', '', tr('サンプルを入れる'));
  sampleBtn.type = 'button';
  sampleBtn.onclick = () => {
    s.userCss = userCssSample();
    s.userCssEnabled = true;
    applySettings();
    save();
    rerender();
  };
  const clearBtn = el('button', '', tr('削除'));
  clearBtn.type = 'button';
  clearBtn.onclick = () => {
    s.userCss = '';
    s.userCssEnabled = false;
    applySettings();
    save();
    showToast(tr('ユーザーCSSを削除しました'));
    rerender();
  };
  actions.append(fileBtn, sampleBtn, clearBtn);
  body.appendChild(actions);
}

/* Advanced settings stay folded away so the everyday settings
   screen stays short; the open/closed choice lasts the session. */
let advancedSettingsOpen = false;

/* Translation target languages (Bergamot pairs, via English). */
const TRANSLATE_TARGET_LANGS = [
  ['ja', '日本語'],
  ['en', '英語'],
  ['zh', '簡体字中国語'],
  ['zh_hant', '繁体字中国語'],
  ['ko', '韓国語'],
  ['es', 'スペイン語'],
  ['fr', 'フランス語'],
  ['de', 'ドイツ語'],
  ['pt', 'ポルトガル語'],
  ['ru', 'ロシア語'],
  ['it', 'イタリア語'],
  ['nl', 'オランダ語'],
  ['ar', 'アラビア語'],
  ['hi', 'ヒンディー語'],
  ['id', 'インドネシア語'],
  ['vi', 'ベトナム語'],
  ['th', 'タイ語']
];

function openSettingsBody(status, rerender) {
  rerender = rerender || (() => openSettingsBody(status));
  const body = $('#settings-body');
  body.innerHTML = '';
  const s = settings();
  body.appendChild(el('div', 'setting-head', tr('言語')));
  body.appendChild(
    settingRow(
      tr('言語'),
      languagePicker(() => rerender())
    )
  );
  const langActions = el('div', 'user-css-actions');
  const langImportBtn = el('button', '', tr('言語パックを取り込む'));
  langImportBtn.type = 'button';
  langImportBtn.onclick = async () => {
    const res = api.langImport ? await api.langImport() : null;
    if (!res) return;
    if (res.error) {
      showToast(res.error);
      return;
    }
    registerLanguagePacks(res);
    s.language = res.code;
    applySettings();
    save();
    render();
    showToast(tr('言語パックを取り込みました'));
    rerender();
  };
  const langSampleBtn = el('button', '', tr('言語パックのサンプルを作成'));
  langSampleBtn.type = 'button';
  langSampleBtn.onclick = async () => {
    const res = api.langSample ? await api.langSample() : null;
    if (!res) return;
    showToast(res.error || tr('サンプルを作成しました'));
  };
  const langReloadBtn = el('button', '', tr('言語パックを再読み込み'));
  langReloadBtn.type = 'button';
  langReloadBtn.onclick = async () => {
    const packs = api.langReload ? await api.langReload() : [];
    registerLanguagePacks(packs);
    applySettings();
    render();
    showToast(langPackErrorNote() || tr('言語パックを再読み込みしました'));
    rerender();
  };
  langActions.append(langImportBtn, langSampleBtn, langReloadBtn);
  body.appendChild(langActions);
  if (langPackErrors.length) {
    body.appendChild(el('div', 'setting-note', langPackErrorNote()));
  }
  const langServerInput = document.createElement('input');
  langServerInput.type = 'url';
  langServerInput.placeholder = 'https://example.com/paradox-sync';
  langServerInput.value = s.langPackServerUrl || '';
  langServerInput.onchange = () => {
    s.langPackServerUrl = langServerInput.value.trim();
    save();
  };
  body.appendChild(settingRow(tr('言語パックサーバー'), langServerInput));
  const communityBox = el('div', 'community-packs');
  const langListBtn = el('button', '', tr('コミュニティパック一覧を取得'));
  langListBtn.type = 'button';
  langListBtn.onclick = () => communityPackRows(communityBox, rerender);
  const langUploadBtn = el('button', '', tr('言語パックをアップロード'));
  langUploadBtn.type = 'button';
  langUploadBtn.onclick = async () => {
    s.langPackServerUrl = langServerInput.value.trim();
    save();
    const res = api.langRemoteUpload
      ? await api.langRemoteUpload(s.langPackServerUrl)
      : null;
    if (!res) return;
    showToast(res.error || tr('アップロードしました（審査待ち）'));
  };
  const communityActions = el('div', 'user-css-actions');
  communityActions.append(langListBtn, langUploadBtn);
  body.appendChild(communityActions);
  body.appendChild(communityBox);
  if (s.langPackServerUrl) communityPackRows(communityBox, rerender);
  body.appendChild(el('div', 'setting-head', tr('テーマ')));
  body.appendChild(
    settingRow(
      tr('ライト／ダーク'),
      segmentControl(
        [
          ['light', tr('ライト')],
          ['dark', tr('ダーク')]
        ],
        s.theme,
        (v) => {
          s.theme = v;
          applySettings();
          save();
        }
      )
    )
  );
  body.appendChild(el('div', 'setting-note', tr('カラーリング')));
  body.appendChild(colorThemePicker());
  body.appendChild(el('div', 'setting-head', tr('翻訳')));
  body.appendChild(
    settingRow(
      tr('翻訳先言語'),
      editSelect(
        TRANSLATE_TARGET_LANGS.map((l) => [l[0], tr(l[1])]),
        s.translateTargetLang || 'ja',
        (v) => {
          s.translateTargetLang = v;
          save();
        }
      )
    )
  );
  body.appendChild(el('div', 'setting-head', tr('検索')));
  body.appendChild(
    settingRow(
      tr('検索エンジン'),
      editSelect(
        L.SEARCH_ENGINES.map((e) => [e.id, tr(e.name)]),
        s.searchEngine || 'duckduckgo',
        (v) => {
          s.searchEngine = v;
          save();
          rerender();
        }
      )
    )
  );
  if (s.searchEngine === 'custom') {
    const customInput = document.createElement('input');
    customInput.type = 'text';
    customInput.className = 'setting-input';
    customInput.placeholder = 'https://example.com/search?q=%s';
    customInput.value = s.searchCustomUrl || '';
    customInput.onchange = () => {
      s.searchCustomUrl = customInput.value.trim();
      save();
    };
    body.appendChild(settingRow(tr('カスタム検索URL（%s）'), customInput));
  }
  body.appendChild(el('div', 'setting-head', 'AI'));
  aiSettingsFields(body, status, rerender);
  body.appendChild(el('div', 'setting-head', tr('背景')));
  backgroundFields(body, 'chrome', tr('タブバー'), rerender);
  backgroundFields(body, 'home', tr('ホーム画面'), rerender);
  /* --- advanced settings --- */
  const toggle = el(
    'button',
    'advanced-toggle',
    tr('高度な設定 ') + (advancedSettingsOpen ? '▾' : '▸')
  );
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', advancedSettingsOpen ? 'true' : 'false');
  const advanced = el('div', '');
  advanced.id = 'advanced-settings';
  advanced.hidden = !advancedSettingsOpen;
  toggle.onclick = () => {
    advancedSettingsOpen = !advancedSettingsOpen;
    advanced.hidden = !advancedSettingsOpen;
    toggle.textContent = tr('高度な設定 ') + (advancedSettingsOpen ? '▾' : '▸');
    toggle.setAttribute(
      'aria-expanded',
      advancedSettingsOpen ? 'true' : 'false'
    );
  };
  body.appendChild(toggle);
  advanced.appendChild(el('div', 'setting-head', tr('ユーザーCSS')));
  userCssFields(advanced, rerender);
  advanced.appendChild(el('div', 'setting-head', tr('更新')));
  updateSettingsFields(advanced, rerender);
  advanced.appendChild(el('div', 'setting-head', tr('問い合わせ')));
  const contactInput = document.createElement('input');
  contactInput.type = 'text';
  contactInput.placeholder = 'https://github.com/…/issues';
  contactInput.value = s.contactUrl || '';
  contactInput.onchange = () => {
    s.contactUrl = contactInput.value.trim();
    save();
  };
  advanced.appendChild(settingRow(tr('問い合わせURL'), contactInput));
  advanced.appendChild(
    el(
      'div',
      'setting-note',
      tr(
        '空欄の場合は既定の連絡先（paradoxbrowser@gmail.com）が使われます。URLを設定すると、問い合わせページへの導線も追加されます。'
      )
    )
  );
  advanced.appendChild(el('div', 'setting-head', 'ParadoX Hub'));
  const hubInput = document.createElement('input');
  hubInput.type = 'text';
  hubInput.placeholder =
    'https://paradox-browser.github.io/ParadoX-Hub/registry.json';
  hubInput.value = s.hubRegistryUrl || '';
  hubInput.onchange = () => {
    s.hubRegistryUrl = hubInput.value.trim();
    save();
  };
  advanced.appendChild(settingRow(tr('HubレジストリURL'), hubInput));
  advanced.appendChild(
    el('div', 'setting-note', tr('空欄で既定のHubを使います。'))
  );
  body.appendChild(advanced);
}

/* --- first-launch setup wizard ---
   Step by step from 「はじめまして」 instead of one big form:
   welcome → theme → AI on/off → provider + API key → done.
   Pictures do the talking (logo, branch art, theme previews);
   wording stays short. Back / next / skip, with a slide
   transition whose direction follows the navigation.
   Re-running from settings opens the same wizard. */

const obWizard = {
  step: 0, // index into obSteps()
  dir: 1, // 1 = forward, -1 = back (transition direction)
  status: null, // aiStatus() result (which keys are saved)
  keyDraft: '', // typed-but-unsaved API key, kept across steps
  busy: false
};

function obSteps() {
  const steps = ['welcome', 'privacy', 'theme', 'ai'];
  if (settings().aiEnabled) steps.push('provider');
  steps.push('sync', 'done');
  return steps;
}

async function openOnboarding(startStep) {
  /* The wizard is a full-screen overlay in this renderer, but a
     WebContentsView always paints above the HTML: without hiding the
     page view, the wizard card is covered by the page and only its
     dark dim layer shows over the toolbar (toolbar looks black and
     unreadable while the page stays normal). Hide the view for the
     whole time the wizard is open, like the splash motion does. */
  onboardingOpen = true;
  syncVisibility();
  obWizard.status = await api.aiStatus().catch(() => null);
  await refreshSyncStatus();
  obWizard.keyDraft = '';
  obWizard.dir = 1;
  const steps = obSteps();
  const at = steps.indexOf(startStep);
  obWizard.step = at >= 0 ? at : 0;
  renderOnboardingStep();
  const ob = $('#onboarding');
  ob.hidden = false;
  requestAnimationFrame(() => ob.classList.add('show'));
}

function closeOnboarding() {
  const s = settings();
  s.onboarded = true;
  applySettings();
  save();
  const ob = $('#onboarding');
  ob.classList.remove('show');
  setTimeout(() => {
    ob.hidden = true;
  }, 260);
  onboardingOpen = false;
  syncVisibility();
  maybeShowSplash();
  setTimeout(() => maybeCheckGithubUpdate(false), 3000);
}

function obGo(delta) {
  const steps = obSteps();
  const next = Math.max(0, Math.min(steps.length - 1, obWizard.step + delta));
  if (next === obWizard.step) return;
  obWizard.dir = delta > 0 ? 1 : -1;
  obWizard.step = next;
  renderOnboardingStep();
}

/* Save a typed API key (if any) before leaving the provider step.
   Returns false when the step should stay put (bad input). */
async function obSaveKeyDraft() {
  const s = settings();
  const key = obWizard.keyDraft.trim();
  if (!key) return true;
  if (s.aiProvider === 'muse' && !/^https:\/\//i.test(s.aiEndpoint || '')) {
    showToast(tr('エンドポイントURLを入力してください'));
    return false;
  }
  const res = await api.aiSetKey(s.aiProvider, key).catch(() => null);
  if (!res || !res.ok) {
    showToast(tr('APIキーを保存できませんでした'));
    return false;
  }
  obWizard.keyDraft = '';
  if (obWizard.status) obWizard.status.keys[s.aiProvider] = true;
  return true;
}

async function obNext() {
  if (obWizard.busy) return;
  const steps = obSteps();
  const here = steps[obWizard.step];
  if (here === 'privacy' && !settings().privacyAgreed) return;
  if (here === 'done') {
    closeOnboarding();
    return;
  }
  if (here === 'provider') {
    obWizard.busy = true;
    const ok = await obSaveKeyDraft();
    obWizard.busy = false;
    if (!ok) return;
  }
  obGo(1);
}

function obChoiceCard(cls, on, build, onPick) {
  const card = el('button', 'ob-choice ' + cls + (on ? ' on' : ''));
  card.type = 'button';
  card.setAttribute('aria-pressed', on ? 'true' : 'false');
  build(card);
  const check = el('span', 'ob-check');
  check.appendChild(icon('check'));
  card.appendChild(check);
  card.onclick = () => {
    card.parentElement.querySelectorAll('.ob-choice').forEach((c) => {
      c.classList.toggle('on', c === card);
      c.setAttribute('aria-pressed', c === card ? 'true' : 'false');
    });
    onPick();
  };
  return card;
}

/* Setup illustrations: simple thin-line, isometric-flavoured
   diagrams with plenty of whitespace, in ParadoX purple/blue.
   One small picture per step (browser window, sun/moon, speech
   bubbles, key, check). No character artwork here. */
const OB_ILLUS = {
  /* isometric browser window with a branching tree on its face */
  welcome:
    '<ellipse cx="160" cy="272" rx="108" ry="17" fill="rgba(99,102,241,.10)"/>' +
    '<polygon points="85,98 160,62 235,98 160,134" fill="rgba(255,255,255,.75)"/>' +
    '<polygon points="85,98 160,134 160,240 85,204" fill="rgba(167,139,250,.20)"/>' +
    '<polygon points="160,134 235,98 235,204 160,240" fill="rgba(96,165,250,.20)"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="85,98 160,62 235,98 160,134"/>' +
    '<path d="M85 98 V204 L160 240 V134 M235 98 V204 L160 240"/>' +
    '</g>' +
    '<g stroke="#8b7fe0" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M100 122 L145 144" fill="none"/>' +
    '<path d="M100 142 L132 157" fill="none"/>' +
    '<path d="M100 162 L145 184" fill="none"/>' +
    '</g>' +
    '<g fill="none" stroke="#4f7fe0" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M188 226 V188 L214 172"/>' +
    '<path d="M188 188 L176 168"/>' +
    '<path d="M214 172 L214 140"/>' +
    '</g>' +
    '<g fill="#fff" stroke="#4f7fe0" stroke-width="2.5">' +
    '<circle cx="188" cy="226" r="5"/><circle cx="188" cy="188" r="4.5"/>' +
    '<circle cx="214" cy="140" r="4.5"/><circle cx="176" cy="168" r="4"/>' +
    '</g>' +
    '<g fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M62 70 v14 M55 77 h14"/>' +
    '<path d="M258 150 v12 M252 156 h12"/>' +
    '</g>' +
    '<circle cx="252" cy="66" r="4" fill="none" stroke="#60a5fa" stroke-width="2.5"/>',
  /* sun over a window plane */
  light:
    '<ellipse cx="110" cy="128" rx="78" ry="12" fill="rgba(99,102,241,.10)"/>' +
    '<polygon points="48,92 110,62 172,92 110,122" fill="rgba(255,255,255,.8)"/>' +
    '<polygon points="48,92 110,122 110,132 48,102" fill="rgba(167,139,250,.25)"/>' +
    '<polygon points="110,122 172,92 172,102 110,132" fill="rgba(96,165,250,.25)"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="48,92 110,62 172,92 110,122"/>' +
    '<path d="M48 92 V102 L110 132 V122 M172 92 V102 L110 132"/>' +
    '</g>' +
    '<circle cx="110" cy="44" r="17" fill="rgba(253,224,71,.35)" ' +
    'stroke="#d9a441" stroke-width="2.5"/>' +
    '<g stroke="#d9a441" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M110 14 V20 M82 24 L87 29 M138 24 L133 29 ' +
    'M76 44 H82 M138 44 H144"/>' +
    '</g>',
  /* moon and stars over a window plane */
  dark:
    '<ellipse cx="110" cy="128" rx="78" ry="12" fill="rgba(99,102,241,.14)"/>' +
    '<polygon points="48,92 110,62 172,92 110,122" fill="rgba(99,102,241,.28)"/>' +
    '<polygon points="48,92 110,122 110,132 48,102" fill="rgba(76,29,149,.35)"/>' +
    '<polygon points="110,122 172,92 172,102 110,132" fill="rgba(30,64,175,.35)"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="48,92 110,62 172,92 110,122"/>' +
    '<path d="M48 92 V102 L110 132 V122 M172 92 V102 L110 132"/>' +
    '</g>' +
    '<path d="M124 22 a20 20 0 1 0 12 30 a16 16 0 1 1 -12 -30z" ' +
    'fill="rgba(196,181,253,.4)" stroke="#7c6bd9" stroke-width="2.5" ' +
    'stroke-linejoin="round"/>' +
    '<g fill="none" stroke="#60a5fa" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M76 30 v10 M71 35 h10"/>' +
    '<path d="M150 44 v8 M146 48 h8"/>' +
    '</g>',
  /* two speech-bubble planes */
  ai:
    '<ellipse cx="160" cy="272" rx="104" ry="16" fill="rgba(99,102,241,.10)"/>' +
    '<polygon points="128,66 248,96 248,168 128,138" fill="rgba(96,165,250,.16)"/>' +
    '<g fill="none" stroke="#7aa5e8" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="128,66 248,96 248,168 128,138"/>' +
    '</g>' +
    '<g stroke="#9db9ec" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M150 104 L226 123"/><path d="M150 122 L206 136"/>' +
    '</g>' +
    '<polygon points="66,118 206,88 206,196 66,226" fill="rgba(255,255,255,.8)"/>' +
    '<polygon points="104,218 88,254 140,208" fill="rgba(255,255,255,.8)"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="66,118 206,88 206,196 66,226"/>' +
    '<path d="M104 218 L88 254 L140 208"/>' +
    '</g>' +
    '<g stroke="#8b7fe0" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M90 140 L182 120"/><path d="M90 162 L182 142"/>' +
    '<path d="M90 184 L146 172"/>' +
    '</g>' +
    '<path d="M238 52 l3.5 9.5 L251 65 l-9.5 3.5 L238 78 l-3.5 -9.5 ' +
    'L225 65 l9.5 -3.5z" fill="rgba(167,139,250,.3)" stroke="#7c6bd9" ' +
    'stroke-width="2.5" stroke-linejoin="round"/>',
  /* a key, lying flat */
  provider:
    '<ellipse cx="160" cy="104" rx="104" ry="13" fill="rgba(99,102,241,.10)"/>' +
    '<circle cx="104" cy="58" r="30" fill="rgba(255,255,255,.65)" ' +
    'stroke="#6d5bd0" stroke-width="2.5"/>' +
    '<circle cx="104" cy="58" r="13" fill="none" stroke="#8b7fe0" ' +
    'stroke-width="2.5"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M130 72 L226 96"/>' +
    '<path d="M196 88 L196 112"/>' +
    '<path d="M222 95 L222 124"/>' +
    '</g>' +
    '<g fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M60 24 v12 M54 30 h12"/>' +
    '</g>' +
    '<circle cx="256" cy="40" r="4" fill="none" stroke="#60a5fa" stroke-width="2.5"/>',
  /* check over a window plane */
  done:
    '<ellipse cx="160" cy="238" rx="100" ry="15" fill="rgba(99,102,241,.10)"/>' +
    '<polygon points="72,176 160,134 248,176 160,218" fill="rgba(255,255,255,.75)"/>' +
    '<polygon points="72,176 160,218 160,230 72,188" fill="rgba(167,139,250,.25)"/>' +
    '<polygon points="160,218 248,176 248,188 160,230" fill="rgba(96,165,250,.25)"/>' +
    '<g fill="none" stroke="#6d5bd0" stroke-width="2.5" stroke-linejoin="round">' +
    '<polygon points="72,176 160,134 248,176 160,218"/>' +
    '<path d="M72 176 V188 L160 230 V218 M248 176 V188 L160 230"/>' +
    '</g>' +
    '<circle cx="160" cy="92" r="44" fill="rgba(167,139,250,.18)" ' +
    'stroke="#6d5bd0" stroke-width="2.5"/>' +
    '<path d="M138 92 L154 108 L184 74" fill="none" stroke="#4f7fe0" ' +
    'stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<g fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M84 64 v12 M78 70 h12"/>' +
    '<path d="M238 84 v10 M233 89 h10"/>' +
    '</g>'
};
const OB_ILLUS_BOX = {
  welcome: '0 0 320 320',
  ai: '0 0 320 320',
  light: '0 0 220 150',
  dark: '0 0 220 150',
  provider: '0 0 320 140',
  done: '0 0 320 270'
};
function obIllus(kind, cls) {
  const art = el('div', 'ob-illus ' + (cls || ''));
  art.innerHTML =
    '<svg viewBox="' +
    (OB_ILLUS_BOX[kind] || '0 0 320 320') +
    '" aria-hidden="true">' +
    (OB_ILLUS[kind] || '') +
    '</svg>';
  return art;
}

function obLogoMark(cls) {
  const img = document.createElement('img');
  img.className = cls;
  img.src = 'logo.png';
  img.alt = '';
  return img;
}

function obWordmark() {
  const h = el('div', 'ob-wordmark');
  h.append(document.createTextNode('Parado'), el('span', 'logo-x', 'X'));
  return h;
}

function renderOnboardingStep() {
  const s = settings();
  const steps = obSteps();
  obWizard.step = Math.max(0, Math.min(steps.length - 1, obWizard.step));
  const here = steps[obWizard.step];
  const body = $('#onboarding-body');
  body.innerHTML = '';

  /* progress dots + skip */
  const top = el('div', 'ob-top');
  const dots = el('div', 'ob-dots');
  steps.forEach((_, i) => {
    dots.appendChild(
      el(
        'span',
        'ob-dot' +
          (i === obWizard.step ? ' on' : i < obWizard.step ? ' done' : '')
      )
    );
  });
  top.appendChild(dots);
  if (here !== 'done' && settings().privacyAgreed) {
    const skip = el('button', 'ob-skip', tr('スキップ'));
    skip.type = 'button';
    skip.title = tr('あとで設定から変更できます');
    skip.onclick = closeOnboarding;
    top.appendChild(skip);
  }
  body.appendChild(top);

  const stage = el(
    'div',
    'ob-stage ' + (obWizard.dir < 0 ? 'from-back' : 'from-next')
  );

  if (here === 'welcome') {
    const hero = el('div', 'ob-hero');
    const left = el('div', 'ob-hero-text');
    left.appendChild(obLogoMark('ob-hero-logo'));
    left.appendChild(el('div', 'ob-title', tr('はじめまして')));
    left.appendChild(obWordmark());
    left.appendChild(el('div', 'ob-sub', tr('履歴が分岐するブラウザ')));
    left.appendChild(languagePicker(() => renderOnboardingStep()));
    const obCommunity = el('div', 'community-packs');
    left.appendChild(obCommunity);
    if (s.langPackServerUrl) {
      communityPackRows(obCommunity, () => renderOnboardingStep());
    }
    hero.append(left, obIllus('welcome', 'ob-art'));
    stage.appendChild(hero);
  } else if (here === 'privacy') {
    stage.appendChild(el('div', 'ob-title', tr('プライバシーポリシー')));
    stage.appendChild(privacyPolicyEl());
    const agree = el('label', 'privacy-agree');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!s.privacyAgreed;
    box.onchange = () => {
      s.privacyAgreed = box.checked;
      save();
      renderOnboardingStep();
    };
    agree.append(box, el('span', '', tr('プライバシーポリシーに同意します')));
    stage.appendChild(agree);
  } else if (here === 'theme') {
    stage.appendChild(el('div', 'ob-title', tr('テーマを選んでください')));
    const row = el('div', 'ob-choices');
    for (const [val, label] of [
      ['light', tr('ライト')],
      ['dark', tr('ダーク')]
    ]) {
      row.appendChild(
        obChoiceCard(
          'ob-choice-theme',
          s.theme === val,
          (card) => {
            card.appendChild(obIllus(val, 'ob-illus-theme'));
            card.appendChild(el('span', 'ob-choice-label', label));
          },
          () => {
            s.theme = val;
            applySettings();
            save();
          }
        )
      );
    }
    stage.appendChild(row);
  } else if (here === 'ai') {
    const hero = el('div', 'ob-hero ob-hero-ai');
    hero.appendChild(obIllus('ai', 'ob-art'));
    const right = el('div', 'ob-hero-text');
    right.appendChild(el('div', 'ob-title', tr('AI機能を使いますか？')));
    right.appendChild(el('div', 'ob-sub', tr('ページの要約や雑談ができます')));
    const row = el('div', 'ob-choices ob-choices-col');
    row.appendChild(
      obChoiceCard(
        '',
        s.aiEnabled,
        (card) => {
          card.append(
            icon('sparkle'),
            el('span', 'ob-choice-label', tr('使う'))
          );
        },
        () => {
          s.aiEnabled = true;
          applySettings();
          save();
        }
      )
    );
    row.appendChild(
      obChoiceCard(
        '',
        !s.aiEnabled,
        (card) => {
          card.append(icon('x'), el('span', 'ob-choice-label', tr('使わない')));
        },
        () => {
          s.aiEnabled = false;
          applySettings();
          save();
        }
      )
    );
    right.appendChild(row);
    hero.appendChild(right);
    stage.appendChild(hero);
  } else if (here === 'provider') {
    stage.appendChild(el('div', 'ob-title', tr('使用するAIを選んでください')));
    stage.appendChild(obIllus('provider', 'ob-illus-provider'));
    const row = el('div', 'ob-choices ob-choices-provider');
    const marks = { openai: 'G', anthropic: 'C', muse: 'M' };
    for (const [id, meta] of Object.entries(Ai.AI_PROVIDERS)) {
      row.appendChild(
        obChoiceCard(
          'ob-choice-provider',
          s.aiProvider === id,
          (card) => {
            card.appendChild(
              el('span', 'ob-provider-mark ob-mark-' + id, marks[id] || '?')
            );
            card.appendChild(
              el(
                'span',
                'ob-choice-label',
                tr(meta.label).replace(/\s*[（(].*[）)]/, '')
              )
            );
          },
          () => {
            s.aiProvider = id;
            save();
            /* endpoint/model fields depend on the provider */
            obWizard.dir = 1;
            renderOnboardingStep();
          }
        )
      );
    }
    stage.appendChild(row);
    const fields = el('div', 'ob-fields');
    if (s.aiProvider === 'muse') {
      const endpoint = document.createElement('input');
      endpoint.type = 'text';
      endpoint.value = s.aiEndpoint;
      endpoint.placeholder = tr('エンドポイントURL（https://…）');
      endpoint.oninput = () => {
        s.aiEndpoint = endpoint.value.trim();
        save();
      };
      fields.appendChild(endpoint);
    }
    const key = document.createElement('input');
    key.type = 'password';
    key.autocomplete = 'off';
    key.value = obWizard.keyDraft;
    key.placeholder =
      obWizard.status && obWizard.status.keys[s.aiProvider]
        ? tr('APIキー（保存済み）')
        : tr('APIキー');
    key.oninput = () => {
      obWizard.keyDraft = key.value;
    };
    key.onkeydown = (e) => {
      if (e.key === 'Enter') obNext();
    };
    fields.appendChild(key);
    const model = document.createElement('input');
    model.type = 'text';
    model.value = s.aiModel;
    model.placeholder = tr('モデル（空欄で既定）');
    model.oninput = () => {
      s.aiModel = model.value.trim();
      save();
    };
    fields.appendChild(model);
    stage.appendChild(fields);
    stage.appendChild(
      el(
        'div',
        'ob-note',
        tr('キーは暗号化して保存されます。あとで設定から入力することもできます')
      )
    );
  } else if (here === 'sync') {
    stage.appendChild(el('div', 'ob-title', tr('同期')));
    stage.appendChild(
      el('div', 'ob-sub', tr('…メニュー→同期。暗号化して同期'))
    );
    const box = el('div', 'ob-sync');
    syncSettingsFields(box, () => renderOnboardingStep());
    stage.appendChild(box);
    stage.appendChild(el('div', 'ob-note', tr('あとで設定から変更できます')));
  } else if (here === 'done') {
    const hero = el('div', 'ob-done');
    hero.appendChild(obIllus('done', 'ob-illus-done'));
    hero.appendChild(el('div', 'ob-title', tr('準備ができました。')));
    const chips = el('div', 'ob-chips');
    chips.appendChild(
      el('span', 'ob-chip', s.theme === 'light' ? tr('ライト') : tr('ダーク'))
    );
    if (s.aiEnabled) {
      const meta = Ai.AI_PROVIDERS[s.aiProvider];
      chips.appendChild(
        el(
          'span',
          'ob-chip',
          'AI: ' + tr(meta.label).replace(/\s*[（(].*[）)]/, '')
        )
      );
      chips.appendChild(
        el(
          'span',
          'ob-chip',
          obWizard.status && obWizard.status.keys[s.aiProvider]
            ? tr('キー保存済み')
            : tr('キー未入力')
        )
      );
    } else {
      chips.appendChild(el('span', 'ob-chip', tr('AI：使わない')));
    }
    chips.appendChild(
      el(
        'span',
        'ob-chip',
        tr('同期') +
          '：' +
          (syncStatusCache && syncStatusCache.enabled
            ? tr('有効')
            : tr('まだ同期していません'))
      )
    );
    hero.appendChild(chips);
    stage.appendChild(hero);
  }
  body.appendChild(stage);

  /* back / next */
  const nav = el('div', 'ob-nav');
  if (obWizard.step > 0) {
    const back = el('button', 'ob-back', tr('戻る'));
    back.type = 'button';
    back.onclick = () => obGo(-1);
    nav.appendChild(back);
  } else {
    nav.appendChild(el('span', 'ob-nav-spacer'));
  }
  const next = el(
    'button',
    'primary ob-next',
    here === 'done' ? tr('始める') : tr('次へ')
  );
  next.type = 'button';
  if (here === 'privacy' && !s.privacyAgreed) next.disabled = true;
  next.onclick = obNext;
  nav.appendChild(next);
  body.appendChild(nav);
}

/* --- AI panel (a feature, not a mode) --- */

const aiHistory = []; // in-memory only; never persisted
let aiBusy = false;

function aiAddMessage(role, text) {
  const box = $('#ai-messages');
  const msg = el('div', 'ai-msg ai-msg-' + role, text);
  box.appendChild(msg);
  box.scrollTop = box.scrollHeight;
  return msg;
}

function openAiPanel() {
  const s = settings();
  if (!s.aiEnabled) {
    openSettings();
    showToast(tr('設定でAI機能を有効にしてください'));
    return;
  }
  $('#ai-avatar').hidden = !s.aiAvatar;
  const tab = activeTab();
  const attach = $('#ai-attach');
  const canAttach = !!(tab && tab.mode === 'normal' && !isHome(tab));
  attach.disabled = !canAttach;
  if (!canAttach) attach.checked = false;
  $('#ai-attach-label').textContent =
    tab && tab.mode !== 'normal'
      ? tr('ページ内容を添付（通常モードのみ）')
      : tr('ページ内容を添付');
  if (!aiHistory.length && !$('#ai-messages').children.length) {
    aiAddMessage(
      'assistant',
      tr('こんにちは。ページの要約でも雑談でも、聞いてみて。')
    );
  }
  showPanel('ai-panel');
  setTimeout(() => $('#ai-input').focus(), 60);
}

async function sendAiMessage(textOverride) {
  if (aiBusy) return;
  const input = $('#ai-input');
  const text = String(textOverride != null ? textOverride : input.value).trim();
  if (!text) return;
  input.value = '';
  const s = settings();
  aiAddMessage('user', text);
  aiHistory.push({ role: 'user', content: text });
  const pending = aiAddMessage('assistant', tr('考え中…'));
  pending.classList.add('ai-pending');
  aiBusy = true;
  $('#ai-send').disabled = true;
  /* Page content is attached only now, on explicit send, and only
     from a normal-mode tab (the main process enforces this too). */
  let page = null;
  const tab = activeTab();
  if ($('#ai-attach').checked && tab && tab.mode === 'normal' && !isHome(tab)) {
    page = await api.aiPageText(tab.id).catch(() => null);
  }
  const res = await api
    .aiChat({
      provider: s.aiProvider,
      model: s.aiModel,
      endpoint: s.aiEndpoint,
      messages: aiHistory,
      page
    })
    .catch(() => null);
  aiBusy = false;
  $('#ai-send').disabled = false;
  pending.classList.remove('ai-pending');
  if (res && res.ok) {
    pending.textContent = res.text;
    aiHistory.push({ role: 'assistant', content: res.text });
  } else {
    const err = res && res.error;
    pending.textContent =
      err === 'no-api-key'
        ? tr('APIキーが未設定です。…→設定で入力してください。')
        : err === 'no-endpoint'
          ? tr(
              'MuseのエンドポイントURLが未設定です。…→設定で入力してください。'
            )
          : err === 'no-model'
            ? tr('モデル名が未設定です。…→設定で入力してください。')
            : err || tr('AIへの接続に失敗しました');
    pending.classList.add('ai-error');
    aiHistory.pop(); // let the user retry the same question
  }
  const box = $('#ai-messages');
  box.scrollTop = box.scrollHeight;
}

/* ---------- Muse side panel ----------
   muse.ai docked on the right (normal-mode session, so the
   login persists). No official API: context handoff is
   copy-to-clipboard for pasting, nothing is sent automatically.
   Width is remembered in state.ui.musePanelWidth. */
let museOpen = false;
function museWidth() {
  const w = state && state.ui ? Number(state.ui.musePanelWidth) : 0;
  return w >= 280 && w <= 900 ? w : 420;
}
function applyMuseLayout() {
  const side = $('#muse-side');
  side.hidden = !museOpen;
  document.body.classList.toggle('muse-open', museOpen);
  document.documentElement.style.setProperty('--muse-w', museWidth() + 'px');
  $('#btn-muse').classList.toggle('on', museOpen);
}
async function setMuseOpen(open) {
  museOpen = !!open;
  applyMuseLayout();
  await api.musePanel({ open: museOpen, width: museWidth() }).catch(() => {});
  syncVisibility();
}
function toggleMusePanel() {
  setMuseOpen(!museOpen);
}
async function copyMuseContext(what) {
  const ctx = await api.museContext().catch(() => null);
  if (!ctx) {
    showToast(tr('コピーできるページがありません'));
    return;
  }
  const text =
    what === 'selection'
      ? ctx.selection || ''
      : (ctx.title ? ctx.title + '\n' : '') + ctx.url;
  if (!text.trim()) {
    showToast(
      what === 'selection'
        ? tr('選択されているテキストがありません')
        : tr('コピーできるページがありません')
    );
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(tr('コピーしました。Museに貼り付けてください'));
  } catch (_e) {
    showToast(tr('コピーできませんでした'));
  }
}
function bindMusePanel() {
  $('#btn-muse').onclick = toggleMusePanel;
  $('#muse-close').onclick = () => setMuseOpen(false);
  $('#muse-reload').onclick = () => api.museReload();
  $('#muse-copy-url').onclick = () => copyMuseContext('url');
  $('#muse-copy-sel').onclick = () => copyMuseContext('selection');
  $('#muse-resize').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = museWidth();
    const move = (ev) => {
      const w = Math.max(
        280,
        Math.min(900, Math.round(startW + (startX - ev.clientX)))
      );
      if (!state.ui) state.ui = {};
      state.ui.musePanelWidth = w;
      applyMuseLayout();
      api.musePanel({ open: museOpen, width: w }).catch(() => {});
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      save();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
  applyMuseLayout();
}

function bindEvents() {
  const headIcons = {
    'section-panel': 'layers',
    'tab-menu-panel': 'tab',
    'widget-menu-panel': 'grid',
    'search-panel': 'search',
    'worldline-panel': 'tree',
    'menu-panel': 'tab',
    dialog: 'pencil',
    'settings-panel': 'gear',
    'ai-panel': 'sparkle'
  };
  for (const [id, name] of Object.entries(headIcons)) {
    const strong = document.querySelector('#' + id + ' .panel-head strong');
    if (strong && !strong.querySelector('.ui-icon')) {
      strong.prepend(icon(name));
      strong.classList.add('panel-title');
    }
  }
  $('#btn-back').onclick = goBack;
  $('#btn-forward').onclick = goForward;
  bindMiniTree();
  bindBookmarkBar();
  $('#btn-worldline').onclick = () => {
    closeMiniTree();
    togglePanel('worldline-panel');
  };
  $('#btn-reload').onclick = () => {
    const tab = activeTab();
    if (tab && !isHome(tab)) api.viewReload(tab.id);
  };
  $('#btn-bookmark').onclick = toggleBookmark;
  $('#btn-library-save').onclick = saveToLibrary;
  $('#btn-menu').onclick = () => {
    renderMenu();
    togglePanel('menu-panel');
    refreshSyncStatus().then(() => {
      if (!$('#menu-panel').hidden) renderMenu();
    });
  };
  bindMusePanel();
  /* Right-click edit menu (cut/copy/paste/select all) in
     ParadoX's own text fields: address bar, search boxes and
     every dialog input. The native menu is popped by the main
     process; existing right-click panels (tabs, tiles,
     widgets) preventDefault first and are left alone. */
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const t = e.target.closest('input, textarea, [contenteditable]');
    if (!t) return;
    if (
      t.tagName === 'INPUT' &&
      ![
        '',
        'text',
        'search',
        'url',
        'email',
        'password',
        'number',
        'tel'
      ].includes(t.type)
    ) {
      return;
    }
    e.preventDefault();
    const hasSelection =
      t.selectionStart != null
        ? t.selectionStart !== t.selectionEnd
        : String(window.getSelection() || '').length > 0;
    api
      .uiContextMenu({
        x: e.clientX,
        y: e.clientY,
        editable: !t.readOnly && !t.disabled,
        hasSelection
      })
      .catch(() => {});
  });
  $('#btn-ai').onclick = () => {
    if ($('#ai-panel').hidden) openAiPanel();
    else hidePanel('ai-panel');
  };
  $('#ai-send').onclick = () => sendAiMessage();
  $('#ai-input').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendAiMessage();
    }
  });
  document.querySelectorAll('[data-ai-quick]').forEach((b) => {
    b.onclick = () => sendAiMessage(b.dataset.aiQuick);
  });
  $('#btn-sections').onclick = () => togglePanel('section-panel');
  $('#btn-gallery-back').onclick = () => {
    widgetGalleryOpen = false;
    render();
  };
  /* Home search under the logo: same behaviour as the address bar
     (a URL goes there, anything else is a DuckDuckGo search),
     including the same suggestions dropdown and rules. */
  const homeSearchInput = $('#home-search-input');
  const homeSuggestBox = $('#home-suggest');
  $('#home-search').addEventListener('submit', (e) => {
    e.preventDefault();
    if (
      suggestIndex >= 0 &&
      suggestItems[suggestIndex] &&
      suggestInput === homeSearchInput
    ) {
      pickSuggest(suggestIndex);
      return;
    }
    hideSuggest();
    const url = normalizeAddress(homeSearchInput.value);
    const tab = activeTab();
    if (url && tab) {
      recordSearch(tab, homeSearchInput.value);
      homeSearchInput.value = '';
      homeSearchInput.blur();
      navigateTab(tab, url);
    }
  });
  homeSearchInput.addEventListener('input', () =>
    updateSuggest(homeSearchInput, homeSuggestBox)
  );
  homeSearchInput.addEventListener('focus', () => {
    if (homeSearchInput.value.trim()) {
      updateSuggest(homeSearchInput, homeSuggestBox);
    }
  });
  homeSearchInput.addEventListener('blur', () => {
    setTimeout(() => {
      hideSuggest();
      syncVisibility();
    }, 120);
  });
  homeSearchInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' && suggestItems.length) {
      e.preventDefault();
      moveSuggest(1);
    } else if (e.key === 'ArrowUp' && suggestItems.length) {
      e.preventDefault();
      moveSuggest(-1);
    } else if (e.key === 'Escape' && suggestItems.length) {
      e.preventDefault();
      homeSearchInput.value = suggestTyped;
      hideSuggest();
      syncVisibility();
    } else if (e.key === 'Escape') {
      e.target.value = '';
      e.target.blur();
    }
  });
  $('#btn-section-create').onclick = createSection;
  $('#section-new-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') createSection();
    e.stopPropagation();
  });
  document.querySelectorAll('.panel-close').forEach((b) => {
    b.onclick = () => hidePanel(b.dataset.close);
  });
  document.querySelectorAll('#modes button').forEach((b) => {
    b.onclick = () => switchMode(b.dataset.mode);
  });
  $('#btn-new-tab').onclick = () => {
    let days = 3;
    if (state.mode === 'temp' && heldDigits !== '') days = Number(heldDigits);
    newTab(state.mode, state.activeSection[state.mode], null, days);
  };
  const addressInput = $('#address');
  addressInput.addEventListener('input', () => updateSuggest());
  addressInput.addEventListener('focus', () => {
    if (addressInput.value.trim()) updateSuggest();
  });
  addressInput.addEventListener('blur', () => {
    setTimeout(() => {
      hideSuggest();
      syncVisibility();
    }, 120);
  });
  addressInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && suggestItems.length) {
      e.preventDefault();
      e.stopPropagation();
      moveSuggest(1);
    } else if (e.key === 'ArrowUp' && suggestItems.length) {
      e.preventDefault();
      e.stopPropagation();
      moveSuggest(-1);
    } else if (e.key === 'Escape' && suggestItems.length) {
      e.preventDefault();
      e.stopPropagation();
      addressInput.value = suggestTyped;
      hideSuggest();
      syncVisibility();
    } else if (e.key === 'Enter') {
      e.stopPropagation();
      if (suggestIndex >= 0 && suggestItems[suggestIndex]) {
        pickSuggest(suggestIndex);
        return;
      }
      hideSuggest();
      const url = normalizeAddress(e.target.value);
      const tab = activeTab();
      if (url && tab) {
        recordSearch(tab, e.target.value);
        navigateTab(tab, url);
        e.target.blur();
      }
      syncVisibility();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (
      /^[0-9]$/.test(e.key) &&
      !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)
    ) {
      if (!heldKeys.has(e.key)) {
        heldKeys.add(e.key);
        heldDigits += e.key;
      }
    }
    if (e.key === 'Escape') {
      if (!$('#findbar').hidden) {
        closeFindBar();
        return;
      }
      for (const id of PANEL_IDS) {
        document.getElementById(id).hidden = true;
      }
      hideSuggest();
      if (widgetGalleryOpen) {
        widgetGalleryOpen = false;
        render();
      } else {
        syncVisibility();
      }
    }
  });
  document.addEventListener('keyup', (e) => {
    if (/^[0-9]$/.test(e.key)) {
      heldKeys.delete(e.key);
      if (!heldKeys.size) heldDigits = '';
    }
  });
  $('#search-input').addEventListener('input', renderSearch);
  $('#search-scope').addEventListener('change', renderSearch);
  for (const id of ['field-content', 'field-link', 'field-memo']) {
    document.getElementById(id).addEventListener('change', renderSearch);
  }
  document.querySelectorAll('#search-mode button').forEach((b) => {
    b.onclick = () => {
      searchMode = b.dataset.searchMode;
      document
        .querySelectorAll('#search-mode button')
        .forEach((x) => x.classList.toggle('on', x === b));
      renderSearch();
    };
  });

  api.onNav(({ tabId, url, title, redirect, inPage }) => {
    const tab = tabById(tabId);
    if (!tab) return;
    const cur = currentNode(tab);
    const expectedUrl = suppressNav.get(tabId) || null;
    const decision = L.navDecision({
      currentUrl: cur ? cur.url : null,
      url,
      redirect: !!redirect,
      inPage: !!inPage,
      expectedUrl,
      chainFresh: (chainUntil.get(tabId) || 0) > Date.now()
    });
    if (decision === 'ignore') return;
    if (decision === 'update') {
      /* Same tab, same node: our own load arriving, its redirect
         chain, a reload, a hash change, or a redirect continuing the
         chain just recorded. The expected-load token is consumed by
         the main navigation it was waiting for; a token that never
         matches must not swallow a later real navigation. */
      if (!inPage) suppressNav.delete(tabId);
      if (redirect || expectedUrl) {
        chainUntil.set(tabId, Date.now() + 15000);
      }
      cur.url = url;
      if (title) cur.title = title;
      cur.lastOpenedAt = Date.now();
      recordPageHistory(tab, url, cur.title);
      render();
      ensureFavicon(tab, []);
      return;
    }
    /* Every other page move is recorded as a new worldline node in
       the same tab: link clicks, form submits, redirect chains that
       start from a settled page (login flows), and SPA moves that
       change the path/query. The previous page stays as the parent,
       so back always has somewhere to go. */
    suppressNav.delete(tabId);
    const node = L.addChild(tab.nodes, cur.id, url, title || '');
    tab.currentNodeId = node.id;
    emitExtEvent('tree.nodeAdded', tab.mode, tab.id, {
      tabId: tab.id,
      nodeId: node.id,
      parentId: node.parentId,
      title: node.title || '',
      url: node.url
    });
    recordPageHistory(tab, url, title || '');
    chainUntil.set(tabId, Date.now() + 15000);
    render();
    ensureFavicon(tab, []);
  });
  api.onLoading(({ tabId, loading }) => {
    if (!loading) {
      refreshHistorySummary(tabById(tabId));
      /* Page settled: only a short grace period for late redirects,
         after which a redirect is a new move worth recording. */
      const until = chainUntil.get(tabId) || 0;
      chainUntil.set(tabId, Math.min(until, Date.now() + 2000));
    }
  });
  api.onCredOffer((offer) => offerSaveCredential(offer));
  api.onLoginForm(({ tabId, origin }) => {
    const tab = tabById(tabId);
    if (!tab || tab.mode !== 'normal' || tabId !== state.activeTabId) return;
    api
      .pwStatus()
      .then((status) => {
        if (status.configured) {
          showToast(tr('メニュー→パスワード→自動入力'));
        }
      })
      .catch(() => {});
    void origin;
  });
  api.onFavicon(({ tabId, url, favicons }) => {
    const tab = tabById(tabId);
    if (!tab) return;
    const cur = currentNode(tab);
    /* Only for the page the tab is actually on now. */
    if (!cur || L.originOfUrl(cur.url) !== L.originOfUrl(url)) return;
    ensureFavicon(tab, favicons);
  });
  api.onTitle(({ tabId, title, url }) => {
    const tab = tabById(tabId);
    if (!tab) return;
    const cur = currentNode(tab);
    if (cur && (cur.url === url || !url)) {
      cur.title = title;
      renderChrome();
      renderTabs();
      save();
    }
  });
  api.onShortcut(handleShortcut);
  api.onDownload(onDownloadUpdate);
  if (api.onTranslateProgress) {
    api.onTranslateProgress((p) => {
      if (p && p.message) showToast(p.message);
    });
  }
  api.onFindResult(({ tabId, active, total }) => {
    if (tabId !== findTabId) return;
    $('#find-count').textContent = total ? active + '/' + total : '0/0';
  });
  const findInput = $('#find-input');
  findInput.addEventListener('input', () => runFind(true, false));
  findInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') runFind(!e.shiftKey, true);
    else if (e.key === 'Escape') closeFindBar();
  });
  $('#find-next').onclick = () => runFind(true, true);
  $('#find-prev').onclick = () => runFind(false, true);
  $('#find-close').onclick = closeFindBar;
  api.onOpenTab(({ fromTabId, url }) => {
    const from = tabById(fromTabId);
    const mode = from ? from.mode : state.mode;
    const sectionId = from ? from.sectionId : state.activeSection[mode];
    const days =
      mode === 'temp' && from && from.expiresAt
        ? Math.max(0, Math.round((from.expiresAt - Date.now()) / L.DAY_MS))
        : 3;
    newTab(mode, sectionId, url, days);
  });
  if (api.onExtApiRequest) api.onExtApiRequest(handleExtApiRequest);

  const wlPanel = $('#worldline-panel');
  const applyWlSize = () => {
    const size = state.ui && state.ui.worldlinePanel;
    if (size && size.w && size.h) {
      wlPanel.style.width = size.w + 'px';
      wlPanel.style.height = size.h + 'px';
    }
  };
  applyWlSize();
  $('#worldline-resize').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX,
      startY = e.clientY;
    const startW = wlPanel.offsetWidth,
      startH = wlPanel.offsetHeight;
    const move = (ev) => {
      /* Leave at least ~200px of live page beside the panel. */
      const w = Math.max(
        280,
        Math.min(window.innerWidth - 248, startW + ev.clientX - startX)
      );
      const h = Math.max(
        180,
        Math.min(window.innerHeight - 144, startH + ev.clientY - startY)
      );
      wlPanel.style.width = w + 'px';
      wlPanel.style.height = h + 'px';
      syncVisibility();
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      if (!state.ui) state.ui = {};
      state.ui.worldlinePanel = {
        w: wlPanel.offsetWidth,
        h: wlPanel.offsetHeight
      };
      save();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });

  $('#splash').addEventListener('pointerdown', dismissSplash);
  document.addEventListener(
    'keydown',
    () => {
      if (splashOpen) dismissSplash();
    },
    true
  );
  window.addEventListener('resize', syncVisibility);
  /* While only the toast raises the chrome view over the page,
     forward wheel scrolling to the page underneath so reading
     never stalls for the toast's few seconds. */
  document.addEventListener(
    'wheel',
    (e) => {
      if (!document.body.classList.contains('page-open')) return;
      const toast = document.getElementById('toast');
      if (!toast || toast.hidden) return;
      const blocking = [
        ...PANEL_IDS,
        'mini-tree',
        'suggest',
        'home-suggest',
        'findbar'
      ].some((id) => {
        const elx = document.getElementById(id);
        return elx && !elx.hidden;
      });
      if (blocking || !api.viewWheel) return;
      api.viewWheel({
        x: e.clientX,
        y: e.clientY,
        deltaX: e.deltaX,
        deltaY: e.deltaY
      });
    },
    { passive: true }
  );
  const reportChromeHeight = () => {
    const h = $('#chrome').getBoundingClientRect().height;
    document.documentElement.style.setProperty('--chrome-h', h + 'px');
    api.chromeHeight(h);
  };
  new ResizeObserver(reportChromeHeight).observe($('#chrome'));
  reportChromeHeight();
}

/* ---------- startup motion (first launch of the day) ---------- */

/* The X slips out of the ring, travels right, and "Parado" forms to
   its left, leaving the ParadoX wordmark. Plays once per local day
   (state.ui.splashDate); any click or key skips it. The page view
   stays hidden underneath while it plays (see syncVisibility). */
let splashTimer = null;
function dismissSplash() {
  if (!splashOpen) return;
  splashOpen = false;
  clearTimeout(splashTimer);
  const splash = $('#splash');
  splash.classList.add('splash-out');
  setTimeout(() => {
    splash.hidden = true;
    splash.classList.remove('play', 'splash-out');
  }, 560);
  syncVisibility();
}

function maybeShowSplash() {
  const forced = /[?&]splash=1/.test(window.location.search);
  if (!state.ui) state.ui = {};
  if (!forced && !L.shouldShowSplash(state.ui.splashDate, new Date())) {
    return;
  }
  state.ui.splashDate = L.dateKeyLocal(new Date());
  save();
  if (
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  const splash = $('#splash');
  splashOpen = true;
  splash.hidden = false;
  splash.classList.remove('play', 'splash-out');
  void splash.offsetWidth; // restart the CSS animation
  splash.classList.add('play');
  splashTimer = setTimeout(dismissSplash, 2100);
  syncVisibility();
}

/* Screenshot fixture (--screenshot-state=tree): a branched tree with
   local example nodes and inline SVG icons, no network. */
function setupTreeScreenshot() {
  const tab = activeTab();
  if (!tab) return;
  const now = Date.now();
  const mk = (parent, url, title, minsAgo) => {
    const n = L.addChild(
      tab.nodes,
      parent.id,
      url,
      title,
      now - minsAgo * 60000
    );
    n.lastOpenedAt = now - minsAgo * 60000;
    return n;
  };
  const root = tab.nodes[tab.rootId];
  root.lastOpenedAt = now - 95 * 60000;
  const wiki = mk(root, 'https://ja.wikipedia.org/', 'Wikipedia', 90);
  const osaka = mk(
    wiki,
    'https://ja.wikipedia.org/wiki/osaka',
    tr('大坂の陣 - Wikipedia'),
    80
  );
  const toyotomi = mk(
    osaka,
    'https://ja.wikipedia.org/wiki/toyotomi',
    tr('豊臣政権 - Wikipedia'),
    70
  );
  const ieyasu = mk(
    osaka,
    'https://ja.wikipedia.org/wiki/ieyasu',
    tr('徳川家康 - Wikipedia'),
    60
  );
  ieyasu.pinned = true;
  const edo = mk(
    osaka,
    'https://ja.wikipedia.org/wiki/edo',
    tr('江戸幕府 - Wikipedia'),
    50
  );
  edo.permanent = true;
  const video = mk(root, 'https://www.youtube.com/', 'YouTube', 40);
  mk(
    video,
    'https://www.youtube.com/watch?v=example',
    tr('作業用BGM - YouTube'),
    35
  );
  const arch = mk(wiki, 'https://wiki.archlinux.jp/', 'ArchWiki', 25);
  const install = mk(
    arch,
    'https://wiki.archlinux.jp/install',
    tr('インストールガイド - ArchWiki'),
    12
  );
  /* Long straight run under YouTube: folds into a …n row. */
  let chainParent = video;
  for (let i = 0; i < 7; i++) {
    chainParent = mk(
      chainParent,
      'https://www.youtube.com/watch?v=chain' + i,
      'Chain ' + i + ' - YouTube',
      30 - i
    );
  }
  tab.currentNodeId = install.id;
  arch.lastChildId = install.id;
  wiki.lastChildId = arch.id;
  root.lastChildId = wiki.id;
  const iconSvg = (letter, color) =>
    'data:image/svg+xml;base64,' +
    btoa(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
        '<rect width="32" height="32" rx="7" fill="' +
        color +
        '"/>' +
        '<text x="16" y="22" font-size="17" text-anchor="middle" ' +
        'fill="#fff" font-family="sans-serif">' +
        letter +
        '</text></svg>'
    );
  state.favicons = {
    'https://ja.wikipedia.org': {
      data: iconSvg('W', '#5b6472'),
      updatedAt: now,
      lastUsedAt: now
    },
    'https://www.youtube.com': {
      data: iconSvg('Y', '#c4302b'),
      updatedAt: now,
      lastUsedAt: now
    },
    'https://wiki.archlinux.jp': {
      data: iconSvg('A', '#1793d1'),
      updatedAt: now,
      lastUsedAt: now
    }
  };
  void toyotomi;
  state.settings.onboarded = true;
  render();
  showPanel('worldline-panel');
}

/* Screenshot fixtures (--screenshot-state=overlay[-menu|
   -mini|-mini-deep|-dialog]): popups over whatever page the seeded state
   opened (a local fixture page in tests), so the composite
   screenshot can show they paint over the page without the
   page shrinking or jumping. No network of its own: the
   suggestion query is the page host, which reads as a URL and
   therefore stays local-only. */
/* Deep-tree fixture for the fisheye mini tree screenshot: a long
   lineage with side branches and a long main line ahead, local
   example nodes only, no network. */
function setupDeepMiniScreenshot() {
  const tab = activeTab();
  if (!tab) return;
  const now = Date.now();
  let parent = tab.nodes[tab.rootId];
  parent.lastOpenedAt = now - 300 * 60000;
  const chain = [parent];
  for (let i = 0; i < 28; i++) {
    const node = L.addChild(
      tab.nodes,
      parent.id,
      'paradox://page-' + i,
      'Page ' + i + ' — deep history node',
      now - (280 - i * 8) * 60000
    );
    node.lastOpenedAt = now - (280 - i * 8) * 60000;
    for (let j = 0; j < 4; j++) {
      const side = L.addChild(
        tab.nodes,
        parent.id,
        'paradox://side-' + i + '-' + j,
        'Branch ' + i + '-' + j,
        now - (279 - i * 8) * 60000
      );
      side.lastOpenedAt = now - (279 - i * 8) * 60000;
    }
    parent.lastChildId = node.id;
    chain.push(node);
    parent = node;
  }
  tab.currentNodeId = chain[14].id;
  state.bookmarks = [];
  state.settings.onboarded = true;
  render();
  openMiniTree({ keyboard: true });
}

/* Design fixture for the approved spherical mini tree: short
   names (overlay-mini-short) and long real-world titles
   (overlay-mini-long), local example nodes only. */
function setupMiniDesignScreenshot(longTitles) {
  const tab = activeTab();
  if (!tab) return;
  const now = Date.now();
  const root = tab.nodes[tab.rootId];
  const mk = (parent, slug, title, mins) => {
    const n = L.addChild(
      tab.nodes,
      parent.id,
      'paradox://' + slug,
      title,
      now - mins * 60000
    );
    n.lastOpenedAt = now - mins * 60000;
    return n;
  };
  const t = longTitles
    ? {
        gp: '日本の鉄道駅一覧 - Wikipedia',
        parent: '多摩科学技術高等学校の公式サイト',
        parentSib: '首都圏ダイヤ改正のお知らせ 2026年春',
        parentSib2: 'paradox-browser/paradox: worldline browser',
        sibAbove: '【ゆっくり解説】戻るボタンに世界線を入れてみた結果',
        cur: '戻っても未来は消えないブラウザを自作してみた【ParadoX開発記録】',
        sibBelow: 'Chromium履歴APIの仕様と実装メモまとめ',
        sibBelow2: 'Electron自動更新とロールバックの設計',
        nextAbove: 'Hover&Clickカスケード方式の検討メモ',
        next: '魚眼UIで分岐履歴を見せる試み',
        nextBelow: 'CSS球面ワープで文字を歪める方法',
        nextBelow2: 'GitHub Organizationの作り方と名前の決め方'
      }
    : {
        gp: '港の記録',
        parent: '分岐点の駅',
        parentSib: '古い地図',
        parentSib2: '灯台',
        sibAbove: '時計塔',
        cur: '書庫の入口',
        sibBelow: '駅前の広場',
        sibBelow2: '地下書庫',
        nextAbove: '閲覧室',
        next: '奥の書庫',
        nextBelow: '螺旋階段',
        nextBelow2: '地下室'
      };
  const gp = mk(root, 'gp', t.gp, 90);
  const parentSib = mk(gp, 'parent-sib', t.parentSib, 80);
  const parent = mk(gp, 'parent', t.parent, 70);
  const parentSib2 = mk(gp, 'parent-sib2', t.parentSib2, 60);
  gp.lastChildId = parent.id;
  const sibAbove = mk(parent, 'sib-above', t.sibAbove, 55);
  const cur = mk(parent, 'cur', t.cur, 50);
  const sibBelow = mk(parent, 'sib-below', t.sibBelow, 45);
  const sibBelow2 = mk(parent, 'sib-below2', t.sibBelow2, 40);
  parent.lastChildId = cur.id;
  const nextAbove = mk(cur, 'next-above', t.nextAbove, 35);
  const next = mk(cur, 'next', t.next, 30);
  const nextBelow = mk(cur, 'next-below', t.nextBelow, 25);
  const nextBelow2 = mk(cur, 'next-below2', t.nextBelow2, 20);
  cur.lastChildId = next.id;
  void parentSib;
  void parentSib2;
  void sibAbove;
  void sibBelow;
  void sibBelow2;
  void nextAbove;
  void nextBelow;
  void nextBelow2;
  tab.currentNodeId = cur.id;
  state.bookmarks = [];
  state.settings.onboarded = true;
  render();
  openMiniTree({ keyboard: true });
}

function setupOverlayScreenshot(kind) {
  state.settings.onboarded = true;
  render();
  if (kind === 'overlay-bookmark-bar') {
    openBookmarkBar();
  } else if (kind === 'overlay-menu') {
    renderMenu();
    showPanel('menu-panel');
  } else if (kind === 'overlay-mini-deep') {
    setupDeepMiniScreenshot();
  } else if (kind === 'overlay-mini-short') {
    setupMiniDesignScreenshot(false);
  } else if (kind === 'overlay-mini-long') {
    setupMiniDesignScreenshot(true);
  } else if (kind === 'overlay-mini') {
    openMiniTree();
  } else if (kind === 'overlay-dialog') {
    openHelpDialog();
  } else if (kind === 'overlay-help-privacy') {
    openHelpDialog();
    setTimeout(() => {
      const elx = document.querySelector('.help-privacy');
      if (elx) elx.scrollIntoView({ block: 'start' });
    }, 350);
  } else if (kind === 'overlay-history') {
    state.pageHistory = [
      {
        url: 'https://example.com/air',
        title: 'AIR (ゲーム) - Wikipedia',
        description:
          'Keyが制作した恋愛アドベンチャーゲーム。夏の海辺の町を舞台に、主人公と少女たちの物語が描かれる。',
        at: Date.now() - 3600000
      },
      {
        url: 'https://example.com/key',
        title: 'Key (ゲームブランド) - Wikipedia',
        description: '株式会社ビジュアルアーツのゲームブランド。',
        at: Date.now() - 7200000
      },
      {
        url: 'https://example.com/no-summary',
        title: '概要のないページ',
        description: '',
        at: Date.now() - 10800000
      }
    ];
    openPageHistoryDialog(activeTab());
  } else if (kind === 'overlay-tiles') {
    /* Home tiles sit below the hero; bring them into frame once
       their favicon fetches have had a moment to land. */
    setTimeout(() => {
      const tiles = $('#tiles');
      if (tiles) tiles.scrollIntoView({ block: 'start' });
    }, 1200);
  } else {
    openMiniTree();
    const addr = $('#address');
    const cur = currentNode(activeTab());
    try {
      addr.value = new URL(cur.url).host;
    } catch (_e) {
      addr.value = '';
    }
    if (addr.value) updateSuggest(addr, $('#suggest'));
    showToast(tr('ブックマークに追加しました'));
  }
  syncVisibility();
}

/* ---------- init ---------- */

/* ParadoX API for extensions (renderer side). The main process
   has already verified the caller extension and its
   paradoxRead / paradoxWrite / paradoxLibrary manifest
   permissions; here the mode scope is enforced again: an
   extension only ever sees tabs/sections of the mode its page
   was opened from, and a temp-mode caller only its own tab.
   The library is the exception: state.library is one list
   shared across modes (including items saved from secret /
   temp tabs), gated by the separate paradoxLibrary permission
   in the main process, so library.list answers the same list
   from any mode. */
function extApiScopedTabs(ctx) {
  return state.tabs.filter(
    (t) => t.mode === ctx.mode && (ctx.mode !== 'temp' || t.id === ctx.tabId)
  );
}

function extApiTabInfo(tab) {
  const node = currentNode(tab);
  return {
    id: tab.id,
    mode: tab.mode,
    sectionId: tab.sectionId,
    active: tab.id === state.activeTabId,
    currentNodeId: tab.currentNodeId,
    title: node ? node.title || '' : '',
    url: node ? node.url : ''
  };
}

function handleExtApiRequest(req) {
  const reply = (payload) => api.extApiRespond(req.requestId, payload);
  try {
    const args = req.args || {};
    const scoped = extApiScopedTabs(req);
    const scopedTab = (tabId) => scoped.find((t) => t.id === tabId) || null;
    const needTab = (tabId) => {
      const tab = tabId ? scopedTab(tabId) : scopedTab(req.tabId) || scoped[0];
      if (!tab) throw new Error(tr('タブが見つかりません'));
      return tab;
    };
    let result;
    switch (req.method) {
      case 'tabs.list':
        result = scoped.map(extApiTabInfo);
        break;
      case 'tabs.current': {
        const tab =
          scopedTab(req.tabId) ||
          scoped.find((t) => t.id === state.activeTabId) ||
          scoped[0];
        result = tab ? extApiTabInfo(tab) : null;
        break;
      }
      case 'tree.get': {
        const tab = needTab(args.tabId);
        result = {
          tabId: tab.id,
          rootId: tab.rootId,
          currentNodeId: tab.currentNodeId,
          nodes: Object.values(tab.nodes).map((n) => ({
            id: n.id,
            parentId: n.parentId,
            children: [...(n.children || [])],
            title: n.title || '',
            url: n.url,
            createdAt: n.createdAt || null,
            lastOpenedAt: n.lastOpenedAt || null,
            pinned: !!n.pinned,
            permanent: !!n.permanent
          }))
        };
        break;
      }
      case 'sections.list':
        result = (state.sections[req.mode] || []).map((sec) => ({
          id: sec.id,
          name: sec.name,
          active: state.activeSection[req.mode] === sec.id,
          tabCount: scoped.filter((t) => t.sectionId === sec.id).length
        }));
        break;
      case 'tree.jump': {
        const tab = needTab(args.tabId);
        if (!tab.nodes[args.nodeId])
          throw new Error(tr('ノードが見つかりません'));
        if (tab.id !== state.activeTabId) activateTab(tab.id);
        jumpToNode(tab, args.nodeId);
        result = extApiTabInfo(tab);
        break;
      }
      case 'tabs.open': {
        const url = normalizeAddress(String(args.url || ''));
        if (!url) throw new Error(tr('URLが不正です'));
        const sections = state.sections[req.mode] || [];
        const sectionId = sections.some((s) => s.id === args.sectionId)
          ? args.sectionId
          : state.activeSection[req.mode];
        const tab = newTab(req.mode, sectionId, url);
        result = extApiTabInfo(tab);
        break;
      }
      case 'tabs.activate': {
        const tab = needTab(args.tabId);
        activateTab(tab.id);
        result = extApiTabInfo(tab);
        break;
      }
      case 'tabs.close': {
        const tab = needTab(args.tabId);
        closeTab(tab.id);
        result = { closed: tab.id };
        break;
      }
      case 'library.list': {
        const rawLimit = Number(args.limit);
        const limit = Number.isFinite(rawLimit)
          ? Math.min(500, Math.max(1, Math.floor(rawLimit)))
          : 100;
        result = [...(state.library || [])]
          .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
          .slice(0, limit)
          .map(libraryItemPayload);
        break;
      }
      case 'events.poll':
        result = L.filterExtEvents(extEventQueue, {
          since: args.since,
          types: args.types,
          limit: args.limit,
          mode: req.mode,
          tabId: req.tabId,
          granted: req.granted || {}
        });
        break;
      case 'sections.activate': {
        const sections = state.sections[req.mode] || [];
        if (!sections.some((s) => s.id === args.sectionId)) {
          throw new Error(tr('セクションが見つかりません'));
        }
        if (state.mode !== req.mode) switchMode(req.mode);
        selectSection(args.sectionId);
        result = { sectionId: args.sectionId };
        break;
      }
      default:
        throw new Error(tr('不明なメソッドです: ') + req.method);
    }
    reply({ ok: true, result });
  } catch (err) {
    reply({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

async function init() {
  if (api.langPacks) {
    try {
      registerLanguagePacks(await api.langPacks());
    } catch (_e) {
      /* Bundled English/Japanese still work without packs. */
    }
  }
  const loaded = await api.loadState();
  state = loaded && loaded.tabs && loaded.tabs.length ? loaded : defaultState();
  for (const mode of ['normal', 'secret', 'temp']) {
    if (!state.sections[mode] || !state.sections[mode].length) {
      state.sections[mode] = [{ id: 'main', name: 'メイン' }];
    }
    if (!state.activeSection[mode]) state.activeSection[mode] = 'main';
  }
  if (!tabById(state.activeTabId)) {
    state.activeTabId = state.tabs[0].id;
    state.mode = state.tabs[0].mode;
  }
  /* Per-mode active tab memory (added in 0.3.6): validate each entry
     really belongs to its mode, then seed from the active tab. */
  if (!state.activeTabByMode) {
    state.activeTabByMode = { normal: null, secret: null, temp: null };
  }
  for (const mode of ['normal', 'secret', 'temp']) {
    const remembered = tabById(state.activeTabByMode[mode]);
    if (!remembered || remembered.mode !== mode) {
      state.activeTabByMode[mode] = null;
    }
  }
  rememberActive(activeTab());
  if (activeTab()) state.mode = activeTab().mode;
  if (!Array.isArray(state.widgets)) state.widgets = [];
  if (!Array.isArray(state.bookmarks)) state.bookmarks = [];
  /* Persistent favicon cache (normal mode only): validate + trim
     whatever a previous version left behind. */
  state.favicons = L.pruneFaviconCache(
    state.favicons && typeof state.favicons === 'object' ? state.favicons : {}
  );
  /* Remove the retired LINE seed even for users who already received
     it, and prune its id from the persisted tile order. */
  const bookmarkCount = state.bookmarks.length;
  state.bookmarks = L.removeSeededLineBookmarks(state.bookmarks);
  let bookmarksChanged = state.bookmarks.length !== bookmarkCount;
  if (bookmarksChanged && Array.isArray(state.tileOrder)) {
    const liveTileIds = new Set([
      ...state.widgets.map((w) => w.id),
      ...state.bookmarks.map((b) => b.id)
    ]);
    state.tileOrder = state.tileOrder.filter((id) => liveTileIds.has(id));
  }
  if (!state.seededWebApps) {
    /* One-time seed for existing users; the flag keeps deleted
       tiles deleted. */
    const have = new Set(state.bookmarks.map((b) => b.url));
    for (const bm of webAppBookmarks()) {
      if (!have.has(bm.url)) state.bookmarks.push(bm);
    }
    state.seededWebApps = true;
    bookmarksChanged = true;
  }
  if (bookmarksChanged) save();
  if (!Array.isArray(state.pageHistory)) {
    /* Seed once from existing normal-mode worldline nodes so
       the history list is not empty for existing users. */
    const seen = new Map();
    for (const tab of state.tabs) {
      if (tab.mode !== 'normal') continue;
      for (const node of Object.values(tab.nodes)) {
        if (!node.url || node.url === HOME) continue;
        const at = node.lastOpenedAt || node.createdAt || 0;
        if (!seen.has(node.url) || seen.get(node.url).at < at) {
          seen.set(node.url, { url: node.url, title: node.title || '', at });
        }
      }
    }
    state.pageHistory = [...seen.values()]
      .sort((a, b) => b.at - a.at)
      .slice(0, 500);
  }
  state.pageHistory = state.pageHistory
    .filter((h) => h && typeof h.url === 'string' && h.url)
    .slice(0, 500);
  if (!Array.isArray(state.searchHistory)) state.searchHistory = [];
  state.searchHistory = state.searchHistory
    .filter((h) => h && typeof h.q === 'string' && h.q)
    .slice(0, 100);
  if (!state.shortcuts || typeof state.shortcuts !== 'object') {
    state.shortcuts = {};
  }
  if (api.setShortcuts) api.setShortcuts(state.shortcuts, false);
  state.settings = Ai.normalizeSettings(state.settings);
  /* Screenshot states may pin the UI language (?screenshot=…&lang=en)
     without touching the saved setting. */
  const shotLang =
    /[?&]screenshot=[^&]*&lang=(auto|ja|en|zh-CN|zh-TW|ko|es|fr|de|pt|ru|it|nl|ar|hi|id|vi|th)/.exec(
      window.location.search
    );
  if (shotLang) state.settings.language = shotLang[1];
  bindEvents();
  applySettings();
  refreshExtensions();
  refreshSyncStatus().then(() => {
    if (syncStatusCache && syncStatusCache.enabled) runSync(false);
  });
  refreshUpdateStatus().then(() => {
    checkUpdate(false);
    /* GitHub release announcement, a few seconds in so the
       first paint / splash is not interrupted (Android waits
       3s too). Skips itself in secret/temp or onboarding. */
    setTimeout(() => maybeCheckGithubUpdate(false), 3000);
  });
  await checkExpiry();
  const tab = activeTab();
  if (tab && !isHome(tab)) {
    suppressNav.set(tab.id, currentNode(tab).url);
    await api.viewLoad(viewTab(tab), currentNode(tab).url);
  }
  render();
  const shot =
    /[?&]screenshot=(onboarding[a-z-]*|settings|ai|light|tree|muse|contact|overlay[a-z-]*)/.exec(
      window.location.search
    );
  const shotColor = /[?&]color=([a-z]+)/.exec(window.location.search);
  if (shot && shotColor && Ai.COLOR_THEMES.some((t) => t.id === shotColor[1])) {
    state.settings.colorTheme = shotColor[1];
    if (/[?&]theme=light/.test(window.location.search)) {
      state.settings.theme = 'light';
    }
    if (/[?&]advanced=1/.test(window.location.search)) {
      advancedSettingsOpen = true;
    }
    applySettings();
  }
  if (shot && shot[1].startsWith('overlay')) {
    setupOverlayScreenshot(shot[1]);
  } else if (shot && shot[1] === 'tree') {
    setupTreeScreenshot();
  } else if (shot && shot[1] === 'light') {
    state.settings.theme = 'light';
    state.settings.onboarded = true;
    applySettings();
  } else if (shot && shot[1] === 'settings') {
    state.settings.onboarded = true;
    openSettings();
    if (advancedSettingsOpen) {
      setTimeout(() => {
        const adv = document.getElementById('advanced-settings');
        if (adv) adv.scrollIntoView();
      }, 350);
    }
  } else if (shot && shot[1] === 'ai') {
    state.settings.onboarded = true;
    state.settings.aiEnabled = true;
    state.settings.aiAvatar = true;
    applySettings();
    openAiPanel();
  } else if (shot && shot[1] === 'muse') {
    state.settings.onboarded = true;
    applySettings();
    setMuseOpen(true);
  } else if (shot && shot[1] === 'contact') {
    state.settings.onboarded = true;
    applySettings();
    openContactDialog();
  } else if (
    !state.settings.onboarded ||
    (shot && shot[1].startsWith('onboarding'))
  ) {
    /* First launch (or first launch after this update): the setup
       wizard runs before the splash motion. Screenshot states
       onboarding-privacy/-theme/-ai/-provider/-done jump to that step. */
    const step =
      shot && shot[1].startsWith('onboarding-')
        ? shot[1].slice('onboarding-'.length)
        : null;
    if (step === 'provider' || step === 'done') {
      state.settings.aiEnabled = true;
      applySettings();
    }
    openOnboarding(step);
  } else {
    maybeShowSplash();
  }
  /* Startup restore/seeding is done: extension events from
     here on are real user actions. */
  extEventsReady = true;
  setInterval(checkExpiry, 60 * 1000);
  /* Keep time-based widgets current without a full re-render. */
  setInterval(tickWidgets, 500);
}

init();
