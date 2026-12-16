/* global window, sessionStorage */
(function () {
  'use strict';

  // #70 草稿（Dot 安全審查修正）：只存分頁暫存（sessionStorage），鍵帶已驗證身分，
  // 驗證成功後才還原；登出／換身分／401／403 清掉；像憑證的字只留記憶體、不落盤。
  const PREFIX = 'hub-draft:';
  let identity = null;
  const sources = new Set(); // which surfaces verified this identity (commander/tasks)
  const memory = new Map(); // `${identity}:${key}` -> value（憑證樣式只在這裡）
  const bindings = []; // { input, key, fallback }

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
  function get(key) {
    if (!identity) return memory.get(':' + key) || '';
    return memory.get(identity + ':' + key) || sessionGet(key);
  }
  function set(key, value) {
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
    if (stored) binding.input.value = stored;
  }
  // Chat calls Hank 'hank', the board list called the same admin 'admin': one person, one identity.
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
    prune();
    if (identity === id) { if (source) sources.add(source); bindings.forEach(restore); return; }
    sources.clear(); if (source) sources.add(source);
    const pending = identity ? null : new Map(memory); // typed before verification
    // First verify after a page reload: keep this identity's stored drafts so they restore;
    // other identities' drafts are wiped. On a switch, the previous identity is wiped too.
    clearStored(pending ? id : null);
    identity = id;
    if (pending) for (const [key, value] of pending) set(key.slice(1), value);
    // Open inputs must not keep the previous identity's text: reset, then restore own draft.
    bindings.forEach(binding => { binding.input.value = binding.fallback || ''; restore(binding); });
  }
  // 登出／401／403：草稿全清，輸入框回到原本內容。
  function clear() {
    clearStored();
    identity = null;
    sources.clear();
    prune();
    bindings.forEach(binding => { binding.input.value = binding.fallback || ''; });
  }
  // 403 on one surface's identity read (e.g. chat poll for a muse who is not the holder)
  // must not wipe drafts while another surface still verifies the same identity.
  // Only when no verified surface remains is the identity treated as lost.
  function forbidden(source) {
    if (source) sources.delete(source);
    if (!sources.size) clear();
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

  window.HubDrafts = { verify, clear, forbidden, bind, get, set, looksCredential };
})();
