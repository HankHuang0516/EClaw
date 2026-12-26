/* 作品集首頁記得訪客看到哪裡：從 APP 介紹頁按「回到我的 APP 作品集」（網址帶 #app-代號）停在那款 APP 的卡片，
   按瀏覽器的上一頁也停在離開時的位置。卡片會因為換語言、禮包欄、字型而移動，所以對著卡片量，不記死高度；
   訪客一動手（滑、點、按鍵）就不再幫他捲。 */
(() => {
  'use strict';
  const MEMO = 'aihankapps-card';
  const MEMO_MS = 12 * 60 * 60 * 1000;
  const SETTLE_MS = 8000;
  const PREFIX = 'app-';

  const topOf = card => card.getBoundingClientRect().top;
  const visible = card => {
    const box = card.getBoundingClientRect();
    return box.bottom > 0 && box.top < window.innerHeight;
  };
  const memo = () => {
    try { return JSON.parse(localStorage.getItem(MEMO)) || {}; } catch { return {}; }
  };

  let clicked = null;
  function save() {
    const cards = [...document.querySelectorAll('#appGrid .card[id]')];
    const card = clicked && clicked.isConnected && visible(clicked) ? clicked
      : cards.find(item => visible(item) && topOf(item) >= 0) || cards.find(visible);
    const spot = { y: Math.round(window.scrollY), category: activeCategory, query: searchInput.value, sort: sortSelect.value };
    if (card && spot.y > 0) Object.assign(spot, { id: card.id, top: topOf(card) });
    try { history.replaceState({ ...history.state, portfolio: spot }, ''); } catch { /* 有些瀏覽器會限制次數 */ }
  }

  // 要停在哪裡：上一頁或重新整理照離開時的位置；帶著卡片代號進來的，照當時點介紹頁的高度，沒點過就放在畫面中間。
  function findTarget() {
    const kept = history.state && history.state.portfolio;
    if (kept) return kept;
    let id = '';
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* 網址壞掉就當成沒有指定卡片 */ }
    const card = id.startsWith(PREFIX) && document.getElementById(id);
    if (!card) return null;
    const last = memo();
    if (last.id === id && last.width === window.innerWidth && Date.now() - last.at < MEMO_MS) return { id, top: last.top };
    return { id, middle: true };
  }

  function place(target) {
    const card = target.id && document.getElementById(target.id);
    let y = target.y;
    if (card) {
      const top = target.middle ? Math.max(16, (window.innerHeight - card.offsetHeight) / 2) : target.top;
      y = window.scrollY + card.getBoundingClientRect().top - top;
    }
    if (Number.isFinite(y) && Math.abs(y - window.scrollY) >= 1) window.scrollTo({ top: y, behavior: 'instant' });
  }

  function hold(target) {
    const again = () => place(target);
    const hands = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const size = typeof ResizeObserver === 'function' ? new ResizeObserver(again) : null;
    const letGo = () => {
      hands.forEach(type => window.removeEventListener(type, letGo));
      document.removeEventListener('aihankapps:rendered', again);
      if (size) size.disconnect();
      history.scrollRestoration = 'auto';
    };
    history.scrollRestoration = 'manual';
    hands.forEach(type => window.addEventListener(type, letGo, { passive: true }));
    document.addEventListener('aihankapps:rendered', again);
    if (size) size.observe(document.body);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (history.scrollRestoration === 'manual') again(); });
    const settle = () => { again(); setTimeout(letGo, SETTLE_MS); };
    if (document.readyState === 'complete') settle(); else window.addEventListener('load', settle, { once: true });
    again();
  }

  const target = findTarget();
  if (target) hold(target);

  const remember = event => {
    const link = event.target.closest && event.target.closest('#appGrid .card[id] a[href]');
    if (!link) return;
    clicked = link.closest('.card');
    if (/\/guides\//.test(link.href)) {
      try { localStorage.setItem(MEMO, JSON.stringify({ id: clicked.id, top: topOf(clicked), width: window.innerWidth, at: Date.now() })); } catch { /* 無痕模式 */ }
    }
    save();
  };
  document.addEventListener('click', remember, true);
  document.addEventListener('auxclick', remember, true);

  let idle;
  window.addEventListener('scroll', () => { clearTimeout(idle); idle = setTimeout(save, 400); }, { passive: true });
  window.addEventListener('pagehide', save);
})();
