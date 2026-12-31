/* global describe, test, expect, jest */
'use strict';
// 看板卡 1344：Mac 工作排隊。假資料：三組都有、一組停了、一組讀不到、資料過期、排隊 0 與 30 件。
const fs = require('fs'), path = require('path'), express = require('express');
const request = require('./helpers/local-supertest');
const { openTab } = require('./helpers/mini-dom');
const ops = require('../../aihankapps-hub-ops'), mailbox = require('../../aihankapps-hub-mailbox');
const read = f => fs.readFileSync(path.join(__dirname, '../../aihankapps-hub', f), 'utf8');
const NOW = Date.parse('2026-12-29T17:00:00+08:00');
const queue30 = Array.from({ length: 30 }, (_, i) => ({ '順位': i + 1, '名稱': '排隊件 ' + (i + 1), '數量': '1 件', '誰': 'muse-1', '卡號': 1344, '為什麼在等': '等前一件' }));
const DATA = { v: 1, '時間': '2026-12-29T16:58:00+08:00',
    '電腦': { '忙不忙': '很忙', '記憶體可用': '8 GB', '負載': 39.2, '硬碟可用': '100 GB' },
    '組': [
        { '名稱': '錄音', '狀態': '正在做', '正在做': [{ '名稱': '錄一段旁白', '做到': 3, '共': 10, '單位': '張', '開始': '16:50', '預計完成': '', '誰': 'muse-1', '卡號': 1344, '說明': '' }], '排隊': queue30, '最近': [{ '時間': '16:40', '名稱': '上一段', '結果': '做完', '誰': 'muse-1' }] },
        { '名稱': '模擬器', '狀態': '停了', '正在做': [], '排隊': [], '最近': [] },
        { '名稱': '其他程式', '狀態': '讀不到', '正在做': [], '排隊': [], '最近': [] }] };

describe('看板卡 1344 server', () => {
    async function setup() {
        const data = [], secret = 'fake-only-jwt-secret-for-mac-tests', pool = { query: async (sql, args = []) => {
            sql = sql.replace(/\s+/g, ' ').trim();
            if (/^INSERT/.test(sql)) { const r = { id: data.length + 1, kind: args[0], payload: JSON.parse(args[1]), at: args[2] }; data.push(r); return { rows: [r] }; }
            if (/^SELECT/.test(sql)) return { rows: data.filter(r => r.kind === args[0]).slice(-50).reverse() };
            return { rows: [] };
        } };
        const app = express(), router = express.Router();
        ops.mount(router, { getPool: () => pool, secret, version: '1', isAdmin: async () => false, disabled: new Set(), now: () => NOW, log: { error: jest.fn() } });
        app.use('/h', router); const client = await request(app), as = a => ({ Authorization: 'Bearer ' + mailbox.passcode(secret, a, '1') });
        return { put: (b, a = 'console') => client.post('/h/ops/ingest/mac-queue').set(as(a)).send(b),
                 get: h => client.get('/h/ops/mac-queue').set(h || as('muse-3')) };
    }
    test('only the console writes; three groups, stopped, unreadable, queue 0 and 30', async () => {
        const { put, get } = await setup();
        await get({ Authorization: 'x' }).expect(401); expect((await get().expect(200)).body.mac).toBeNull();
        await put(DATA, 'muse-3').expect(403); await put(DATA).expect(201);
        await put({ ...DATA, '組': DATA['組'].slice(0, 2) }).expect(400);
        await put(JSON.parse(JSON.stringify(DATA).replace('錄一段旁白', '/Users/someone/file'))).expect(400);
        await put({ ...DATA, extra: 1 }).expect(400);
        await put(DATA).expect(201); // 內容一樣只補時間：不記成新動態
        expect((await get().expect(200)).body.mac['動態']).toHaveLength(1);
        const { mac } = (await get().expect(200)).body;
        expect(mac['組'].map(g => g['名稱'])).toEqual(['錄音', '模擬器', '其他程式']);
        expect(mac['組'][0]['排隊']).toHaveLength(30); expect(mac['組'][1]['排隊']).toHaveLength(0);
        expect(mac['組'][1]['狀態']).toBe('停了'); expect(mac['組'][2]['狀態']).toBe('讀不到');
        expect(mac['動態']).toHaveLength(1); expect(mac['動態'][0]['組'][0]['排隊']).toBe(30);
    });
});

describe('看板卡 1344 page', () => {
    // 看板卡 1359：新總覽是「現在需要處理什麼」，Mac 小卡不再出現在總覽，改走工作｜Mac 排隊 → #mac。
    // 小卡只在 #mac 讀到資料後才畫（進 #mac 才 load），總覽上它是藏著且空的；#mac 頁照常顯示全部。
    test('overview lines, stale is not idle, no estimate wording, card link', async () => {
        const tab = openTab({ ids: ['filters', 'view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, mac: { ...DATA, ingestedAt: NOW - 2 * 60000 } }) }),
            globals: { MutationObserver: class { observe() {} } } })
            .load(read('hub-mac.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const card = tab.document.body.querySelector('.mac-card') || tab.get('view').parentElement.querySelector('.mac-card');
        const page = tab.document.body.querySelector('.mac-page') || tab.get('view').parentElement.querySelector('.mac-page');
        // 總覽上小卡藏著（#1359 新總覽不放 Mac 小卡）；進 #mac 才讀資料畫頁面
        expect(card.hidden).toBe(true);
        expect(page.hidden).toBe(true);
        // 過期：超過 10 分鐘不顯示閒著
        const HubMac = tab.window.HubMac;
        expect(HubMac.stale({ ingestedAt: NOW - 11 * 60000 }, NOW)).toBe(true);
        expect(HubMac.line({ '名稱': '錄音', '狀態': '閒著', '正在做': [], '排隊': [] }, true)).not.toContain('閒著');
        // Mac 退回四點：總覽捲 600 進 #mac 從最上面 0、篩選列藏起來；
        // 瀏覽器返回與「回總覽」都回 600 差 0、篩選列再出現（小卡仍藏著）
        tab.get('filters').innerHTML = '<button>過去 30 天</button>'; // 主程式在總覽畫好的內容
        tab.window.scrollY = 600; tab.window.location.hash = '#mac';
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        expect(tab.window.scrollY).toBe(0);
        expect(tab.get('filters').hidden).toBe(true);
        expect(page.hidden).toBe(false); expect(card.hidden).toBe(true);
        expect(page.textContent).toContain('排隊 30 件'); expect(page.textContent).toContain('還估不出來');
        expect(page.textContent).toContain('看板卡 1344');
        expect(card.textContent).toContain('Mac 正在做什麼');
        expect(card.textContent).toContain('錄音：正在做「錄一段旁白」（3／10 張），後面還排 30 件');
        expect(card.textContent).toContain('模擬器：停了'); expect(card.textContent).toContain('其他程式：讀不到');
        tab.back(); // 瀏覽器返回
        expect(tab.window.scrollY).toBe(600);
        expect(tab.get('filters').hidden).toBe(false);
        expect(page.hidden).toBe(true); expect(card.hidden).toBe(true);
        tab.window.location.hash = '#mac'; expect(tab.window.scrollY).toBe(0);
        tab.window.location.hash = '#overview'; // 「回總覽」
        expect(tab.window.scrollY).toBe(600);
        expect(tab.get('filters').hidden).toBe(false);
        expect(page.hidden).toBe(true); expect(card.hidden).toBe(true);
        // Mac 12/30：看板、動態沒有篩選內容，離開總覽不可以打開篩選列（以前多一條 52 高的空白）
        tab.get('filters').innerHTML = ''; tab.window.location.hash = '#tasks';
        expect(tab.get('filters').hidden).toBe(true);
        tab.get('filters').innerHTML = '<button>過去 30 天</button>'; tab.window.location.hash = '#overview';
        expect(tab.get('filters').hidden).toBe(false);
        // 真瀏覽器：點「看全部排隊」後 hashchange 前已先捲走一列高（599→547），
        // 點擊當下記的位置要贏，返回差 0（Mac 連測 5 次差 52 退回）
        const go = card.querySelector('.mac-go');
        tab.window.scrollY = 599; tab.emit('click', { target: go });
        tab.window.scrollY = 547; tab.window.location.hash = '#mac';
        expect(tab.window.scrollY).toBe(0);
        tab.window.scrollY = 547; tab.back();
        expect(tab.window.scrollY).toBe(599);
        // 列距收緊、看板卡連結可點 44 不撐高整列；報告小卡看全部下空白收掉
        expect(read('hub-mac.css')).toContain('.mac-card-link{margin:-10px 0 -10px 10px;min-height:44px');
        expect(read('hub-mac.css')).toContain('.mac-row{border-left:6px solid #2e86c1;background:var(--soft,#f8f9fb);border-radius:10px;padding:6px 10px;margin-top:5px}');
        expect(read('hub-gap.css')).toContain('.gap-all,.gap-green{margin-top:4px}');
    });
    test('eta today, tomorrow, day after; overview and page both show it', async () => {
        const etaData = JSON.parse(JSON.stringify(DATA));
        etaData['組'][0]['正在做'][0]['預計完成'] = '2026-12-30T11:44:23+08:00';
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, mac: { ...etaData, ingestedAt: NOW - 2 * 60000 } }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-mac.js'));
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        expect(tab.window.HubMac.eta('2026-12-29T23:10:00+08:00', NOW)).toBe('23:10');
        expect(tab.window.HubMac.eta('2026-12-30T11:44:23+08:00', NOW)).toBe('明天 11:44');
        expect(tab.window.HubMac.eta('2026-12-31T11:44:23+08:00', NOW)).toBe('12/31 11:44');
        // 看板卡 1359：小卡與頁面都在進 #mac 後才畫；先進 #mac 再驗
        tab.window.location.hash = '#mac';
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const card = tab.get('view').querySelector('.mac-card') || tab.get('view').parentElement.querySelector('.mac-card');
        expect(card.textContent).toContain('預計完成 明天 11:44');
        const page = tab.document.body.querySelector('.mac-page') || tab.get('view').parentElement.querySelector('.mac-page');
        expect(page.textContent).toContain('預計完成：明天 11:44');
    });
});

describe('看板卡 1479 GitHub 正在錄的', () => {
    const run = (name, status) => ({ name, path: '.github/workflows/x.yml', run_started_at: '2026-12-31T17:50:00+08:00', html_url: 'https://github.com/o/r/actions/runs/1' });
    test('only recording runs listed, source state kept', async () => {
        const fetchImpl = async url => ({ ok: true, json: async () => ({ workflow_runs: url.includes('queued')
            ? [run('錄音佇列')] : [run('老師錄音'), run('backend ci')] }) });
        const out = await ops.githubRecording({ now: () => NOW + 61000, fetchImpl, env: { HUB_GITHUB_RECORDING_REPOS: 'o/r' } });
        expect(out.status).toBe('ok');
        expect(out.items.map(i => i.name)).toEqual(['老師錄音', '錄音佇列']);
        expect(out.items.map(i => i.state)).toEqual(['正在做', '排隊中']);
    });
    test('none is ok with empty items; failure is failed, not zero', async () => {
        const empty = await ops.githubRecording({ now: () => NOW + 122000, fetchImpl: async () => ({ ok: true, json: async () => ({ workflow_runs: [] }) }), env: { GITHUB_REPO: 'o/r' } });
        expect(empty).toMatchObject({ status: 'ok', items: [] });
        const bad = await ops.githubRecording({ now: () => NOW + 183000, fetchImpl: async () => ({ ok: false, status: 500 }), env: { GITHUB_REPO: 'o/r' } });
        expect(bad.status).toBe('failed');
        const none = await ops.githubRecording({ now: () => NOW + 244000, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), env: {} });
        expect(none.status).toBe('failed');
    });
    test('default includes chinesewords-web rec-trial (old code missed it); near misses excluded; 60s cache', async () => {
        // 假資料：未設 HUB_GITHUB_RECORDING_REPOS、只有 GITHUB_REPO，rec-trial 在 chinesewords-web 正在跑。
        // 舊版只看 GITHUB_REPO 且 regex 不含 rec-trial，會回 ok 空清單誤寫無；新版必須列出。
        const urls = [];
        const wf = (name, p) => ({ name, path: p, run_started_at: '2026-12-31T17:50:00+08:00', html_url: 'https://github.com/o/r/actions/runs/1' });
        const fetchImpl = async url => { urls.push(url);
            if (url.includes('/contents/rec/lines.jsonl')) return { ok: true, text: async () => '{"a":1}\n{"b":2}\n' };
            const runs = url.includes('/chinesewords-web/') && url.includes('in_progress')
                ? [wf('rec-trial', '.github/workflows/rec-trial.yml')]
                : url.includes('queued') ? [] : [wf('backend ci', '.github/workflows/ci.yml'), wf('rec-trialx', '.github/workflows/rec-trialx.yml'), wf('notes', '.github/workflows/rec-trial-notes.yml')];
            return { ok: true, json: async () => ({ workflow_runs: runs }) }; };
        const env = { GITHUB_REPO: 'o/EClaw' };
        const out = await ops.githubRecording({ now: () => NOW + 305000, fetchImpl, env });
        expect(out.status).toBe('ok');
        expect(out.items.map(i => i.name)).toEqual(['rec-trial']);
        expect(out.items[0]).toMatchObject({ repo: 'chinesewords-web', state: '正在做', progress: '讀不到', totalLines: 2 });
        expect(urls.some(u => u.includes('/repos/o/chinesewords-web/actions/runs'))).toBe(true);
        const calls = urls.length;
        await ops.githubRecording({ now: () => NOW + 305000 + 30000, fetchImpl, env });
        expect(urls.length).toBe(calls); // 60 秒快取內不重讀 GitHub
        await ops.githubRecording({ now: () => NOW + 305000 + 61000, fetchImpl, env });
        expect(urls.length).toBeGreaterThan(calls);
    });
    test('HUB_GITHUB_RECORDING_REPOS overrides the default repo list', async () => {
        const urls = [];
        const fetchImpl = async url => { urls.push(url); return { ok: true, json: async () => ({ workflow_runs: [] }) }; };
        const out = await ops.githubRecording({ now: () => NOW + 427000, fetchImpl,
            env: { GITHUB_REPO: 'o/EClaw', HUB_GITHUB_RECORDING_REPOS: 'o/only, o/extra' } });
        expect(out).toMatchObject({ status: 'ok', items: [] });
        expect(urls.every(u => u.includes('/repos/o/only/') || u.includes('/repos/o/extra/'))).toBe(true);
        expect(urls.some(u => u.includes('chinesewords-web'))).toBe(false);
    });
    test('page shows Mac and GitHub separately, none and failed wording', async () => {
        const tab = openTab({ ids: ['view'], now: () => NOW,
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, mac: { ...DATA, ingestedAt: NOW - 60000 },
                githubRecording: { status: 'ok', items: [{ name: 'rec-trial', repo: 'chinesewords-web', state: '正在做', startedAt: '2026-12-31T16:50:00+08:00', progress: '讀不到', totalLines: 2 }] } }) }),
            globals: { MutationObserver: class { observe() {} } } }).load(read('hub-mac.js'));
        tab.window.location.hash = '#mac';
        for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
        const page = tab.document.body.querySelector('.mac-page') || tab.get('view').parentElement.querySelector('.mac-page');
        expect(page.textContent).toContain('正在做（Mac） 1 件');
        expect(page.textContent).toContain('GitHub：正在做 1 件');
        expect(page.textContent).toContain('rec-trial');
        expect(page.textContent).toContain('清單共 2 句');
        expect(page.textContent).toContain('錄到第幾句：讀不到');
        expect(tab.window.HubMac.githubLine()).toContain('正在做 1 件');
        tab.window.HubMac.set({ ...DATA, ingestedAt: NOW - 60000 }, { status: 'ok', items: [] });
        expect(tab.window.HubMac.githubLine()).toContain('無正在錄的');
        tab.window.HubMac.set({ ...DATA, ingestedAt: NOW - 60000 }, { status: 'failed', items: [] });
        expect(tab.window.HubMac.githubLine()).toContain('讀取失敗');
    });
});
