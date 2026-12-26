(() => {
  'use strict';
  const script = document.currentScript;
  if (!script || !Object.prototype.hasOwnProperty.call(script.dataset, 'introToolbar')) return;

  const app = script.dataset.app || 'APP';
  const catalog = window.AIHANK_APP_CATALOG?.apps || [];
  const record = catalog.find(item => item.name === app || (item.googleUrl && item.googleUrl === script.dataset.google));
  const google = record ? record.googleUrl : script.dataset.google;
  const apple = record ? record.iosUrl : script.dataset.apple;
  const googleStatus = record ? (record.publicGoogle ? '正式版' : (record.googleStatus || '開發中')) : (script.dataset.googleStatus || '開發中');
  const appleStatus = record ? (record.publicApple ? '已上架' : (record.iosStatus || '開發中')) : (script.dataset.appleStatus || '開發中');
  const itch = record ? record.itchUrl : script.dataset.itch;
  const shortcuts = (script.dataset.shortcuts || '').split('|').map((entry) => {
    const splitAt = entry.lastIndexOf(':');
    return splitAt > 0 ? { label: entry.slice(0, splitAt), href: entry.slice(splitAt + 1) } : null;
  }).filter(Boolean);
  const playMark = '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="#00d7ff" d="M80 50 280 256 80 462c-12-9-18-22-18-39V89c0-17 6-30 18-39Z"/><path fill="#00f076" d="m80 50 250 140-50 66Z"/><path fill="#ffdb3b" d="m280 256 50 66L80 462Z"/><path fill="#ff3b48" d="m330 190 103 58c13 7 13 9 0 16l-103 58-50-66Z"/></svg>';
  const appleMark = '<svg viewBox="0 0 384 512" aria-hidden="true"><path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 140.2 4 184.8 4 275.5c0 26.3 4.8 53.5 14.4 81.7 12.9 36.7 59.4 126.7 107.8 125.2 25.3-.6 43.2-18 76.3-18 32.1 0 48.6 18 76.9 18 48.8-.7 91-82.5 103.3-119.3-65.2-30.7-61.8-90-64-94.4ZM260.5 104.5c35.5-42 32.3-80.2 31.3-94.5-31.4 1.8-67.7 21.4-88.4 45.5-22.8 25.8-36.2 57.8-33.3 93.8 34 2.6 65-14.9 90.4-44.8Z"/></svg>';
  const itchMark = '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="#f0524f" d="M96 64H416l56 112a54 54 0 0 1-108 0 54 54 0 0 1-108 0 54 54 0 0 1-108 0 54 54 0 0 1-108 0Z"/><path fill="#f0524f" d="M72 252H440V400a48 48 0 0 1-48 48H296V340a40 40 0 0 0-80 0V448H120a48 48 0 0 1-48-48Z"/></svg>';

  const toolbar = document.createElement('aside');
  toolbar.className = 'portfolio-intro-toolbar';
  toolbar.setAttribute('aria-label', app + '介紹頁工具列');

  const brand = document.createElement('a');
  brand.className = 'portfolio-intro-toolbar__brand';
  brand.href = '#top';
  brand.innerHTML = '<small>APP 介紹</small><strong></strong>';
  brand.querySelector('strong').textContent = app;
  toolbar.appendChild(brand);

  const nav = document.createElement('nav');
  nav.className = 'portfolio-intro-toolbar__nav';
  nav.setAttribute('aria-label', '介紹頁快捷導覽');
  shortcuts.forEach(({ label, href }) => {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    nav.appendChild(link);
  });
  toolbar.appendChild(nav);

  const stores = document.createElement('div');
  stores.className = 'portfolio-intro-toolbar__stores';
  const isReleased = (status, url) => Boolean(url && ['正式版', '已上架', '已可發佈', '已可發布', '已發佈', '已發布'].includes(status));
  const storeAction = (platform, url, status, mark, caption, label, verb = '下載') => {
    const publicFlag = record && (platform === 'google' ? record.publicGoogle : platform === 'apple' ? record.publicApple : true);
    const available = Boolean(url) && (record ? publicFlag === true : isReleased(status, url));
    const action = document.createElement(available ? 'a' : 'span');
    action.className = 'toolbar-' + platform + (available ? '' : ' is-disabled');
    action.innerHTML = mark;
    const words = document.createElement('span');
    const state = document.createElement('small');
    state.textContent = available ? caption : status;
    const name = document.createElement('span');
    name.textContent = label;
    words.appendChild(state);
    words.appendChild(name);
    action.appendChild(words);
    if (available) {
      action.href = url;
      action.target = '_blank';
      action.rel = 'noopener noreferrer';
      action.setAttribute('aria-label', '在' + label + verb + app);
    } else {
      action.setAttribute('aria-disabled', 'true');
      action.setAttribute('title', label + '：' + status);
    }
    return action;
  };
  stores.appendChild(storeAction('google', google, googleStatus, playMark, 'GET IT ON', 'Google Play'));
  stores.appendChild(storeAction('apple', apple, appleStatus, appleMark, 'Download on the', 'App Store'));
  // Only public itch.io pages carry a URL, so there is no disabled itch.io state.
  if (itch) stores.appendChild(storeAction('itch', itch, '正式版', itchMark, 'View on', 'itch.io', '查看'));
  toolbar.appendChild(stores);

  // 語言選單由 coop-i18n.js 晚一點放進來：先留一格同樣大小的空位，工具列才不會再長高
  if (document.querySelector('script[data-dict]')) {
    const room = document.createElement('div');
    room.className = 'coop-lang-switch coop-lang-room';
    room.setAttribute('aria-hidden', 'true');
    toolbar.appendChild(room);
  }

  document.body.classList.add('has-portfolio-intro-toolbar');
  document.body.prepend(toolbar);

  // 外語的選單字比較長，手機放不下時右邊淡出並放一個箭頭，看得出後面還有
  if (typeof ResizeObserver !== 'undefined' && document.querySelector('script[data-dict]')) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'portfolio-intro-toolbar__more';
    more.setAttribute('aria-hidden', 'true');
    more.tabIndex = -1; // 用鍵盤時焦點走到連結就會自己捲過去
    more.hidden = true;
    more.addEventListener('click', () => {
      const forward = getComputedStyle(nav).direction === 'rtl' ? -1 : 1;
      nav.scrollBy({ left: forward * nav.clientWidth * .7, behavior: 'smooth' });
    });
    nav.after(more);
    const update = () => {
      const rest = nav.scrollWidth - nav.clientWidth - Math.abs(nav.scrollLeft);
      more.hidden = rest < 4;
      nav.classList.toggle('has-more', rest >= 4);
    };
    nav.addEventListener('scroll', update, { passive: true });
    const watcher = new ResizeObserver(update);
    watcher.observe(nav);
    nav.querySelectorAll('a').forEach(link => watcher.observe(link));
  }
})();

// Shared portfolio/intro telemetry. Keep this hook during source synchronization.
(() => {
  if (document.querySelector('script[data-portfolio-traffic-loader]')) return;
  const source = document.currentScript;
  if (!source) return;
  const tracker = document.createElement('script');
  tracker.src = new URL('portfolio-analytics.js?v=traffic-20260907', source.src).href;
  tracker.dataset.portfolioTrafficLoader = 'true';
  document.head.appendChild(tracker);
})();
