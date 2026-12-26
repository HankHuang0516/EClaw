/* 社群排程（看板 #1151，Hank 2026-12-26「工作總站有辦法把每個MUSE確切的排程統整起來嗎」）
   Agent 動態下面的一區：每隻 muse 自己正在跑的排程，由工作總站直接讀 muse 的「排定任務」清單後推上來。
   只在登入後的中樞：資料走 /api/aihankapps/hub/ops/muse-schedules（沒登入 401），公開的 /AiHankApps/agents/ 不載入這個檔。
   內容來自外部（排程名稱），一律用 textContent 放進畫面，不組 HTML。 */
/* global window, document, fetch */
(function () {
  'use strict';
  const URL_ = '/api/aihankapps/hub/ops/muse-schedules';
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, TZ = 8 * HOUR;
  const LATER_MS = 7 * DAY, STALE_MS = 3 * HOUR, OLD_MS = DAY, FRESH_MS = MIN, FIRST = 3;

  // ---- 時間（一律台灣時間）-------------------------------------------------------
  const pad = n => String(n).padStart(2, '0');
  const dayNo = t => Math.floor((t + TZ) / DAY);
  const hm = t => { const d = new Date(t + TZ); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
  const md = t => { const d = new Date(t + TZ); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
  function dayHm(t, now) {
    const diff = dayNo(t) - dayNo(now);
    return (diff === 0 ? '今天' : diff === 1 ? '明天' : diff === -1 ? '昨天' : md(t)) + ' ' + hm(t);
  }
  const readText = (t, now) => (dayNo(t) === dayNo(now) ? hm(t) : dayHm(t, now)) + ' 讀到';

  // ---- 規則 --------------------------------------------------------------------
  function clockOf(rule) {
    const m = String(rule || '').match(/^每天\s*(上午|下午|凌晨|中午|晚上)?\s*(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    let hour = +m[2];
    if (/下午|晚上|中午/.test(m[1] || '')) { if (hour < 12) hour += 12; } else if (m[1] && hour === 12) hour = 0;
    return pad(hour) + ':' + m[3];
  }
  function everyMs(rule) {
    const m = String(rule || '').match(/^每\s*(\d+)?\s*(分鐘|小時)/);
    return m ? (m[1] ? +m[1] : 1) * (m[2] === '小時' ? HOUR : MIN) : /^每(天|日)/.test(rule || '') ? DAY : 0;
  }
  const failed = last => !!last && !/成功/.test(last) && last !== '尚未執行';

  // 同一件事、同平台、同一張卡的合成一列（九個時間的海巡 → 一列九個時間）
  function groupItems(items) {
    const by = new Map();
    for (const i of items) {
      const how = i.once ? 'once' : clockOf(i.rule) ? 'daily' : 'rule';
      const key = JSON.stringify([i.on, i.what || i.name, i.platforms, i.card, how, how === 'rule' ? [i.rule, i.name] : 0]);
      if (!by.has(key)) by.set(key, { how, members: [] });
      by.get(key).members.push(i);
    }
    return [...by.values()].map(g => {
      const all = g.members, first = all[0];
      const ran = all.filter(i => i.lastAt).sort((a, z) => z.lastAt - a.lastAt);
      const next = all.map(i => i.nextAt).filter(Boolean).sort((a, z) => a - z);
      return { title: first.what || first.name, platforms: first.platforms, card: first.card, on: first.on, rule: first.rule, how: g.how,
        clocks: g.how === 'daily' ? [...new Set(all.map(i => clockOf(i.rule)))].sort() : [], dates: g.how === 'once' ? next : [],
        nextAt: next[0] || null, lastAt: ran[0] ? ran[0].lastAt : null,
        last: ran[0] ? ran[0].last : all.some(i => i.last === null) ? null : '尚未執行',
        bad: ran.slice(1).filter(i => failed(i.last)).map(i => ({ at: i.lastAt, last: i.last })) };
    }).sort((a, z) => (a.nextAt || 9e15) - (z.nextAt || 9e15));
  }
  function ruleText(g) {
    if (g.how === 'daily') return '每天 ' + g.clocks.join('、');
    if (g.how === 'once') {
      if (!g.dates.length) return '只跑一次';
      const days = new Map();
      for (const t of g.dates) { const k = md(t); if (!days.has(k)) days.set(k, new Set()); days.get(k).add(hm(t)); }
      return '只跑一次：' + [...days].map(([day, set]) => day + ' ' + [...set].join('、')).join('、');
    }
    const rule = g.rule || '';
    if (!rule) return '讀不到';
    if (/^每月/.test(rule) && g.nextAt) return '每月 ' + new Date(g.nextAt + TZ).getUTCDate() + ' 日 ' + hm(g.nextAt);
    if (/^每小時$/.test(rule)) return '每小時一次';
    return rule.replace(/^每\s*(\d+)\s*/, '每 $1 ');
  }
  // 讀到之後又過了一輪：照規則往後推，寫「約」；只跑一次的寫「時間已過」
  function nextText(g, now) {
    if (!g.on) return { text: '不會跑', tone: 'dim' };
    if (!g.nextAt) return { text: '讀不到', tone: 'warn' };
    if (g.nextAt > now - 2 * MIN) return { text: dayHm(g.nextAt, now), tone: '' };
    const later = g.dates.find(t => t > now);
    if (later) return { text: dayHm(later, now), tone: '' };
    const step = g.how === 'daily' && g.clocks.length > 1 ? 0 : everyMs(g.rule);
    if (!step) return { text: dayHm(g.nextAt, now), note: '時間已過，等下次讀取', tone: '' };
    return { text: '約 ' + dayHm(g.nextAt + Math.ceil((now - g.nextAt) / step) * step, now), tone: '' };
  }

  // ---- 整理成畫面要的樣子（純函式，測試直接叫）--------------------------------------------
  function model(data, now) {
    const num = id => +id.split('-')[1];
    const out = { at: data.at, old: now - data.at > OLD_MS, social: [], none: [], unread: [] };
    for (const [id, m] of Object.entries(data.muses).sort((a, z) => num(a[0]) - num(z[0]))) {
      if (!m.readAt) { out.unread.push({ id, why: m.why }); continue; }
      const stale = now - m.readAt > STALE_MS, read = readText(m.readAt, now) + (stale ? '，可能不是最新' : '');
      const later = i => i.on && i.once && i.nextAt && i.nextAt > now + LATER_MS;
      const social = m.items.filter(i => i.on && i.social);
      if (!social.length) { out.none.push({ id, read, stale, readAt: m.readAt }); continue; }
      out.social.push({ id, read, stale, rows: groupItems(social.filter(i => !later(i))),
        more: [['later', '之後要跑的', m.items.filter(later)], ['other', '其他排程', m.items.filter(i => i.on && !i.social && !later(i))], ['off', '停用的', m.items.filter(i => !i.on)]]
          .filter(x => x[2].length).map(([key, label, items]) => ({ key, label: label + ' ' + items.length + ' 個', rows: groupItems(items) })) });
    }
    return out;
  }

  // ---- 畫面 --------------------------------------------------------------------
  function h(tag, cls, ...kids) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const kid of kids) if (kid !== null && kid !== undefined) node.append(kid);
    return node;
  }
  function cell(cls, label, ...kids) {
    const node = h('div', cls, label ? h('span', 'ags-k', label) : null, ...kids);
    node.setAttribute('role', 'cell');
    return node;
  }
  function rowNode(g, now, rest) {
    const next = nextText(g, now);
    const chips = (g.platforms.length >= 5 ? ['五個平台'] : g.platforms.length ? g.platforms : ['其他']).map(p => h('span', 'ags-chip', p));
    const lastKids = g.last === null ? [h('span', 'is-warn', '讀不到')]
      : !g.lastAt ? [h('span', 'is-dim', g.last === '尚未執行' ? '還沒跑過' : g.last)]
        : [dayHm(g.lastAt, now) + ' ', h('b', failed(g.last) ? 'is-bad' : 'is-ok', g.last)];
    if (g.bad.length) lastKids.push(h('small', 'is-bad', g.bad.slice(0, 3).map(b => dayHm(b.at, now) + ' ' + b.last).join('、') + (g.bad.length > 3 ? ' 等 ' + g.bad.length + ' 次' : '')));
    let card = h('span', 'is-dim', '沒有卡');
    if (g.card) { card = h('a', '', '#' + g.card); card.href = '#tasks-' + g.card; card.setAttribute('aria-label', '看板 #' + g.card); }
    const row = h('div', 'ags-row' + (rest ? ' is-rest' : ''),
      cell('ags-p', '', ...chips), cell('ags-what', '', g.title), cell('ags-rule', '', ruleText(g)),
      cell('ags-on ' + (g.on ? 'is-ok' : 'is-dim'), '', g.on ? '開' : '關'),
      cell('ags-next', '下一次', h('span', next.tone ? 'is-' + next.tone : '', next.text), next.note ? h('small', 'is-dim', next.note) : null),
      cell('ags-last', '上一次', h('span', '', ...lastKids)), cell('ags-card', '', card));
    row.setAttribute('role', 'row');
    return row;
  }
  function table(label, rows, now, limit) {
    const head = h('div', 'ags-row ags-head', ...['平台', '做什麼', '時間', '開關', '下一次', '上一次', '任務卡'].map(name => { const c = h('div', '', name); c.setAttribute('role', 'columnheader'); return c; }));
    head.setAttribute('role', 'row');
    const node = h('div', 'ags-table', head, ...rows.map((g, i) => rowNode(g, now, limit && i >= FIRST)));
    node.setAttribute('role', 'table');
    node.setAttribute('aria-label', label);
    return node;
  }
  // 展開、收回都記住：背景重畫、從任務卡返回時照原樣
  const opened = new Set();
  function toggle(key, cls, closed, open, apply) {
    const text = h('span', '', ''), button = h('button', cls, text, h('i', 'ags-arrow'));
    button.type = 'button';
    button.dataset.key = key;
    const paint = () => { const on = opened.has(key); text.textContent = on ? open : closed; button.setAttribute('aria-expanded', String(on)); apply(on); };
    button.addEventListener('click', () => {
      const top = button.getBoundingClientRect().top;
      if (opened.has(key)) opened.delete(key); else opened.add(key);
      const on = opened.has(key);
      paint();
      // 收回時按鈕留在手指下面，不會突然跳到別隻 muse
      if (!on) window.scrollBy(0, button.getBoundingClientRect().top - top);
    });
    paint();
    return button;
  }
  function museNode(m, now) {
    const time = h('span', 'ags-read' + (m.stale ? ' is-warn' : ''), m.read);
    const node = h('section', 'ags-m', h('header', '', h('h3', '', m.id), h('span', 'ags-n', m.rows.length ? m.rows.length + ' 件社群工作' : '7 天內沒有社群工作'), time));
    node.setAttribute('aria-label', m.id + ' 的社群排程');
    if (m.rows.length) node.append(table(m.id + ' 的社群排程', m.rows, now, true));
    if (m.rows.length > FIRST) node.append(toggle(m.id + ':all', 'ags-all', '看全部 ' + m.rows.length + ' 件', '收起來，只看最近 ' + FIRST + ' 件', on => node.classList.toggle('is-all', on)));
    if (m.more.length) {
      const bar = h('div', 'ags-more'), panels = [];
      for (const x of m.more) {
        const panel = h('div', 'ags-panel', h('p', 'ags-cap', x.label), table(m.id + ' ' + x.label, x.rows, now));
        bar.append(toggle(m.id + ':' + x.key, '', x.label, '收起' + x.label, on => { panel.hidden = !on; }));
        panels.push(panel);
      }
      node.append(bar, ...panels);
    }
    return node;
  }
  function names(title, list, text, tail) {
    const p = h('p', '', h('b', '', title));
    list.forEach((x, i) => p.append(h('span', x.stale ? 'is-warn' : '', x.id + text(x) + (i < list.length - 1 ? '、' : (tail || '')))));
    return p;
  }
  // 沒有社群排程的有二三十隻：剛讀過的只寫名字，時間合起來寫一次；放太久的才一隻一隻寫
  function noneNodes(list) {
    const fresh = list.filter(x => !x.stale), stale = list.filter(x => x.stale), times = fresh.map(x => x.readAt).sort((a, z) => a - z).map(hm);
    return [fresh.length ? names('沒有社群排程：', fresh, () => '', '（' + [...new Set([times[0], times[times.length - 1]])].join('～') + ' 讀到）') : null,
      stale.length ? names(fresh.length ? '上次讀到時沒有社群排程：' : '沒有社群排程：', stale, x => '（' + x.read + '）') : null].filter(Boolean);
  }
  function paint(host, data, now, error, retry) {
    const box = h('div', 'ag ags', h('h2', '', '社群排程'), h('p', 'ags-sub', '每隻 muse 自己正在跑的排程，台灣時間。工作總站約每小時讀一次。'));
    const again = () => { const b = h('button', 'ags-retry', '再讀一次'); b.type = 'button'; b.addEventListener('click', retry); return b; };
    if (error) box.append(h('p', 'ags-note is-warn', data ? '剛才沒有讀到新的資料，下面是上次讀到的。' : '排程暫時讀不到。', again()));
    if (data) {
      const m = model(data, now);
      if (m.old) box.append(h('p', 'ags-note is-warn', '這份排程超過 24 小時沒有更新，最後一次是 ' + dayHm(m.at, now) + '，可能跟現在不一樣。'));
      m.social.forEach(x => box.append(museNode(x, now)));
      const foot = h('div', 'ags-foot');
      if (m.unread.length) foot.append(names('還沒讀到：', m.unread, x => (x.why ? '（' + x.why + '）' : '')));
      foot.append(...noneNodes(m.none));
      if (foot.firstChild) box.append(foot);
    } else if (!error) box.append(h('p', 'ags-note', data === null ? '工作總站還沒有送排程過來。' : '讀取中…'));
    host.replaceChildren(box);
  }

  let cache, readAt = 0; // cache：undefined 還沒讀、null 中樞還沒有資料
  function mount(el) {
    const host = h('div', 'ags-host');
    let dead = false;
    el.append(host);
    const draw = error => {
      if (dead) return;
      const active = document.activeElement, key = active && host.contains(active) ? active.dataset.key : '';
      paint(host, cache, Date.now(), error, load);
      if (key) { const b = [...host.querySelectorAll('button')].find(x => x.dataset.key === key); if (b) b.focus({ preventScroll: true }); }
    };
    async function load() {
      try {
        const res = await fetch(URL_, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        cache = (await res.json()).schedules || null;
        readAt = Date.now();
        draw(false);
      } catch (_) { draw(true); }
    }
    draw(false); // 有上次的資料就先畫：返回時頁面一樣高，捲動位置才回得去
    if (Date.now() - readAt > FRESH_MS) load();
    return () => { dead = true; };
  }
  window.HubSchedules = { mount, model, ruleText, nextText, groupItems };
})();
