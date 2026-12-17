/* global document, location */
/* 看板 #121: passcode login form shown to anonymous hub visitors. The passcode is posted once to
   /api/aihankapps/hub/passcode/login and never stored in the page, URL or local storage. */
(function () {
  'use strict';
  var form = document.getElementById('passcode-login');
  if (!form) return;
  var input = document.getElementById('passcode-input');
  var msg = document.getElementById('passcode-msg');
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    msg.textContent = '登入中…';
    fetch('/api/aihankapps/hub/passcode/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: input.value }),
    }).then(function (res) {
      input.value = '';
      if (res.ok) { location.href = '/AiHankApps/hub/'; return; }
      msg.textContent = res.status === 429 ? '嘗試太多次，請稍後再試。' : '通行碼不正確。';
    }).catch(function () { input.value = ''; msg.textContent = '連不上伺服器，請再試一次。'; });
  });
})();
