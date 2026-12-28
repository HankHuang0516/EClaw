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
  function groupItems(items, now = Date.now()) {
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
        clocks: g.how === 'daily' ? [...new Set(all.map(i => clockOf(i.rule)))].sort() : [], dates: g.how === 'once' ? next : [], nexts: next,
        nextAt: next[0] || null, lastAt: ran[0] ? ran[0].lastAt : null,
        last: ran[0] ? ran[0].last : all.some(i => i.last === null) ? null : '尚未執行',
        ...(ran[0] && stateOf(ran[0], now) !== 'ok' ? { state: stateOf(ran[0], now) } : {}), ...(ran[0] && mended(ran[0]) ? { mended: true } : {}),
        bad: ran.slice(1).filter(i => stateOf(i, now) === 'bad').map(i => ({ at: i.lastAt, last: i.last })) };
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
    const later = g.nexts.find(t => t > now); // 一天好幾個時間：這一個過了就看下一個
    if (later) return { text: dayHm(later, now), tone: '' };
    const step = everyMs(g.rule);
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
      out.social.push({ id, read, stale, rows: groupItems(social.filter(i => !later(i)), now),
        more: [['later', '之後要跑的', m.items.filter(later)], ['other', '其他排程', m.items.filter(i => i.on && !i.social && !later(i))], ['off', '停用的', m.items.filter(i => !i.on)]]
          .filter(x => x[2].length).map(([key, label, items]) => ({ key, label: label + ' ' + items.length + ' 個', rows: groupItems(items, now) })) });
    }
    return out;
  }

  // ---- 畫面 --------------------------------------------------------------------
  function h(tag, cls, ...kids) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined) node.append(kid);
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
        : [dayHm(g.lastAt, now) + ' ', h('b', TONE[g.state || 'ok'], g.last + ({ fixed: '，已補好', wait: '，處理中', old: '（停用前）' }[g.state] || ''))];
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
  // ---- 依題目整理（看板 #1205，Hank 2026-12-27「以題目為結構 整合相同資訊…把文字細節用極簡成圖像資訊」）------------------
  // 同一件事的多條排程合成一張：一個題目、幾個時間；全文和每一條的細節點開才看。
  const GROUPS = [['relay', '每 15 分鐘接力', 'relay'], ['coop', '共好圈', 'group'], ['wish', 'Wishlist 上架', 'cart'], ['kids', '兒童 App', 'kid'], ['cat', '貓咪影片', 'cat'], ['shop', '兩隻小豬福利社', 'shop'], ['other', '其他', 'cal']];
  const COOP = new Set([954, 971, 974, 1041, 1071, 1115]);
  function topicOf(i) {
    const n = i.name || '', p = i.platforms.length === 1 ? i.platforms[0].replace(/([a-z])$/i, '$1 ') : '', c = i.card;
    const is = re => re.test(n);
    if (/接力/.test(n)) return ['relay', '社群接力', 'relay'];
    if (/登入|login/i.test(n) && i.platforms.length > 2) return ['other', '五站登入檢查', 'key'];
    if (c === 950) return ['relay', i.platforms.length > 2 ? '看留言和私訊' : p + '看通知', 'reply'];
    if (/wishlist|飛輪/i.test(n)) return ['wish', /備用/.test(n) ? '上架備用檢查' : p + '上架', 'cart'];
    if (c === 971 || c === 1115 || c === 1041) return is(/通知|輕查/) ? ['coop', p + '看通知和私訊', 'reply'] : is(/私訊/) ? ['coop', p + '私訊邀請', 'dm'] : is(/社團申請/) ? ['coop', '申請加入別的社團', 'join'] : is(/備/) ? ['coop', '備好邀請名單', 'group'] : is(/海巡/) ? ['coop', p + '海巡', 'patrol'] : ['coop', i.what || n, 'group'];
    if (c === 974) return is(/成績|核對/) ? ['coop', '短片成績和核對', 'sum'] : is(/留言改|改前/) ? ['coop', '改第一則留言', 'reply'] : ['coop', p + '短片', 'post'];
    if (c === 1071) return ['coop', '主辦人投稿', 'post'];
    if (c === 954) return ['coop', is(/對帳/) ? '每晚對帳' : is(/每月/) ? '每月 +30 點' : '社團巡查', is(/巡查/) ? 'patrol' : 'sum'];
    if (c === 77) return ['shop', is(/對帳|核對/) ? '福利社對帳' : '福利社巡檢', 'shop'];
    if (c === 727) return ['kids', is(/備/) ? '備海巡文字' : '兒童 App 海巡', is(/備/) ? 'reply' : 'patrol'];
    if (c === 387) return ['kids', '宣傳片', 'post'];
    if (c === 990) return ['cat', is(/核對/) ? '核對影片' : is(/統籌|片單/) ? '整理片單' : is(/上傳/) ? '上傳影片' : '看影片狀態', 'cat'];
    if (c === 508) return ['cat', '觀看數統計', 'sum'];
    if (c === 175) return ['other', '節日禮包', 'gift'];
    return [COOP.has(c) ? 'coop' : 'other', i.what || n, 'cal'];
  }
  // 失敗的那一輪後來有沒有補好（工作總站查到的）。要是同一輪才算，舊的紀錄不能蓋掉新的失敗。
  const failOf = i => (i.fail && failed(i.last) && i.lastAt && i.fail.at && Math.abs(i.fail.at - i.lastAt) < 30 * MIN ? i.fail : null);
  // 這一次失敗現在算什麼（看板 #1322，Hank「警示結案 中樞上的失敗也要結案關閉」）：
  //   fixed 警示結案了或補好了、wait 還在處理或等下一輪驗證（不是今天又壞）、old 排程停用了、bad 現在真的失敗
  const mended = i => { const f = failOf(i); return !!f && (f.closed || (f.doneAt !== null && !f.waitAt)); };
  function stateOf(i, now) {
    if (!failed(i.last)) return 'ok';
    const f = failOf(i);
    if (mended(i)) return 'fixed';
    if (!i.on) return 'old';
    return f && (f.waitAt || (f.alert !== false && i.lastAt && dayNo(i.lastAt) < dayNo(now))) ? 'wait' : 'bad';
  }
  const TONE = { ok: 'is-ok', fixed: 'is-ok', wait: 'is-warn', old: 'is-dim', bad: 'is-bad' };
  const nextRun = i => { const f = failOf(i); return (f && f.waitAt) || (i.on && i.nextAt) || null; };
  const waitText = (i, now) => { const f = failOf(i), t = nextRun(i); return (f && f.doneAt !== null ? '事情已做完' : '處理中') + (t ? '，等' + dayHm(t, now) + ' 驗證' : ''); };
  const againText = (i, now) => { const f = failOf(i); return f && f.prevClosedAt && !f.closed ? dayHm(f.prevClosedAt, now) + ' 結案，' + dayHm(i.lastAt, now) + ' 又發生' : ''; };
  function failText(i, now) {
    const f = failOf(i);
    const how = !f ? '還沒查到有沒有補做' : f.doneAt !== null ? dayHm(f.doneAt, now) + ({ next: ' 那一輪已經正常', card: ' 看板上有做完的紀錄' }[f.doneBy] || ' 已經恢復') : f.closed ? (f.closedAt ? dayHm(f.closedAt, now) + ' ' : '') + '已經結案' : '還沒補做';
    const state = stateOf(i, now), again = againText(i, now), wait = state === 'wait' && nextRun(i) ? '。等' + dayHm(nextRun(i), now) + ' 那一輪正常就結案' : '';
    return { why: (f && f.why) || '還沒查到原因', how: how + (f && f.result ? '：' + f.result : '') + wait, state, again };
  }
  // 一條排程今天的時間：做完的（好／壞）、還沒到的。昨天失敗、今天還沒重跑的也列出來。
  function marksOf(i, now) {
    const out = [], today = t => t && dayNo(t) === dayNo(now), state = stateOf(i, now), open = state === 'bad' || state === 'wait', clock = clockOf(i.rule);
    if (i.lastAt && (today(i.lastAt) || (open && now - i.lastAt < 7 * DAY))) out.push({ at: i.lastAt, text: (today(i.lastAt) ? '' : dayNo(i.lastAt) === dayNo(now) - 1 ? '昨 ' : md(i.lastAt) + ' ') + (clock || hm(i.lastAt)), state, last: i.last,
      ...(state === 'wait' ? { note: waitText(i, now) } : {}), ...(state === 'bad' && againText(i, now) ? { note: againText(i, now) } : {}) });
    if (i.on && today(i.nextAt)) out.push({ at: i.nextAt, text: hm(i.nextAt), state: i.nextAt < now - 2 * MIN ? 'past' : 'next' });
    return out;
  }
  function topics(data, now) {
    const by = new Map();
    for (const [muse, m] of Object.entries((data && data.muses) || {})) for (const i of m.items) {
      if (!i.social || (!i.on && !(i.lastAt && dayNo(i.lastAt) === dayNo(now)))) continue;
      const [group, title, icon] = topicOf(i), key = group + '|' + title;
      if (!by.has(key)) by.set(key, { key, group, title, icon, platforms: [], muses: [], items: [], marks: [] });
      const t = by.get(key);
      for (const p of i.platforms) if (!t.platforms.includes(p)) t.platforms.push(p);
      if (!t.muses.includes(muse)) t.muses.push(muse);
      t.items.push({ ...i, muse, readAt: m.readAt }); t.marks.push(...marksOf(i, now));
    }
    const list = [...by.values()].map(t => {
      const next = t.items.filter(i => i.on && i.nextAt && i.nextAt > now).map(i => i.nextAt).sort((a, z) => a - z);
      const later = next.filter(x => dayNo(x) > dayNo(now)), tomorrow = later.filter(x => dayNo(x) === dayNo(now) + 1).length;
      const every = [...new Set(t.items.filter(i => i.on && everyMs(i.rule) && everyMs(i.rule) < DAY).map(i => ruleText({ how: 'rule', rule: i.rule })))];
      t.marks.sort((a, z) => a.at - z.at);
      return { ...t, every, nextAt: next[0] || null, tomorrow, laterN: later.length - tomorrow, lastDay: later.length ? later[later.length - 1] : null, bad: t.marks.filter(m => m.state === 'bad'), wait: t.marks.filter(m => m.state === 'wait') };
    });
    const rank = Object.fromEntries(GROUPS.map((g, i) => [g[0], i]));
    // 有失敗的排前面，再照下一次
    list.sort((a, z) => rank[a.group] - rank[z.group] || (z.bad.length > 0) - (a.bad.length > 0) || (a.nextAt || 9e15) - (z.nextAt || 9e15));
    const byGroup = {};
    for (const t of list) { const g = byGroup[t.group] = byGroup[t.group] || { nextAt: null, today: 0, bad: 0 }; g.today += t.marks.filter(m => m.state === 'ok').length; g.bad += t.bad.length; if (t.nextAt && (!g.nextAt || t.nextAt < g.nextAt)) g.nextAt = t.nextAt; }
    return { list, byGroup, fails: list.filter(t => t.bad.length).map(t => ({ key: t.key, icon: t.icon, title: t.title, text: t.bad.map(b => b.text + ' ' + b.last + (b.note ? '（' + b.note + '）' : '')).join('、') })),
      waits: list.filter(t => t.wait.length).map(t => ({ key: t.key, icon: t.icon, title: t.title, text: t.wait.map(b => dayHm(b.at, now) + ' 那次，' + b.note).join('、') })) };
  }
  function failNode(i, now) {
    const f = failText(i, now);
    return h('div', 'agt-why' + ({ fixed: ' is-fixed', wait: ' is-wait', old: ' is-old' }[f.state] || ''), f.again ? h('p', '', h('b', '', '又發生'), f.again) : null, h('p', '', h('b', '', '為什麼失敗'), f.why), h('p', '', h('b', '', '有沒有補做'), f.how));
  }
  function topicNode(t, now) {
    const S = window.HubSocial, node = h('details', 'agt' + (t.bad.length ? ' is-bad' : t.wait.length ? ' is-wait' : '')), sum = h('summary', '');
    const pills = t.marks.map(m => { const p = h('span', 'agt-m is-' + m.state, m.text); p.setAttribute('aria-label', m.text + ' ' + ({ ok: '做完', bad: m.last || '失敗', fixed: '失敗過，已經補好', wait: '失敗，' + (m.note || '處理中'), old: '停用前失敗', next: '還沒到', past: '時間過了，等下次讀取' })[m.state]); p.title = p.getAttribute('aria-label'); return p; });
    sum.append(h('span', 'agt-h', t.platforms.length === 1 ? S.badge(t.platforms[0]) : h('span', 'so-pf so-pf-all', S.svg(t.icon)), h('b', '', t.title), h('span', 'agt-who', t.muses.map(x => x.replace('muse-', 'M')).join(' '))),
      h('span', 'agt-ms', ...t.every.map(x => h('span', 'agt-every', x)), ...pills, t.tomorrow ? h('span', 'agt-more', '明天 ' + t.tomorrow) : null, t.laterN ? h('span', 'agt-more', '之後 ' + t.laterN + '，到 ' + md(t.lastDay)) : null, !pills.length && !t.every.length && !t.tomorrow && !t.laterN ? h('span', 'agt-more', '今天沒有') : null));
    const key = 'topic:' + t.key; sum.dataset.key = key;
    node.append(sum); node.open = opened.has(key);
    const fill = () => { if (node.open && !node.querySelector('.agt-d')) node.append(h('div', 'agt-d', t.items.slice().sort((a, z) => (a.nextAt || 9e15) - (z.nextAt || 9e15)).map(i => {
      const g = groupItems([i], now)[0], next = nextText(g, now); let card = null;
      if (i.card) { card = h('a', '', '#' + i.card); card.href = '#tasks-' + i.card; card.setAttribute('aria-label', '看板 #' + i.card); }
      return h('div', 'agt-i', h('b', '', i.name.replace(/^(看板\s*)?#\d+\s*/, '') || i.name), h('span', '', i.muse + '・' + ruleText(g)), h('span', '', '下一次 ' + next.text + '・上一次 ', i.lastAt ? h('i', TONE[stateOf(i, now)], dayHm(i.lastAt, now) + ' ' + i.last) : h('i', 'is-dim', i.last === null ? '讀不到' : '還沒跑過')), card, failed(i.last) && i.lastAt ? failNode(i, now) : null);
    }))); };
    fill();
    node.addEventListener('toggle', () => { if (node.open) opened.add(key); else opened.delete(key); fill(); });
    return node;
  }
  function topicsNode(data, now) {
    const t = topics(data, now), S = window.HubSocial, box = h('div', 'agt-all');
    box.append(h('p', 'agt-key', ...[['ok', '做完'], ['bad', '失敗'], ['wait', '之前失敗，處理中'], ['fixed', '失敗後補好'], ['next', '還沒到'], ['past', '時間過了，等下次讀取']].map(([k, text]) => h('span', '', h('i', 'agt-m is-' + k), text)), h('span', '', 'M1＝muse-1')));
    const strip = (rows, cls, icon, label) => { if (rows.length) box.append(h('div', 'agt-fail' + cls, h('b', '', S.svg(icon), rows.length + label), ...rows.map(f => { const b = h('button', '', S.svg(f.icon), f.title, h('small', '', f.text)); b.type = 'button'; b.addEventListener('click', () => { const s = [...box.querySelectorAll('summary')].find(x => x.dataset.key === 'topic:' + f.key); if (s) { s.parentNode.open = true; s.scrollIntoView({ block: 'center' }); s.focus({ preventScroll: true }); } }); return b; }))); };
    strip(t.fails, '', 'bad', ' 件失敗');
    strip(t.waits, ' is-wait', 'wait', ' 件之前失敗，處理中');
    for (const [key, name, icon] of GROUPS) {
      const list = t.list.filter(x => x.group === key); if (!list.length) continue;
      box.append(h('section', 'agt-g', h('h3', '', S.svg(icon), name, h('small', '', list.length + ' 件')), h('div', 'agt-grid', list.map(x => topicNode(x, now)))));
    }
    return box;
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
  let mode = 'topic';
  function paint(host, data, now, error, retry, redraw = () => {}) {
    const box = h('div', 'ag ags', h('h2', '', '社群排程'), h('p', 'ags-sub', '每隻 muse 自己正在跑的排程，台灣時間。工作總站約每小時讀一次。'));
    const again = () => { const b = h('button', 'ags-retry', '再讀一次'); b.type = 'button'; b.addEventListener('click', retry); return b; };
    if (error) box.append(h('p', 'ags-note is-warn', data ? '剛才沒有讀到新的資料，下面是上次讀到的。' : '排程暫時讀不到。', again()));
    if (data) {
      const m = model(data, now);
      if (m.old) box.append(h('p', 'ags-note is-warn', '這份排程超過 24 小時沒有更新，最後一次是 ' + dayHm(m.at, now) + '，可能跟現在不一樣。'));
      if (window.HubSocial) {
        const seg = h('div', 'agt-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', '排程怎麼排');
        for (const [key, name] of [['topic', '依題目'], ['muse', '依 muse']]) { const b = h('button', '', name); b.type = 'button'; b.dataset.key = 'seg:' + key; b.setAttribute('aria-pressed', String(mode === key)); b.addEventListener('click', () => { mode = key; redraw(); }); seg.append(b); }
        box.append(seg);
      }
      if (window.HubSocial && mode === 'topic') box.append(topicsNode(data, now));
      else m.social.forEach(x => box.append(museNode(x, now)));
      const foot = h('div', 'ags-foot');
      if (m.unread.length) foot.append(names('還沒讀到：', m.unread, x => (x.why ? '（' + x.why + '）' : '')));
      foot.append(...noneNodes(m.none));
      if (foot.firstChild) box.append(foot);
    } else if (!error) box.append(h('p', 'ags-note', data === null ? '工作總站還沒有送排程過來。' : '讀取中…'));
    host.replaceChildren(box);
  }

  let cache, readAt = 0; // cache：undefined 還沒讀、null 中樞還沒有資料
  async function fetchNow() {
    const res = await fetch(URL_, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    cache = (await res.json()).schedules || null;
    readAt = Date.now();
  }
  const read = async () => { if (Date.now() - readAt > 5 * FRESH_MS) await fetchNow(); }; // 總表也要用：五分鐘內讀過就用同一份
  const topicsNow = now => (cache ? topics(cache, now) : null);
  function mount(el, onCount = () => {}) {
    const host = h('div', 'ags-host');
    let dead = false;
    el.append(host);
    const draw = error => {
      if (dead) return;
      const active = document.activeElement, key = active && host.contains(active) ? active.dataset.key : '';
      paint(host, cache, Date.now(), error, load, () => draw(false));
      if (cache) onCount('sched', topics(cache, Date.now()).fails.length);
      if (key) { const b = [...host.querySelectorAll('button')].find(x => x.dataset.key === key); if (b) b.focus({ preventScroll: true }); }
    };
    async function load() { try { await fetchNow(); draw(false); } catch (_) { draw(true); } }
    // 接力：跟社群總表同一份資料；讀不到就不放這一區，不影響下面的排程
    const social = window.HubSocial, relay = social ? h('div', 'ag ags ags-relay') : null;
    const drawRelay = () => { const f = !dead && social.facts(); relay.hidden = !f; if (f) onCount('relay', social.relayNow(f.relay, Date.now()).missed.length); if (f) relay.replaceChildren(h('h2', '', '15 分鐘接力'), social.relayNode(f.relay, Date.now()), (() => { const a = h('a', 'ags-to', '看社群總表：誰在等、今天做了多少'); a.href = '#coop-admin'; return a; })()); };
    if (relay) { el.insertBefore(relay, host); drawRelay(); social.load().then(drawRelay, () => {}); }
    draw(false); // 有上次的資料就先畫：返回時頁面一樣高，捲動位置才回得去
    if (Date.now() - readAt > FRESH_MS) load();
    return () => { dead = true; };
  }
  // 從總表點「有問題」過來：那一件先打開
  const openTopic = key => { mode = 'topic'; opened.add('topic:' + key); };
  window.HubSchedules = { openTopic, mount, model, ruleText, nextText, groupItems, topics, topicsNow, read };
})();
