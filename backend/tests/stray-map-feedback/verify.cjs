'use strict';
// Isolated PostgreSQL + HTTP + real Hub data-layer + browser. No production endpoints.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { test } = require('node:test');
const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const { chromium } = require('playwright');
const intake = require('../../stray-map-feedback');
const inbox = require('../../aihankapps-hub-inbox');
const evidenceDir = process.env.STRAY_FEEDBACK_EVIDENCE || '/tmp';
const pool = new Pool({ host:'127.0.0.1', port:Number(process.env.STRAY_FEEDBACK_TEST_PG_PORT), user:'postgres', database:'postgres' });
const fixture = () => ({ id:crypto.randomUUID(), category:'feature', message:'合成測試：建議增加篩選功能。' });

test('synthetic feedback through PostgreSQL, protected Hub and browser', async t => {
    assert(process.env.STRAY_FEEDBACK_TEST_PG_PORT, 'isolated PostgreSQL port required');
    fs.mkdirSync(evidenceDir, { recursive: true });
    await inbox.prepare(pool);
    const app = express();
    // Allow localhost browser's origin only in this isolated harness; production router remains unchanged.
    app.use('/api/aihankapps/stray-map/feedback', (req,_res,next) => { if (req.get('origin') === 'http://127.0.0.1:' + server.address().port) req.headers.origin = 'https://eclawbot.com'; next(); }, intake.createRouter({ getPool:() => pool, isReady:() => true }));
    app.get('/synthetic-hub', async (req,res) => { if (req.get('authorization') !== 'test-admin') return res.status(403).json({success:false}); res.set('Cache-Control','private, no-store'); res.json(await inbox.readInbox(pool.query.bind(pool), { appIds:new Set(['stray-map']) })); });
    app.use('/settings', express.static(path.join(__dirname,'../../public/AiHankApps/stray-map-settings')));
    app.use('/stray-map-i18n', express.static(path.join(__dirname,'../../public/AiHankApps/stray-map-i18n')));
    const server = await new Promise(resolve => { const x=app.listen(0,'127.0.0.1',()=>resolve(x)); });
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        let accepted;
        await t.test('write, replay and content conflict retain one row', async () => {
            const f = fixture();
            const a = await request(app).post('/api/aihankapps/stray-map/feedback').send(f);
            const b = await request(app).post('/api/aihankapps/stray-map/feedback').send(f);
            const c = await request(app).post('/api/aihankapps/stray-map/feedback').send({...f,message:'不同的合成測試內容'});
            assert.equal(a.status,201); assert.equal(b.status,200); assert.equal(c.status,409);
            assert.equal(a.body.id,b.body.id); assert.equal(a.body.createdAt,b.body.createdAt); assert.equal(b.body.duplicate,true);
            assert.equal((await pool.query('SELECT count(*)::int AS n FROM aihankapps_hub_feedback WHERE ext_id=$1',[f.id])).rows[0].n,1);
            assert(!JSON.stringify(a.body).includes(f.message)); accepted=f;
        });
        await t.test('concurrent retry has a single persistent receipt', async () => {
            const f=fixture(); const [a,b]=await Promise.all([intake.save(pool,f),intake.save(pool,f)]);
            assert.equal(a.id,b.id); assert.equal(a.createdAt,b.createdAt); assert.deepEqual([a.duplicate,b.duplicate].sort(),[false,true]);
            assert.equal((await pool.query('SELECT count(*)::int AS n FROM aihankapps_hub_feedback WHERE ext_id=$1',[f.id])).rows[0].n,1);
        });
        await t.test('actual inbox and Hub rules show only authenticated feedback alert', async () => {
            assert.equal((await request(app).get('/synthetic-hub')).status,403);
            assert.equal((await request(app).get('/api/aihankapps/stray-map/feedback')).status,404);
            const r = await request(app).get('/synthetic-hub').set('authorization','test-admin'); assert.equal(r.status,200); assert.match(r.headers['cache-control'],/no-store/);
            const f = r.body.feedback.find(x=>x.ref==='fb-stray-map-web-'+accepted.id); assert.equal(f.text,accepted.message); assert.equal(f.app,'stray-map');
            const hub = { success:true, generatedAt:Date.now(), today:new Date().toISOString().slice(0,10), daily:{start:'2026-01-01',series:{}}, apps:[{id:'stray-map',name:'浪浪地圖',platforms:[]}], inbox:r.body };
            const sandbox = { window:{}, fetch:async url => url.includes('/hub/data') ? {ok:true,json:async()=>hub} : {ok:false,status:404,json:async()=>({})}, encodeURIComponent, Date };
            vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../aihankapps-hub/hub-data.js'),'utf8'), sandbox);
            await sandbox.window.HubData.load();
            const alert = sandbox.window.HubData.ALERTS.find(x=>x.ref===f.ref); assert(alert); assert.equal(alert.quote,accepted.message); assert.equal(alert.sev,'warn'); assert.equal(sandbox.window.HubData.mutable(alert),false);
            assert.throws(()=>inbox.validateMute({type:'feedback-stray-map-web',label:'x'}), /MUTE_TYPE/);
        });
        await t.test('boundary, privacy, origin and storage outage fail closed', async () => {
            for (const message of ['x','a'.repeat(1201),'請寄信至 abc@example.com','請電 0912-345-678','請看 https://example.com','\u0000not allowed']) assert.equal(intake.valid({...fixture(),message}),false);
            assert.equal((await request(app).post('/api/aihankapps/stray-map/feedback').set('Origin','https://evil.example').send(fixture())).status,403);
            assert.equal((await request(app).post('/api/aihankapps/stray-map/feedback').send({...fixture(),reporter:'private'})).status,400);
            const broken=express(); broken.use('/feedback',intake.createRouter({getPool:()=>({query:async()=>{throw Error('secret database detail');}}),isReady:()=>true}));
            const r=await request(broken).post('/feedback').send(fixture()); assert.equal(r.status,503); assert(!JSON.stringify(r.body).includes('secret'));
        });
        await t.test('desktop/mobile and five locale render, successful synthetic browser submission', async () => {
            const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
            try {
                for (const width of [390,1280]) {
                    const page=await browser.newPage({viewport:{width,height:850}}); await page.goto(base+'/settings/');
                    assert.equal(await page.locator('h1').textContent(),'設定'); assert.equal(await page.locator('body').evaluate(e=>e.scrollWidth <= window.innerWidth),true);
                    assert.match(await page.locator('body').innerText(),/目前資金：0 元（截至 2026\/12\/4）/); assert.doesNotMatch(await page.locator('body').innerText(),/待確認/);
                    await page.screenshot({path:path.join(evidenceDir,'stray-feedback-synthetic-'+width+'.png'),fullPage:true});
                    if(width===390) { await page.selectOption('#sm-feedback-category','feature'); await page.fill('#sm-feedback-message','合成測試：建議改善地圖文字。'); await page.click('button[type=submit]'); await page.getByRole('status').getByText('已收到，謝謝你的回饋。').waitFor(); }
                    await page.close();
                }
                const recovery=await browser.newPage({viewport:{width:390,height:850}}); await recovery.goto(base+'/settings/');
                const calls=[];
                await recovery.route('**/api/aihankapps/stray-map/feedback', route=>{calls.push(route.request().postData()); return route.abort();});
                await recovery.fill('#sm-feedback-message','合成測試：斷線時保留回饋內容。'); await recovery.click('button[type=submit]');
                await recovery.getByRole('status').getByText('目前連不上，保留此頁將自動繼續送出。').waitFor();
                await recovery.unroute('**/api/aihankapps/stray-map/feedback');
                await recovery.getByRole('status').getByText('已收到，謝謝你的回饋。').waitFor({timeout:10000});
                assert.equal(calls.length,1); await recovery.close();
                const page=await browser.newPage(); await page.goto(base+'/settings/');
                for (const [lang,expected] of [['en','Settings'],['zh-CN','设置'],['ja','設定'],['ko','설정'],['zh-TW','設定']]) {
                    const title=await page.evaluate(lang=>{const d=document.createElement('div');document.body.append(d);const x=window.StrayMapSettings.mount(d,{language:lang});const text=d.querySelector('h1').textContent;x.destroy();d.remove();return text;},lang); assert.equal(title,expected);
                }
                await page.close();
                const unsent=await browser.newPage(); await unsent.goto(base+'/settings/');
                await unsent.locator('#sm-feedback-message').click();
                await unsent.locator('#sm-feedback-message').fill('尚未送出的合成回饋內容');
                // The back link steps through history, so the page itself asks; leaving the document is caught by the browser.
                const asked=new Promise(resolve => unsent.once('dialog', async dialog => {
                    assert.equal(dialog.type(),'confirm'); assert.equal(dialog.message(),'回饋尚未送出，確定要離開嗎？'); await dialog.dismiss(); resolve();
                }));
                await unsent.getByRole('link',{name:'返回浪浪地圖'}).click(); await asked;
                await unsent.waitForURL(/\/settings\/$/);
                assert.equal(await unsent.locator('#sm-feedback-message').inputValue(),'尚未送出的合成回饋內容');
                const warned=new Promise(resolve => unsent.once('dialog', async dialog => {
                    assert.equal(dialog.type(),'beforeunload'); await dialog.dismiss(); resolve();
                }));
                void unsent.reload().catch(() => {}); await warned;
                assert.equal(await unsent.locator('#sm-feedback-message').inputValue(),'尚未送出的合成回饋內容');
                await unsent.locator('#sm-feedback-message').fill(''); await unsent.close();
            } finally { await browser.close(); }
        });
        await t.test('rate limit bounds anonymous submissions', async () => {
            const limited=express(); limited.use('/feedback',intake.createRouter({getPool:()=>pool,isReady:()=>true}));
            for(let i=0;i<8;i++) assert.equal((await request(limited).post('/feedback').send(fixture())).status,201);
            assert.equal((await request(limited).post('/feedback').send(fixture())).status,429);
        });
    } finally { await new Promise(resolve=>server.close(resolve)); await pool.end(); }
});
