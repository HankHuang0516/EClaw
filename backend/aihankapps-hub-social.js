'use strict';
// 看板 #1205（Hank 2026-12-27）：社群平台管理總表的資料。
// 不另外收資料、不加常駐程式：muse 本來就照固定格式把每一棒寫在看板卡上，這裡只是把那幾行讀成欄位。
// 讀不懂的行直接略過；「－」是沒看，回 null，不可以當成 0。畫面要用的「幾分鐘前、哪一棒沒做」由前端照現在的時間算。
const crypto = require('crypto');
const invariantWiring = require('./aihankapps-invariant-wiring'); // 看板卡 1347：社團人數更新時跑 I3

const EVENT_TABLE = 'aihankapps_hub_task_events';
const CARDS = Object.freeze({ relay: 950, coop: 954, outreach: 971, posts: 974, welfare: 77, groupPatrol: 1402, kids: 727, share: 1396 });
const PLATFORMS = Object.freeze(['Threads', 'IG', '臉書', 'X', 'YouTube', 'TikTok']);
// 會主動出去做事的平台；YouTube、TikTok 只看有沒有人留言，不主動海巡
const OUTREACH = Object.freeze(['Threads', 'IG', '臉書', 'X']);
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, TZ = 8 * HOUR;
const WINDOW = 2 * DAY, NOTE_MAX = 20000;
// 看板卡 1485：讀取上限是每張卡 600 則、隨查的卡數放大（7 張＝4200），不是全部卡合計 600。
// 合計上限會把較舊但仍在彙總範圍內的登記擠掉且靜默少算；放大後仍超限時 load() 記 readWarning。
const ROWS_PER_CARD = 600;
const rowsMaxFor = cardCount => ROWS_PER_CARD * Math.max(1, cardCount || 0);
// 15 分鐘接力從這一棒開始，之前沒有這種紀錄，不能算漏棒
const RELAY = Object.freeze({ since: Date.parse('2026-12-27T13:30:00+08:00'), from: '08:00', to: '22:00', every: 15,
    crew: Object.freeze({ 0: 'muse-7', 15: 'muse-1', 30: 'muse-7', 45: 'muse-1' }) });

const dayStart = t => Math.floor((t + TZ) / DAY) * DAY - TZ;
const clean = (s, max = 80) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const platformOf = s => (/threads/i.test(s) ? 'Threads' : /^\s*(IG|Instagram)/i.test(s) || /\bIG\b/.test(s) ? 'IG'
    : /臉書|粉專|messenger|\bFB/i.test(s) ? '臉書' : /^\s*X(?![a-z])/i.test(s) ? 'X' : /YouTube|YT/i.test(s) ? 'YouTube' : /TikTok/i.test(s) ? 'TikTok' : null);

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
// 看板卡 1401：已做次數。格式「已做 Threads 海巡3 私訊1 留言2 回覆1」，逐平台各一段。
// 海巡＝主動去別人貼文留言；私訊＝主動送出；留言＝回覆留言；回覆＝回覆在等的人（不進三數與合計）。
// 欄位沒寫＝未填（null）；明寫 0＝0，兩者分開。平台寫「－」＝不查。
const DONE_KEYS = [['patrol', '海巡'], ['dm', '私訊'], ['comment', '留言'], ['reply', '回覆']];
const PLATFORM_KEYS = { threads: 'Threads', ig: 'IG', fb: '臉書', yt: 'YouTube', tt: 'TikTok' };
function donePart(part, out) {
    const m = /^已做\s*[:：]?\s*(.*)$/.exec(part);
    if (!m) return false;
    const platform = platformOf(m[1]);
    if (!platform) return true;
    const row = out.done[platform] || (out.done[platform] = { patrol: null, dm: null, comment: null, reply: null, unchecked: false });
    if (/^[^\d]*[－—–-]/.test(m[1].replace(/^(Threads|IG|Instagram|臉書|YouTube|YT|TikTok)\s*/i, ''))) { row.unchecked = true; return true; }
    for (const [key, label] of DONE_KEYS) {
        const hit = new RegExp(label + '\\s*[:：]?\\s*(\\d+)').exec(m[1]);
        if (hit) row[key] = +hit[1];
    }
    return true;
}
function relayLine(line, event) {
    const m = /^【接力\s*(\d{1,2}):(\d{2})\s*(muse-\d+)?】(.*)$/.exec(line);
    if (!m || +m[1] > 23 || +m[2] > 59) return null;
    const at = clockOf(m[1] + ':' + m[2], event.at);
    const out = { slot: dayStart(at) + Math.floor(((at - dayStart(at)) / MIN + 3) / 15) * 15 * MIN, at: event.at, by: m[3] || event.actor, seen: {}, done: {}, next: null };
    for (const part of m[4].split(/[｜|]/).map(x => x.trim()).filter(Boolean)) {
        const hand = /^交給下一棒\s*[：:]\s*(.*)$/.exec(part);
        if (hand) { out.next = /^(無|沒有|0)?$/.test(hand[1].trim()) ? null : clean(hand[1], 120); continue; }
        if (donePart(part, out)) continue;
        const key = RELAY_KEYS.find(([, re]) => re.test(part));
        if (!key) continue;
        const rest = part.replace(key[1], '').trim();
        const n = WARN_FIRST.test(rest) ? null : /^\D{0,3}?(\d+)/.exec(rest);
        // 「－」＝沒看；「讀不到」也不是 0
        out.seen[key[0]] = /^[－—–-]/.test(rest) || !rest ? { n: null } : n ? { n: +n[1], ...(clean(rest.replace(n[0], '')) ? { note: clean(rest.replace(n[0], '')) } : {}) } : { n: null, note: clean(rest) };
    }
    return out;
}

// 看板卡 1480：格外已登記的海巡／私訊／留言彙進該棒接力格。來源不只看板卡 971：
// 971 私訊／海巡交件（含標題沒寫已送、內文寫送出的，與 Threads 海巡一行式）、
// 1402 FB 社團海巡（本輪則數）、727 Threads 留言。核對、失敗、未送、跳過不算；
// 同卡同平台同類同序號去重。送出時間取標題／內文的 HH:MM，沒有就用留言時間。
const REG_KINDS = [['patrol', '海巡'], ['dm', '私訊'], ['comment', '留言']];
const X_LINK = /https:\/\/(?:x|twitter)\.com\/\w+\/status\/\d+/;
function registrationOf(rawLine, note, event) {
    // 「交 muse-3 核對」是交件的人自己寫的，不是核對的人在複述
    const line = rawLine.replace(/[，,]?\s*(?:已送)?[交請]\s*muse-\d+\s*核對?/g, m => (/已送/.test(m) ? '已送' : ''));
    if (/核對|補核|失敗|未送|還沒送|跳過/.test(line)) return null;
    const sentAt = text => { const m = /(\d{1,2}:\d{2})\s*（台北）\s*送出/.exec(text) || /(\d{1,2}:\d{2})[^\n]{0,12}送出/.exec(text); return (m && clockOf(m[1], event.at)) || null; };
    const make = (platform, kind, at, ordinal, n = 1) => ({ platform, kind, at: at || event.at, n,
        key: ordinal ? event.card + ':' + platform + ':' + kind + ':' + ordinal + ':' + dayStart(at || event.at) : 'event:' + event.id });
    if (event.card === CARDS.groupPatrol || event.card === CARDS.share) {
        // X 海巡寫在 1402：要有留言連結才算；補截圖那則沒有連結，不重複算
        if (/^(?:【[^】]*)?X\s*海巡/.test(line) && /留言|已送|已做/.test(line) && X_LINK.test(note)) {
            const nth = /第\s*(\d+)\s*[/／則]/.exec(line), many = /(?:補|做了?)\s*(\d+)\s*則/.exec(line);
            return make('X', 'patrol', sentAt(note), nth ? nth[1] : X_LINK.exec(note)[0], many ? +many[1] : 1);
        }
        const m = /^【FB社團海巡第(\d+)輪｜[^】]*?(\d{1,2}:\d{2})[^】]*已做】/.exec(line);
        if (!m) return null;
        const per = /本輪[^）)]*?(\d+)\s*則/.exec(note);
        return make('臉書', 'patrol', clockOf(m[2], event.at), m[1], per ? +per[1] : 1);
    }
    if (event.card === CARDS.kids) {
        const m = /^【muse-\d+[^】]*第(\d+)則[^】]*?(\d{1,2}:\d{2})】已送出/.exec(line);
        if (m) return make('Threads', 'comment', clockOf(m[2], event.at), m[1]);
        // 查核登記：「補 HH:MM 第N則查核 …」＋內文查核結果其實已送出；送出時間取補的時間，
        // 序號去重（核對人複述同序號不重計）；查核結果未送出不算。
        const c = /補\s*(\d{1,2}:\d{2})\s*第(\d+)則查核/.exec(line);
        if (c && (/其實已送出|確認已送出/.test(note) || (/已送出/.test(note) && !/未送出|沒有送出|未曾送出/.test(note)))) {
            return make('Threads', 'comment', clockOf(c[1], event.at), c[2]);
        }
        return null;
    }
    const threads = /^Threads海巡\S*\s+(\d{1,2}:\d{2})已(?:按愛心)?回覆/.exec(line);
    if (threads) return make('Threads', 'patrol', clockOf(threads[1], event.at), 't' + threads[1]);
    // 「臉書私訊大森08:18已送」一行式，和「【臉書私訊 某某 已送】」：都是 muse-1 自己寫的送出紀錄
    const sent = /^(Threads|IG|臉書|X)\s*私訊.{0,40}?(\d{1,2}:\d{2})\s*已送/i.exec(line);
    if (sent) return make(platformOf(sent[1]), 'dm', clockOf(sent[2], event.at), 'd' + sent[2]);
    const titled = /^【(?:Threads|IG|臉書|X)\s*私訊[^】]*已送】/i.test(line);
    if (!titled && (!/^【muse-\d+/.test(line) || (!/已送/.test(line) && !sentAt(note)))) return null;
    const platform = platformOf(line);
    const kind = (REG_KINDS.find(([, label]) => line.includes(label)) || [])[0];
    if (!platform || !kind) return null;
    const ordinal = (/第\s*(\d+)\s*[/／]/.exec(line) || [])[1] || null;
    const cap = (/第\s*\d+\s*[/／]\s*(\d+)\s*[位則]/.exec(line) || [])[1];
    return { ...make(platform, kind, sentAt(note), ordinal), ...(cap ? { cap: +cap } : {}) };
}
// 1396 推廣文：「【muse-1｜12/31 Threads第1篇已發布，…】」「X今晚圖文已發 <連結>」
function shareOf(line) {
    if (/未發|失敗/.test(line)) return null;
    const m = /^【muse-\d+[｜|][^】]*?(Threads|IG|臉書|X)\s*第\s*\d+\s*篇已發布/i.exec(line);
    if (m) return platformOf(m[1]);
    return /^X[^，。]{0,20}已發(?!布排程)/.test(line) && X_LINK.test(line) ? 'X' : null;
}

// ---- 有人在等 --------------------------------------------------------------------------------------------
const DONE = { join: /已放行|已拒絕|誤報|已撤回|沒有待審核的成員/, post: /已核可|已退回|[｜|]\s*(退回|核可)|已刊出|誤報/ };
// #1231：收尾類的話都算不用等；對話原句只取「」裡的，不把帳號名放進 talk
const NO_WAIT = /收尾|勿重回|不用回|誤報/;
// 看板 #1417（Hank #709）：對方粉專的自動回覆是系統句、不是真人在等；問是不是 AI／muse 的串已停回等 Hank，不列一般在等。
// 自動回覆只認「我們」口吻的系統句（「我們會盡快回覆」），真人說「請盡快回覆」不算；問 AI／muse 只要出現一句就算。
const AUTO_REPLY = /已收到你?的訊息|我們會盡快回覆|謝謝您的瀏覽|預約請報日期|稍後專人處理|感謝您的支持聯繫/;
const ASK_AI = /也是\s*(muse|AI)|你是\s*(muse|AI|人工智慧|機器人)|是不是\s*(muse|AI|人工智慧|機器人)/i;
function notRealWait(p) {
    if (p.kind !== 'reply') return false;
    const them = (p.talk || []).filter(t => t.side === 'them');
    if (!them.length) return false;
    if (them.some(t => ASK_AI.test(t.text))) return true;
    return them.every(t => AUTO_REPLY.test(t.text));
}
const quotesOf = s => [...String(s || '').matchAll(/「([^」]{1,500})」/g)].map(m => m[1].trim()).filter(Boolean);
// 看板卡 1205：「已回」忘了寫幾點，但後面附了我們回的原文 → 用登記時間當回覆時間，畫面標「約」。
// 只寫「已回」沒有原文、原文就是對方那句、對方時間讀不出來、或登記沒有比對方留言晚，都照舊算還在等。
const AGO = { 分: MIN, 小時: HOUR, 天: DAY };
function theirTime(text, at) {
    const ago = /(\d+)\s*個?(分|小時|天)鐘?前/.exec(String(text || ''));
    return ago ? at - ago[1] * AGO[ago[2]] : clockOf(text, at);
}
// 看板卡 1621：對方只寫日期（「12/31 回「…」」）沒有時分，取那天開始；跨年取上一年。
function dateOf(text, at) {
    const m = /(\d{1,2})\/(\d{1,2})(?!\s*\d{1,2}:\d{2})/.exec(String(text || ''));
    if (!m || +m[1] < 1 || +m[1] > 12 || +m[2] < 1 || +m[2] > 31) return null;
    const year = new Date(at + TZ).getUTCFullYear();
    const t = Date.UTC(year, +m[1] - 1, +m[2]) - TZ;
    return t > at + DAY ? Date.UTC(year - 1, +m[1] - 1, +m[2]) - TZ : t;
}
function repliedWithoutTime(theirs, rest, event) {
    const ours = /已回\s*「\s*([^」]*[^」\s])\s*」/.exec(rest), sent = theirTime(theirs.replace(/「[^」]*」/g, ''), event.at); // 對方句子裡的時間不算
    return ours && sent !== null && event.at > sent && !quotesOf(theirs).includes(ours[1].trim()) ? ours[1].trim() : null;
}
function talkOf(body, event, since, doneAt, loose) {
    const talk = [];
    for (const text of quotesOf(body)) {
        // 「已回 16:22「…」」是我們回的；其餘是對方說的
        if (loose && text === loose) { talk.push({ side: 'us', at: event.at, text, approx: true }); continue; }
        const ours = doneAt && new RegExp('已回\\s*\\d{1,2}:\\d{2}\\s*「' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '」').test(body);
        talk.push({ side: ours ? 'us' : 'them', at: ours ? doneAt : since || event.at, text });
    }
    return talk;
}
function waitingLine(line, event) {
    // 【可以回】平台｜人：Hank 點頭了，【被問】那件結掉（#1231）
    const ok = /^【可以回】\s*(.*)$/.exec(line);
    if (ok) {
        const fields = ok[1].split(/[｜|]/).map(x => x.trim());
        const platform = platformOf(fields[0]), who = clean(fields[1], 60);
        return platform && who ? { kind: 'asked', key: 'asked:' + platform + ':' + who, who, platform, since: event.at, done: true, doneAt: event.at, working: false, next: null, talk: [] } : null;
    }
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
            platform: '臉書', since: since || event.at, done: DONE[kind].test(body), working: /處理中|現在去看|開始審/.test(body), next: (/下一步\s*(\d{1,2}:\d{2})/.exec(body) || [])[1] || null,
            talk: [], why: kind === 'join' ? '新申請等審核，放行後才能加入。' : '新貼文等審核，核可後才會刊出。' };
    }
    if (fields.length < 3) return null;
    const platform = platformOf(fields[0]), who = clean(fields[1], 60);
    if (!platform || !who || /^(對方)?帳號$/.test(who) || !/^muse-\d+$/.test(event.actor)) return null; // Mac、值班寫的是格式說明
    const restAll = fields.slice(2).join('｜');
    if (m[1] === '被問') {
        const since = clockOf(fields[2], event.at) || event.at;
        return { kind: 'asked', key: 'asked:' + platform + ':' + who, who, platform, since,
            done: /已處理|已回|已批准|可以回/.test(restAll) || NO_WAIT.test(restAll), doneAt: /已回/.test(restAll) ? clockOf(restAll, event.at) : null,
            working: false, next: null, needsHank: true, why: '他問是不是本人，照規定先停，等你決定。', talk: talkOf(body, event, since, null) };
    }
    const rest = fields.slice(3).join('｜');
    const exact = /已回\s*\d{1,2}:\d{2}/.test(rest) ? clockOf(rest.slice(rest.search(/已回/)), event.at) : null;
    const loose = exact === null ? repliedWithoutTime(fields[2], rest, event) : null;
    const doneAt = loose ? event.at : exact;
    // 看板卡 1621：對方時間用行內日期／時分；都沒有才用貼卡時間，且不得晚於已回時間。
    // 同一行寫了「已回 HH:MM」即結案，不因貼卡時間較晚被判成對方最後說話。
    const stated = clockOf(fields[2], event.at) || dateOf(fields[2], event.at);
    const since = stated !== null ? stated : (doneAt !== null ? Math.min(event.at, doneAt) : event.at);
    // #1231：同一件用「平台＋人」認，不用幾點——15:59 寫有人回、16:01 寫已回是同一件
    return { kind: 'reply', key: 'reply:' + platform + ':' + who, who, platform, since,
        done: NO_WAIT.test(rest) || (doneAt !== null && (stated === null || doneAt >= since)), doneAt, working: false,
        next: (/下一步\s*(\d{1,2}:\d{2})/.exec(rest) || [])[1] || null, talk: talkOf(body, event, since, doneAt, loose) };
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

// 共好圈人數分項（看板 #1337，Hank 2026-12-29：臉書人數和總表會員數不一樣，看不出為什麼）
//   【社團人數】總 N｜有點數 N｜等補三題 N｜管理 N｜我們自己的帳號 N｜不明 N。總站的缺口掃描（gap-scan.mjs groupLine）讀同一行，改格式兩邊一起改
function groupLine(line, event) {
    if (!/^【社團人數】|^臉書總(?:人數)?\s*\d+\s*[｜|]/.test(line) || !/^muse-\d+$/.test(event.actor)) return null;
    const fields = line.replace(/^【社團人數】/, '').split(/[｜|]/);
    const pick = re => { for (const f of fields) { const m = re.exec(f); if (m) return +m[1]; } return null; };
    const out = { total: pick(/^\s*(?:臉書)?總(?:人數|共)?\D{0,3}(\d+)/), points: pick(/有點數\D{0,3}(\d+)/), fill: pick(/(?:等補|待補|未補)\D{0,4}(\d+)/),
        admin: pick(/管理\D{0,8}(\d+)/), own: pick(/我們自己\D{0,5}(\d+)/) || 0, unknown: pick(/(?:不明|其他)\D{0,3}(\d+)/) || 0 };
    // 格式說明（總 N｜有點數 N）一個數字都沒有，不是紀錄，不算缺欄位列。
    if ([out.total, out.points, out.fill, out.admin].every(x => x === null)) return null;
    if ([out.total, out.points, out.fill, out.admin].some(x => x === null)) {
        // 看板卡 1347（Mac 2026-12-29）：缺欄位那則不蓋掉上一筆完整的數字，
        // 只在 invariantCheck 寫最新一則缺哪幾欄；沒有上一筆完整列時才照缺欄位列回。
        const names = [['total', '總'], ['points', '有點數'], ['fill', '等補三題'], ['admin', '管理']];
        const missing = names.filter(([k]) => out[k] === null).map(([, n]) => n);
        return { ...out, incomplete: true, missing, seenTotal: out.total, seenAt: event.at, at: event.at,
            invariantCheck: invariantWiring.groupCheck({ ...out, missing }, event.actor, event.at) };
    }
    const full = { ...out, seenTotal: out.total, seenAt: event.at, at: event.at };
    return { ...full, invariantCheck: invariantWiring.groupCheck(full, event.actor, event.at) };
}

// events：舊到新，{ id, card, actor, note, at }
function read(events, now) {
    const today = dayStart(now), relay = new Map(), people = new Map(), done = {}, caps = {}, posts = {}, registrations = new Map(), stated = {};
    let heart = null, lastId = 0, group = null;
    const cleared = { join: 0, post: 0 };
    for (const event of events) {
        lastId = Math.max(lastId, event.id);
        const note = String(event.note || '').slice(0, NOTE_MAX);
        if (/^改卡面/.test(note)) continue; // 改卡面會附上作廢的舊文字和格式範例，不是紀錄
        for (const raw of note.split('\n')) {
            const line = raw.trim();
            const split = event.card === CARDS.relay || event.card === CARDS.coop ? groupLine(line, event) : null;
            if (split) {
                // 缺欄位那則保留上一筆完整人數，只換 invariantCheck 說明缺哪幾欄。
                group = split.incomplete && group && !group.incomplete
                    ? { ...group, invariantCheck: split.invariantCheck } : split;
                continue;
            }
            if ([CARDS.outreach, CARDS.groupPatrol, CARDS.kids].includes(event.card) && /^muse-\d+$/.test(event.actor)) { const reg = registrationOf(line, note, event); if (reg && !registrations.has(reg.key)) registrations.set(reg.key, { ...reg, by: event.actor, seenAt: event.at, card: event.card }); }
            if (event.card === CARDS.share && event.at >= today) { const p = shareOf(line); if (p) posts[p] = { n: (posts[p] ? posts[p].n : 0) + 1, at: event.at, card: event.card }; }
            // 「今天 Threads 海巡留言共 4 則」：接力時間以外做的也在裡面，比加起來多就用它
            const say = event.card === CARDS.outreach && event.at >= today ? /今[日天]\s*(Threads|IG|臉書|X)\s*海巡留言共\s*(\d+)\s*則/i.exec(line) : null;
            if (say) stated[platformOf(say[1])] = { n: +say[2], at: event.at, card: event.card };
            if (line[0] !== '【' || line.length < 6) { if (event.card === CARDS.outreach) counts(line, event, event.at >= today ? done : caps); continue; }
            const baton = event.card === CARDS.relay ? relayLine(line, event) : null;
            if (baton) {
                const total = /｜\s*社團人數\s*(\d+)/.exec(line);
                if (total && group) { group = { ...group, seenTotal: +total[1], seenAt: event.at }; group.invariantCheck = invariantWiring.groupCheck(group, event.actor, event.at); }
                if (baton.slot >= today) relay.set(baton.slot, baton);
                for (const kind of ['join', 'post']) { const s = baton.seen[kind === 'join' ? 'join' : 'pending']; if (s && s.n === 0) cleared[kind] = event.at; }
                continue;
            }
            const w = waitingLine(line, event);
            if (w) {
                if (w.none) { cleared[w.kind] = event.at; continue; }
                // #1231：換了代號但原句相同（同平台）算同一人，併到先出現的那件
                let key = w.key;
                const quote = (w.talk || []).find(t => t.side === 'them');
                if (quote && !people.has(key)) {
                    const same = [...people.values()].find(p => p.platform === w.platform && (p.talk || []).some(t => t.side === 'them' && t.text === quote.text));
                    if (same) key = same.key;
                }
                const old = people.get(key);
                // 看板卡 1621：同一人同平台同原文重複貼只記一筆（去重鍵 side+text）；
                // #1205：同一句先標「約」後補了時間，留補時間那筆、不重複。
                const talkByText = new Map();
                for (const t of [...((old || {}).talk || []), ...(w.talk || [])]) {
                    const key = t.side + '\0' + t.text, prev = talkByText.get(key);
                    if (!prev || (prev.approx && !t.approx)) talkByText.set(key, t);
                }
                const talk = [...talkByText.values()].sort((a, z) => a.at - z.at);
                // 之後已回（時間不早於提問）就全部結掉；新的提問比已回晚，又重新在等
                const doneAt = Math.max((old || {}).doneAt || 0, w.doneAt || 0) || null;
                const since = w.done ? Math.min(w.since, (old || w).since) : w.since;
                const done = NO_WAIT.test(line) || (doneAt !== null && doneAt >= since && w.done) || (w.done && !doneAt);
                people.set(key, { ...old, ...w, key, who: (old || w).who, since: done ? Math.min(since, (old || w).since) : since, done, doneAt, talk, seenAt: event.at, card: event.card, by: event.actor });
                // 【被問】那個人之後寫了已回，那件也結掉
                if (w.kind === 'reply' && done) {
                    const asked = people.get('asked:' + w.platform + ':' + w.who);
                    if (asked && (!doneAt || doneAt >= asked.since)) people.set(asked.key, { ...asked, done: true, doneAt });
                }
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
    // 看板卡 1480：已登記次數彙進送出時間所在的那一格；寫的人填的數字較大時不倒退，填 0 但有登記以登記為準。
    // 其他類別沒填仍是未填，警示照舊（relayNotices 不變、平台＋小時去重不變）。
    // 同一件事只算一次：那個人自己的接力行已經寫進數字的，不再加；沒寫到的才補進那一格。
    const claimed = new Map(), loose = [];
    const rowOf = (b, platform) => b.done[platform] || (b.done[platform] = { patrol: null, dm: null, comment: null, reply: null, unchecked: false });
    for (const reg of [...registrations.values()].sort((a, z) => a.at - z.at)) {
        let left = reg.n || 1;
        for (const b of batons) {
            if (!left) break;
            if (b.by !== reg.by || b.at < reg.at || b.slot - reg.at > 30 * MIN) continue;
            const key = b.slot + ':' + reg.platform + ':' + reg.kind, row = b.done[reg.platform];
            const free = ((row && row[reg.kind]) || 0) - (claimed.get(key) || 0), take = Math.min(left, Math.max(0, free));
            if (take) { claimed.set(key, (claimed.get(key) || 0) + take); left -= take; }
        }
        if (!left || reg.at < today) continue;
        // 接力棒在格結束後寫（16:29 做的事記進 16:30 那一棒），所以往上歸到下一個格界，整點整分歸本格。
        const slot = dayStart(reg.at) + Math.ceil((reg.at - dayStart(reg.at)) / (15 * MIN)) * 15 * MIN, b = batons.find(x => x.slot === slot);
        if (!b) { loose.push({ ...reg, n: left }); continue; } // 接力時間以外做的，或那一棒還沒寫：一天的總數照算
        const row = rowOf(b, reg.platform), key = slot + ':' + reg.platform + ':' + reg.kind;
        row[reg.kind] = (row[reg.kind] || 0) + left;
        row.fromRegistry = true;
        claimed.set(key, (claimed.get(key) || 0) + left);
    }
    // 一天的總數：每一棒的平台數字加起來。舊格式只寫「海巡 1」沒分平台的，照舊算 Threads。
    for (const kind of ['patrol', 'dm']) {
        for (const p of OUTREACH) {
            const key = kind + ':' + p, base = done[key]; // base：卡上寫的「今日共好圈海巡留言 6/12」
            const rows = batons.filter(b => !base || b.at > base.at).map(b => {
                const own = ((b.done[p] || {})[kind]), split = Object.values(b.done).some(r => r[kind] !== null && r[kind] !== undefined);
                return { at: b.at, n: own ?? (kind === 'patrol' && p === 'Threads' && !split && b.seen.patrol ? b.seen.patrol.n : null) };
            }).filter(r => r.n !== null && r.n !== undefined);
            const more = loose.filter(x => x.kind === kind && x.platform === p && (!base || x.at > base.at));
            const regs = [...registrations.values()].filter(x => x.kind === kind && x.platform === p), cap = regs.filter(x => x.cap && x.at >= today).map(x => x.cap).pop() || (base || caps[key] || {}).cap || null;
            const say = kind === 'patrol' ? stated[p] : null;
            if (!rows.length && !more.length && !say) { if (!base && cap && !caps[key]) caps[key] = { cap }; continue; }
            const sum = (base ? base.n : 0) + [...rows, ...more].reduce((t, r) => t + r.n, 0), last = Math.max(...[...rows, ...more].map(r => r.at), say ? say.at : 0);
            done[key] = { ...(base || {}), n: Math.max(sum, say ? say.n : 0), cap, at: last, card: kind === 'dm' ? CARDS.outreach : p === 'X' ? CARDS.groupPatrol : CARDS.relay };
        }
    }
    const replied = {};
    for (const [key, name] of [['threads', 'Threads'], ['ig', 'IG'], ['fb', '臉書'], ['yt', 'YouTube'], ['tt', 'TikTok']]) {
        const rows = batons.filter(b => b.seen[key] && b.seen[key].n !== null);
        const wrote = batons.reduce((s, b) => s + ((b.done[name] || {}).reply || 0), 0);
        if (rows.length) replied[name] = { n: Math.max(wrote, rows.filter(b => /回/.test(b.seen[key].note || '')).reduce((s, b) => s + b.seen[key].n, 0)), at: rows[rows.length - 1].at, card: CARDS.relay };
    }
    for (const p of people.values()) if (p.kind === 'reply' && p.done && p.doneAt >= today) {
        const same = [...people.values()].filter(x => x.kind === 'reply' && x.platform === p.platform && x.done && x.doneAt >= today).length;
        if (!replied[p.platform] || replied[p.platform].n < same) replied[p.platform] = { n: same, at: p.seenAt, card: p.card };
    }
    const hmOf = t => { const d = new Date(t + TZ); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
    const whyOf = p => {
        if (p.why) return p.why;
        const last = (p.talk || [])[(p.talk || []).length - 1];
        if (last && last.side === 'us') return (last.approx ? '約 ' : '') + hmOf(last.at) + ' 已經回了，等他下一句。';
        return p.working ? '正在處理中，處理完會回覆。' : '對方在等我們回覆，下一棒接手回。';
    };
    const waiting = [...people.values()].filter(p => !p.done && !(cleared[p.kind] > p.seenAt) && !notRealWait(p)).sort((a, z) => a.since - z.since)
        .map(p => ({ kind: p.kind, who: p.who, platform: p.platform, since: p.since, working: p.working, next: p.next, card: p.card, by: p.by, seenAt: p.seenAt,
            talk: p.talk || [], why: whyOf(p), overdue: overdueOf({ ...p, talk: p.talk || [] }, now), ...(p.needsHank ? { needsHank: true } : {}) }));
    const work = kind => Object.fromEntries(PLATFORMS.filter(p => done[kind + ':' + p] || caps[kind + ':' + p]).map(p => [p, done[kind + ':' + p] || { n: null, cap: caps[kind + ':' + p].cap }]));
    const totals = { patrol: work('patrol'), dm: work('dm'), posts, replied };
    return { day: today, lastId, relay: { ...RELAY, batons }, relayNotices: relayNotices(batons, now), dayNotices: dayNotices(totals, batons, now, today), waiting, overdueNotices: overdueNotices(waiting, now), today: totals, welfare: heart, group };
}

// Hank #576（#1231）：等我們回覆超過 1 小時通知值班介入、超過 2 小時值班發警示通知 Mac。
// 這裡只做判定與去重清單（overdueNotices）；實際通知由值班巡檢讀這份清單處置，本模組沒有排程器可自行發送。
function overdueOf(p, now) {
    if (!p || !p.since) return 0;
    const talk = p.talk || [], last = talk[talk.length - 1];
    if (last && last.side === 'us') return 0; // 等他回，不觸發
    const waited = now - p.since;
    return waited > 2 * HOUR ? 2 : waited > HOUR ? 1 : 0;
}
function overdueNotices(waiting, now) {
    const seen = new Set(), out = [];
    for (const p of waiting || []) {
        const level = overdueOf(p, now);
        if (!level) continue;
        const key = level + ':' + p.platform + ':' + p.who + ':' + p.since; // 同一人同一門檻只通知一次；結案後新的一件 since 不同會重置
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, level, who: p.who, platform: p.platform, since: p.since, waitedMinutes: Math.floor((now - p.since) / MIN),
            why: p.why || '對方在等我們回覆。', did: p.working ? '處理中' : '已記錄在總表，等下一棒回覆', card: p.card });
    }
    return out;
}

// 看板卡 1401 警示檢討：格結束才判。Hank 12/31：每棒 1～3 篇就好，整棒合計 0 才紅，不是每個平台各自算。
// 有看的平台沒填次數也上（不知道有沒有做）；不查（「－」）不上。同一小時、同一種問題只 1 則，後續格累計進同一則。
const THREE = DONE_KEYS.slice(0, 3);
function batonSum(b) {
    const missing = [];
    for (const [seenKey, platform] of Object.entries(PLATFORM_KEYS)) {
        const seen = b.seen[seenKey], row = (b.done || {})[platform];
        if (!seen || seen.n === null || (row && row.unchecked)) continue;
        const gap = THREE.filter(([k]) => !row || row[k] === null || row[k] === undefined).map(([, label]) => label);
        if (gap.length) missing.push(platform + ' ' + gap.join('、') + '未填');
    }
    const total = Object.values(b.done || {}).reduce((sum, row) => sum + THREE.reduce((s, [k]) => s + (row[k] || 0), 0), 0);
    return { missing, total };
}
function relayNotices(batons, now) {
    const byKey = new Map();
    for (const b of batons || []) {
        if (b.slot + 15 * MIN > now || b.slot < RELAY.since) continue; // 進行中不判
        const { missing, total } = batonSum(b);
        if (!missing.length && total > 0) continue;
        const kind = missing.length ? 'missing' : 'zero', hour = Math.floor((b.slot + TZ) / HOUR), key = kind + ':' + hour;
        const hit = byKey.get(key) || { key, kind, hourStart: hour * HOUR - TZ, slots: [], reasons: [] };
        hit.slots.push(b.slot);
        hit.reasons.push(missing.length ? missing.join('；') : '整棒合計0');
        byKey.set(key, hit);
    }
    return [...byKey.values()].sort((a, z) => a.hourStart - z.hourStart || a.key.localeCompare(z.key));
}
// 某個平台一整天到晚上都是 0（X 曾經整天是 0 沒人發現）：20:00 起亮紅。
// YouTube、TikTok 不主動海巡，看的是今天有沒有人去看過。
const DAY_CHECK_HOUR = 20;
function dayNotices(totals, batons, now, today) {
    if (now < today + DAY_CHECK_HOUR * HOUR || today + DAY_CHECK_HOUR * HOUR < RELAY.since) return [];
    const out = [];
    for (const platform of OUTREACH) {
        const n = ['patrol', 'dm', 'posts', 'replied'].reduce((s, k) => s + ((totals[k][platform] || {}).n || 0), 0)
            + batons.reduce((s, b) => s + (((b.done || {})[platform] || {}).comment || 0), 0);
        if (!n) out.push({ key: 'day:' + platform, platform, reason: '今天到現在都是0' });
    }
    for (const [seenKey, platform] of [['yt', 'YouTube'], ['tt', 'TikTok']]) {
        if (!batons.some(b => b.seen[seenKey] && b.seen[seenKey].n !== null)) out.push({ key: 'day:' + platform, platform, reason: '今天還沒有人看過' });
    }
    return out;
}

const cache = new WeakMap();
async function load(pool, now, listing = async () => null) {
    // 先只問最後一則留言的編號：沒有新的就用上次讀好的，不用每分鐘把全文搬一次
    const cards = Object.values(CARDS), day = dayStart(now), hit = cache.get(pool);
    const last = Number((await pool.query(`SELECT COALESCE(MAX(id), 0) AS last FROM ${EVENT_TABLE} WHERE task_id = ANY($1)`, [cards])).rows[0].last);
    let facts = hit && hit.last === last && hit.day === day ? hit.facts : null;
    if (!facts) {
        const rowsMax = rowsMaxFor(cards.length);
        // 多讀 1 則偵測超限：超過放大後上限不靜默少算，記一筆可見警告（readWarning）。
        const picked = (await pool.query(`SELECT id, task_id, actor, note, at FROM (
            SELECT id, task_id, actor, note, at FROM ${EVENT_TABLE} WHERE task_id = ANY($1) AND at >= $2 AND note IS NOT NULL ORDER BY id DESC LIMIT ${rowsMax + 1}) recent ORDER BY id`,
        [cards, new Date(Math.min(day, now - WINDOW))])).rows;
        const truncated = picked.length > rowsMax;
        const rows = truncated ? picked.slice(picked.length - rowsMax) : picked;
        facts = read(rows.map(r => ({ id: Number(r.id), card: Number(r.task_id), actor: r.actor, note: r.note, at: new Date(r.at).getTime() })), now);
        facts.readWarning = truncated
            ? { truncated: true, limit: rowsMax, cards: cards.length, message: '留言超過讀取上限（每卡 ' + ROWS_PER_CARD + ' 則 × ' + cards.length + ' 張卡＝' + rowsMax + ' 則），較舊留言未讀入，合計可能偏少' }
            : null;
        cache.set(pool, { last, day, facts });
    }
    const pace = await listing();
    const body = { ...facts, listing: pace ? { at: pace.ingestedAt, platforms: pace.platforms } : null };
    return { body, tag: '"' + crypto.createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22) + '"' };
}

// 看板卡 1621：社群總表與缺口頁共用同一 waiting 計算與去重鍵，兩邊人數必須一致。
// 缺口端只讀這個結果（count／oldestSince／overdue），不另寫一套篩選。
function waitingSummary(events, now) {
    const facts = read(events, now);
    return { count: facts.waiting.length, waiting: facts.waiting, overdueNotices: facts.overdueNotices,
        oldestSince: facts.waiting.length ? Math.min(...facts.waiting.map(p => p.since)) : null };
}

module.exports = { CARDS, PLATFORMS, RELAY, ROWS_PER_CARD, rowsMaxFor, read, load, relayLine, groupLine, waitingLine, waitingSummary, clockOf, dateOf, overdueOf, overdueNotices, relayNotices, dayNotices, registrationOf };
