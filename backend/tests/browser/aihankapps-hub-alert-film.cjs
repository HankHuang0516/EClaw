'use strict';
// 看板 #1333（12/29 Hank：「把警示介面優化到能直接撥放示範影片我再逐一看+給評論」）：用真的瀏覽器把他會做的事走一遍。
// 按播放、拖到最後、暫停、邊看邊打評論、自動更新、離開再回來、整頁重整、送出、讀回。
// 影片放在真的 PostgreSQL（本機丟棄式）；不連正式站。
//   HUB_FILM_TEST_DATABASE_URL=postgres://…/hub_film_test node tests/browser/aihankapps-hub-alert-film.cjs [截圖資料夾]
//   FILM_BROWSER=webkit 改用 WebKit（iPhone 的瀏覽器核心）
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Pool } = require('pg');
const playwright = require('playwright');
const { createData } = require('../../aihankapps-hub');
const inbox = require('../../aihankapps-hub-inbox');
const videos = require('../../aihankapps-hub-alert-videos');

const ROOT = path.join(__dirname, '..', '..'), PUBLIC_DIR = path.join(ROOT, 'public');
const HUB_DIR = path.resolve(process.env.HUB_DIR || path.join(ROOT, 'aihankapps-hub'));   // 指到舊版資料夾，可以證明舊版過不了
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'hub');
const SHOTS = process.argv[2];
const WEBKIT = process.env.FILM_BROWSER === 'webkit';
const CLIP = process.env.FILM_CLIP || path.join(FIXTURES, 'alert-film.mp4');   // 本機可以換成真的示範影片看畫面
const COVER = process.env.FILM_COVER || path.join(FIXTURES, 'alert-film.jpg');
const [W, H, SECONDS] = (process.env.FILM_SIZE || '360x640x8').split('x').map(Number);
const SIZES = [
    { name: '手機 390', w: 390, h: 844, phone: true }, { name: '手機 360', w: 360, h: 740, phone: true },
    { name: '電腦 1440', w: 1440, h: 900 }, { name: '分割 1440', w: 1440, h: 900, split: true }, { name: '分割 1200', w: 1200, h: 800, split: true },
];
const ASK = '請選：A 可以發（影片和下面的貼文文字都照這樣）／B 要改（請在評論寫幾秒、哪裡）';
const POST = '示範影片測試\n第一行 用空格斷句\n第二行 掃了就能開始\n#測試';
const REF = 'human-film-test-1', OTHER = 'human-film-test-2';

async function setup() {
    const url = new URL(process.env.HUB_FILM_TEST_DATABASE_URL || 'postgres://none');
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/^\/hub_film_test/.test(url.pathname)) throw new Error('要給本機的 hub_film_test* 資料庫（HUB_FILM_TEST_DATABASE_URL）');
    const pool = new Pool({ connectionString: url.href, max: 5 });
    await inbox.prepare(pool); await videos.prepare(pool);
    const none = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    const warn = console.warn, error = console.error;
    console.warn = console.error = () => {};
    const blank = await createData({ getPool: () => none, getAuthPool: () => none, isReady: () => true, portfolioDir: path.join(PUBLIC_DIR, 'AiHankApps') }).load();
    console.warn = warn; console.error = error;
    const note = (ref, title, text = '第 1 支教「看筆順、跟著寫」，' + SECONDS + ' 秒。\n貼文文字：\n' + POST) => pool.query(`INSERT INTO aihankapps_hub_notes (ref, state, title, note, ask, standalone, by_who)
        VALUES ($1, 'human', $2, $3, $4, TRUE, 'schedule')`, [ref, title, text, ASK]);
    const film = { filename: 'film.mp4', data: fs.readFileSync(CLIP), width: W, height: H, seconds: SECONDS };
    const reset = async () => {
        await pool.query('TRUNCATE aihankapps_hub_notes, aihankapps_hub_acks, aihankapps_hub_alert_videos');
        for (const [ref, title] of [[REF, '示範影片第 1 支'], [OTHER, '示範影片第 2 支']]) {
            await note(ref, title);
            const v = await videos.addVideo(pool, ref, 'commander', film);
            await videos.setPoster(pool, ref, v.id, 'commander', { filename: 'c.jpg', mime: 'image/jpeg', data: fs.readFileSync(COVER) });
        }
    };
    const app = express(), signedIn = req => /(?:^|;\s*)hub=ok/.test(req.get('cookie') || ''), hits = [], reads = { n: 0 };
    app.use((req, _res, next) => { if (/\/alert-videos\//.test(req.path)) hits.push(req.path); next(); });
    const hub = express.Router();
    app.use('/api/aihankapps/hub', hub);
    videos.mount(hub, { getPool: () => pool, secret: 'fake-only-secret-for-a-browser-test', version: '1', disabled: new Set(), isAdmin: async req => signedIn(req) });
    hub.get('/data', async (_req, res) => { reads.n++; res.json({ ...blank, inbox: { decisions: [], ...await inbox.readInbox((sql, v) => pool.query(sql, v), { now: Date.now(), appIds: new Set() }) },
        sources: { ...blank.sources, inbox: { ok: true, partial: [] } } }); });
    hub.get('/services', (_req, res) => res.json({ success: true, checkedAt: Date.now(), services: [] }));
    hub.post('/acks', express.json(), async (req, res) => res.json({ success: true, ack: await inbox.setAck(pool, req.body) }));
    app.use('/api', (_req, res) => res.status(503).json({ success: false }));
    app.use('/AiHankApps/hub', express.static(HUB_DIR));
    app.use(express.static(PUBLIC_DIR));
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { pool, note, reset, hits, reads, server, base: `http://127.0.0.1:${server.address().port}` };
}

/* global document, window, innerWidth, innerHeight */
const state = ref => {
    const card = document.querySelector(`[id="al-plan-${ref}"]`)?.closest('.al') || [...document.querySelectorAll('.al')].find(x => x.querySelector('.al-id-v')?.textContent === ref), v = card && card.querySelector('video');
    if (!v) return null;
    const r = v.getBoundingClientRect(), t = card.querySelector('textarea');
    return { t: v.currentTime, paused: v.paused, ended: v.ended, muted: v.muted, ready: v.readyState, same: v.__mark === 1, dur: v.duration, poster: !!v.poster, src: v.currentSrc, w: r.width, h: r.height, text: t && t.value,
        picked: card.querySelector('.al-opt[aria-pressed="true"]')?.dataset.v || null, err: card.querySelector('.al-film-err').textContent, over: document.documentElement.scrollWidth - innerWidth, vh: innerHeight };
};

async function walk(browser, env, s, bad) {
    const ok = (cond, what) => { if (!cond) bad.push(`${s.name}：${what}`); };
    await env.reset(); env.hits.length = 0;
    const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', isMobile: !!s.phone, hasTouch: !!s.phone, deviceScaleFactor: s.phone ? 2 : 1 });
    await context.addCookies([{ name: 'hub', value: 'ok', url: env.base }]);
    await context.route(u => !u.href.startsWith(env.base), r => r.abort());
    await context.addInitScript(m => { try { window.localStorage.setItem('eclaw-view-mode', m); } catch (e) { /* 空白頁不能存 */ } }, s.split ? 'split' : 'single');
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => bad.push(`${s.name}：程式錯誤 ${e.message}`));
    await page.clock.install();   // 之後可以把時鐘往前撥，讓自動更新真的發生
    await page.goto(env.base + '/AiHankApps/hub/#alerts');
    // 分割畫面：在右邊那一格做（左邊是同一套程式）
    let f = page;
    const pane = async () => { if (!s.split) return page; const el = await page.waitForSelector('#hub-split-pane'); const fr = await el.contentFrame(); await fr.waitForLoadState(); if (!/#alerts/.test(fr.url())) await fr.evaluate(() => { window.location.hash = 'alerts'; }); return fr; };
    f = await pane();
    const card = () => f.locator('.al', { has: f.locator(`#al-plan-${REF}`) });
    const see = () => f.evaluate(state, REF);
    await card().locator('video').waitFor();
    const shot = async n => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${WEBKIT ? 'webkit' : 'chrome'}-${s.w}${s.split ? '-split' : ''}-${n}.png`) }); };
    // 真的用滑鼠／手指按影片中間，不是叫程式播
    const play = async () => { await card().locator('video').evaluate(v => { v.__mark = 1; }); const box = card().locator('.al-film-go'); if (s.phone) await box.tap(); else await box.click(); };
    const minutes = async n => { for (let i = 0; i < n; i++) { await page.clock.fastForward(61000); await new Promise(r => setTimeout(r, 150)); } };
    const until = async (fn, what) => { for (let i = 0; i < 60; i++) { if (fn(await see())) return true; await new Promise(r => setTimeout(r, 100)); } ok(false, what + ' ' + JSON.stringify(await see())); return false; };

    await card().locator('video').evaluate(v => v.scrollIntoView({ block: 'center' }));
    await new Promise(r => setTimeout(r, 400));
    let v = await see();
    ok(env.hits.length && env.hits.every(p => /\/poster$/.test(p)), '還沒按播放就抓了影片');
    ok(v.poster && v.paused, '要有封面，而且不會自己播');
    ok(Math.abs((v.h - 84) / v.w - H / W) < 0.01, `影片比例不對 ${v.w}×${v.h}`);
    ok(v.h <= v.vh && v.over <= 1, `影片超出畫面：高 ${v.h}／${v.vh}，橫向 ${v.over}`);
    ok(await card().locator('.al-post p').innerText() === POST, '貼文文字跟原文不一樣');
    ok(await card().locator('.al-opt').count() === 2, '要有兩個選項按鈕');
    for (const b of await card().locator('.al-opt, .al-film-ack > .btn').all()) ok((await b.boundingBox()).height >= 56, '按鈕不到 56px');
    await shot('1-before');

    await play();
    await until(x => !x.paused && x.t > 0.3, '按了播放沒有播');
    ok(await card().locator('video').evaluate(x => x.controls), '播放後沒有進度條、暫停、全螢幕');
    ok(!(await see()).muted, '按了播放卻是靜音');
    ok(env.hits.some(p => !/\/poster$/.test(p)), '沒有用這個網址播');
    // 邊看邊打
    await card().locator('textarea').fill('12 秒的字太小\n最後再久一點');
    await card().locator('.al-opt', { hasText: '要改' }).click();
    await card().locator('.al-opt', { hasText: '要改' }).evaluate(b => b.blur());
    // 自動更新：伺服器多了一則警示，時鐘走 6 分鐘
    await env.note('human-film-test-new', '後來才有的警示', '新的一則');
    const clips = () => env.hits.filter(p => !/\/poster$/.test(p)).length, before = clips(), reads = env.reads.n, at = (await see()).t;
    await minutes(6);
    v = await see();
    ok(v && v.same && !v.paused && !v.ended && v.t >= at, '自動更新把播放中的影片打斷了 ' + JSON.stringify(v));
    ok(env.reads.n > reads, '自動更新沒有發生，這一段等於沒測');
    ok(clips() === before, '自動更新重新抓了影片');
    ok(v && v.text === '12 秒的字太小\n最後再久一點' && v.picked === 'B', '自動更新後評論或選項不見了');
    await shot('2-playing');
    // 暫停：停在原來的秒數；這時候才會換上新的警示，播放器還是同一個
    await card().locator('video').evaluate(x => x.pause());
    const paused = (await see()).t;
    await minutes(6);
    await f.locator('.al-id-v', { hasText: 'human-film-test-new' }).waitFor({ timeout: 10000 }).catch(() => ok(false, '暫停後，新的警示一直沒出現'));
    await new Promise(r => setTimeout(r, 1800));
    v = await see();
    ok(v.paused && v.same && Math.abs(v.t - paused) < 0.3, '重畫後沒有停在原來的地方 ' + JSON.stringify([paused, v]));
    ok(v.text === '12 秒的字太小\n最後再久一點' && v.picked === 'B', '重畫後評論或選項不見了');
    // 拖到最後（分段讀取）
    await card().locator('video').evaluate(x => { x.currentTime = x.duration - 0.4; return x.play(); });
    await until(x => x.ended, '拖到最後沒有播完');
    await card().locator('video').evaluate(x => x.scrollIntoView({ block: 'center' }));
    await shot('3-end');
    // 去別頁再回來、整頁重新整理：打到一半的都還在
    await f.evaluate(() => { window.location.hash = 'sources'; });
    await f.locator('.al-film').first().waitFor({ state: 'detached' });
    await f.evaluate(() => { window.location.hash = 'alerts'; });
    await card().locator('textarea').waitFor();
    v = await see();
    ok(v.text === '12 秒的字太小\n最後再久一點' && v.picked === 'B', '去別頁再回來，評論或選項不見了');
    await page.reload();
    f = await pane();
    await card().locator('textarea').waitFor();
    for (let i = 0; i < 30 && !(await see()).text; i++) { await page.clock.runFor(1000); await new Promise(r => setTimeout(r, 50)); }
    v = await see();
    ok(v.picked === 'B', '整頁重新整理後選項不見了');
    const kept = v.text;   // 身分還沒驗證前草稿只留記憶體（測試沒有開對話服務），所以這裡只在正式站驗；有回來就一定要一樣
    ok(!kept || kept === '12 秒的字太小\n最後再久一點', '整頁重新整理後評論變了');
    if (!kept) await card().locator('textarea').fill('12 秒的字太小\n最後再久一點');
    // Enter 是換行，不會送出去
    await card().locator('textarea').press('End'); await card().locator('textarea').press('Enter');
    ok((await env.pool.query('SELECT 1 FROM aihankapps_hub_acks')).rowCount === 0, '按 Enter 就送出去了');
    await card().locator('.al-film-ack').evaluate(x => x.scrollIntoView({ block: 'center' }));
    ok(await page.evaluate(() => Math.abs(document.querySelector('header.top').getBoundingClientRect().top)) < 2, '頂部列跑掉了');
    await shot('4-comment');
    await card().locator('[data-act="al-ack"]').click();
    await f.locator('.al-film').nth(1).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
    let acks = (await inbox.readInbox((sql, x) => env.pool.query(sql, x), { now: Date.now(), appIds: new Set() })).acks;
    ok(acks.length === 1 && acks[0].ref === REF && acks[0].plan === 'B，12 秒的字太小\n最後再久一點' && /^Hank 選 B/.test(acks[0].choice || ''), '讀回來的不是他送的 ' + JSON.stringify(acks));
    // 另一支：什麼都沒寫不能送；只寫評論可以送
    const two = f.locator('.al', { has: f.locator(`#al-plan-${OTHER}`) });
    let top = null;
    for (let i = 0; i < 40; i++) { top = await two.evaluate(x => x.getBoundingClientRect().top); if (top >= 0 && top < 200) break; await new Promise(r => setTimeout(r, 100)); }
    ok(top >= 0 && top < 200, '送出後沒有帶到下一支影片 ' + top);
    await two.locator('[data-act="al-ack"]').click();
    ok((await env.pool.query('SELECT 1 FROM aihankapps_hub_acks')).rowCount === 1, '什麼都沒寫也送出去了');
    ok(await two.locator('textarea').inputValue() === '', '上一支的評論跑到這一支');
    await two.locator('textarea').fill('只有評論'); await two.locator('[data-act="al-ack"]').click();
    for (let i = 0; i < 30 && acks.length < 2; i++) { await new Promise(r => setTimeout(r, 100)); acks = (await inbox.readInbox((sql, x) => env.pool.query(sql, x), { now: Date.now(), appIds: new Set() })).acks; }
    ok(acks.some(a => a.ref === OTHER && a.plan === '只有評論' && !a.choice), '只寫評論沒有送到');
    // 沒登入：網址打得開也拿不到
    const link = `/api/aihankapps/hub/alert-videos/${REF}/${(await env.pool.query('SELECT id FROM aihankapps_hub_alert_videos WHERE ref = $1', [REF])).rows[0].id}`;
    const out = await browser.newContext();
    for (const p of [link, link + '/poster', link.replace(/\/\d+$/, '')]) ok((await out.request.get(env.base + p)).status() === 401, '沒通行碼拿得到 ' + p);
    await out.close(); await context.close();
}

async function main() {
    const env = await setup(), bad = [];
    const exe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    const browser = WEBKIT ? await playwright.webkit.launch(process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE } : {}) : await playwright.chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
    try {
    for (const s of SIZES.filter(x => !process.env.FILM_ONLY || x.name.includes(process.env.FILM_ONLY))) {
        const mine = [];
        await walk(browser, env, s, mine).catch(e => mine.push(`${s.name}：走不下去 ${String(e.message).split('\n')[0]}`));
        console.log(`${s.name}：${mine.length ? '沒過 ' + mine.length + ' 項' : '通過'}`);
        bad.push(...mine);
    }
    }
    finally { await browser.close(); env.server.close(); await env.pool.end(); }
    if (bad.length) { console.log(`沒過 ${bad.length} 項：\n${bad.join('\n')}`); process.exitCode = 1; } else console.log('全部通過');
}
main().catch(e => { console.error(e); process.exit(1); });
