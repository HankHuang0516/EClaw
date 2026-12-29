'use strict';
// 看板 #1331（Hank #631）：管理中樞的版面守門，用真的瀏覽器量。
// 每個分頁 × 單頁／雙頁 × 多種寬度：頂部列只有一條、標籤全部看得到也點得到、兩格都能捲到底、沒有橫向溢出。
// 只用本機的空白資料，不連正式站。
// 看板 #1359：導覽改五分區（總覽／工作／監控／應用／更多），手機底部固定五入口，
// 桌面左欄五入口。標籤數 9→5，手機量底部導覽（.bottom-nav），不再量隱藏的 #nav。
//   node tests/browser/aihankapps-hub-layout.cjs [中樞畫面資料夾]     （不給就量目前這一份）
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { createData } = require('../../aihankapps-hub');

const ROOT = path.join(__dirname, '..', '..');
const HUB_DIR = path.resolve(process.argv[2] || path.join(ROOT, 'aihankapps-hub'));
const PUBLIC_DIR = path.join(ROOT, 'public');
// 五分區＋舊子頁＋新增子頁（#1359）：分區頁與子頁都要量，導覽在每一頁都是同一組五入口。
const VIEWS = ['overview', 'work', 'monitor', 'apps-zone', 'more', 'live', 'agents', 'tasks', 'kpi', 'apps', 'app-wishlist', 'alerts', 'sources', 'coop-admin', 'kids', 'videos', 'accounts', 'gap', 'inbox', 'mac'];
const TABS = 5;
// 1733 是 1907 寬的視窗放大到 110%（Hank 回報時的大小）
const SIZES = [
    { w: 1280, h: 800 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 },
    { w: 1200, h: 800, split: true }, { w: 1280, h: 800, split: true }, { w: 1440, h: 900, split: true },
    { w: 1733, h: 778, split: true }, { w: 1920, h: 1080, split: true },
    { w: 768, h: 1024 }, { w: 390, h: 844, phone: true }, { w: 360, h: 740, phone: true },
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };

async function blankData() {
    const pool = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    const warn = console.warn, error = console.error;
    console.warn = console.error = () => {};   // 空資料庫會印一串「讀不到」，跟版面無關
    try {
        return JSON.stringify(await createData({ getPool: () => pool, getAuthPool: () => pool, isReady: () => true, portfolioDir: path.join(PUBLIC_DIR, 'AiHankApps') }).load());
    } finally { console.warn = warn; console.error = error; }
}

function serve(data) {
    const inside = (dir, rel) => { const f = path.join(dir, rel); return f.startsWith(dir + path.sep) ? f : null; };
    const server = http.createServer((req, res) => {
        const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body); };
        if (p === '/api/aihankapps/hub/data') return json(200, data);
        if (p.startsWith('/api/')) return json(503, '{"success":false}');
        const file = p.startsWith('/AiHankApps/hub/') ? inside(HUB_DIR, p.slice('/AiHankApps/hub/'.length) || 'index.html') : inside(PUBLIC_DIR, p);
        try { const b = fs.readFileSync(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

/* global document, window, innerWidth, innerHeight, getComputedStyle, scrollTo */
// 看板 #1359：手機／桌面用 frame 自己的寬度判斷，不用外層傳進來的 phone。
// 雙頁右格是 iframe、寬約 600px，走手機版底部導覽；外層是桌面寬、不能用外層的 phone 來量右格。
function measure() {
    const phone = window.innerWidth <= 900;
    const shown = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const hits = e => {   // 四個邊都在畫面裡，而且上面沒有別的東西蓋住
        const r = e.getBoundingClientRect();
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) return false;
        const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
        return [[r.left + 4, cy], [r.right - 4, cy], [cx, r.top + 3], [cx, r.bottom - 3]].every(([x, y]) => { const t = document.elementFromPoint(x, y); return t && e.contains(t); });
    };
    scrollTo(0, 0);
    // 看板 #1359：手機量底部固定導覽（.bottom-nav），桌面量左欄（#nav）。兩邊都是同一組五入口。
    const sel = phone ? '.bottom-nav a.bn-i' : '#nav a.nav-i';
    const tabs = [...document.querySelectorAll(sel)];
    const hidden = tabs.filter(e => !hits(e)).map(e => e.innerText.replace(/\s+/g, ''));
    // 手機用手指滑：每一顆滑過去都要點得到（底部導覽五顆都看得到，不用滑）
    const swipe = tabs.filter(e => { e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return !hits(e); }).map(e => e.innerText.replace(/\s+/g, ''));
    const nav = document.querySelector('#nav');
    if (nav) nav.scrollLeft = 0;
    scrollTo(0, 1e7);
    const foot = document.querySelector('.foot').getBoundingClientRect(), bar = document.querySelector('#hub293-nav');
    const end = foot.height > 0 && foot.bottom <= innerHeight - (bar && shown(bar) ? bar.offsetHeight : 0) + 1;
    scrollTo(0, 0);
    return { phone, headers: [...document.querySelectorAll('header.top')].filter(shown).length, tabs: tabs.length, hidden, swipe, end, over: document.documentElement.scrollWidth - window.innerWidth };
}
function paneBox() {
    return [0, 1e7].map(y => { scrollTo(0, y); const r = document.querySelector('#hub-split-pane').getBoundingClientRect(); const gap = Math.round(innerHeight - r.bottom); scrollTo(0, 0); return gap; });
}

async function main() {
    const server = await serve(await blankData()), base = `http://127.0.0.1:${server.address().port}/AiHankApps/hub/`;
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
    const bad = [];
    for (const s of SIZES) {
        const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', isMobile: !!s.phone, hasTouch: !!s.phone });
        await context.route(u => !u.href.startsWith('http://127.0.0.1:'), r => r.abort());   // 不連外
        await context.addInitScript(m => { try { window.localStorage.setItem('eclaw-view-mode', m); } catch (e) { /* 空白頁不能存 */ } }, s.split ? 'split' : 'single');
        const page = await context.newPage(), name = `${s.w} ${s.split ? '雙頁' : '單頁'}`;
        page.on('pageerror', e => bad.push(`${name} 程式錯誤：${e.message}`));
        let least = TABS;
        for (const v of VIEWS) {
            await page.goto('about:blank');
            await page.goto(`${base}#${v}`, { waitUntil: 'load' });
            await page.waitForSelector(s.phone ? '.bottom-nav a.bn-i' : '#nav a.nav-i', { state: 'attached' });
            const panes = [['左', page]];
            if (s.split) {
                const frame = await (await page.waitForSelector('#hub-split-pane')).contentFrame();
                await frame.waitForSelector('#nav a.nav-i', { state: 'attached' });
                panes.push(['右', frame]);
            }
            await page.waitForTimeout(250);
            let headers = 0;
            for (const [side, f] of panes) {
                const m = await f.evaluate(measure), at = `${name}${s.split ? side : ''} #${v}`, hidden = (s.phone || (side === '右' && m.phone)) ? m.swipe : m.hidden;
                headers += m.headers;
                least = Math.min(least, m.tabs - hidden.length);
                if (m.tabs !== TABS || hidden.length) bad.push(`${at} 標籤 ${m.tabs - hidden.length}/${TABS}，看不到：${hidden.join('、')}`);
                if (!m.end) bad.push(`${at} 捲不到底`);
                if (m.over > 1) bad.push(`${at} 橫向超出 ${m.over}px`);
            }
            if (headers !== 1) bad.push(`${name} #${v} 頂部列 ${headers} 條`);
            if (s.split && (await page.evaluate(paneBox)).some(g => Math.abs(g) > 1)) bad.push(`${name} #${v} 右格底部沒有貼齊畫面`);
        }
        console.log(`${name}：${VIEWS.length} 個分頁，標籤${s.phone ? '（可滑動）' : ''}最少看得到 ${least}/${TABS}`);
        await context.close();
    }
    await browser.close();
    server.close();
    if (bad.length) { console.log(`沒過 ${bad.length} 項：\n${bad.slice(0, 40).join('\n')}`); process.exitCode = 1; } else console.log('全部通過');
}
main().catch(e => { console.error(e); process.exit(1); });
