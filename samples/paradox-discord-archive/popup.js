'use strict';
/* ParadoX 書庫→Discord sample.
   Nothing is sent automatically: each library item is shown as
   a preview (title, editable keywords, memo, URL) and only the
   送る button posts it to the Discord webhook. Items saved
   from secret / temp tabs are in the same library list and can
   be sent the same way, after the same preview.
   New saves arrive via window.paradox.events.poll
   (library.saved / library.updated); library.list covers items
   saved before this extension was installed. */
(function () {
  const D = window.ParadoxDiscord;
  const statusEl = document.getElementById('status');
  const itemsEl = document.getElementById('items');
  const webhookEl = document.getElementById('webhook');
  const showDoneEl = document.getElementById('show-done');

  let items = []; // library items, newest first
  let records = {}; // id -> {hash, status: 'sent'|'skipped', at}
  let webhookUrl = '';

  const setStatus = (text) => {
    statusEl.textContent = text;
  };

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }
  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  /* A record only counts while the item content is unchanged;
     an edited item becomes unsent again. */
  function recordFor(item) {
    const rec = records[item.id];
    if (!rec || rec.hash !== D.itemHash(item)) return null;
    return rec;
  }

  async function mark(item, status) {
    records[item.id] = {
      hash: D.itemHash(item),
      status,
      at: Date.now()
    };
    await storageSet({ records });
  }

  async function unmark(item) {
    delete records[item.id];
    await storageSet({ records });
  }

  async function send(item, keywords, button) {
    const url = D.validateWebhookUrl(webhookUrl);
    if (!url) {
      setStatus('Webhook URLが不正です');
      webhookEl.focus();
      return;
    }
    button.disabled = true;
    setStatus('送信中…');
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(D.buildPayload(item, keywords))
      });
      if (!res.ok) {
        /* 429 = Discord rate limit; either way the item stays
           unsent so it can be retried from the preview. */
        setStatus('送信失敗 HTTP ' + res.status);
        button.disabled = false;
        return;
      }
      await mark(item, 'sent');
      setStatus('送りました');
      render();
    } catch (_e) {
      setStatus('送信失敗（通信エラー）');
      button.disabled = false;
    }
  }

  function renderItem(item) {
    const rec = recordFor(item);
    const box = document.createElement('div');
    box.className = 'item';

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = item.title || item.url;
    if (rec) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = rec.status === 'sent' ? '送信済み' : '既読';
      title.appendChild(badge);
    }
    box.appendChild(title);

    const metaParts = [];
    if (item.sectionPath) metaParts.push(item.sectionPath);
    if (item.savedAt) {
      metaParts.push(new Date(item.savedAt).toLocaleString('ja-JP'));
    }
    if (metaParts.length) {
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = metaParts.join('　');
      box.appendChild(meta);
    }

    if (item.memo) {
      const memo = document.createElement('div');
      memo.className = 'memo';
      memo.textContent = 'メモ: ' + item.memo;
      box.appendChild(memo);
    }

    const kw = document.createElement('input');
    kw.className = 'keywords';
    kw.type = 'text';
    kw.value = D.extractKeywords(item).join(' / ');
    kw.placeholder = 'キーワード';
    box.appendChild(kw);

    const url = document.createElement('div');
    url.className = 'url';
    url.textContent = item.url;
    box.appendChild(url);

    const actions = document.createElement('div');
    actions.className = 'actions';
    if (rec) {
      const undo = document.createElement('button');
      undo.textContent = '戻す';
      undo.onclick = async () => {
        await unmark(item);
        render();
      };
      actions.appendChild(undo);
    } else {
      const sendBtn = document.createElement('button');
      sendBtn.textContent = '送る';
      sendBtn.onclick = () =>
        send(item, D.parseKeywords(kw.value), sendBtn);
      const skipBtn = document.createElement('button');
      skipBtn.textContent = '送らない';
      skipBtn.onclick = async () => {
        await mark(item, 'skipped');
        render();
      };
      actions.append(sendBtn, skipBtn);
    }
    box.appendChild(actions);
    return box;
  }

  function render() {
    itemsEl.innerHTML = '';
    const visible = items.filter(
      (item) => showDoneEl.checked || !recordFor(item)
    );
    if (!visible.length) {
      setStatus(items.length ? '未送信なし' : '書庫は空です');
      return;
    }
    const unsent = items.filter((item) => !recordFor(item)).length;
    setStatus('未送信 ' + unsent + '件');
    for (const item of visible) itemsEl.appendChild(renderItem(item));
  }

  async function load() {
    const stored = await storageGet(['webhookUrl', 'records', 'eventCursor']);
    webhookUrl = stored.webhookUrl || '';
    webhookEl.value = webhookUrl;
    records = stored.records || {};

    if (!window.paradox || !window.paradox.library) {
      setStatus('ParadoX APIが使えません');
      return;
    }
    const byId = new Map();
    for (const item of await window.paradox.library.list({ limit: 100 })) {
      byId.set(item.id, item);
    }
    /* Events since the last popup open: fresh saves/edits join
       the list even if they fell outside the list limit, and
       removals drop out. The cursor is stored only after a
       successful poll. */
    try {
      const { events, cursor } = await window.paradox.events.poll({
        since: stored.eventCursor || 0,
        types: ['library.saved', 'library.updated', 'library.removed'],
        limit: 500
      });
      for (const event of events) {
        if (event.type === 'library.removed') {
          byId.delete(event.payload.id);
        } else if (event.payload && event.payload.id) {
          byId.set(event.payload.id, event.payload);
        }
      }
      await storageSet({ eventCursor: cursor });
    } catch (_e) {
      /* Older ParadoX without events: library.list alone. */
    }
    items = [...byId.values()].sort(
      (a, b) => (b.savedAt || 0) - (a.savedAt || 0)
    );
    render();
  }

  document.getElementById('save-webhook').onclick = async () => {
    const url = D.validateWebhookUrl(webhookEl.value);
    if (!url) {
      setStatus('Webhook URLが不正です');
      return;
    }
    webhookUrl = url;
    webhookEl.value = url;
    await storageSet({ webhookUrl });
    setStatus('保存しました');
  };
  showDoneEl.onchange = render;

  load().catch((err) => setStatus('エラー: ' + err.message));
})();
