/* global document, window */
// 看板 #1323：超過 6 小時沒動的卡，分清楚在等什麼。分類是工作總站算好推來的（/ops/idle-cards），這裡只對上看板現在的卡再畫出來。
//   大數字只算「真的沒人管」；等 Mac、等排程、等日期或等人是一排小標籤，各有數字，點開看得到是哪幾張。
//   對不上的（剛滿 6 小時、或總站太久沒推）列「還沒分類」，不能默默少一張：每一區加起來一定等於沒動的張數。
(function () {
  'use strict';
  const MIN = 60000, OLD = 45 * MIN, DEAD = 3 * 60 * MIN;
  const KINDS = [['none', '真的沒人管'], ['mac', '等 Mac'], ['sched', '等排程'], ['date', '等日期或等人'], ['unsorted', '還沒分類'], ['carrier', '放附件的卡']];
  const h = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids.flat().filter(k => k !== null && k !== undefined)); return el; };
  const clock = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const part = t => { const p = Object.fromEntries(clock.formatToParts(new Date(t)).map(x => [x.type, x.value])); return { day: p.month + '/' + p.day, hm: p.hour + ':' + p.minute }; };
  const when = (t, now) => { const a = part(t); return (a.day === part(now).day ? '今天 ' : a.day === part(now + 86400000).day ? '明天 ' : a.day + ' ') + a.hm; };
  let data = null, failed = false;

  function split(tasks, src, now) {
    const by = new Map(src && src.at && now - src.at < DEAD ? src.rows.map(r => [r.id, r]) : []);
    const groups = Object.fromEntries(KINDS.map(([k]) => [k, []]));
    for (const t of tasks) if (t.stale === true) { const r = by.get(t.id); groups[r && groups[r.cat] ? r.cat : 'unsorted'].push({ t, r: r || null }); }
    return { groups, total: tasks.filter(t => t.stale === true).length };
  }
  const beatOf = (id, now) => { const b = data && data.beats && data.beats.find(x => x.id === id); return b ? { every: b.every, next: b.next ? when(b.next, now) : null } : null; };
  // 卡片上的小標：寫在等什麼，不再一律寫「超過 6 小時沒動」
  function badge(t, now) {
    if (t.stale !== true) return null;
    const r = data && data.at && now - data.at < DEAD ? data.rows.find(x => x.id === t.id) : null;
    if (!r || r.cat === 'carrier') return r ? null : { text: '超過 6 小時沒動', bad: false };
    if (r.cat === 'none') return { text: '沒人管：' + (r.why || '超過 6 小時沒動'), bad: true };
    return { text: ({ sched: '等排程', mac: '等 Mac', date: '等日期或等人' })[r.cat] + (r.why ? '：' + r.why : ''), bad: false };
  }
  // 例行卡的「停滯」只算真的沒人管或還沒分類的；在等下一次的不算
  const nobody = (t, now) => { if (t.stale !== true) return false; const r = data && data.at && now - data.at < DEAD ? data.rows.find(x => x.id === t.id) : null; return !r || r.cat === 'none'; };
  // 這一塊要矮：手機 200px、桌面 120px 以內，不把搜尋和卡片往下推。點小標籤才在下面打開那一類
  let picked = null;
  function row({ t, r }, k, show) {
    const b = h('button', 'idle-row', h('b', '', '#' + t.id), h('span', '', t.title || '未命名任務'), h('small', '', (r && r.why) || (k === 'unsorted' ? '等下一次分類' : '')), r && k === 'none' && r.todo ? h('em', '', '要做：' + r.todo) : null);
    b.type = 'button'; if (r && r.loud) b.classList.add('is-loud');
    b.addEventListener('click', () => show(t.id, b)); return b;
  }
  function paint(host, tasks, now, show) {
    const { groups, total } = split(tasks, data, now), none = groups.none, n = none.length, old = data && data.at && now - data.at >= OLD;
    if (!total) { host.hidden = true; host.replaceChildren(); return; }
    host.hidden = false; host.classList.toggle('is-calm', !n);
    const sorted = total - groups.unsorted.length;
    const note = !data ? (failed ? '分類讀不到，會自動再讀' : '還沒有分類資料') : old ? '分類是 ' + when(data.at, now) + ' 的，工作總站太久沒更新' : when(data.at, now) + ' 分類';
    const head = h('div', 'idle-head', h('strong', sorted ? (n ? 'is-bad' : 'is-ok') : '', sorted ? String(n) : '－'), h('h2', '', '真的沒人管'), h('p', '', '6 小時沒動共 ' + total + ' 張｜' + note));
    const kinds = KINDS.filter(([k]) => k !== 'none' && groups[k].length).concat(n > 1 ? [['more', '還有']] : []);
    if (!kinds.some(([k]) => k === picked)) picked = null;
    const panel = h('div', 'idle-rows'), chips = h('div', 'idle-chips');
    const fill = () => { const L = picked === 'more' ? none.slice(1) : picked ? groups[picked] : []; panel.hidden = !L.length; panel.replaceChildren(...L.map(x => row(x, picked === 'more' ? 'none' : picked, show)));
      for (const c of chips.children) c.setAttribute('aria-expanded', String(c.dataset.k === picked)); };
    for (const [k, name] of kinds) {
      const loud = k === 'mac' ? groups[k].filter(x => x.r && x.r.loud).length : 0;
      const c = h('button', 'idle-chip is-' + k, k === 'more' ? '還有 ' + (n - 1) + ' 張' : name + ' ' + groups[k].length, loud ? h('small', '', loud + ' 張超過 1 小時') : null);
      c.type = 'button'; c.dataset.k = k; c.addEventListener('click', () => { picked = picked === k ? null : k; fill(); }); if (k === 'more') chips.prepend(c); else chips.append(c);
    }
    host.replaceChildren(h('div', 'idle-top', head, chips), ...(n ? [h('div', 'idle-one', row(none[0], 'none', show))] : []), panel); fill();
  }
  async function load(signal) {
    try {
      const res = await fetch('/api/aihankapps/hub/ops/idle-cards', { credentials: 'same-origin', cache: 'no-store', signal }), body = await res.json();
      if (!res.ok || body.success !== true) throw new Error('idle');
      data = body.idle; failed = false;
    } catch (error) { if (error && error.name === 'AbortError') return; failed = true; }
  }
  window.HubIdle = { split, badge, nobody, beatOf, paint, load, set: v => { data = v; } };
})();
