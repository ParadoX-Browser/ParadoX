'use strict';
/* GoodbyeADの純ロジック: セレクタ生成とルール操作。
   要素はダックタイピングで受け取り、Nodeテストでは
   偽の要素オブジェクトで検証します。 */
(function (root) {
  function isStableId(id) {
    return (
      typeof id === 'string' &&
      /^[A-Za-z][\w-]*$/.test(id) &&
      !/\d{4,}/.test(id) &&
      id.length <= 64
    );
  }

  function stableClasses(el) {
    const list =
      el.classList && typeof el.classList.length === 'number'
        ? Array.from(el.classList)
        : String(el.className || '').split(/\s+/);
    return list
      .filter(
        (c) =>
          /^[A-Za-z][\w-]*$/.test(c) &&
          !/\d{4,}/.test(c) &&
          c.length <= 48 &&
          !/^(active|hover|focus|open|show|visible|selected)$/.test(c)
      )
      .slice(0, 2);
  }

  function segmentFor(el) {
    const tag = String(el.tagName || 'div').toLowerCase();
    let segment = tag;
    const classes = stableClasses(el);
    if (classes.length) segment += '.' + classes.join('.');
    const parent = el.parentElement;
    if (parent && parent.children) {
      const sameTag = Array.from(parent.children).filter(
        (c) => String(c.tagName || '').toLowerCase() === tag
      );
      if (sameTag.length > 1) {
        segment += ':nth-of-type(' + (sameTag.indexOf(el) + 1) + ')';
      }
    }
    return segment;
  }

  /* クリックされた要素を指すCSSセレクタを作ります。
     安定したidがあればそれを使い、無ければ祖先を最大6段
     たどってパスにします。 */
  function buildSelector(el) {
    if (!el || !el.tagName) return null;
    if (isStableId(el.id)) return '#' + el.id;
    const parts = [];
    let cur = el;
    while (cur && cur.tagName && parts.length < 6) {
      const tag = String(cur.tagName).toLowerCase();
      if (tag === 'html' || tag === 'body') {
        parts.unshift(tag);
        break;
      }
      if (cur !== el && isStableId(cur.id)) {
        parts.unshift('#' + cur.id);
        break;
      }
      parts.unshift(segmentFor(cur));
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  /* rules: { [host]: string[] } */
  function addRule(rules, host, selector) {
    const next = Object.assign({}, rules || {});
    const list = Array.isArray(next[host]) ? next[host].slice() : [];
    if (selector && !list.includes(selector)) list.push(selector);
    next[host] = list;
    return next;
  }

  function removeLastRule(rules, host) {
    const next = Object.assign({}, rules || {});
    const list = Array.isArray(next[host]) ? next[host].slice() : [];
    const removed = list.length ? list.pop() : null;
    if (list.length) next[host] = list;
    else delete next[host];
    return { rules: next, removed };
  }

  function clearHostRules(rules, host) {
    const next = Object.assign({}, rules || {});
    const count = Array.isArray(next[host]) ? next[host].length : 0;
    delete next[host];
    return { rules: next, count };
  }

  function rulesCss(selectors) {
    const list = (selectors || []).filter(
      (s) => typeof s === 'string' && s.trim()
    );
    if (!list.length) return '';
    return list.join(',\n') + ' { display: none !important; }';
  }

  const api = {
    isStableId,
    buildSelector,
    addRule,
    removeLastRule,
    clearHostRules,
    rulesCss
  };
  root.ParadoxAdZapper = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
