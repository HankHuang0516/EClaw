/* 社群平台管理總表（看板 #1205，Hank 2026-12-27「擴大成所有社群平台管理總表…更智慧更好用更容易看」）
   一份資料、兩個地方用：這裡看「有沒有人在等、做了多少」，Agent 動態看排程和接力（hub-schedules.js 借用這裡的零件）。
   資料走 /ops/social（中樞自己讀看板上的固定格式留言）和 /ops/muse-schedules；只有登入後看得到。
   外部文字一律 textContent，不組 HTML。沒看過寫「－」，不寫 0。 */
/* global window, document, fetch, location, history */
(function () {
  'use strict';
  const URL_ = '/api/aihankapps/hub/ops/social';
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, TZ = 8 * HOUR;
  const MISS_MS = 20 * MIN, SEEN_OLD = 45 * MIN;
  // 不是每一棒都看的平台：YouTube 一天三次（10:00、14:00、19:00，最長隔 5 小時），TikTok 一小時一次；多留半小時、20 分鐘給寫紀錄的時間
  const SEEN_OLD_OF = { yt: 330 * MIN, tt: 80 * MIN };
  const TROUBLE = '(?:讀不到|打不開|登出|掉了|警告|限制|驗證|失敗)';
  // 「警告已解除」「沒有警告」不是問題
  const FINE = new RegExp('(?:沒有?|無|未見)[^，、；。]{0,4}' + TROUBLE + '|' + TROUBLE + '[^，、；。]{0,4}(?:解除|消失|沒了|恢復)', 'g');
  const isTrouble = note => !!note && new RegExp(TROUBLE).test(note.replace(FINE, ''));
  const PLATFORMS = [['Threads', 'th', 'threads'], ['IG', 'ig', 'ig'], ['臉書', 'fb', 'fb'], ['YouTube', 'yt', 'yt'], ['TikTok', 'tt', 'tt']];
  // X 不在接力裡看通知，只有海巡和發文，所以只放在「今天做了多少」
  const TABLE = [...PLATFORMS.slice(0, 3), ['X', 'x', 'x'], ...PLATFORMS.slice(3)];
  const NS = 'http://www.w3.org/2000/svg';
  // 自己畫的簡單線條，不用平台的商標圖檔
  const PATHS = {
    th: 'M16.6 11.3c-.3-3-2.1-4.6-4.7-4.6-3.2 0-5 2.2-5 5.4s1.8 5.3 5 5.3c2.5 0 4.3-1.2 4.3-3.1 0-1.8-1.5-2.8-3.7-2.8-1.7 0-2.9.8-2.9 2s1 1.8 2.2 1.8c1.7 0 2.5-1.3 2.4-3.2-.1-1.5-.9-2.3-2.3-2.3-.9 0-1.5.3-1.9.9',
    ig: 'M8 5h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM16.2 7.8v.01',
    fb: 'M14.8 7h-1.3c-1.2 0-1.8.7-1.8 1.9V18M9.2 11.8h5',
    yt: 'M7 7h10a2.5 2.5 0 0 1 2.5 2.5v5A2.5 2.5 0 0 1 17 17H7a2.5 2.5 0 0 1-2.5-2.5v-5A2.5 2.5 0 0 1 7 7zM10.7 10l3.4 2-3.4 2z',
    tt: 'M12.8 6v8.7a2.5 2.5 0 1 1-2.5-2.5M12.8 6c.2 2 1.5 3.3 3.7 3.5',
    x: 'M6.5 6l11 12M17.5 6l-11 12',
    wait: 'M12 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM12 8.5V12l2.3 1.7', ok: 'M7 12.3l3.3 3.2L17 8.7', bad: 'M8 8l8 8M16 8l-8 8', warn: 'M12 6.5 18.5 18h-13zM12 11v3M12 15.9v.01',
    reply: 'M10 7 5.5 11.5 10 16M5.5 11.5h8a5 5 0 0 1 5 5', patrol: 'M11 6a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM14.7 14.7 18.5 18.5', dm: 'M18.5 5.5 5.5 10.8l5 2.2 2.2 5z', post: 'M12 6v12M6 12h12', pending: 'M8 5.5h8v13H8zM10.3 9h3.4M10.3 12h3.4', join: 'M10.5 6.5a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4zM5.5 18c.3-3 2.2-4.5 5-4.5 1.3 0 2.4.3 3.2 1M17 13.5v5M14.5 16h5',
    star: 'M12 6.8a2 2 0 1 0 0 .01M6 12a6 3 0 1 0 12 0 6 3 0 1 0-12 0', sum: 'M6 17V11M10 17V7M14 17v-4M18 17V9', flow: 'M5.5 8h5v3.5h-5zM13.5 12.5h5V16h-5zM10.5 9.8H16v2.7', relay: 'M6 9h10l-2.5-2.5M18 15H8l2.5 2.5', cal: 'M6 7h12v11H6zM6 10.5h12M9 5v3M15 5v3', group: 'M9 8a2 2 0 1 0 0 .01M15.5 9.5a1.7 1.7 0 1 0 0 .01M5 17c.2-2.6 1.7-4 4-4s3.8 1.4 4 4M14.5 13.2c2.5-.4 4.2 1 4.5 3.3', grid: 'M5.5 6h13v12h-13zM5.5 10h13M5.5 14h13M10 6v12', gift: 'M6 10.5h12V18H6zM12 7.5V18M5.5 8h13v2.5h-13z', kid: 'M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM10 11v.01M14 11v.01M9.8 13.5c1.2 1.3 3.2 1.3 4.4 0', cat: 'M7 7l2.5 2h5L17 7v7a5 5 0 0 1-10 0zM10 12.5v.01M14 12.5v.01', cart: 'M5 6.5h2l1.7 8h7.6l1.5-5.5H8M10 17.5v.01M15.5 17.5v.01', shop: 'M6.5 10v8h11v-8M5.5 6.5h13l.5 3.5H5zM10.5 18v-4h3v4', key: 'M9 9.5a3 3 0 1 0 0 .01M11.5 11.5 18 18M15.5 15.5l1.5-1.5'
  };
  function h(tag, cls, ...kids) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
    return node;
  }
  function svg(name, cls) {
    const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'so-i' + (cls ? ' ' + cls : '')); s.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', PATHS[name] || PATHS.star); s.append(p);
    return s;
  }
  const keyOf = name => (TABLE.find(p => p[0] === name) || [])[1] || 'group';
  const badge = name => { const b = h('span', 'so-pf so-pf-' + keyOf(name), svg(keyOf(name))); b.title = name; return b; };

  // ---- 時間 -------------------------------------------------------------------------------------------
  const pad = n => String(n).padStart(2, '0');
  const dayNo = t => Math.floor((t + TZ) / DAY);
  const hm = t => { const d = new Date(t + TZ); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
  const when = (t, now) => { const diff = dayNo(t) - dayNo(now), d = new Date(t + TZ); return (diff === 0 ? '' : diff === 1 ? '明天 ' : diff === -1 ? '昨天 ' : (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ') + hm(t); };
  const span = ms => { const m = Math.max(0, Math.round(ms / MIN)); return m < 60 ? m + ' 分' : m < 1440 ? Math.floor(m / 60) + ' 時' + (m % 60 ? ' ' + (m % 60) + ' 分' : '') : Math.floor(m / 1440) + ' 天'; };

  // ---- 接力：每 15 分鐘一格 ------------------------------------------------------------------------------
  function slotsOf(relay, now) {
    const at = s => { const [a, b] = s.split(':'); return (dayNo(now) * DAY - TZ) + (+a * 60 + +b) * MIN; };
    const by = new Map(relay.batons.map(b => [b.slot, b])), out = [];
    for (let t = at(relay.from); t <= at(relay.to); t += relay.every * MIN) {
      const baton = by.get(t) || null, who = relay.crew[new Date(t + TZ).getUTCMinutes()];
      out.push({ at: t, who, baton, state: baton ? 'ok' : t < relay.since ? 'none' : now < t ? 'next' : now - t < MISS_MS ? 'now' : 'bad' });
    }
    return out;
  }
  const STATE = { ok: '做了', bad: '沒有紀錄', now: '進行中', next: '還沒到', none: '那時還沒開始接力' };
  function relayNow(relay, now) {
    const slots = slotsOf(relay, now), done = slots.filter(s => s.baton);
    return { slots, last: done[done.length - 1] || null, next: slots.find(s => s.at > now) || null, current: slots.find(s => s.state === 'now') || null, missed: slots.filter(s => s.state === 'bad') };
  }
  function seenKids(baton) {
    const cells = [['threads', 'th', 'Threads'], ['ig', 'ig', 'IG'], ['fb', 'fb', '臉書'], ['yt', 'yt', 'YouTube'], ['tt', 'tt', 'TikTok'], ['join', 'join', '申請'], ['pending', 'pending', '待審'], ['patrol', 'patrol', '海巡']];
    return cells.map(([key, icon, name]) => {
      const s = baton.seen[key], n = s ? s.n : null, bad = !!s && isTrouble(s.note);
      const c = h('span', 'so-seen' + (bad ? ' is-bad' : n === null ? ' is-none' : n > 0 ? ' is-some' : ''), svg(icon), h('b', '', n !== null ? String(n) : bad ? '!' : '－'));
      c.setAttribute('aria-label', name + ' ' + (n !== null ? n : bad ? '有問題' : '沒看') + (s && s.note ? ' ' + s.note : '')); c.title = c.getAttribute('aria-label');
      return c;
    });
  }
  // 看板卡 1401：每一格上面標已做海巡／私訊／留言／合計（負責平台合計）；未填紅字、明填 0 灰字、不查「－」
  const DONE_LABELS = [['patrol', '海巡'], ['dm', '私訊'], ['comment', '留言']];
  function doneOf(baton) {
    if (!baton) return null;
    const rows = PLATFORMS.map(([name, , key]) => {
      const seen = baton.seen[key], row = (baton.done || {})[name];
      const checked = !!seen && seen.n !== null && !(row && row.unchecked);
      return { name, key, checked, row: row || null };
    });
    const active = rows.filter(r => r.checked), has = k => rows.reduce((n, r) => n + ((r.row || {})[k] || 0), 0);
    const agg = {};
    for (const [k] of DONE_LABELS) agg[k] = !active.length && !has(k) ? '－' : active.some(r => !r.row || r.row[k] === null || r.row[k] === undefined) ? '未填' : has(k);
    agg.total = !active.length && !DONE_LABELS.some(([k]) => has(k)) ? '－' : DONE_LABELS.reduce((n, [k]) => n + has(k), 0);
    return { rows, agg };
  }
  const doneCell = (label, value, bad) => h('span', 'so-done-n' + (value === '未填' || bad ? ' is-missing' : value === 0 ? ' is-zero' : ''), label + value);
  function doneGrid(slots, now) {
    const grid = h('div', 'so-done-grid');
    grid.setAttribute('aria-label', '每一格已做海巡、私訊、留言與合計次數');
    for (const s of slots) {
      if (s.state === 'none' || s.state === 'next') continue;
      const d = doneOf(s.baton);
      const card = h('div', 'so-done-card is-' + s.state,
        h('div', 'so-done-h', h('b', '', hm(s.at)), h('i', 'so-c is-' + s.state)),
        h('div', 'so-done-tag', '已做'),
        d ? h('div', 'so-done-ns', doneCell('海巡', d.agg.patrol), doneCell('私訊', d.agg.dm), doneCell('留言', d.agg.comment), doneCell('合計', d.agg.total, d.agg.total === 0 && s.state === 'ok' && now - s.at >= 15 * MIN))
          : s.state === 'now' ? h('div', 'so-done-ns', h('span', 'so-done-n', '還在做')) // 還沒交，不是沒填
          : h('div', 'so-done-ns', doneCell('海巡', '未填'), doneCell('私訊', '未填'), doneCell('留言', '未填'), doneCell('合計', '未填')));
      card.dataset.at = s.at;
      grid.append(card);
    }
    return grid;
  }
  function doneDetail(baton) {
    const d = doneOf(baton); if (!d) return null;
    const box = h('div', 'so-done-detail', h('b', '', '已做次數（逐平台）'));
    for (const r of d.rows) {
      const num = k => (r.row || {})[k], sum = DONE_LABELS.reduce((n, [k]) => n + (num(k) || 0), 0), gap = r.checked && DONE_LABELS.some(([k]) => num(k) === null || num(k) === undefined);
      // 一棒只做 1～3 篇：別的平台有做，這個平台就寫「這棒沒輪到」，不寫 0，也不藏起來。整棒都是 0 才照寫 0。
      const idle = !sum && !gap && !num('reply') && (d.agg.total > 0 || !r.checked);
      const vals = idle ? '這棒沒輪到' : DONE_LABELS.map(([k, label]) => label + (num(k) ?? (r.checked ? '未填' : 0))).join('｜') + '｜合計' + sum + '｜回覆' + (num('reply') ?? (r.checked ? '未填' : 0));
      box.append(h('div', 'so-done-row', h('span', '', r.name), h('span', vals.includes('未填') ? 'is-missing' : '', vals)));
    }
    return box;
  }
  let picked = null; // 點過的那一棒；重畫後照舊
  function relayNode(relay, now, short) {
    const r = relayNow(relay, now), box = h('div', 'so-relay' + (short ? ' is-short' : ''));
    const leg = (label, s, text, tone) => h('div', 'so-leg' + (tone ? ' is-' + tone : ''), h('small', '', label), h('b', '', s ? hm(s.at) : '－'), h('span', '', text));
    const lastText = r.last ? r.last.baton.by + '・' + span(now - r.last.baton.at) + '前' : '今天還沒有紀錄';
    box.append(h('div', 'so-legs', leg('上一棒', r.last, lastText, r.last ? 'ok' : ''), svg('relay', 'so-to'),
      r.current && !short ? leg('這一棒', r.current, r.current.who + '・進行中', 'now') : null,
      leg('下一棒', r.next, r.next ? r.next.who + '・還有 ' + span(r.next.at - now) : '明天 ' + relay.from, '')));
    const strip = h('div', 'so-strip'), lanes = [...new Set(r.slots.map(s => s.who))].map(who => {
      const lane = h('div', 'so-lane', h('span', 'so-who', who));
      const cells = h('div', 'so-cells', r.slots.map(s => {
        if (s.who !== who) return null;
        const c = h('i', 'so-c is-' + s.state); c.dataset.at = s.at; return c;
      }));
      lane.append(cells); return lane;
    });
    const hours = h('div', 'so-hours', [8, 10, 12, 14, 16, 18, 20, 22].map(x => { const n = h('span', '', String(x)); n.style.left = (x - 8) / 14.5 * 100 + '%'; return n; }));
    strip.append(...lanes, hours);
    const tally = r.slots.filter(s => s.state === 'ok').length;
    strip.setAttribute('role', 'img');
    strip.setAttribute('aria-label', '今天的接力：做了 ' + tally + ' 棒，沒有紀錄 ' + r.missed.length + ' 棒' + (r.missed.length ? '（' + r.missed.map(s => hm(s.at) + ' ' + s.who).join('、') + '）' : ''));
    box.append(strip, h('div', 'so-key', ...[['ok', '做了 ' + tally], ['bad', '沒有紀錄 ' + r.missed.length], ['now', '進行中'], ['next', '還沒到']].map(([k, t]) => h('span', '', h('i', 'so-c is-' + k), t))));
    box.append(doneGrid(r.slots, now));
    if (short) return box;
    // 點哪一格就看那一棒寫了什麼；左右鈕一次走一棒
    const detail = h('div', 'so-pick'), list = r.slots.filter(s => s.state !== 'none' && s.state !== 'next');
    const show = at => {
      const s = r.slots.find(x => x.at === at) || r.last || r.current; if (!s) { detail.replaceChildren(h('p', 'so-dim', '第一棒還沒回來。')); return; }
      strip.querySelectorAll('.so-c').forEach(c => c.classList.toggle('is-on', +c.dataset.at === s.at));
      const i = list.indexOf(s), step = (d, text) => { const b = h('button', 'so-step', d < 0 ? '‹' : '›'); b.type = 'button'; b.setAttribute('aria-label', text); b.disabled = i < 0 || !list[i + d]; b.addEventListener('click', () => { picked = list[i + d].at; show(picked); }); return b; };
      detail.replaceChildren(...[h('div', 'so-pick-h', step(-1, '看前一棒'), h('b', '', hm(s.at) + ' ' + (s.baton ? s.baton.by : s.who)), h('span', 'so-tag is-' + s.state, STATE[s.state]), step(1, '看後一棒')),
        s.baton ? h('div', 'so-seens', seenKids(s.baton)) : null, s.baton ? doneDetail(s.baton) : null, s.baton && s.baton.next ? h('p', 'so-hand', '交給下一棒：' + s.baton.next) : null].filter(Boolean));
    };
    strip.addEventListener('click', e => {
      const cells = [...strip.querySelectorAll('.so-c')]; let best = null, far = 1e9;
      for (const c of cells) { const q = c.getBoundingClientRect(), d = Math.hypot(e.clientX - (q.left + q.width / 2), e.clientY - (q.top + q.height / 2)); if (d < far) { far = d; best = c; } }
      if (best) { picked = +best.dataset.at; show(picked); }
    });
    show(picked && dayNo(picked) === dayNo(now) ? picked : null);
    box.append(detail);
    return box;
  }

  // ---- 快速導覽目錄：貼在上面，點了直接到那一區；返回鍵回到按之前的位置 -----------------------------------------
  function jumpBar(label, items) {
    const bar = h('nav', 'so-jump'), view = location.hash;
    bar.setAttribute('aria-label', label);
    let list = [], tick = 0;
    const offset = () => bar.getBoundingClientRect().height + parseFloat(window.getComputedStyle(bar).top || 0) + 8;
    const top = node => node.getBoundingClientRect().top + window.scrollY - offset();
    const mark = () => {
      tick = 0; if (!list.length) return;
      const y = window.scrollY + 24, end = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let on = null; for (const x of list) { const n = x.find(); if (n && (top(n) <= y || on === null)) on = x; }
      if (end) { const seen = list.filter(x => x.find() && x.find().getBoundingClientRect().top < window.innerHeight * .6); on = seen[seen.length - 1] || on; }
      for (const x of list) { if (x === on) x.node.setAttribute('aria-current', 'location'); else x.node.removeAttribute('aria-current'); }
      if (on && bar.scrollWidth > bar.clientWidth) { const b = on.node; if (b.offsetLeft < bar.scrollLeft || b.offsetLeft + b.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = b.offsetLeft - 12; }
    };
    const onScroll = () => { if (!tick) tick = window.requestAnimationFrame(mark); };
    const onPop = e => { if (location.hash === view && e.state && typeof e.state.soFrom === 'number') window.scrollTo(0, e.state.soFrom); };
    const paint = next => {
      list = next.map(x => {
        const node = h(x.href ? 'a' : 'button', '', svg(x.icon), h('span', '', x.name), x.count ? h('em', x.tone ? 'is-' + x.tone : '', String(x.count)) : null);
        if (x.href) { node.href = x.href; node.addEventListener('click', () => { window.HubSocial.goTo = x.to; }); } else {
          node.type = 'button';
          node.addEventListener('click', () => {
            const target = x.find(); if (!target) return;
            // 一次返回就回到按目錄之前的位置；連按好幾區也只留一層
            const st = history.state || {};
            if (!st.soJump) { history.replaceState({ ...st, soFrom: window.scrollY }, ''); history.pushState({ soJump: true }, ''); }
            window.scrollTo({ top: Math.max(0, top(target)), behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          });
        }
        return { ...x, find: x.find || (() => null), node };
      });
      bar.replaceChildren(...list.map(x => x.node)); mark();
    };
    paint(items);
    window.addEventListener('scroll', onScroll, { passive: true }); window.addEventListener('resize', onScroll); window.addEventListener('popstate', onPop);
    // 從總表點「看每一棒」「有問題」過來：直接到那一區，不用自己再找
    const arrive = where => {
      const to = window.HubSocial.goTo, topic = to && to.startsWith('topic:') ? to : null, i = where[topic ? 'sched' : to]; window.HubSocial.goTo = null; if (i === undefined) return;
      const spot = () => (topic && [...document.querySelectorAll('.agt summary')].find(x => x.dataset.key === topic)) || (list[i] && list[i].find());
      let tries = 0; const go = () => { const n = spot(); if (n) window.scrollTo(0, Math.max(0, top(n))); if (++tries < 5) window.setTimeout(go, tries * 250); };
      window.setTimeout(go, 0);
    };
    const count = (i, n) => { const old = list[i].node.querySelector('em'); if (old) old.remove(); if (n) list[i].node.append(h('em', '', String(n))); mark(); };
    return { node: bar, paint, mark, count, arrive, dispose() { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); window.removeEventListener('popstate', onPop); } };
  }

  // ---- 讀資料：沒變就回 304，不重畫 ------------------------------------------------------------------------
  let facts, tag = '', readAt = 0;
  async function load() {
    const res = await fetch(URL_, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(tag ? { 'If-None-Match': tag } : {}) } });
    if (res.status === 304) { readAt = Date.now(); return false; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    facts = (await res.json()).social || null; tag = res.headers.get('ETag') || ''; readAt = Date.now();
    return true;
  }

  // ---- 總表 -------------------------------------------------------------------------------------------
  const COLS = [['replied', 'reply', '回覆'], ['patrol', 'patrol', '海巡'], ['dm', 'dm', '私訊'], ['posts', 'post', '發文'], ['pending', 'pending', '待審'], ['join', 'join', '申請']];
  const KIND = { join: ['join', '入社申請'], post: ['pending', '待審貼文'], reply: ['reply', '有人回我們'], asked: ['warn', '問是不是本人'], feedback: ['ok', '回饋等給點'], queued: ['pending', '投稿等看過'], appeal: ['warn', '申訴'] };
  // 平台最後一次有人看是幾點（接力行裡寫了數字才算看過）
  function lastSeen(f, key) { const b = f.relay.batons.filter(x => x.seen[key] && x.seen[key].n !== null); return b.length ? b[b.length - 1] : null; }
  function troubleOf(f, key) { const b = [...f.relay.batons].reverse().find(x => x.seen[key] && (x.seen[key].n !== null || x.seen[key].note)); const note = b && b.seen[key].note; return isTrouble(note) ? { at: b.at, note } : null; }
  function cell(value, now, opts) {
    const o = opts || {}, n = value ? value.n : null, cap = value ? value.cap : null;
    const text = h('span', 'so-num' + (n === null || n === undefined ? ' is-none' : ''), n === null || n === undefined ? '－' : String(n), cap ? h('small', '', '/' + cap) : null);
    const node = h('td', o.hot && n > 0 ? 'is-hot' : cap && n >= cap ? 'is-full' : '', o.href ? link(o.href, text) : text);
    if (cap) { const m = h('span', 'so-bar', h('i')); m.firstChild.style.width = Math.min(100, (n || 0) / cap * 100) + '%'; node.append(m); }
    node.title = o.name + '：' + (n === null || n === undefined ? '沒有紀錄' : n + (cap ? '／' + cap : '')) + (value && value.at ? '（' + when(value.at, now) + '）' : '');
    return node;
  }
  const link = (href, ...kids) => { const a = h('a', '', ...kids); a.href = href; return a; };
  function matrix(f, now) {
    const head = h('tr', '', h('th', '', h('span', 'so-sr', '平台')), COLS.map(([, icon, name]) => { const c = h('th', '', svg(icon), h('span', '', name)); c.scope = 'col'; return c; }));
    const open = kind => f.waiting.filter(w => w.kind === kind).length;
    const red = new Map((f.dayNotices || []).map(n => [n.platform, n.reason]));
    const rows = TABLE.map(([name, , key]) => {
      const acts = name === 'X' ? ['patrol', 'posts'].map(k => (f.today[k].X || {}).at).filter(Boolean) : [], did = acts.length ? Math.max(...acts) : 0, zero = red.get(name);
      const seen = lastSeen(f, key), bad = troubleOf(f, key), t = f.today;
      const th = h('th', '', badge(name), h('span', 'so-pn', h('b', '', name), h('small', bad || zero ? 'is-bad' : name === 'X' ? (did ? 'is-ok' : '') : !seen ? '' : now - seen.at > (SEEN_OLD_OF[key] || SEEN_OLD) ? 'is-warn' : 'is-ok', bad ? '有問題' : zero ? zero : name === 'X' ? (did ? span(now - did) + '前做' : '今天還沒做') : seen ? span(now - seen.at) + '前看' : '還沒看')));
      th.scope = 'row'; if (bad) th.title = bad.note;
      const only = (key2, kind) => { const s = lastSeen(f, key2); return s ? { n: Math.max(s.seen[key2].n, open(kind)), at: s.at } : open(kind) ? { n: open(kind) } : null; };
      return h('tr', bad || zero ? 'is-bad' : '', th, COLS.map(([col, , label]) => {
        const o = { name: name + ' ' + label };
        if (col === 'pending' || col === 'join') return name === '臉書' ? cell(only(col, col === 'join' ? 'join' : 'post'), now, { ...o, hot: true, href: '#tasks-954' }) : h('td', 'is-na');
        // YouTube、TikTok 不主動海巡也不私訊；X 只有海巡和發文
        if ((col === 'patrol' || col === 'dm') && ['yt', 'tt'].includes(key)) return h('td', 'is-na');
        if ((col === 'dm' || col === 'replied') && key === 'x') return h('td', 'is-na');
        const v = t[col][name] || null; return cell(v, now, { ...o, href: v && v.card ? '#tasks-' + v.card : null });
      }));
    });
    const table = h('table', 'so-matrix', h('caption', 'so-sr', '今天各平台做了多少，斜線後面是一天的上限'), h('thead', '', head), h('tbody', '', rows));
    return table;
  }
  function waitingAll(f, coop) {
    const list = [...f.waiting];
    if (coop) {
      for (const x of coop.pending || []) list.push({ kind: 'feedback', who: x.displayName || '社員', platform: '臉書', since: Date.parse(x.at) || null, card: 954 });
      for (const x of coop.submissions || []) if (x.status === 'queued') list.push({ kind: 'queued', who: x.displayName || '社員', platform: '臉書', since: Date.parse(x.occurredAt) || null, card: 954 });
      for (const x of coop.appeals || []) list.push({ kind: 'appeal', who: '申訴 ' + x.id, platform: '臉書', since: Date.parse(x.at) || null, card: 954 });
    }
    return list.sort((a, z) => (a.since || 0) - (z.since || 0));
  }
  // ---- 有人在等：點一列在原畫面跳視窗（#1231），不再連到整張密密麻麻的卡 ----
  let waitDialog = null, waitPushed = false, waitScroll = 0, waitOpener = null;
  function nextReplyText(f, w, now) {
    if (w.needsHank) return '等你點頭';
    const r = relayNow(f.relay, now);
    if (r.next) return hm(r.next.at) + '，' + r.next.who;
    return '明天 ' + f.relay.from + '，' + f.relay.crew[0];
  }
  function closeWait(fromPop) {
    if (!waitDialog || !waitDialog.open) return;
    waitDialog.close();
    if (waitPushed && !fromPop) { waitPushed = false; history.back(); }
    waitPushed = false;
    window.scrollTo(0, waitScroll);
    if (waitOpener && waitOpener.focus) waitOpener.focus({ preventScroll: true });
  }
  function openWait(f, w, now, opener) {
    if (!waitDialog) {
      waitDialog = h('dialog', 'so-wait-dialog');
      waitDialog.setAttribute('aria-label', '有人在等');
      waitDialog.addEventListener('click', e => { if (e.target === waitDialog) closeWait(false); });
      waitDialog.addEventListener('cancel', e => { e.preventDefault(); closeWait(false); });
      window.addEventListener('popstate', () => { if (waitDialog.open) closeWait(true); });
      document.body.append(waitDialog);
    }
    const [icon, label] = KIND[w.kind];
    const close = h('button', 'so-wait-close', '關閉'); close.type = 'button';
    close.addEventListener('click', () => closeWait(false));
    const talk = (w.talk || []).length
      ? h('div', 'so-talk', w.talk.map(t => h('div', 'so-bubble is-' + t.side, h('p', '', t.text), h('small', '', (t.side === 'us' ? '我們' : '對方') + '・' + (t.approx ? '約 ' : '') + when(t.at, now)))))
      : h('p', 'so-dim', '這則沒有記下對話');
    const nextKids = [h('b', '', nextReplyText(f, w, now))];
    if (w.needsHank) { const a = link('#alerts', '去警示頁決定'); a.className = 'so-wait-alert'; a.addEventListener('click', () => closeWait(true)); nextKids.push(a); }
    const raw = link('#tasks-' + w.card, '看原始紀錄'); raw.className = 'so-wait-raw';
    // 要去別頁：只關視窗，不退回上一步（退回會跟換頁搶，把人帶回原地）
    raw.addEventListener('click', () => closeWait(true));
    waitDialog.replaceChildren(
      h('div', 'so-wait-head', badge(w.platform), h('span', 'so-w-t', h('b', '', w.who), h('small', '', svg(icon), label + (w.since ? '・等了 ' + span(now - w.since) : ''))), close),
      h('section', 'so-wait-sec', h('h4', '', '對話'), talk),
      h('section', 'so-wait-sec', h('h4', '', '為什麼這樣處理'), h('p', '', w.why || '對方在等我們回覆，下一棒接手回。'),
        w.overdue ? h('p', 'so-overdue is-' + w.overdue, w.overdue >= 2 ? '已等超過 2 小時：值班要發警示通知 Mac 協助。' : '已等超過 1 小時：值班要介入調查、協助回覆或判定結案。') : null),
      h('section', 'so-wait-sec', h('h4', '', '下次什麼時候回'), h('p', 'so-wait-next', nextKids)),
      h('p', 'so-wait-foot', raw));
    waitOpener = opener; waitScroll = window.scrollY;
    if (!waitDialog.open) waitDialog.showModal();
    history.pushState({ ...(history.state || {}), soWait: true }, '');
    waitPushed = true;
    close.focus({ preventScroll: true });
  }
  function waitRow(f, w, now) {
    const [icon, label] = KIND[w.kind], late = w.since && now - w.since > 30 * MIN;
    const row = h('button', 'so-w' + (w.overdue ? ' is-overdue-' + w.overdue : ''), badge(w.platform), h('span', 'so-w-t', h('b', '', w.who), h('small', '', svg(icon), label + (w.working ? '・處理中' : '') + (w.next ? '・下一步 ' + w.next : '') + (w.overdue >= 2 ? '・逾 2 小時' : w.overdue ? '・逾 1 小時' : ''))),
      h('strong', late ? 'is-bad' : 'is-warn', w.since ? span(now - w.since) : '時間沒有紀錄'));
    row.type = 'button';
    row.addEventListener('click', () => openWait(f, w, Date.now(), row));
    return row;
  }
  function tile(icon, name, big, small, foot, href, tone, to) {
    const node = h(href ? 'a' : 'button', 'so-tile' + (tone ? ' is-' + tone : ''), h('span', 'so-tile-h', svg(icon), h('b', '', name)), h('span', 'so-big', big), small ? h('small', '', small) : null, foot ? h('small', 'so-foot', foot) : null);
    if (href) node.href = href; else node.type = 'button';
    if (to) node.addEventListener('click', () => { window.HubSocial.goTo = to; });
    return node;
  }
  // 臉書人數和點數帳本的會員數本來就不一樣，寫出差在哪（看板 #1337）。會員用帳本的數字；加不起來寫差幾位
  function groupText(g, members) {
    if (!g) return null;
    const m = members === null || members === undefined ? g.points : members, diff = g.seenTotal - (m + g.fill + g.admin + g.own + g.unknown);
    return { total: g.seenTotal, at: g.seenAt, bad: !!(diff || g.unknown), parts: ['會員 ' + m, '等補三題 ' + g.fill, '管理 ' + g.admin, g.own ? '我們自己的帳號 ' + g.own : '', g.unknown ? '還沒認出是誰 ' + g.unknown : '', diff ? '差 ' + Math.abs(diff) + ' 位還沒對上' : ''].filter(Boolean) };
  }
  function paint(host, now, state) {
    const f = facts, sched = window.HubSchedules && window.HubSchedules.topicsNow ? window.HubSchedules.topicsNow(now) : null, coop = state.coop;
    if (!f) { host.replaceChildren(h('p', 'so-note', state.error ? '讀不到社群紀錄，會自動再讀。' : facts === null ? '中樞還沒有社群紀錄。' : '讀取中…')); return; }
    const wait = waitingAll(f, coop), r = relayNow(f.relay, now), fails = sched ? sched.fails : [];
    const platformBad = PLATFORMS.map(([name, , key]) => ({ name, bad: troubleOf(f, key) })).filter(x => x.bad);
    const top = h('div', 'so-top');
    const oldest = wait.find(w => w.since);
    // 最近一次真的有人看過申請和待審是幾點，寫在「沒有人在等」旁邊，不是憑空說沒有
    const look = lastSeen(f, 'join') || lastSeen(f, 'pending');
    const hero = h('section', 'so-card so-hero ' + (wait.length ? 'is-bad' : 'is-ok'), h('h3', '', svg(wait.length ? 'wait' : 'ok'), wait.length ? h('span', '', h('strong', '', String(wait.length)), ' 位在等我們') : h('span', '', '現在沒有人在等')),
      wait.length ? h('p', 'so-sub', oldest ? '等最久 ' + span(now - oldest.since) : '') : h('p', 'so-sub', look ? look.by + ' ' + hm(look.at) + ' 看過申請和待審' : '接力還沒寫到申請和待審，照看板留言是 0'));
    if (!wait.length) hero.append(h('div', 'so-zero', ['join', 'post', 'reply', 'feedback'].map(k => h('span', '', svg(KIND[k][0]), h('b', '', k === 'feedback' && !coop ? '－' : '0'), h('small', '', { join: '申請', post: '待審', reply: '回我們', feedback: '回饋' }[k])))));
    for (const w of wait.slice(0, 6)) hero.append(waitRow(f, w, now));
    if (wait.length > 6) hero.append(h('p', 'so-sub', '還有 ' + (wait.length - 6) + ' 位'));
    const relayBox = h('section', 'so-card', h('h3', '', svg('relay'), h('span', '', '15 分鐘接力'), (() => { const a = link('#agents', '看每一棒'); a.className = 'so-more'; a.addEventListener('click', () => { window.HubSocial.goTo = 'relay'; }); return a; })()), relayNode(f.relay, now, true));
    top.append(hero, relayBox);
    const dayAlerts = (f.dayNotices || []).map(n => ({ icon: keyOf(n.platform), name: n.platform, text: n.reason }));
    const relayAlerts = (f.relayNotices || []).map(n => ({ icon: 'warn', name: n.kind === 'zero' ? '整棒沒做事 ' + n.slots.length + ' 棒' : '接力次數沒填 ' + n.slots.length + ' 棒', text: n.slots.map(hm).join('、') + ' ' + (n.kind === 'zero' ? '合計0' : [...new Set(n.reasons.flatMap(t => t.split('；')).map(t => t.split(' ')[0]))].join('、') + '未填') }));
    const problems = [...platformBad.map(x => ({ icon: keyOf(x.name), name: x.name, text: x.bad.note })), ...dayAlerts, ...relayAlerts, ...(r.missed.length ? [{ icon: 'relay', name: '接力沒有紀錄 ' + r.missed.length + ' 棒', text: r.missed.slice(-3).map(s => hm(s.at)).join('、') }] : []), ...fails.map(x => ({ icon: x.icon, name: x.title, text: x.text, key: x.key }))];
    const trouble = problems.length ? h('section', 'so-card so-trouble', h('h3', '', svg('warn'), h('span', '', h('strong', '', String(problems.length)), ' 處有問題')), h('div', 'so-chips', problems.map(p => { const a = link('#agents', svg(p.icon), h('b', '', p.name), h('small', '', p.text)); a.addEventListener('click', () => { if (p.key) window.HubSchedules.openTopic(p.key); window.HubSocial.goTo = p.key ? 'topic:' + p.key : 'relay'; }); return a; }))) : null;
    const table = h('section', 'so-card', h('h3', '', svg('grid'), h('span', '', '今天做了多少'), h('small', '', '斜線後面是一天上限')), matrix(f, now)); table.id = 'so-today';
    const soon = key => { const x = sched && sched.byGroup[key]; return x && x.nextAt ? '下一次 ' + when(x.nextAt, now) : null; };
    const fb = f.listing && f.listing.platforms.find(p => /^FB/.test(p.platform)), th = f.listing && f.listing.platforms.find(p => /^Threads/.test(p.platform)), w = f.welfare;
    const all = f.listing ? f.listing.platforms.reduce((s, p) => s + (p.last24h || 0), 0) : null;
    const g = groupText(f.group, coop ? coop.members : null);
    const jump = tile('group', '共好圈', g ? [String(g.total), h('small', '', ' 人在臉書')] : coop ? [String(coop.members), h('small', '', ' 位會員')] : '－', (g ? g.parts.join('・') + '。' : '') + (coop ? (coop.busy ? '有事要處理' : '沒有事要處理') : state.denied ? '這個身分看不到帳本' : '讀取中'), [g ? when(g.at, now) + ' 看過' : '', soon('coop') || ''].filter(Boolean).join('・') || null, null, coop && coop.busy ? 'bad' : '');
    jump.addEventListener('click', () => state.toCoop());
    const work = h('section', 'so-card', h('h3', '', svg('sum'), h('span', '', '各項工作')), h('div', 'so-tiles', jump,
      tile('shop', '兩隻小豬福利社', w && w.members !== null ? [String(w.members), h('small', '', ' 位')] : '－', w ? '待審 ' + (w.pending ?? '－') + '・申請 ' + (w.join ?? '－') + '・新貼文 ' + (w.posts ?? '－') : '這兩天沒有紀錄', w ? when(w.at, now) + ' 看過' : null, '#tasks-77', w && (w.pending || w.join) ? 'bad' : ''),
      tile('cart', 'Wishlist 上架', all === null ? '－' : [String(all), h('small', '', ' 件／24 時')], f.listing ? '臉書 ' + (fb ? fb.last24h : '－') + '・Threads ' + (th ? th.last24h : '－') : '沒有資料', soon('wish'), '#agents', '', 'sched'),
      tile('kid', '兒童 App', sched ? [String((sched.byGroup.kids || { today: 0 }).today), h('small', '', ' 次今天')] : '－', '海巡和宣傳', soon('kids'), '#agents', '', 'sched'),
      tile('cat', '貓咪影片', sched ? [String((sched.byGroup.cat || { today: 0 }).today), h('small', '', ' 次今天')] : '－', '選片、核對、上傳', soon('cat'), '#agents', '', 'sched')));
    work.id = 'so-work';
    host.replaceChildren(...[top, trouble, table, work].filter(Boolean));
    top.id = 'so-now';
    if (state.jump) state.jump.paint([{ icon: 'wait', name: '有人在等', count: wait.length, tone: 'bad', find: () => document.getElementById('so-now') }, { icon: 'grid', name: '今天', find: () => document.getElementById('so-today') }, { icon: 'sum', name: '工作', find: () => document.getElementById('so-work') },
      { icon: 'group', name: '共好圈', count: coop && coop.busy ? '!' : '', tone: 'bad', find: () => document.getElementById('so-coop') }, { icon: 'cal', name: '排程', count: fails.length, tone: 'bad', href: '#agents', to: 'sched' }]);
  }
  // el：放總表的地方；回傳 { setCoop, dispose }，共好圈的帳本讀到後交給這裡一起排
  function mount(el, toCoop) {
    const jump = jumpBar('社群總表目錄', []), host = h('div', 'so'), age = h('span', 'so-age'), state = { jump, coop: null, denied: false, error: false, toCoop: () => { const b = jump.node.querySelectorAll('button')[3]; if (b) b.click(); } };
    if (toCoop) state.toCoop = toCoop;
    let dead = false, timer = 0;
    el.append(h('header', 'so-head', h('h2', '', '社群平台管理總表'), age), jump.node, host);
    const draw = () => {
      if (dead) return;
      if (state.onGroup) state.onGroup(facts ? facts.group : null);
      const focus = document.activeElement && host.contains(document.activeElement);
      if (!focus) paint(host, Date.now(), state);
      const last = facts && facts.relay.batons[facts.relay.batons.length - 1];
      age.textContent = state.error ? (facts ? '剛才沒有讀到新的，這是 ' + hm(readAt) + ' 的' : '') : facts ? '更新 ' + hm(readAt) + (last ? '・最後一棒 ' + hm(last.at) : '') : '';
    };
    const read = () => Promise.all([load().then(() => { state.error = false; }, () => { state.error = true; }), window.HubSchedules && window.HubSchedules.read ? window.HubSchedules.read().catch(() => {}) : null]).then(draw);
    draw(); read();
    // 開著的時候每分鐘問一次有沒有變；沒變伺服器回 304，只重算「幾分鐘前」
    timer = window.setInterval(() => { if (!document.hidden) read(); }, MIN);
    return { onGroup(fn) { state.onGroup = fn; }, setCoop(coop, denied) { state.coop = coop; state.denied = !!denied; draw(); }, dispose() { dead = true; window.clearInterval(timer); jump.dispose(); } };
  }
  window.HubSocial = { mount, jumpBar, relayNode, relayNow, slotsOf, load, waitingAll, svg, badge, h, hm, when, span, keyOf, facts: () => facts, groupText, goTo: null };
})();
