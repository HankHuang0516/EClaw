/* global window, sessionStorage */
(function () {
  'use strict';

  // #70 草稿（Dot 安全審查修正）：只存分頁暫存（sessionStorage），鍵帶已驗證身分，
  // 驗證成功後才還原；登出／換身分／401／403 清掉；像憑證的字只留記憶體、不落盤。
  const PREFIX = 'hub-draft:';
  let identity = null;
  const sources = new Set(); // which surfaces verified this identity (commander/tasks)
  const forbiddenSources = new Set(); // identity-read surfaces that answered 403 pre-verification
  const memory = new Map(); // `${identity}:${key}` -> value（憑證樣式只在這裡）
  const bindings = []; // { input, key, fallback }
  const clearListeners = []; // 全頁失權（401）通知：對話區清訊息＋作廢進行中請求

  function looksCredential(value) {
    const text = String(value || '');
    return /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i.test(text)
      || /(?:passcode|password|token|secret|api[_-]?key)\s*[:=]\s*\S+/i.test(text)
      || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(text)
      || /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/.test(text)
      || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)
      // Hub passcodes are issued as exactly 43-char Base64URL (32 bytes, mailbox passcode()).
      // Any 43-char Base64URL run anywhere in the text — embedded in words or next to
      // punctuation — is treated as a credential and never stored.
      || /[A-Za-z0-9_-]{43}/.test(text)
      || text.split(/\s+/).some(word => /^[A-Za-z0-9_-]{32,}$/.test(word)
        && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word));
  }
  const storageKey = key => PREFIX + identity + ':' + key;
  function sessionGet(key) {
    try { return sessionStorage.getItem(storageKey(key)) || ''; } catch (_) { return ''; }
  }
  function sessionSet(key, value) {
    try {
      if (value) sessionStorage.setItem(storageKey(key), value);
      else sessionStorage.removeItem(storageKey(key));
    } catch (_) { /* 存不了就只留記憶體 */ }
  }
  // Clear stored drafts; with keepId, that identity's session drafts survive (page reload:
  // the first verify must restore them, not wipe them before restoring).
  function clearStored(keepId) {
    try {
      const doomed = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith(PREFIX) && !(keepId && key.startsWith(PREFIX + keepId + ':'))) doomed.push(key);
      }
      doomed.forEach(key => sessionStorage.removeItem(key));
    } catch (_) { /* 忽略 */ }
    memory.clear();
  }
  // 單一區域失權只清自己的東西：對話區鍵 commander-*、看板區鍵 task-*。
  const AREA_PREFIX = { commander: 'commander-', tasks: 'task-' };
  const areaOf = key => Object.keys(AREA_PREFIX).find(area => key.startsWith(AREA_PREFIX[area]));
  const areaForbidden = key => { const area = areaOf(key); return !!area && forbiddenSources.has(area); };
  function get(key) {
    if (areaForbidden(key)) return ''; // 失權區草稿不還原、不讀回
    if (!identity) return memory.get(':' + key) || '';
    return memory.get(identity + ':' + key) || sessionGet(key);
  }
  function set(key, value) {
    if (areaForbidden(key)) return; // 失權區不再存草稿，直到該區重新驗證
    const text = String(value || '');
    if (!identity) { // 尚未驗證：只留記憶體，驗證後再決定要不要落盤
      if (text) memory.set(':' + key, text); else memory.delete(':' + key);
      return;
    }
    if (text) memory.set(identity + ':' + key, text); else memory.delete(identity + ':' + key);
    sessionSet(key, text && !looksCredential(text) ? text : '');
  }
  function restore(binding) {
    const stored = get(binding.key);
    if (!stored) return;
    binding.input.value = stored;
    restored(binding.input);
  }
  // 程式填回去的字不會有 input 事件；讓頁面知道，按鈕文字和待送出的內容才對得上（hub-app.js 警示的回覆）。
  function restored(input) {
    if (input.dispatchEvent && window.CustomEvent) input.dispatchEvent(new window.CustomEvent('hub-draft-restored', { bubbles: true }));
  }
  // 管理者只有一個帳號，故以 hank 為草稿身分（對話端回 hank、看板端回 admin 是同一人）。
  const normalize = id => (id === 'admin' ? 'hank' : id);
  function prune() { // drop bindings whose input left the page (remounts would pile up)
    for (let i = bindings.length - 1; i >= 0; i--) {
      if (bindings[i].input.isConnected === false) bindings.splice(i, 1);
    }
  }
  // Called only with an identity the server just verified (chat `me` / tasks list `me`).
  function verify(rawId, source) {
    if (!rawId || typeof rawId !== 'string') return;
    const id = normalize(rawId);
    if (source) forbiddenSources.delete(source);
    prune();
    if (identity === id) {
      if (source) sources.add(source);
      // Keep other surfaces' forbidden marks: only restore areas still authorized.
      forbiddenSources.forEach(area => clearArea(area));
      bindings.forEach(restore);
      return;
    }
    sources.clear(); if (source) sources.add(source);
    // Do not drop forbidden marks here: on reload the chat 403 can arrive before the
    // board verify, and that area's stored draft must be deleted, not restored.
    const pending = identity ? null : new Map(memory); // typed before verification
    // First verify after a page reload: keep this identity's stored drafts so they restore;
    // other identities' drafts are wiped. On a switch, the previous identity is wiped too.
    clearStored(pending ? id : null);
    identity = id;
    forbiddenSources.forEach(area => clearArea(area)); // delete lost areas' drafts pre-restore
    if (pending) for (const [key, value] of pending) set(key.slice(1), value);
    // Open inputs must not keep the previous identity's text (nor refill an editor's
    // original message body): blank them, then restore own draft.
    bindings.forEach(binding => { binding.input.value = ''; restore(binding); });
  }
  // 登出／401／兩區皆失權：草稿全清，輸入框清空（編輯框不得填回舊訊息全文）。
  // 不論 401 從哪一區先到（看板或對話），都通知對話區清已載入訊息並作廢
  // 進行中的舊請求，晚回的舊 200 不得把訊息寫回畫面。單區 403 不走這裡。
  function clear() {
    clearStored();
    identity = null;
    sources.clear();
    forbiddenSources.clear();
    prune();
    bindings.forEach(binding => { binding.input.value = ''; });
    clearListeners.forEach(fn => { try { fn(); } catch (_) { /* 忽略 */ } });
  }
  // 註冊回傳解除函式：掛載者卸載時必須呼叫，否則舊監聽器抓著已卸載
  // 區域的資料不放（失權時又直接 return，舊訊息留在分頁記憶體）。
  function onClear(fn) {
    if (typeof fn !== 'function') return () => {};
    clearListeners.push(fn);
    return () => {
      const i = clearListeners.indexOf(fn);
      if (i >= 0) clearListeners.splice(i, 1);
    };
  }
  function clearArea(source) {
    const prefix = AREA_PREFIX[source];
    if (!prefix || !identity) return;
    try {
      const doomed = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith(PREFIX + identity + ':' + prefix)) doomed.push(key);
      }
      doomed.forEach(key => sessionStorage.removeItem(key));
    } catch (_) { /* 忽略 */ }
    for (const key of [...memory.keys()]) if (key.startsWith(identity + ':' + prefix)) memory.delete(key);
    prune();
    bindings.forEach(binding => { if (binding.key.startsWith(prefix)) binding.input.value = ''; });
  }
  // 403 on one surface's identity read (e.g. handover: chat lost, board still readable)
  // clears that surface's drafts/editors immediately and leaves the other surface alone.
  // Only when both surfaces are forbidden is the identity treated as lost (full clear).
  function forbidden(source) {
    if (!identity) {
      // Not verified yet (e.g. right after reload): one surface's 403 is expected for a
      // non-holder muse and must not wipe stored drafts before the other surface verifies.
      // Only when both identity-read surfaces answer 403 is the identity treated as lost.
      if (source) forbiddenSources.add(source);
      if (forbiddenSources.has('commander') && forbiddenSources.has('tasks')) clear();
      return;
    }
    if (source) { sources.delete(source); forbiddenSources.add(source); }
    clearArea(source);
    if (forbiddenSources.has('commander') && forbiddenSources.has('tasks')) clear();
  }
  function bind(input, key, fallback) {
    prune();
    const binding = { input, key, fallback: fallback || '' };
    bindings.push(binding);
    input.value = binding.fallback;
    input.addEventListener('input', () => set(key, input.value));
    if (identity) restore(binding);
    return input;
  }

  window.HubDrafts = { restored, verify, clear, forbidden, bind, get, set, looksCredential, onClear,
    clearListenerCount: () => clearListeners.length };
})();
