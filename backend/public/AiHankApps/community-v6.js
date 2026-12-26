(() => {
  'use strict';
  // #1069 i18n：介面字串走 CoopI18n.t（無 i18n 時繁中原文）
  const t = (s) => (typeof window !== 'undefined' && window.CoopI18n ? window.CoopI18n.t(s) : s);

  // Intro-site policy: every published APP should receive a guide URL; cards with one keep promotional media on that dedicated site.
  const apps = {
    'EClawbot': { id: 'eclawbot', guide: 'guides/eclawbot/', shots: ['eclawbot/01.jpg','eclawbot/02.jpg','eclawbot/03.jpg','eclawbot/04.jpg','eclawbot/05.jpg','eclawbot/06.jpg'] },
    '活字戰紀：雙城烽火': { id: 'typeforge-twin-cities', guide: 'https://eclawbot.com/AiHankApps/guides/typeforge/', guideLabel: '查看 APP 介紹', shots: ['typeforge/01.jpg','typeforge/02.jpg','typeforge/03.jpg','typeforge/04.jpg','typeforge/05.jpg','typeforge/06.jpg','typeforge/07.jpg','typeforge/08.jpg'] },
    'Weesh': { id: 'weesh', guide: 'guides/weesh/', shots: ['weesh/01.png','weesh/02.png','weesh/03.png','weesh/04.png','weesh/05.png'] },
    '世界末日了沒': { id: 'doomsday-index', guide: 'guides/doomsday/', shots: ['doomsday/01.jpg','doomsday/02.jpg','doomsday/03.jpg','doomsday/04.jpg'] },
    '夢話夥伴': { id: 'dreambuddy', guide: 'guides/dreambuddy/', shots: ['dreambuddy/01.jpg','dreambuddy/02.jpg','dreambuddy/03.jpg'] },
    '房東投報快算': { id: 'property-roi', guide: 'guides/property/', shots: ['property/01.jpg','property/02.jpg','property/03.jpg','property/04.jpg'] },
    '活字戰紀：巔峰之戰': { id: 'summit-battle', guide: 'guides/summit-battle/', shots: [] },
    '浪浪地圖': { id: 'stray-map', guide: 'guides/stray-map/', guideLabel: '查看 APP 介紹', shots: ['straymap/01.jpg','straymap/02.jpg','straymap/03.jpg','straymap/04.jpg','straymap/05.jpg','straymap/06.jpg','straymap/07.jpg','straymap/08.jpg','straymap/09.jpg','straymap/10.jpg','straymap/11.jpg','straymap/12.jpg','straymap/13.jpg'] },
    '睡公園：免費生存地圖': { id: 'sleep-park', guide: 'https://eclawbot.com/AiHankApps/guides/sleep-park/', guideLabel: '查看 APP 介紹', shots: ['sleeppark/01.jpg','sleeppark/02.jpg','sleeppark/03.jpg','sleeppark/04.jpg'] },
    '這樣出門': { id: 'chumen', guide: 'guides/chumen/', guideLabel: '查看 APP 介紹', shots: ['chumen/01.jpg','chumen/02.jpg','chumen/03.jpg','chumen/04.jpg','chumen/05.jpg'] }
  };

  const apiBase = location.hostname === 'eclawbot.com' || location.hostname === 'www.eclawbot.com'
    ? ''
    : 'https://eclawbot.com';
  const assetBase = location.protocol === 'file:' ? 'public/promo/' : 'promo/';
  const visitorKey = 'aihankapps-visitor-id';
  const nicknameKey = 'aihankapps-nickname';

  function visitorId() {
    let value = localStorage.getItem(visitorKey);
    if (!value) {
      value = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(visitorKey, value);
    }
    return value;
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('coop-lang-change', () => {
      document.querySelectorAll('.comment-meta time').forEach(showCommentTime);
      document.querySelectorAll('.like-label').forEach((el) => { el.textContent = t('喜歡'); });
      document.querySelectorAll('.discussion-toggle').forEach((el) => {
        const m = el.textContent.match(/(\d+)\s*$/);
        el.textContent = t('留言討論') + (m ? ' ' + m[1] : ' —');
      });
      document.querySelectorAll('.comment-form').forEach((form) => {
        const labels = form.querySelectorAll('label');
        if (labels[0]) labels[0].textContent = t('暱稱');
        if (labels[1]) labels[1].textContent = t('留言');
        const nick = form.querySelector('input');
        if (nick) nick.placeholder = t('怎麼稱呼你？');
        const area = form.querySelector('textarea');
        if (area) area.placeholder = t('分享你的想法或使用心得');
        const btn = form.querySelector('.comment-submit');
        if (btn) btn.textContent = t('送出');
      });
      document.querySelectorAll('.guide-link:not(.web-link):not(.official-site-link):not(.coop-rules-link)').forEach((el) => {
        el.textContent = t('查看 APP 介紹');
      });
    });
  }

  function findCards() {
    return [...document.querySelectorAll('h3')].map(heading => {
      const name = heading.dataset?.appName || heading.textContent.trim();
      const record = typeof appList !== 'undefined' ? appList.find(app => app.name === name) : null;
      const config = Object.values(apps).find(item => item.id === record?.communityId) || apps[name] || (record?.communityId ? { id: record.communityId, shots: [], guide: record.guide, guideLabel: record.guideLabel } : null);
      if (!config) return null;
      return { heading, config, card: heading.closest('article, .app-card, .card') || heading.parentElement.parentElement };
    }).filter(Boolean);
  }

  function addGallery(card, heading, config) {
    // 有介紹頁的把宣傳圖留在介紹頁；沒有介紹頁的（共好圈、湊十實驗室、反詐觀察紀錄）卡上要有圖
    if (config.guide || config.shots.length) card.querySelectorAll('.promo-media').forEach(node => node.remove());
    if (!config.shots.length || config.guide) return;
    const gallery = document.createElement('div');
    gallery.className = 'store-gallery';
    gallery.setAttribute('aria-label', t('{name} 商店宣傳圖').replace('{name}', heading.textContent.trim()));
    const track = document.createElement('div');
    track.className = 'store-gallery-track';
    config.shots.forEach((shot, index) => {
      const figure = document.createElement('figure');
      figure.className = 'store-shot';
      const image = document.createElement('img');
      image.src = assetBase + shot;
      image.alt = t('{name} 宣傳圖 {n}').replace('{name}', heading.textContent.trim()).replace('{n}', String(index + 1));
      image.loading = 'lazy';
      const count = document.createElement('span');
      count.className = 'store-shot-count';
      count.textContent = `${index + 1} / ${config.shots.length}`;
      figure.append(image, count);
      track.appendChild(figure);
    });
    gallery.appendChild(track);
    const head = card.querySelector('.card-head') || heading.parentElement;
    head.insertAdjacentElement('afterend', gallery);
  }

  function showCommentTime(time) {
    const locale = (window.CoopI18n && window.CoopI18n.locale) || 'zh-TW';
    time.textContent = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(time.dateTime));
  }

  function makeCommentItem(comment) {
    const item = document.createElement('li');
    item.className = 'comment-item';
    const meta = document.createElement('div');
    meta.className = 'comment-meta';
    const author = document.createElement('span');
    author.className = 'comment-author';
    author.textContent = comment.nickname;
    const time = document.createElement('time');
    time.dateTime = comment.createdAt;
    showCommentTime(time);
    const body = document.createElement('p');
    body.className = 'comment-body';
    body.textContent = comment.content;
    meta.append(author, time);
    item.append(meta, body);
    return item;
  }

  async function request(path, options = {}) {
    const response = await fetch(apiBase + path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    // Our own answers are written in Chinese; anything else (the rate limiter, a proxy) is not text for visitors.
    if (!response.ok) throw new Error(/[\u4e00-\u9fff]/.test(data.error) ? data.error : t('目前無法連線，請稍後再試。'));
    return data;
  }

  // Reads until it succeeds: again after 15, 30 and then every 60 seconds, and at once when the visitor comes back to the
  // tab or the network returns. A hidden tab does not ask. onFail may answer false to stop.
  async function readUntilDone(read, onFail) {
    for (let failures = 1; ; failures += 1) {
      try { return await read(); } catch { if (onFail && onFail() === false) return null; }
      await new Promise(resolve => {
        const back = () => { if (!document.hidden) { clearTimeout(timer); document.removeEventListener('visibilitychange', back); window.removeEventListener('online', back); resolve(); } };
        const timer = setTimeout(back, [15000, 30000, 60000][Math.min(failures, 3) - 1]);
        document.addEventListener('visibilitychange', back);
        window.addEventListener('online', back);
      });
    }
  }

  // Every card's likes and comment count come from one request. A card drawn later (search, category) uses the same answer.
  const counts = new Map();
  const cardCounts = new Set();
  let countsRequested = false;
  function loadCounts() {
    if (countsRequested) return;
    countsRequested = true;
    readUntilDone(async () => {
      const { apps: read } = await request(`/api/app-portfolio/community/counts?visitorId=${encodeURIComponent(visitorId())}`);
      for (const [id, value] of Object.entries(read)) if (!counts.has(id)) counts.set(id, value);
      cardCounts.forEach(show => show());
      cardCounts.clear();
    });
  }

  function addGuideLink(card, heading, config) {
    if (!config.guide || card.querySelector('.guide-link:not(.web-link)')) return;
    const head = card.querySelector('.card-head');
    let actions = (head || card).querySelector('.guide-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'guide-actions';
      (head || card).appendChild(actions);
    }
    const link = document.createElement('a');
    link.className = 'guide-link';
    const guide = new URL(config.guide, 'https://eclawbot.com/AiHankApps/').href;
    // An introduction that has the reader's language opens in it.
    link.href = (typeof window !== 'undefined' && window.CoopI18n?.withLang?.(guide)) || guide;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const label = (typeof t === 'function' ? t : (s) => s)(config.guideLabel || '查看 APP 介紹'); // #1069: vm-extracted in tests without t
    link.setAttribute('aria-label', `${heading.textContent.trim()}：${label}`);
    link.textContent = label;
    actions.appendChild(link);
    card.classList.add('has-intro-link');
  }

  function addCommunity(card, config) {
    const section = document.createElement('section');
    section.className = 'app-community';
    section.dataset.appId = config.id;
    const actions = document.createElement('div');
    actions.className = 'community-actions';
    const like = document.createElement('button');
    like.type = 'button';
    like.className = 'like-button';
    like.innerHTML = '<span class="like-heart" aria-hidden="true">♡</span><span class="like-label"></span> <span class="like-count">—</span>';
    like.querySelector('.like-label').textContent = t('喜歡');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'discussion-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = t('留言討論') + ' —';
    actions.append(like, toggle);

    const panel = document.createElement('div');
    panel.className = 'discussion-panel';
    panel.hidden = true;
    const form = document.createElement('form');
    form.className = 'comment-form';
    const nickField = document.createElement('div');
    nickField.className = 'comment-field';
    nickField.innerHTML = '<label></label>'; nickField.querySelector('label').textContent = t('暱稱');
    const nickname = document.createElement('input');
    nickname.name = 'nickname';
    nickname.maxLength = 30;
    nickname.required = true;
    nickname.placeholder = t('怎麼稱呼你？');
    nickname.value = localStorage.getItem(nicknameKey) || '';
    nickField.appendChild(nickname);
    const textField = document.createElement('div');
    textField.className = 'comment-field';
    textField.innerHTML = '<label></label>'; textField.querySelector('label').textContent = t('留言');
    const content = document.createElement('textarea');
    content.name = 'content';
    content.maxLength = 500;
    content.rows = 2;
    content.required = true;
    content.placeholder = t('分享你的想法或使用心得');
    textField.appendChild(content);
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'comment-submit';
    submit.textContent = t('送出');
    form.append(nickField, textField, submit);
    const list = document.createElement('ul');
    list.className = 'comment-list';
    const note = document.createElement('p');
    note.className = 'community-note';
    note.textContent = t('載入討論中…');
    panel.append(form, list, note);
    section.append(actions, panel);
    card.appendChild(section);

    function showCounts() {
      const data = counts.get(config.id);
      if (!data) return;
      like.classList.toggle('is-liked', Boolean(data.liked));
      like.querySelector('.like-heart').textContent = data.liked ? '♥' : '♡';
      if (Number.isInteger(data.likeCount)) like.querySelector('.like-count').textContent = String(data.likeCount);
      if (Number.isInteger(data.commentCount)) toggle.textContent = t('留言討論') + ' ' + data.commentCount;
    }
    function keepCounts({ likeCount, liked, commentCount }) {
      const next = { ...counts.get(config.id), likeCount, liked };
      if (commentCount !== undefined) next.commentCount = commentCount;
      counts.set(config.id, next);
      showCounts();
    }
    if (counts.has(config.id)) showCounts(); else cardCounts.add(showCounts);

    // The comments themselves are read only for the discussion a visitor opens.
    const load = async () => {
      const data = await request(`/api/app-portfolio/apps/${config.id}/community?visitorId=${encodeURIComponent(visitorId())}`);
      keepCounts(data);
      list.replaceChildren(...data.comments.map(makeCommentItem));
      note.classList.remove('is-error');
      note.textContent = data.comments.length ? t('每款 APP 都有自己的獨立討論。') : t('還沒有留言，歡迎留下第一則想法。');
    };
    let reading = false;
    const loadOpenPanel = async () => {
      if (reading) return;
      reading = true;
      await readUntilDone(load, () => {
        note.textContent = t('留言暫時讀不到，會自動再試。');
        note.classList.add('is-error');
        return !panel.hidden;
      });
      reading = false;
    };

    like.addEventListener('click', async () => {
      like.disabled = true;
      try {
        const data = await request(`/api/app-portfolio/apps/${config.id}/like`, {
          method: 'POST', body: JSON.stringify({ visitorId: visitorId() })
        });
        keepCounts(data);
      } catch (error) {
        note.textContent = error.message;
        note.classList.add('is-error');
      } finally { like.disabled = false; }
    });

    toggle.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) loadOpenPanel();
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      localStorage.setItem(nicknameKey, nickname.value.trim());
      try {
        await request(`/api/app-portfolio/apps/${config.id}/comments`, {
          method: 'POST',
          body: JSON.stringify({ visitorId: visitorId(), nickname: nickname.value, content: content.value })
        });
        content.value = '';
        loadOpenPanel();
      } catch (error) {
        note.textContent = error.message;
        note.classList.add('is-error');
      } finally { submit.disabled = false; }
    });
  }

  function reorderCategories() {
    const priority = new Map([['遊戲', 0], ['公益', 1], ['生活', 2]]);
    const headings = [...document.querySelectorAll('h2')];
    const sections = headings.map(heading => ({
      heading,
      section: heading.closest('.category-section, section')
    })).filter(item => item.section);
    if (!sections.length) return;
    const parent = sections[0].section.parentElement;
    if (!parent || sections.some(item => item.section.parentElement !== parent)) return;
    sections.sort((a, b) => {
      const rank = item => {
        const name = [...priority.keys()].find(key => item.heading.textContent.trim().startsWith(key));
        return name ? priority.get(name) : Number.MAX_SAFE_INTEGER;
      };
      return rank(a) - rank(b);
    });
    sections.forEach(item => parent.appendChild(item.section));
  }

  function enhance() {
    reorderCategories();
    findCards().forEach(({ card, heading, config }) => {
      if (!card || card.dataset.communityReady) return;
      card.dataset.communityReady = 'true';
      addGallery(card, heading, config);
      addGuideLink(card, heading, config);
      addCommunity(card, config);
    });
    loadCounts();
  }

  document.addEventListener('aihankapps:rendered', enhance);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', enhance);
  else enhance();
})();

// Shared portfolio/intro telemetry. Keep this hook during source synchronization.
(() => {
  if (document.querySelector('script[data-portfolio-traffic-loader]')) return;
  const source = document.currentScript;
  if (!source) return;
  const tracker = document.createElement('script');
  tracker.src = new URL('portfolio-analytics.js?v=locale-numbers-20261226', source.src).href;
  tracker.dataset.portfolioTrafficLoader = 'true';
  document.head.appendChild(tracker);
})();
