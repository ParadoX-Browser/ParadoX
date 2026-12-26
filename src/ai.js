'use strict';
/* AI feature + settings logic (pure, shared by main process and tests).
   The renderer owns settings in state.settings; API keys never live
   there — they are stored encrypted by the main process and only
   used here to build provider requests. */

/* UI strings are Japanese keys translated by i18n.js (the active
   language is set by the renderer / main process). */
const trAi =
  typeof module !== 'undefined' && module.exports
    ? require('./i18n').tr
    : (s) => window.ParadoxI18n.tr(s);

const AI_PROVIDERS = {
  openai: {
    label: 'ChatGPT（OpenAI）',
    defaultModel: 'gpt-4o-mini',
    endpoint: 'https://api.openai.com/v1/chat/completions'
  },
  anthropic: {
    label: 'Claude（Anthropic）',
    defaultModel: 'claude-3-5-haiku-latest',
    endpoint: 'https://api.anthropic.com/v1/messages'
  },
  /* Muse has no public chat API endpoint we can hard-code, so this
     provider talks to a user-supplied OpenAI-compatible endpoint
     (chat completions format) with the key the user enters. */
  muse: {
    label: 'Muse',
    defaultModel: '',
    endpoint: ''
  }
};

const BG_TARGETS = ['chrome', 'home'];

/* Colour themes, independent of the light/dark choice. The
   renderer maps each id to a palette in styles.css
   (html[data-color=...]); "violet" is the original look. */
const COLOR_THEMES = [
  { id: 'violet', label: '紫〜青（既定）' },
  { id: 'ocean', label: '青〜水色' },
  { id: 'forest', label: '緑〜青' },
  { id: 'sunset', label: '暖色（橙〜赤）' },
  { id: 'mono', label: 'モノクロ' }
];
const USER_CSS_MAX = 128 * 1024;

function defaultBg() {
  return { mode: 'default', images: [], intervalSec: 30 };
}

function normalizeBg(raw) {
  const bg = defaultBg();
  if (!raw || typeof raw !== 'object') return bg;
  if (['default', 'image', 'slideshow'].includes(raw.mode)) bg.mode = raw.mode;
  if (Array.isArray(raw.images)) {
    bg.images = raw.images
      .filter(
        (i) =>
          i &&
          typeof i.id === 'string' &&
          /^[A-Za-z0-9._-]+$/.test(i.id) &&
          !i.id.includes('..')
      )
      .slice(0, 60)
      .map((i) => ({ id: i.id, name: String(i.name || i.id).slice(0, 120) }));
  }
  const sec = Number(raw.intervalSec);
  if (Number.isFinite(sec)) {
    bg.intervalSec = Math.max(3, Math.min(3600, Math.round(sec)));
  }
  if (bg.mode !== 'default' && !bg.images.length) bg.mode = 'default';
  if (bg.mode === 'slideshow' && bg.images.length === 1) bg.mode = 'image';
  return bg;
}

function defaultSettings() {
  return {
    onboarded: false,
    theme: 'dark',
    colorTheme: 'violet',
    /* UI language code ('ja' default), or 'auto' (OS locale).
       See i18n.js; adding a language means allowing its code
       here too. */
    language: 'ja',
    /* Community language-pack server (same self-hosted server
       as sync/update). Empty = bundled packs only. */
    langPackServerUrl: '',
    /* User CSS for ParadoX's own UI (renderer only, never web
       pages). Stored in settings; capped so a huge paste cannot
       bloat the state file or sync payload. */
    userCss: '',
    userCssEnabled: false,
    aiEnabled: false,
    aiProvider: 'openai',
    aiModel: '',
    aiEndpoint: '',
    /* Avatar in the AI panel: off until the user turns on
       「AI機能におけるアバターの使用」 in settings. */
    aiAvatar: false,
    searchEngine: 'duckduckgo',
    /* On-device translation target language (Bergamot pair code). */
    translateTargetLang: 'ja',
    searchCustomUrl: '',
    /* Optional https contact page. Empty = the default contact
       address (paradoxbrowser@gmail.com) in the contact dialog. */
    contactUrl: '',
    /* ParadoX Hub registry override. Empty = the default
       registry on GitHub Pages (see src/hub.js). */
    hubRegistryUrl: '',
    backgrounds: { chrome: defaultBg(), home: defaultBg() }
  };
}

function normalizeSettings(raw) {
  const s = defaultSettings();
  if (!raw || typeof raw !== 'object') return s;
  s.onboarded = raw.onboarded === true;
  if (raw.theme === 'light' || raw.theme === 'dark') s.theme = raw.theme;
  if (COLOR_THEMES.some((t) => t.id === raw.colorTheme)) {
    s.colorTheme = raw.colorTheme;
  }
  if (
    raw.language === 'auto' ||
    (typeof raw.language === 'string' &&
      /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(raw.language))
  ) {
    s.language = raw.language;
  }
  s.userCss =
    typeof raw.userCss === 'string' ? raw.userCss.slice(0, USER_CSS_MAX) : '';
  s.userCssEnabled = raw.userCssEnabled === true;
  s.aiEnabled = raw.aiEnabled === true;
  if (AI_PROVIDERS[raw.aiProvider]) s.aiProvider = raw.aiProvider;
  s.aiModel = String(raw.aiModel || '').slice(0, 120);
  s.aiEndpoint = String(raw.aiEndpoint || '').slice(0, 500);
  s.aiAvatar = raw.aiAvatar === true;
  if (
    ['duckduckgo', 'google', 'bing', 'brave', 'yahoo-jp', 'custom'].includes(
      raw.searchEngine
    )
  ) {
    s.searchEngine = raw.searchEngine;
  }
  s.searchCustomUrl = String(raw.searchCustomUrl || '').slice(0, 500);
  if (
    typeof raw.translateTargetLang === 'string' &&
    /^[a-z]{2,3}(_hant)?$/.test(raw.translateTargetLang)
  ) {
    s.translateTargetLang = raw.translateTargetLang;
  }
  s.contactUrl = String(raw.contactUrl || '').slice(0, 500);
  s.hubRegistryUrl = String(raw.hubRegistryUrl || '').slice(0, 500);
  s.langPackServerUrl = String(raw.langPackServerUrl || '').slice(0, 500);
  const bgs = raw.backgrounds || {};
  for (const target of BG_TARGETS)
    s.backgrounds[target] = normalizeBg(bgs[target]);
  return s;
}

/* Next slideshow image index (wraps; -1 when there are no images). */
function nextSlideIndex(current, count) {
  if (!count || count < 1) return -1;
  if (current == null || current < 0 || current >= count) return 0;
  return (current + 1) % count;
}

/* Built per request so the prompt follows the UI language. */
function systemPrompt() {
  return (
    trAi('あなたはブラウザ「ParadoX」に住むAIアシスタントです。') +
    trAi('知的で少しクレイジー、でも親切に、日本語で簡潔に答えてください。') +
    trAi('ページ内容が添付されている場合は、その内容に基づいて答えてください。')
  );
}
const SYSTEM_PROMPT =
  'あなたはブラウザ「ParadoX」に住むAIアシスタントです。' +
  '知的で少しクレイジー、でも親切に、日本語で簡潔に答えてください。' +
  'ページ内容が添付されている場合は、その内容に基づいて答えてください。';

/* Build one chat request for a provider.
   messages: [{role:'user'|'assistant', content}] (system added here).
   page: optional {title, url, text} attached to the last user turn —
   the caller must only pass it when the user explicitly sent the
   message and the tab is in normal mode.
   Returns {url, headers, body} or {error}. */
function buildAiRequest(opts) {
  const o = opts || {};
  const provider = AI_PROVIDERS[o.provider] ? o.provider : 'openai';
  const meta = AI_PROVIDERS[provider];
  const apiKey = String(o.apiKey || '');
  if (!apiKey) return { error: 'no-api-key' };
  const model = String(o.model || '').trim() || meta.defaultModel;
  if (!model) return { error: 'no-model' };
  let endpoint = meta.endpoint;
  if (provider === 'muse') {
    endpoint = String(o.endpoint || '').trim();
    if (!/^https:\/\//i.test(endpoint)) return { error: 'no-endpoint' };
  }
  const history = (Array.isArray(o.messages) ? o.messages : [])
    .filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim()
    )
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 20000) }));
  if (!history.length) return { error: 'no-messages' };
  if (o.page && (o.page.text || o.page.title)) {
    const last = history[history.length - 1];
    if (last.role === 'user') {
      const pageText = String(o.page.text || '').slice(0, 12000);
      last.content +=
        trAi('\n\n--- 現在のページ ---\n') +
        trAi('タイトル: ') +
        String(o.page.title || '').slice(0, 300) +
        '\n' +
        'URL: ' +
        String(o.page.url || '').slice(0, 500) +
        '\n' +
        pageText;
    }
  }
  if (provider === 'anthropic') {
    return {
      url: endpoint,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: {
        model,
        max_tokens: 2048,
        system: systemPrompt(),
        messages: history
      }
    };
  }
  /* OpenAI and OpenAI-compatible (Muse endpoint) chat completions. */
  return {
    url: endpoint,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + apiKey
    },
    body: {
      model,
      messages: [{ role: 'system', content: systemPrompt() }, ...history]
    }
  };
}

/* Extract the reply text from a provider response JSON. */
function parseAiResponse(provider, json) {
  if (!json || typeof json !== 'object') return null;
  if (provider === 'anthropic') {
    if (Array.isArray(json.content)) {
      const text = json.content
        .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('');
      return text || null;
    }
    return null;
  }
  const choice = Array.isArray(json.choices) ? json.choices[0] : null;
  const content = choice && choice.message && choice.message.content;
  return typeof content === 'string' && content ? content : null;
}

function aiErrorMessage(provider, status, json) {
  const detail =
    json &&
    json.error &&
    (json.error.message || json.error.type || json.error.code);
  if (status === 401 || status === 403) {
    return trAi('APIキーが受け付けられませんでした（') + status + '）';
  }
  if (status === 429)
    return trAi('レート制限にかかりました（429）。少し待ってください');
  return (
    trAi('AIへの接続に失敗しました（') +
    status +
    '）' +
    (detail ? ': ' + String(detail).slice(0, 200) : '')
  );
}

const ParadoxAi = {
  AI_PROVIDERS,
  BG_TARGETS,
  COLOR_THEMES,
  USER_CSS_MAX,
  SYSTEM_PROMPT,
  defaultBg,
  normalizeBg,
  defaultSettings,
  normalizeSettings,
  nextSlideIndex,
  buildAiRequest,
  parseAiResponse,
  aiErrorMessage
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ParadoxAi;
}
if (typeof window !== 'undefined') {
  window.ParadoxAi = ParadoxAi;
}
