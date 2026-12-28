/* global document, window */
// 看板 #1323：超過 6 小時沒動的卡，分清楚在等什麼。分類是工作總站算好推來的（/ops/idle-cards），這裡只對上看板現在的卡再畫出來。
//   大數字只算「真的沒人管」；等 Mac、等排程、等日期或等人收在下面，各有數字，點開看得到是哪幾張。
//   對不上的（剛滿 6 小時、或總站太久沒推）列「還沒分類」，不能默默少一張：每一區加起來一定等於沒動的張數。
(function () {
  'use strict';
  const MIN = 60000, OLD = 45 * MIN, DEAD = 3 * 60 * MIN;
  const KINDS = [['none', '真的沒人管'], ['mac', '等 Mac'], ['sched', '等排程'], ['date', '等日期或等人'], ['unsorted', '還沒分類'], ['carrier', '放附件和名單的卡，不是工作']];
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
  const open = new Set();
  function paint(host, tasks, now, show) {
    const { groups, total } = split(tasks, data, now), n = groups.none.length, old = data && data.at && now - data.at >= OLD;
    if (!total) { host.hidden = true; host.replaceChildren(); return; }
    host.hidden = false;
    const sorted = total - groups.unsorted.length, big = h('strong', sorted ? (n ? 'is-bad' : 'is-ok') : '', sorted ? String(n) : '－');
    const head = h('div', 'idle-head', big, h('div', '', h('h2', '', '真的沒人管'), h('p', '', '超過 6 小時沒動的共 ' + total + ' 張' + (sorted && !n ? '，都有明確在等的事' : ''))));
    const note = !data ? (failed ? '分類讀不到，會自動再讀' : '還沒有分類資料') : old ? '分類是 ' + when(data.at, now) + ' 的，工作總站太久沒更新' : when(data.at, now) + ' 分類';
    const list = KINDS.filter(([k]) => groups[k].length).map(([k, name]) => {
      const box = h(k === 'none' ? 'div' : 'details', 'idle-g is-' + k), rows = groups[k].map(({ t, r }) => {
        const b = h('button', 'idle-row', h('b', '', '#' + t.id), h('span', '', t.title || '未命名任務'), h('small', '', (r && r.why) || (k === 'unsorted' ? '等下一次分類' : ''), r && r.cat === 'none' && r.todo ? h('em', '', '要做：' + r.todo) : null));
        b.type = 'button'; if (r && r.loud) b.classList.add('is-loud');
        b.addEventListener('click', () => show(t.id, b)); return b;
      });
      if (k === 'none') { box.append(h('div', 'idle-rows', rows)); return box; }
      const loud = groups[k].filter(x => x.r && x.r.loud).length;
      box.append(h('summary', '', h('b', '', name), h('span', '', groups[k].length + ' 張'), k === 'mac' && loud ? h('small', '', loud + ' 張等超過 1 小時') : null), h('div', 'idle-rows', rows));
      box.open = open.has(k); box.addEventListener('toggle', () => { if (box.open) open.add(k); else open.delete(k); });
      return box;
    });
    host.replaceChildren(head, h('div', 'idle-gs', list), h('p', 'idle-note', note));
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
