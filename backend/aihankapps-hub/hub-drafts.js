/* global window, sessionStorage */
(function () {
  'use strict';

  // #70 草稿（Dot 安全審查修正）：只存分頁暫存（sessionStorage），鍵帶已驗證身分，
  // 驗證成功後才還原；登出／換身分／401／403 清掉；像憑證的字只留記憶體、不落盤。
  const PREFIX = 'hub-draft:';
  let identity = null;
  const memory = new Map(); // `${identity}:${key}` -> value（憑證樣式只在這裡）
  const bindings = []; // { input, key, fallback }

  function looksCredential(value) {
    const text = String(value || '');
    return /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i.test(text)
      || /(?:passcode|password|token|secret|api[_-]?key)\s*[:=]\s*\S+/i.test(text)
      || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(text)
      || /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/.test(text)
      || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)
      // A lone long mixed-case+digit token (hub passcodes are 43 chars) is treated as a credential.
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
  function clearStored() {
    try {
      const doomed = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith(PREFIX)) doomed.push(key);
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
  // Called only with an identity the server just verified (chat `me` / tasks list `me`).
  function verify(id) {
    if (!id || typeof id !== 'string') return;
    if (identity === id) { bindings.forEach(restore); return; }
    const pending = identity ? null : new Map(memory); // typed before verification
    clearStored(); // 換身分：前一位的草稿不留、不還原
    identity = id;
    if (pending) for (const [key, value] of pending) set(key.slice(1), value);
    bindings.forEach(restore);
  }
  // 登出／401／403：草稿全清，輸入框回到原本內容。
  function clear() {
    clearStored();
    identity = null;
    bindings.forEach(binding => { binding.input.value = binding.fallback || ''; });
  }
  function bind(input, key, fallback) {
    const binding = { input, key, fallback: fallback || '' };
    bindings.push(binding);
    input.value = binding.fallback;
    input.addEventListener('input', () => set(key, input.value));
    if (identity) restore(binding);
    return input;
  }

  window.HubDrafts = { verify, clear, bind, get, set, looksCredential };
})();
