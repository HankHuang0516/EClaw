/* Local-only screenshot fixture: browser and real read handlers, synthetic rows, no database. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const backend = path.resolve(__dirname, '../../../../backend');
const fromBackend = createRequire(path.join(backend, 'package.json'));
const express = fromBackend('express');
const { mount, decideTransition, SCHEMA } = fromBackend('./aihankapps-hub-tasks');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const now = Date.parse('2026-12-14T08:30:00Z');
const minute = 60_000;
const rows = [];
const merge = 'a1b2'.repeat(10);
const pr = id => 'https://github.com/qa-example/mock-project/pull/' + id;

// Build synthetic SQL rows and append a real state-machine result for each transition.
function task(id, title, kind, priority, requirements, acceptance, owner, steps, age) {
    const finalAt = now - age * minute;
    const start = finalAt - steps.length * 12 * minute;
    let row = { id, title, requirements, acceptance, kind, priority, repo:kind === 'code' ? 'qa-example/mock-project' : null,
        status:'open', claimed_by:null, coder:null, created_by:'commander', created_at:start, updated_at:start,
        pr_urls:[], merge_sha:null, evidence:null, blocked_from:null, blocked_by:null, blocked_reason:null };
    const events = [{ task_id:id, actor:'commander', from_status:null, to_status:'open', note:'建立示範任務', at:start }];
    for (const [i,[to, actor, extra = {}]] of steps.entries()) {
        const from = row.status;
        if (to === 'claimed') {
            assert.equal(from, 'open');
            row = { ...row, status:to, claimed_by:owner };
        } else if (to !== 'note') {
            row = decideTransition(row, actor, { to, ...extra }).next;
            if (to === 'blocked') row.blocked_reason = extra.note;
        }
        const at = start + (i + 1) * 12 * minute;
        row.updated_at = at;
        events.push({ task_id:id, actor, from_status:from, to_status:row.status, note:extra.note || null, at });
    }
    rows.push({ ...row, last_event_at:finalAt, events });
}
const claim = n => ['claimed','muse-' + n];
const code = n => ['coding','muse-' + n,{note:'交給 Dot 實作'}];
const review = n => ['reviewing','dot',{prUrl:pr(n),note:'送出 PR #' + n + ' 供審查'}];
const verify = n => ['verifying','muse-' + n,{mergeSha:merge,note:'審查通過，已合併並開始驗證'}];
const done = (n,evidence) => ['awaiting_acceptance','muse-' + n,{evidence,note:'附上驗證證據，送總指揮驗收'}];
task(101,'整理匯入失敗清單','ops','P1','找出本週未匯入的三筆假紀錄。','列出失敗原因及處理順序。',null,[],28);
task(102,'檢查通知文字','verify','P3','逐一查看三種通知的繁中內容。','各留一張畫面，確認沒有英文代碼。',null,[],143);
task(103,'整理客服交接','ops','P2','彙整待回覆的測試對話。','交接含處理人與下一步，不附個資。','muse-3',[claim(3)],24);
task(104,'改善報表日期選擇','code','P0','讓日期欄在 390px 也能完整操作。','選日期、清除日期各實跑一次。','muse-4',[claim(4),code(4)],12);
task(105,'補齊寄送規則例子','other','P3','補上取消和逾時兩種示例。','兩組示例都能與操作說明對照。','muse-5',[claim(5)],401);
task(106,'修正清單排序','code','P1','同日期的項目依編號穩定排序。','用六筆同日期資料核對兩次結果。','muse-6',[claim(6),code(6),review(47)],43);
task(107,'複核匯出摘要','code','P2','摘要只列本次匯出的資料。','下載假報表並逐筆比對畫面。','muse-7',[claim(7),code(7),review(46),verify(7)],31);
task(108,'檢查測試機連線','verify','P1','確認測試環境能讀取活動紀錄。','能完整讀完五筆且附畫面證據。','muse-8',[claim(8),['blocked','muse-8',{note:'測試機尚未開機'}]],65);
task(109,'確認首次登入指引','code','P1','第一次登入時顯示操作指引；關閉後不再彈出。','390px 和 1440px 各驗一次首次顯示、關閉與重新整理。','muse-9',[
    claim(9),code(9),['note','dot',{note:'初版完成，正在檢查窄版。'}],review(48),verify(9),
    ['note','muse-9',{note:'手機和桌機都已驗證。'}],done(9,'四項假資料檢查通過。重新整理後沒有再次彈出。')
],18);
task(110,'驗收下載說明','verify','P2','確認下載頁的操作步驟和實際畫面相同。','以一個假檔案走完下載流程。','muse-10',[claim(10),done(10,'假檔案下載完成。'),['accepted','commander']],88);
task(111,'舊版清單核對','verify','P3','比對舊版兩欄的先後。','確認順序與文件相同。','muse-1',[claim(1),done(1,'順序一致。'),['accepted','commander']],9*1440);
task(112,'已撤回的練習','other','P3','重寫練習題的前言。','用一段文字說明用途。',null,[['cancelled','commander']],99);

const app = express();
const prepareSql = new Set(['BEGIN','COMMIT','ROLLBACK','SELECT pg_advisory_xact_lock(29424729)',...SCHEMA]);
const pool = {
    connect: async () => ({ query: async sql => { assert.ok(prepareSql.has(sql)); return {rows:[]}; }, release() {} }),
    query: async (sql, args) => {
        if (sql.includes('json_agg')) return {rows:rows.filter(r => r.id === args[0])};
        assert.ok(sql.includes('ORDER BY CASE t.priority'));
        return {rows:[...rows].sort((a,b) => a.priority.localeCompare(b.priority) || b.updated_at-a.updated_at || b.id-a.id)};
    }
};
const api = express.Router();
mount(api, { getPool:()=>pool, isAdmin:()=>true, now:()=>now });
app.use('/api/aihankapps/hub', (req,res,next)=>req.method === 'GET' ? next() : res.sendStatus(405), api);
const assets = path.join(backend,'aihankapps-hub');
app.get('/', (_req,res) => res.type('html').send(fs.readFileSync(path.join(assets,'index.html'),'utf8')
    .replace(/<link[^>]+https:\/\/fonts\.[^>]+>\s*/g,'')
    .replace(/<script src="[^"]+"><\/script>\s*/g,'')
    .replace('<div class="nav" id="nav"></div>','<div class="nav" id="nav"><button class="btn" type="button" aria-current="page">任務看板</button></div>')
    .replace('</body>', '<script src="hub-tasks.js"></script><script>window.HubTasks.mount(document.querySelector("#view"));</script></body>')));
app.use(express.static(assets));

async function run(server) {
    const base = 'http://127.0.0.1:' + server.address().port;
    const get = p => fetch(base + '/api/aihankapps/hub/tasks' + p).then(r=>r.json());
    const list = (await get('')).tasks;
    const reviewTask = await get('/109');
    assert.deepEqual(reviewTask.events.map(e=>e.toStatus), ['open','claimed','coding','coding','reviewing','verifying','verifying','awaiting_acceptance']);
    assert.equal(new Set(list.map(t=>t.requirements)).size, rows.length);
    assert.equal(new Set(list.map(t=>t.acceptance)).size, rows.length);
    assert.equal(list.find(t=>t.id===103).waitingFor,'muse-3');
    assert.equal(list.find(t=>t.id===104).waitingFor,'dot');
    assert.equal(list.find(t=>t.id===108).waitingFor,'muse-8');
    assert.equal(list.find(t=>t.id===109).waitingFor,'commander');
    assert.equal(list.find(t=>t.id===110).waitingFor,null);
    const browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox'] });
    const output = process.env.BOARD_SHOTS || __dirname;
    const mockTerminal = async page => page.route('**/api/aihankapps/hub/tasks',async route => {
        const response = await route.fetch();
        const payload = await response.json();
        for (const t of payload.tasks) if (['accepted','cancelled'].includes(t.status)) t.waitingFor = 'muse-2';
        await route.fulfill({response,json:payload});
    });
    const wait = page => page.getByText('顯示 10 件任務',{exact:true}).waitFor();
    async function opened(width,height) {
        const page = await browser.newPage({viewport:{width,height},locale:'zh-TW',timezoneId:'Asia/Taipei'});
        await page.route('**/*', route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
        await page.clock.install({time:new Date(now)});
        await page.goto(base);
        await wait(page);
        await page.evaluate(()=>document.fonts.ready);
        return page;
    }
    const shot = (page,name) => page.screenshot({path:path.join(output,'task-board-'+name+'.png'),fullPage:true,animations:'disabled'});
    try {
        const desktop = await opened(1440,1260);
        assert.equal(await desktop.locator('.task-board-column:visible').count(),7);
        assert.equal(await desktop.locator('.task-board-card.is-stale').count(),1);
        assert.equal(await desktop.locator('.task-board-card.is-blocked').count(),1);
        await shot(desktop,'1440');
        await desktop.setViewportSize({width:1440,height:1600});
        await desktop.getByRole('button',{name:'確認首次登入指引'}).click();
        await desktop.getByText('確認首次登入指引',{exact:false}).last().waitFor();
        const detail = desktop.locator('.task-drawer[open]');
        await detail.getByRole('button',{name:'驗收結案'}).waitFor();
        assert.equal(await detail.locator('.task-history li').count(),8);
        assert.equal(await detail.locator('.task-history .is-comment').count(),2);
        assert.ok(await detail.getByRole('button',{name:'驗收結案'}).evaluate(el=>el.getBoundingClientRect().bottom <= innerHeight));
        await shot(desktop,'1440-detail');
        await detail.getByRole('button',{name:'關閉'}).click();
        await desktop.setViewportSize({width:1440,height:1050});
        await desktop.getByRole('button',{name:'＋ 新任務'}).click();
        await desktop.getByLabel('標題',{exact:true}).fill('整理下週驗證項目');
        await desktop.getByLabel('需求',{exact:true}).fill('整理三個必測情境，列出測試資料。');
        await desktop.getByLabel('完成條件',{exact:true}).fill('每個情境附一個預期結果。');
        await shot(desktop,'1440-new'); // draft only; never submit
        const mobile = await opened(390,844);
        await mobile.getByRole('button',{name:'寫程式中 1'}).click();
        assert.equal(await mobile.locator('.task-board-column:visible').count(),1);
        await shot(mobile,'390-coding');
        await mobile.setViewportSize({width:390,height:1780});
        await mobile.getByRole('button',{name:'等驗收 1'}).click();
        await mobile.getByRole('button',{name:'確認首次登入指引'}).click();
        await mobile.locator('.task-drawer').getByText('附上驗證證據，送總指揮驗收').waitFor();
        assert.ok(await mobile.locator('.task-drawer').getByRole('button',{name:'驗收結案'}).evaluate(el=>el.getBoundingClientRect().bottom <= innerHeight));
        await shot(mobile,'390-detail');

        const fallback = await opened(768,900);
        await mockTerminal(fallback);
        await fallback.reload();
        await wait(fallback);
        await fallback.getByLabel('顯示已取消').check();
        assert.equal(await fallback.locator('[data-status="accepted"] .task-wait,[data-status="cancelled"] .task-wait').count(),0);
        await fallback.getByRole('button',{name:'整理客服交接'}).click();
        await fallback.locator('.task-drawer').getByText('完成條件',{exact:true}).waitFor();
        assert.equal(await fallback.locator('.task-drawer').getByText(/合併版本|程式庫|驗證證據|未提供/).count(),0);
        console.log('PASS: real read handlers; 10 visible tasks at both widths; full #109 history; terminal and empty-field guards; 5 screenshots.');
    } finally { await browser.close(); }
}
const server = app.listen(0,'127.0.0.1',()=>run(server).catch(error=>{
    console.error(error);
    process.exitCode = 1;
}).finally(()=>server.close()));
