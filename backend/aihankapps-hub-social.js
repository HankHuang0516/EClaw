'use strict';
// 看板 #1205（Hank 2026-12-27）：社群平台管理總表的資料。
// 不另外收資料、不加常駐程式：muse 本來就照固定格式把每一棒寫在看板卡上，這裡只是把那幾行讀成欄位。
// 讀不懂的行直接略過；「－」是沒看，回 null，不可以當成 0。畫面要用的「幾分鐘前、哪一棒沒做」由前端照現在的時間算。
const crypto = require('crypto');

const EVENT_TABLE = 'aihankapps_hub_task_events';
const CARDS = Object.freeze({ relay: 950, coop: 954, outreach: 971, posts: 974, welfare: 77 });
const PLATFORMS = Object.freeze(['Threads', 'IG', '臉書', 'YouTube', 'TikTok']);
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, TZ = 8 * HOUR;
const WINDOW = 2 * DAY, ROWS_MAX = 600, NOTE_MAX = 20000;
// 15 分鐘接力從這一棒開始，之前沒有這種紀錄，不能算漏棒
const RELAY = Object.freeze({ since: Date.parse('2026-12-27T13:30:00+08:00'), from: '08:00', to: '22:00', every: 15,
    crew: Object.freeze({ 0: 'muse-7', 15: 'muse-1', 30: 'muse-7', 45: 'muse-1' }) });

const dayStart = t => Math.floor((t + TZ) / DAY) * DAY - TZ;
const clean = (s, max = 80) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const platformOf = s => (/threads/i.test(s) ? 'Threads' : /^\s*(IG|Instagram)/i.test(s) || /\bIG\b/.test(s) ? 'IG'
    : /臉書|粉專|messenger/i.test(s) ? '臉書' : /YouTube|YT/i.test(s) ? 'YouTube' : /TikTok/i.test(s) ? 'TikTok' : null);

// 「11:44」「12/26 15:49」「約 19:23」→ 毫秒。只有時分的，用留言那天；比留言還晚就是前一天。
function clockOf(text, at) {
    const m = /(?:(\d{1,2})\/(\d{1,2})\s+)?(\d{1,2}):(\d{2})/.exec(String(text || ''));
    if (!m || +m[3] > 23 || +m[4] > 59) return null;
    const time = (+m[3] * 60 + +m[4]) * MIN;
    if (m[1]) {
        const year = new Date(at + TZ).getUTCFullYear();
        const t = Date.UTC(year, +m[1] - 1, +m[2]) - TZ + time;
        return t > at + DAY ? Date.UTC(year - 1, +m[1] - 1, +m[2]) - TZ + time : t;
    }
    const t = dayStart(at) + time;
    return t > at + 5 * MIN ? t - DAY : t;
}

// ---- 接力 ----------------------------------------------------------------------------------------------
const RELAY_KEYS = [['fb', /^臉書/], ['join', /^申請/], ['pending', /^待審/], ['threads', /^Threads/i], ['ig', /^IG/i],
    ['yt', /^(YT|YouTube)/i], ['tt', /^TikTok/i], ['patrol', /^海巡/]];
// 先寫警告、後面才有數字的（「警告，15:00 再看」「警告 3 小時後再看」），數字是時間，不是看到幾則
const WARN_FIRST = /^[^\d－—–-]*(警告|讀不到|打不開|登出|掉了|限制|驗證|失敗)/;
function relayLine(line, event) {
    const m = /^【接力\s*(\d{1,2}):(\d{2})\s*(muse-\d+)?】(.*)$/.exec(line);
    if (!m || +m[1] > 23 || +m[2] > 59) return null;
    const at = clockOf(m[1] + ':' + m[2], event.at);
    const out = { slot: dayStart(at) + Math.floor(((at - dayStart(at)) / MIN + 3) / 15) * 15 * MIN, at: event.at, by: m[3] || event.actor, seen: {}, next: null };
    for (const part of m[4].split(/[｜|]/).map(x => x.trim()).filter(Boolean)) {
        const hand = /^交給下一棒\s*[：:]\s*(.*)$/.exec(part);
        if (hand) { out.next = /^(無|沒有|0)?$/.test(hand[1].trim()) ? null : clean(hand[1], 120); continue; }
        const key = RELAY_KEYS.find(([, re]) => re.test(part));
        if (!key) continue;
        const rest = part.replace(key[1], '').trim();
        const n = WARN_FIRST.test(rest) ? null : /^\D{0,3}?(\d+)/.exec(rest);
        // 「－」＝沒看；「讀不到」也不是 0
        out.seen[key[0]] = /^[－—–-]/.test(rest) || !rest ? { n: null } : n ? { n: +n[1], ...(clean(rest.replace(n[0], '')) ? { note: clean(rest.replace(n[0], '')) } : {}) } : { n: null, note: clean(rest) };
    }
    return out;
}

// ---- 有人在等 --------------------------------------------------------------------------------------------
const DONE = { join: /已放行|已拒絕|誤報|已撤回|沒有待審核的成員/, post: /已核可|已退回|[｜|]\s*(退回|核可)|已刊出|誤報/ };
function waitingLine(line, event) {
    const m = /^【(入社申請|待審貼文|有人回|被問)】\s*(.*)$/.exec(line);
    if (!m) return null;
    const body = m[2], fields = body.split(/[｜|]/).map(x => x.trim());
    if (m[1] === '入社申請' || m[1] === '待審貼文') {
        const kind = m[1] === '入社申請' ? 'join' : 'post';
        if (/^0(?!\d)/.test(body)) return { kind, none: true };
        const code = (kind === 'join' ? /申請者\s*([A-Z])(?![A-Za-z])/ : /(?:貼文|投稿者?)\s*([A-Z])(?![A-Za-z])/).exec(body);
        const since = clockOf(fields.length > 1 ? fields.slice(1).join('｜') : body, event.at);
        // 說明規則的句子沒有代號也沒有時間，不是有人在等
        if (!code && !(since && /有.{0,6}(申請|貼文)|送審|進來/.test(body))) return null;
        return { kind, key: kind + ':' + (code ? code[1] : 'hm' + since), who: code ? (kind === 'join' ? '申請者 ' : '貼文 ') + code[1] : (kind === 'join' ? '新申請' : '新貼文'),
            platform: '臉書', since: since || event.at, done: DONE[kind].test(body), working: /處理中|現在去看|開始審/.test(body), next: (/下一步\s*(\d{1,2}:\d{2})/.exec(body) || [])[1] || null };
    }
    if (fields.length < 3) return null;
    const platform = platformOf(fields[0]), who = clean(fields[1], 60);
    if (!platform || !who || /^(對方)?帳號$/.test(who) || !/^muse-\d+$/.test(event.actor)) return null; // Mac、值班寫的是格式說明
    if (m[1] === '被問') return { kind: 'asked', key: 'asked:' + platform + ':' + who, who, platform, since: event.at, done: /已處理|已回|已批准/.test(fields.slice(2).join('｜')), working: false, next: null };
    const rest = fields.slice(3).join('｜');
    return { kind: 'reply', key: 'reply:' + platform + ':' + who + ':' + (clockOf(fields[2], event.at) || ''), who, platform, since: clockOf(fields[2], event.at) || event.at,
        done: /已回\s*\d{1,2}:\d{2}|不用回|誤報/.test(rest), doneAt: /已回/.test(rest) ? clockOf(rest, event.at) : null, working: false, next: (/下一步\s*(\d{1,2}:\d{2})/.exec(rest) || [])[1] || null };
}

// ---- 今天做了多少／上限多少 -------------------------------------------------------------------------------
function counts(line, event, out) {
    const put = (key, value) => { if (!out[key] || out[key].n <= value.n) out[key] = { ...value, at: event.at, card: event.card }; };
    const dm = /(Threads|IG|臉書)\s*今天第\s*(\d+)\s*[/／]\s*(\d+)\s*位/i.exec(line);
    if (dm) put('dm:' + platformOf(dm[1]), { n: +dm[2], cap: +dm[3] });
    const patrol = /今[日天]共好圈海巡留言\s*(\d+)\s*[/／]\s*(\d+)(?:（帶社團\s*(\d+)\s*[/／]\s*(\d+))?/.exec(line);
    if (patrol) put('patrol:Threads', { n: +patrol[1], cap: +patrol[2], ...(patrol[3] ? { invite: +patrol[3], inviteCap: +patrol[4] } : {}) });
}
function welfare(line, event) {
    if (!/^【#?77 心跳/.test(line)) return null;
    const pick = re => { const m = re.exec(line); return m ? +m[1] : null; };
    return { at: event.at, by: event.actor, posts: pick(/新貼文\s*(\d+)/), comments: pick(/新留言\s*(\d+)/), pending: pick(/待審貼文\s*(\d+)/), join: pick(/加入申請\s*(\d+)/), members: pick(/成員\s*(\d+)/) };
}

// events：舊到新，{ id, card, actor, note, at }
function read(events, now) {
    const today = dayStart(now), relay = new Map(), people = new Map(), done = {}, caps = {}, posts = {};
    let heart = null, lastId = 0;
    const cleared = { join: 0, post: 0 };
    for (const event of events) {
        lastId = Math.max(lastId, event.id);
        const note = String(event.note || '').slice(0, NOTE_MAX);
        if (/^改卡面/.test(note)) continue; // 改卡面會附上作廢的舊文字和格式範例，不是紀錄
        for (const raw of note.split('\n')) {
            const line = raw.trim();
            if (line[0] !== '【' || line.length < 6) { if (event.card === CARDS.outreach) counts(line, event, event.at >= today ? done : caps); continue; }
            const baton = event.card === CARDS.relay ? relayLine(line, event) : null;
            if (baton) {
                if (baton.slot >= today) relay.set(baton.slot, baton);
                for (const kind of ['join', 'post']) { const s = baton.seen[kind === 'join' ? 'join' : 'pending']; if (s && s.n === 0) cleared[kind] = event.at; }
                continue;
            }
            const w = waitingLine(line, event);
            if (w) {
                if (w.none) cleared[w.kind] = event.at;
                else people.set(w.key, { ...people.get(w.key), ...w, since: Math.min(w.since, (people.get(w.key) || w).since), seenAt: event.at, card: event.card, by: event.actor });
                continue;
            }
            if (event.card === CARDS.outreach) counts(line, event, event.at >= today ? done : caps);
            if (event.card === CARDS.posts && event.at >= today) {
                const m = /^【muse-\d+[^】]*?(Threads|IG|臉書|YouTube|TikTok)[^】]*已發】/i.exec(line);
                if (m) { const p = platformOf(m[1]); posts[p] = { n: (posts[p] ? posts[p].n : 0) + 1, at: event.at, card: event.card }; }
            }
            if (event.card === CARDS.welfare) heart = welfare(line, event) || heart;
        }
    }
    const batons = [...relay.values()].sort((a, z) => a.slot - z.slot);
    // 海巡：卡上最後一次寫的總數，加上那之後每一棒寫的則數
    const base = done['patrol:Threads'], extra = batons.filter(b => !base || b.at > base.at).reduce((sum, b) => sum + ((b.seen.patrol || {}).n || 0), 0);
    if (extra || (!base && batons.some(b => b.seen.patrol && b.seen.patrol.n !== null))) done['patrol:Threads'] = { ...(base || {}), n: (base ? base.n : 0) + extra, cap: base ? base.cap : (caps['patrol:Threads'] || {}).cap ?? null, at: batons[batons.length - 1].at, card: CARDS.relay };
    const replied = {};
    for (const [key, name] of [['threads', 'Threads'], ['ig', 'IG'], ['fb', '臉書'], ['yt', 'YouTube'], ['tt', 'TikTok']]) {
        const rows = batons.filter(b => b.seen[key] && b.seen[key].n !== null);
        if (rows.length) replied[name] = { n: rows.filter(b => /回/.test(b.seen[key].note || '')).reduce((s, b) => s + b.seen[key].n, 0), at: rows[rows.length - 1].at, card: CARDS.relay };
    }
    for (const p of people.values()) if (p.kind === 'reply' && p.done && p.doneAt >= today) {
        const same = [...people.values()].filter(x => x.kind === 'reply' && x.platform === p.platform && x.done && x.doneAt >= today).length;
        if (!replied[p.platform] || replied[p.platform].n < same) replied[p.platform] = { n: same, at: p.seenAt, card: p.card };
    }
    const waiting = [...people.values()].filter(p => !p.done && !(cleared[p.kind] > p.seenAt)).sort((a, z) => a.since - z.since)
        .map(({ kind, who, platform, since, working, next, card, by, seenAt }) => ({ kind, who, platform, since, working, next, card, by, seenAt }));
    const work = kind => Object.fromEntries(PLATFORMS.filter(p => done[kind + ':' + p] || caps[kind + ':' + p]).map(p => [p, done[kind + ':' + p] || { n: null, cap: caps[kind + ':' + p].cap }]));
    return { day: today, lastId, relay: { ...RELAY, batons }, waiting, today: { patrol: work('patrol'), dm: work('dm'), posts, replied }, welfare: heart };
}

const cache = new WeakMap();
async function load(pool, now, listing = async () => null) {
    // 先只問最後一則留言的編號：沒有新的就用上次讀好的，不用每分鐘把全文搬一次
    const cards = Object.values(CARDS), day = dayStart(now), hit = cache.get(pool);
    const last = Number((await pool.query(`SELECT COALESCE(MAX(id), 0) AS last FROM ${EVENT_TABLE} WHERE task_id = ANY($1)`, [cards])).rows[0].last);
    let facts = hit && hit.last === last && hit.day === day ? hit.facts : null;
    if (!facts) {
        const rows = (await pool.query(`SELECT id, task_id, actor, note, at FROM (
            SELECT id, task_id, actor, note, at FROM ${EVENT_TABLE} WHERE task_id = ANY($1) AND at >= $2 AND note IS NOT NULL ORDER BY id DESC LIMIT ${ROWS_MAX}) recent ORDER BY id`,
        [cards, new Date(Math.min(day, now - WINDOW))])).rows;
        facts = read(rows.map(r => ({ id: Number(r.id), card: Number(r.task_id), actor: r.actor, note: r.note, at: new Date(r.at).getTime() })), now);
        cache.set(pool, { last, day, facts });
    }
    const pace = await listing();
    const body = { ...facts, listing: pace ? { at: pace.ingestedAt, platforms: pace.platforms } : null };
    return { body, tag: '"' + crypto.createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22) + '"' };
}

module.exports = { CARDS, PLATFORMS, RELAY, read, load, relayLine, waitingLine, clockOf };
