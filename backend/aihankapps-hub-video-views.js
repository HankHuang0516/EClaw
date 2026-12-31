'use strict';

// 看板 #712 (Hank #333): 兒童爆款影片逐日觀看數上中樞總覽。
// 負責統計的 muse（VIDEO_VIEWS_WRITERS）每日統計 YouTube Shorts 觀看數後，用自己的
// 中樞通行碼 POST /api/aihankapps/hub/video-views 送一筆逐日統計；總覽
// 經 /hub/data 的 videoViews 區塊顯示。數字只來自他們送入的資料，
// 這裡不產生、不推估任何觀看數：缺日就是缺資料 (null)，不補假 0；
// 某支影片最新一日沒統計到就標「待統計」，不沿用舊數冒充最新。
// 寫入只收 VIDEO_VIEWS_WRITERS（或管理者 Hank）；格式錯、負數、編號格式不對、
// 連結不是 YouTube 一律擋下回 400，不寫入任何一列（整批驗證後才寫）。

const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');

const TABLE = 'aihankapps_hub_video_views';
const META_TABLE = 'aihankapps_hub_video_views_meta';
// 看板 #1282 (Hank #592): 每支影片的產出者與交片日。舊片由交片留言／附件
// 對照表種子補齊 (video-producers.json，只放代號與 muse 代號，不放私人名)；
// 新片交片時統計 payload 帶 producer/producedDate 自動寫入。查不到就是沒有
// 這一列，畫面寫「未記錄」，不用上傳者或抓取日冒充。
const PRODUCER_TABLE = 'aihankapps_hub_video_producers';
const PRODUCER_SEED = require('./aihankapps-hub/video-producers.json');
// 一般編號 A-01 形式；試跑三支原編號 T01/T02/T03（#508）照原樣接受，不改名。
const CODE_RE = /^(?:[A-Z]-\d{2}|T\d{2})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const YT_RE = /^https:\/\/(www\.|m\.)?youtube\.com\/(shorts\/|watch\?v=)[\w-]{6,}/;
const MAX_VIDEOS = 500;
// 誰可以送逐日觀看數：看板 #508 原本是 muse-1，2026-12-25 改派 muse-4。
// 用固定名單、不查看板：卡結案或重開都不影響送數。以後再換人，改這一行。
const VIDEO_VIEWS_WRITERS = ['muse-1', 'muse-4'];
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        day DATE NOT NULL,
        code TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        views BIGINT NOT NULL,
        likes BIGINT,
        comments BIGINT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (day, code)
    )`,
    `CREATE TABLE IF NOT EXISTS ${META_TABLE} (
        day DATE PRIMARY KEY,
        subscribers BIGINT,
        uploaded_count INT,
        pending_count INT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS ${PRODUCER_TABLE} (
        code TEXT PRIMARY KEY,
        producer TEXT,
        produced_date DATE,
        evidence TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
];

function fail(code, status) {
    throw Object.assign(new Error(code), { code, status: status || 400 });
}
const isCount = v => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const optCount = v => (v == null ? null : isCount(v) ? v : undefined);

// 整批驗證：任何一列不合規就整批擋下 (VIDEO_VIEWS_SHAPE)，不部分寫入。
function cleanPayload(body, today) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('VIDEO_VIEWS_SHAPE');
    const day = body.date;
    if (typeof day !== 'string' || !DAY_RE.test(day)) fail('VIDEO_VIEWS_SHAPE');
    const parsed = new Date(day + 'T00:00:00Z');
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) fail('VIDEO_VIEWS_SHAPE');
    if (today && day > today) fail('VIDEO_VIEWS_SHAPE'); // 未來日期不收
    if (!Array.isArray(body.videos) || body.videos.length > MAX_VIDEOS) fail('VIDEO_VIEWS_SHAPE');
    const seen = new Set();
    const videos = body.videos.map(v => {
        if (!v || typeof v !== 'object') fail('VIDEO_VIEWS_SHAPE');
        if (typeof v.code !== 'string' || !CODE_RE.test(v.code) || seen.has(v.code)) fail('VIDEO_VIEWS_SHAPE');
        seen.add(v.code);
        if (!isCount(v.views)) fail('VIDEO_VIEWS_SHAPE');
        const likes = optCount(v.likes), comments = optCount(v.comments);
        if (likes === undefined || comments === undefined) fail('VIDEO_VIEWS_SHAPE');
        const url = typeof v.url === 'string' ? v.url.trim() : '';
        if (url && !YT_RE.test(url)) fail('VIDEO_VIEWS_SHAPE');
        const title = typeof v.title === 'string' ? v.title.slice(0, 200) : '';
        // #1282 新片自動帶入：有值才收、格式不對整批擋下；舊 payload 沒這兩欄照舊通過。
        let producer = null, producedDate = null;
        if (v.producer != null) {
            if (typeof v.producer !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(v.producer)) fail('VIDEO_VIEWS_SHAPE');
            producer = v.producer;
        }
        if (v.producedDate != null) {
            if (typeof v.producedDate !== 'string' || !DAY_RE.test(v.producedDate)) fail('VIDEO_VIEWS_SHAPE');
            const pd = new Date(v.producedDate + 'T00:00:00Z');
            if (Number.isNaN(pd.getTime()) || pd.toISOString().slice(0, 10) !== v.producedDate) fail('VIDEO_VIEWS_SHAPE');
            if (today && v.producedDate > today) fail('VIDEO_VIEWS_SHAPE');
            producedDate = v.producedDate;
        }
        return { code: v.code, title, url, views: v.views, likes, comments, producer, producedDate };
    });
    const subscribers = optCount(body.subscribers);
    const uploadedCount = optCount(body.uploadedCount);
    const pendingCount = optCount(body.pendingCount);
    if (subscribers === undefined || uploadedCount === undefined || pendingCount === undefined) fail('VIDEO_VIEWS_SHAPE');
    return { date: day, videos, subscribers, uploadedCount, pendingCount };
}

const DAY_MS = 86400000;
const dayIndex = iso => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS);
const isoDay = index => new Date(index * DAY_MS).toISOString().slice(0, 10);

// rows: { day, code, title, url, views, likes, comments, updatedAt }
// meta: [{ day, subscribers, uploadedCount, pendingCount, updatedAt }]
// 回傳總覽要的形狀：近 7 天逐日總計（缺日 total=null 不補 0、增減不算）、
// 最新一日每部（與前一日同編號比增減，前一日沒這支 delta=null）、
// 已知但最新一日沒統計到的編號列在 missing（待統計），不假 0。
function buildVideoViews({ rows, meta, producers, deliveries, olderTotals, videoQuota, reconcile, kinds, today, generatedAt }) {
    const producerByCode = new Map();
    for (const pr of producers || []) {
        if (!pr || !CODE_RE.test(pr.code || '')) continue;
        producerByCode.set(pr.code, {
            producer: typeof pr.producer === 'string' && pr.producer ? pr.producer : null,
            producedDate: typeof pr.producedDate === 'string' && DAY_RE.test(pr.producedDate) ? pr.producedDate : null,
        });
    }
    const withProducer = v => {
        const pr = producerByCode.get(v.code);
        // 有值才送 (#6319 相容)：舊前端忽略新欄位，沒記錄就不出現這兩欄。
        return pr && (pr.producer || pr.producedDate)
            ? { ...v, ...(pr.producer ? { producer: pr.producer } : {}), ...(pr.producedDate ? { producedDate: pr.producedDate } : {}) }
            : v;
    };
    // #1284 (Hank #599): #990 每日交片附件直接進總覽。交片日以台北日期算
    // (createdAt 是 epoch ms); 產出者=附件上傳者。舊 152 支走產出者表,
    // 兩邊不重疊, 產出數相加; 上線數仍只看 meta uploaded_count 差, 分開算。
    // #1325 (Hank #622): 封面附件被當交片送進來時 filename 與 title 都空，
    // 那不是一支影片，不算產出/待上 (真交片附件過期時 filename 空但 title 還在)。
    const rawDeliveries = (deliveries || []).filter(d => d && Number.isFinite(Number(d.createdAt)));
    // 已經上架或淘汰的一定是影片，不排除
    const phantom = d => !['uploaded', 'dropped'].includes(d.status) && !String(d.filename || '').trim() && !String(d.title || '').trim();
    const excludedPhantom = rawDeliveries.filter(phantom).length;
    const deliveryList = rawDeliveries.filter(d => !phantom(d))
        .map(d => ({ id: d.id != null ? Number(d.id) : null, filename: String(d.filename || ''),
            producer: typeof d.uploadedBy === 'string' ? d.uploadedBy : null,
            producedDate: isoDay(Math.floor((Number(d.createdAt) + 8 * 3600000) / DAY_MS)),
            url: typeof d.url === 'string' ? d.url : null, title: d.title || null, status: d.status || null, ...(d.kind ? { kind: d.kind } : {}), youtubeUrl: d.youtubeUrl || null, dropReason: d.dropReason || null,
            uploadedDate: d.status === 'uploaded' && d.uploadedAt != null && Number.isFinite(Number(d.uploadedAt)) ? isoDay(Math.floor((Number(d.uploadedAt) + 8 * 3600000) / DAY_MS)) : null }))
        .sort((a, b) => a.producedDate.localeCompare(b.producedDate) || (a.id || 0) - (b.id || 0));
    const deliveredOn = date => deliveryList.filter(d => d.producedDate === date).length;
    // 上線數＝152 支那張表的上線差額＋#990 當天真的上架的支數（每日交片不在那張表裡，只看差額會一直是 0）。兩邊都沒資料才是 null。
    const withUploads = (date, delta) => {
        const n = deliveryList.filter(d => d.uploadedDate === date).length;
        return delta == null ? (n || null) : delta + n;
    };
    const byDay = new Map();
    let updatedAt = null;
    for (const row of rows || []) {
        if (!row || !DAY_RE.test(row.day || '') || !CODE_RE.test(row.code || '')) continue;
        const views = Number(row.views);
        if (!Number.isFinite(views) || views < 0) continue;
        if (!byDay.has(row.day)) byDay.set(row.day, new Map());
        byDay.get(row.day).set(row.code, {
            code: row.code, title: row.title || '', url: row.url || '', views,
            likes: row.likes == null ? null : Number(row.likes),
            comments: row.comments == null ? null : Number(row.comments),
        });
        const at = row.updatedAt ? new Date(row.updatedAt).getTime() : null;
        if (at && (!updatedAt || at > updatedAt)) updatedAt = at;
    }
    const metaByDay = new Map();
    for (const m of meta || []) {
        if (!m || !DAY_RE.test(m.day || '')) continue;
        metaByDay.set(m.day, m);
        const at = m.updatedAt ? new Date(m.updatedAt).getTime() : null;
        if (at && (!updatedAt || at > updatedAt)) updatedAt = at;
    }
    const daysWithData = [...byDay.keys()].sort();
    const latestDate = daysWithData.length ? daysWithData[daysWithData.length - 1] : null;
    // 近 7 天以「最新有資料那天」為尾（還沒第一筆時以今天為尾，全部缺資料）。
    const endIso = deliveryList.length && today && (!latestDate || today > latestDate) ? today : (latestDate || today);
    const daily = [];
    for (let i = 6; i >= 0; i--) {
        const date = isoDay(dayIndex(endIso) - i);
        const dayMap = byDay.get(date);
        const total = dayMap ? [...dayMap.values()].reduce((t, v) => t + v.views, 0) : null;
        daily.push({ date, total, delta: null, count: dayMap ? dayMap.size : 0,
            producedCount: [...producerByCode.values()].filter(pr => pr.producedDate === date).length + deliveredOn(date),
            uploadedDelta: null });
    }
    for (let i = 1; i < daily.length; i++) {
        if (daily[i].total != null && daily[i - 1].total != null) daily[i].delta = daily[i].total - daily[i - 1].total;
    }
    // #1282 趨勢圖上線數：meta uploaded_count 逐日差；任一天沒 meta 就 null 不補 0。
    for (let i = 0; i < daily.length; i++) {
        const cur = metaByDay.get(daily[i].date), prev = metaByDay.get(isoDay(dayIndex(daily[i].date) - 1));
        if (cur && prev && cur.uploadedCount != null && prev.uploadedCount != null) {
            daily[i].uploadedDelta = Number(cur.uploadedCount) - Number(prev.uploadedCount);
        }
    }
    for (const d of daily) d.uploadedDelta = withUploads(d.date, d.uploadedDelta);
    // #1285 趨勢圖近 14 天 (與 daily 同源: 產出者表 + #990/videoLine 交片)
    const trend14 = [];
    for (let i = 13; i >= 0; i--) {
        const date = isoDay(dayIndex(endIso) - i);
        const cur = metaByDay.get(date), prev = metaByDay.get(isoDay(dayIndex(date) - 1));
        trend14.push({ date,
            producedCount: [...producerByCode.values()].filter(pr => pr.producedDate === date).length + deliveredOn(date),
            uploadedDelta: withUploads(date, cur && prev && cur.uploadedCount != null && prev.uploadedCount != null
                ? Number(cur.uploadedCount) - Number(prev.uploadedCount) : null) });
    }
    const latestMap = latestDate ? byDay.get(latestDate) : new Map();
    const prevDate = latestDate ? isoDay(dayIndex(latestDate) - 1) : null;
    const prevMap = prevDate ? byDay.get(prevDate) : null;
    const videos = [...latestMap.values()].map(v => {
        const prev = prevMap ? prevMap.get(v.code) : null;
        return withProducer({ ...v, delta: prev ? v.views - prev.views : null });
    }).sort((a, b) => b.views - a.views || a.code.localeCompare(b.code));
    // #1282 近 7 天新增明細：逐支把窗口內「相鄰兩天都有統計」的增減加總，
    // 與 weekDelta 同口徑；新進表內／缺統計造成的差額另列 weekDetailOther 對帳，
    // 明細合計 + 差額 = weekDelta，不抽樣、不藏差。
    const weekDetail = [];
    {
        const gainByCode = new Map();
        for (let i = 1; i < daily.length; i++) {
            const cur = byDay.get(daily[i].date), prev = byDay.get(daily[i - 1].date);
            if (!cur || !prev) continue;
            for (const [code, v] of cur) {
                const pv = prev.get(code);
                if (pv) gainByCode.set(code, (gainByCode.get(code) || 0) + (v.views - pv.views));
            }
        }
        const knownLatest = new Map([...latestMap.values()].map(v => [v.code, v]));
        for (const [code, gain] of gainByCode) {
            const base = knownLatest.get(code) || [...byDay.values()].map(m => m.get(code)).filter(Boolean).pop();
            weekDetail.push(withProducer({
                code, title: base ? base.title : '', url: base ? base.url : '', weekDelta: gain,
            }));
        }
        weekDetail.sort((a, b) => b.weekDelta - a.weekDelta || a.code.localeCompare(b.code));
    }
    const known = new Map();
    for (const day of daysWithData) for (const v of byDay.get(day).values()) known.set(v.code, v);
    const missing = [...known.values()].filter(v => !latestMap.has(v.code))
        .map(v => ({ code: v.code, title: v.title, url: v.url }))
        .sort((a, b) => a.code.localeCompare(b.code));
    const latestMeta = latestDate ? metaByDay.get(latestDate) : null;
    // #1325: daily 窗口尾日移到今天後，最新統計日不在尾格也要給值，不能變「—」。
    const latestDaily = daily.find(d => d.date === latestDate) || null;
    const latestTotal = latestDaily ? latestDaily.total
        : (latestDate ? [...latestMap.values()].reduce((t, v) => t + v.views, 0) : null);
    const latestDelta = latestDaily ? latestDaily.delta : null;
    const weekDelta = daily.reduce((t, d) => (d.delta == null ? t : (t || 0) + d.delta), null);
    const weekDetailSum = weekDetail.reduce((t, v) => t + v.weekDelta, 0);
    const weekDetailOther = weekDelta == null ? null : weekDelta - weekDetailSum;
    const producerUnrecorded = videos.filter(v => !v.producer || !v.producedDate).length;
    const uploadedCount = latestMeta && latestMeta.uploadedCount != null ? Number(latestMeta.uploadedCount) : (latestDate ? latestMap.size : null);
    // 已上線但最新一日表內與已知待統計都沒有的支數：畫面要交代總計未含，
    // 不能讓「已上線 101、表內 98、總計少一截」無聲發生（#712 退回 A）。
    const unaccountedCount = uploadedCount != null && latestDate
        ? Math.max(0, uploadedCount - latestMap.size - missing.length) : null;
    // #1284 C/E/D: 輪替表 (muse-2~40)、交片未上架清單、每日對帳數字。
    // 額度/被叫狀態不在中樞資料裡, 不假造: 只列交片事實, 沒交寫今日未交。
    const roster = [];
    for (let n = 2; n <= 40; n++) {
        const code = 'muse-' + n, mine = deliveryList.filter(d => d.producer === code);
        // #1284 F (Hank #605): 額度欄位由 Mac 資料來源貼卡後接 (真實剩餘/附件實際秒數/被拒紀錄),
        // 未貼前不自己另設秒數推估: 只給支數事實與未知骨架, 與 C 同一份 roster。
        const week = today ? mine.filter(d => dayIndex(today) - dayIndex(d.producedDate) >= 0
            && dayIndex(today) - dayIndex(d.producedDate) < 7) : [];
        roster.push({ producer: code, lastDeliveredDate: mine.length ? mine[mine.length - 1].producedDate : null,
            todayCount: today ? mine.filter(d => d.producedDate === today).length : 0,
            totalCount: mine.length,
            weekCount: week.length });
    }
    const unuploaded = deliveryList.map(d => ({ ...d,
        ageDays: today ? dayIndex(today) - dayIndex(d.producedDate) : null,
        status: d.status || 'waiting' })).filter(d => d.ageDays != null && d.ageDays >= 0 && d.status !== 'uploaded');
    const pipeline = {
        deliveries: deliveryList.slice(-200),
        deliveredToday: today ? deliveredOn(today) : 0,
        deliveredWeek: daily.reduce((t, d) => t + deliveredOn(d.date), 0),
        roster, rosterDeliveredToday: roster.filter(r => r.todayCount > 0).length, rosterTotal: roster.length,
        coverageToday: roster.length ? roster.filter(r => r.todayCount > 0).length / roster.length : null,
        unuploaded, unuploadedWaiting: unuploaded.filter(d => d.status !== 'dropped').length,
        unuploadedOverdue: unuploaded.filter(d => d.ageDays > 3 && d.status !== 'dropped').length,
        ...(kinds ? { kinds } : {}),   // 還沒上的四類，總站算好送來，這裡不重算
        uploadedToday: (() => { const d = daily.find(x => x.date === today); return d ? d.uploadedDelta : null; })(),
        // 對帳: 總覽產出數 (含 #990) 與交片附件逐日差; 構造上應為 0, 非 0 即警示。
        reconcileDiff: daily.reduce((t, d) => t + Math.abs((d.producedCount || 0)
            - [...producerByCode.values()].filter(pr => pr.producedDate === d.date).length - deliveredOn(d.date)), 0),
    };
    // #1325 (Hank #622) 全片對帳: 以前「已上線/待補傳」只算舊兒童片 meta，
    // 「產出」趨勢卻含 #990 交片，兩邊口徑不同必然對不起來。accounting 把
    // 每一支的去向算齊: 產出總數 (舊片產出者表 + #990 交片) 應等於
    // 已上線 (舊 meta + #990 已上) + 待上 (#990 待上/已排 + 舊待補傳) + 淘汰。
    // 產出用產出者表獨立計數，不用右邊三項反推，diff 非 0 就是真差額要列出。
    const legacyPending = latestMeta && latestMeta.pendingCount != null ? Number(latestMeta.pendingCount) : null;
    // #1325: 14 天以前的交片只剩合計 (olderTotals)，四個總數都要加上，
    // 片子從清單掉出去時總數不變少。舊格式沒帶就當 0。
    const older = { uploaded: 0, waiting: 0, dropped: 0 };
    if (olderTotals && typeof olderTotals === 'object') {
        for (const k of Object.keys(older)) {
            const n = Number(olderTotals[k]);
            if (Number.isSafeInteger(n) && n >= 0) older[k] = n;
        }
    }
    const olderSum = older.uploaded + older.waiting + older.dropped;
    const deliveryUploaded = deliveryList.filter(d => d.status === 'uploaded').length + older.uploaded;
    const deliveryDropped = deliveryList.filter(d => d.status === 'dropped').length + older.dropped;
    const deliveryWaiting = deliveryList.length
        - deliveryList.filter(d => d.status === 'uploaded').length
        - deliveryList.filter(d => d.status === 'dropped').length + older.waiting;
    const legacyTotal = producerByCode.size > 0 ? producerByCode.size
        : (uploadedCount != null && legacyPending != null ? uploadedCount + legacyPending : null);
    const accounting = (uploadedCount != null && legacyPending != null && legacyTotal != null) ? {
        producedDeliveries: deliveryList.length + olderSum,
        legacyTotal,
        producedTotal: legacyTotal + deliveryList.length + olderSum,
        uploadedTotal: uploadedCount + deliveryUploaded,
        waitingTotal: legacyPending + deliveryWaiting,
        droppedTotal: deliveryDropped,
        legacyUploaded: uploadedCount,
        legacyPending,
        deliveryUploaded, deliveryWaiting, deliveryDropped,
        olderTotals: older,
        excludedPhantom,
        diff: (legacyTotal + deliveryList.length + olderSum)
            - ((uploadedCount + deliveryUploaded) + (legacyPending + deliveryWaiting) + deliveryDropped),
    } : null;
    return {
        generatedAt, hasData: latestDate !== null, latestDate, updatedAt, accounting,
        stale: latestDate !== null && today != null && dayIndex(today) - dayIndex(latestDate) > 1,
        uploadedCount, unaccountedCount,
        pendingCount: latestMeta && latestMeta.pendingCount != null ? Number(latestMeta.pendingCount) : null,
        subscribers: latestMeta && latestMeta.subscribers != null ? Number(latestMeta.subscribers) : null,
        latestTotal, latestDelta, weekDelta, daily, trend14, videos, missing,
        weekDetail, weekDetailOther, producerUnrecorded, pipeline, videoQuota: videoQuota || null, reconcile: reconcile || null,
    };
}

let prepared = null;
function prepare(pool) {
    if (!prepared) {
        prepared = (async () => {
            for (const sql of SCHEMA) await pool.query(sql);
            // 種子只補缺、不覆寫：新片自動帶入的值比種子新，不能被種子蓋回去。
            if (PRODUCER_SEED.length) {
                const values = PRODUCER_SEED.map((_, i) =>
                    `($${i * 4 + 1}, $${i * 4 + 2}, $${i * 4 + 3}::date, $${i * 4 + 4})`).join(', ');
                await pool.query(
                    `INSERT INTO ${PRODUCER_TABLE} (code, producer, produced_date, evidence)
                     VALUES ${values} ON CONFLICT (code) DO NOTHING`,
                    PRODUCER_SEED.flatMap(seed => [seed.code, seed.producer || null, seed.producedDate || null, seed.evidence || 'seed']));
            }
        })()
            .catch(error => { prepared = null; throw error; });
    }
    return prepared;
}

async function writeDay(pool, payload) {
    await prepare(pool);
    for (const v of payload.videos) {
        await pool.query(
            `INSERT INTO ${TABLE} (day, code, title, url, views, likes, comments, updated_at)
             VALUES ($1::date, $2, $3, $4, $5, $6, $7, NOW())
             ON CONFLICT (day, code) DO UPDATE
               SET title = EXCLUDED.title, url = EXCLUDED.url, views = EXCLUDED.views,
                   likes = EXCLUDED.likes, comments = EXCLUDED.comments, updated_at = NOW()`,
            [payload.date, v.code, v.title, v.url, v.views, v.likes, v.comments]);
    }
    for (const v of payload.videos) {
        if (!v.producer && !v.producedDate) continue;
        await pool.query(
            `INSERT INTO ${PRODUCER_TABLE} (code, producer, produced_date, evidence, updated_at)
             VALUES ($1, $2, $3::date, 'payload', NOW())
             ON CONFLICT (code) DO UPDATE
               SET producer = COALESCE(EXCLUDED.producer, ${PRODUCER_TABLE}.producer),
                   produced_date = COALESCE(EXCLUDED.produced_date, ${PRODUCER_TABLE}.produced_date),
                   evidence = 'payload', updated_at = NOW()`,
            [v.code, v.producer, v.producedDate]);
    }
    await pool.query(
        `INSERT INTO ${META_TABLE} (day, subscribers, uploaded_count, pending_count, updated_at)
         VALUES ($1::date, $2, $3, $4, NOW())
         ON CONFLICT (day) DO UPDATE
           SET subscribers = EXCLUDED.subscribers, uploaded_count = EXCLUDED.uploaded_count,
               pending_count = EXCLUDED.pending_count, updated_at = NOW()`,
        [payload.date, payload.subscribers, payload.uploadedCount, payload.pendingCount]);
    return { date: payload.date, videos: payload.videos.length };
}

// 讀近 14 天（彙總要最新日、前一日與近 7 天；多讀一週讓缺日看得出來）。
// 中樞在同一筆唯讀交易裡讀。少一張表時 Postgres 會把整筆交易作廢，後面每句都失敗，
// 只接住那個錯誤不夠：每段先立存檔點，讀完一律退回存檔點（唯讀，沒有東西會遺失）。
async function step(query, run) {
    await query('SAVEPOINT vv_step');
    try { return await run(); }
    finally { await query('ROLLBACK TO SAVEPOINT vv_step').catch(() => {}); }
}

async function readRows(query, since) {
    let rows, meta, producers = [];
    try {
        await step(query, async () => {
        rows = (await query(
            `SELECT day::text AS day, code, title, url, views, likes, comments, updated_at AS "updatedAt"
             FROM ${TABLE} WHERE day >= $1::date ORDER BY day, code`, [since])).rows;
        meta = (await query(
            `SELECT day::text AS day, subscribers, uploaded_count AS "uploadedCount",
                    pending_count AS "pendingCount", updated_at AS "updatedAt"
             FROM ${META_TABLE} WHERE day >= $1::date ORDER BY day`, [since])).rows;
        });
    } catch (error) {
        // 表還沒建（還沒送過第一筆）不是錯誤：空狀態。
        if (/relation "aihankapps_hub_video_views(_meta)?" does not exist/.test(error.message)) { rows = []; meta = []; }
        else throw error;
    }
    try {
        producers = (await step(query, () => query(
            `SELECT code, producer, produced_date::text AS "producedDate" FROM ${PRODUCER_TABLE}`))).rows;
    } catch (error) {
        if (!/relation "aihankapps_hub_video_(views(_meta)?|producers)" does not exist/.test(error.message)) throw error;
        producers = PRODUCER_SEED;
    }
    let deliveries = [], olderTotals = null, videoQuota = null, reconcile = null, kinds = null;
    try {
        // Mac EClaw#6691 合併後: 長期紀錄 readLine 取代附件表 (附件只留3天), 不兩邊相加
        const line = await step(query, () => require('./aihankapps-hub-video-line').readLine(query));
        if (line) { deliveries = line.deliveries || []; olderTotals = line.olderTotals || null; videoQuota = line.videoQuota || null; reconcile = line.reconcile || null; kinds = line.kinds || null;
            return { rows, meta, producers, deliveries, olderTotals, videoQuota, reconcile, kinds }; }
    } catch (error) {
        if (!/Cannot find module/.test(error.message)) throw error;
    }
    try {
        deliveries = (await step(query, () => query(
            `SELECT id, filename, uploaded_by AS "uploadedBy",
                    (EXTRACT(EPOCH FROM created_at) * 1000)::bigint AS "createdAt",
                    '/api/aihankapps/hub/tasks/990/attachments/' || id AS url
             FROM aihankapps_hub_task_attachments
             WHERE task_id = 990 AND mime = 'video/mp4' AND created_at >= $1::date
             ORDER BY created_at, id`, [since]))).rows
            .map(r => ({ ...r, createdAt: Number(r.createdAt) }));
    } catch (error) {
        // 附件表還沒建（或整批表都還沒建）不是錯誤：交片清單空狀態。
        if (!/relation "[^"]+" does not exist/.test(error.message)) throw error;
    }
    return { rows, meta, producers, deliveries, olderTotals, videoQuota, reconcile, kinds };
}

function mount(router, { getPool, secret, isAdmin, sessionIdentity, isReady = () => true,
    todayOf, onWrite, version, disabled, log = console } = {}) {
    const api = express.Router();
    const reply = (res, status, error) => res.status(status).json({ success: false, error });
    const guard = work => async (req, res, next) => {
        try { return await work(req, res, next); }
        catch (error) {
            if (error.code === 'VIDEO_VIEWS_SHAPE') return reply(res, 400, 'VIDEO_VIEWS_SHAPE');
            if (error.code === 'VIDEO_VIEWS_UNAUTHORIZED') return reply(res, 401, 'VIDEO_VIEWS_UNAUTHORIZED');
            if (error.code === 'VIDEO_VIEWS_FORBIDDEN') return reply(res, 403, 'VIDEO_VIEWS_FORBIDDEN');
            log.error('[AiHankAppsHub] video-views request failed:', error.message);
            return reply(res, 503, 'VIDEO_VIEWS_UNAVAILABLE');
        }
    };
    api.use(guard(async (req, res, next) => {
        const header = req.get('authorization');
        const match = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header.trim());
        const actor = (match && mailbox.identify(secret, match[1], { version, disabled }))
            || (typeof sessionIdentity === 'function' ? sessionIdentity(req) : null);
        if (actor) req.videoViewsIdentity = actor;
        else if (await isAdmin?.(req)) req.videoViewsIdentity = 'hank';
        else fail('VIDEO_VIEWS_UNAUTHORIZED', 401);
        // 逐日統計只由名單上的 muse 送；管理者可代送。
        if (!VIDEO_VIEWS_WRITERS.includes(req.videoViewsIdentity) && req.videoViewsIdentity !== 'hank') {
            fail('VIDEO_VIEWS_FORBIDDEN', 403);
        }
        if (!isReady()) return reply(res, 503, 'VIDEO_VIEWS_UNAVAILABLE');
        return next();
    }));
    api.post('/', express.json({ limit: '256kb' }), guard(async (req, res) => {
        const payload = cleanPayload(req.body, typeof todayOf === 'function' ? todayOf() : null);
        const result = await writeDay(getPool(), payload);
        if (typeof onWrite === 'function') onWrite();
        return res.json({ success: true, me: req.videoViewsIdentity, ...result });
    }));
    api.use((_req, res) => reply(res, 405, 'VIDEO_VIEWS_METHOD'));
    router.use('/video-views', api);
}

module.exports = { SCHEMA, CODE_RE, cleanPayload, buildVideoViews, prepare, writeDay, readRows, mount };
