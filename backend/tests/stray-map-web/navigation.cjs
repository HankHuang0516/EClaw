'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const evidence = process.env.STRAY_NAV_EVIDENCE_DIR;
if (evidence) { if (!path.isAbsolute(evidence)) throw Error('Evidence path must be absolute'); fs.mkdirSync(evidence,{recursive:true}); }
const express = require('express');
const { chromium } = require('playwright');
const app = express();
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;
const future = new Date(Date.now() + 3600000).toISOString();
const data = Array.from({length: 70}, (_, i) => ({id:id(i+1), title:`合成貓 ${i+1}`, description:'合成資料', locale:'zh-TW', animalKind:'CAT', type:'FOUND', observation:{precision:'DATE',value:'2026-12-01'}, location:{countryCode:'TW', regionCode:'TW-TPE', coordinates:null}, source:{label:'合成來源',reference:`CASE-${i+1}`}, photo:{url:`/external-intake/v1/photo-media/${id(i+1)}`}, visibleUntil:future}));
app.use(express.json());
let feedback = 'success', submissions = 0;
app.get('/api/aihankapps/stray-map/cards', (req, res) => {
    const start = req.query.cursor ? data.findIndex(x => x.id === req.query.cursor) + 1 : 0;
    const cards = data.slice(start, start + 10);
    res.json({success:true,cards,nextCursor:start + 10 < data.length ? cards.at(-1).id : null});
});
app.post('/api/aihankapps/stray-map/feedback',(req,res) => {
    submissions++;
    if(feedback==='offline') return res.status(503).json({success:false});
    if(feedback==='invalid') return res.status(400).json({success:false});
    return res.status(201).json({success:true,saved:true,id:req.body.id});
});
app.use('/AiHankApps/stray-map',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map')));
app.use('/AiHankApps/stray-map-settings',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map-settings')));
app.use('/AiHankApps/stray-map-i18n',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map-i18n')));
(async () => {
    const server=app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r));
    let browser,checks=0;
    try {
        const base=`http://127.0.0.1:${server.address().port}`;
        browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
        for(const viewport of [{width:1280,height:900},{width:390,height:844}]) {
            const page=await browser.newPage({viewport,locale:'zh-TW'});
            page.on('pageerror', e => console.error('PAGE_ERROR',e.message));
            await page.route('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/*',r=>{const css=r.request().url().endsWith('.css');return r.fulfill({contentType:css?'text/css':'text/javascript',body:fs.readFileSync(css?'/tmp/stray-leaflet-1.9.4.css':'/tmp/stray-leaflet-1.9.4.js')});});
            await page.route('https://tile.openstreetmap.org/**',r=>r.abort());
            await page.route('https://api-production-8bc1.up.railway.app/**',r=>r.fulfill({status:404,body:''}));
            await page.goto(base+'/AiHankApps/stray-map/');
            await page.waitForFunction(()=>document.querySelectorAll('.card').length===50, null, {timeout:5000});
            await page.getByRole('button',{name:'載入更多'}).click();
            try { await page.waitForFunction(()=>document.querySelectorAll('.card').length===70, null, {timeout:5000}); } catch (e) { console.error('STATE', await page.evaluate(()=>({status:document.querySelector('#status')?.textContent,cards:document.querySelectorAll('.card').length}))); throw e; }
            await page.locator('#search').fill('合成貓'); await page.locator('#kind').selectOption('CAT'); await page.locator('#region').selectOption('TW · TW-TPE');
            await page.evaluate(()=>window.scrollTo(0,1400)); const initial=await page.evaluate(()=>scrollY); assert(initial>300); checks++;
            // Programmatic activation keeps the prior scroll position for this navigation-state test.
            await page.locator('#settings-link').evaluate(e=>e.click());
            await page.waitForURL('**/stray-map-settings/');
            if (evidence) await page.screenshot({path:path.join(evidence,`settings-${viewport.width}.png`),fullPage:true});
            await page.getByRole('link',{name:'返回浪浪地圖'}).click();
            await page.waitForURL('**/stray-map/'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);
            await page.waitForFunction(expected=>Math.abs(scrollY-expected)<3,initial);
            assert.equal(await page.locator('#search').inputValue(),'合成貓'); assert.equal(await page.locator('#kind').inputValue(),'CAT'); assert.equal(await page.locator('#region').inputValue(),'TW · TW-TPE'); checks++;
            await page.locator('#settings-link').evaluate(e=>e.click()); await page.waitForURL('**/stray-map-settings/');
            await page.goBack(); await page.waitForURL('**/stray-map/'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);
            assert.equal(await page.locator('#search').inputValue(),'合成貓'); checks++;
            await page.goto(base+'/AiHankApps/stray-map-settings/');
            await page.getByRole('link',{name:'返回浪浪地圖'}).click(); await page.waitForURL('**/stray-map/'); checks++;
            await page.goto(base+'/AiHankApps/stray-map-settings/'); await page.reload(); await page.goBack(); await page.waitForURL('**/stray-map/'); await page.locator('#cards').waitFor(); checks++;
            await page.goto(base+'/AiHankApps/stray-map-settings/'); await page.locator('#sm-feedback-message').fill('合成測試回饋內容');
            page.once('dialog',d=>d.dismiss()); await page.getByRole('link',{name:'返回浪浪地圖'}).click();
            await page.waitForURL('**/stray-map-settings/'); assert.equal(await page.locator('#sm-feedback-message').inputValue(),'合成測試回饋內容'); checks++;
            page.once('dialog',d=>d.accept()); await page.getByRole('link',{name:'返回浪浪地圖'}).click(); await page.waitForURL('**/stray-map/'); checks++;
            feedback='success'; await page.goto(base+'/AiHankApps/stray-map-settings/'); await page.locator('#sm-feedback-message').fill('合成測試回饋內容'); await page.getByRole('button',{name:'送出'}).click(); await page.getByText('已收到，謝謝你的回饋。').waitFor();
            let prompt=false; const unexpected = d=>{prompt=true; return d.dismiss().catch(()=>{});}; page.on('dialog',unexpected); await page.getByRole('link',{name:'返回浪浪地圖'}).click(); await page.waitForURL('**/stray-map/'); page.off('dialog',unexpected); assert.equal(prompt,false); checks++;
            feedback='invalid'; await page.goto(base+'/AiHankApps/stray-map-settings/'); await page.locator('#sm-feedback-message').fill('合成測試回饋內容'); await page.getByRole('button',{name:'送出'}).click(); await page.getByText(/請檢查內容長度/).waitFor();
            page.once('dialog',d=>d.dismiss()); await page.goBack(); await page.waitForURL('**/stray-map-settings/'); assert.equal(await page.locator('#sm-feedback-message').inputValue(),'合成測試回饋內容'); checks++;
            page.once('dialog',d=>d.accept().catch(()=>{})); await page.goBack(); await page.waitForURL('**/stray-map/'); await page.locator('#cards').waitFor(); checks++;
            // Enter from the map and cancel the browser's cross-document leave prompt.
            feedback='success'; await page.goto(base+'/AiHankApps/stray-map/'); await page.locator('#settings-link').click();
            await page.locator('#sm-feedback-message').fill('合成未送出回饋');
            const leavePrompt = page.waitForEvent('dialog'); void page.evaluate(()=>history.back()).catch(()=>{}); await (await leavePrompt).dismiss();
            await page.waitForURL('**/stray-map-settings/');
            assert.equal(await page.locator('#sm-feedback-message').inputValue(),'合成未送出回饋'); checks++;
            page.once('dialog', d=>d.accept()); await page.goBack(); await page.locator('#cards').waitFor(); checks++;
            // Category changes alone also count as unsent input.
            await page.goto(base+'/AiHankApps/stray-map-settings/'); await page.locator('#sm-feedback-category').selectOption('feature');
            page.once('dialog', d=>d.dismiss()); await page.goBack(); await page.waitForURL('**/stray-map-settings/');
            assert.equal(await page.locator('#sm-feedback-category').inputValue(),'feature'); checks++;
            page.once('dialog', d=>d.accept()); await page.goBack(); await page.locator('#cards').waitFor(); checks++;
            // A failed network send retains the unsent content and stays guarded.
            feedback='offline'; await page.goto(base+'/AiHankApps/stray-map-settings/');
            await page.locator('#sm-feedback-message').fill('合成等待送出內容'); await page.getByRole('button',{name:'送出'}).click();
            await page.getByText(/目前連不上/).waitFor(); page.once('dialog', d=>d.dismiss()); await page.goBack();
            await page.waitForURL('**/stray-map-settings/'); assert.equal(await page.locator('#sm-feedback-message').inputValue(),'合成等待送出內容'); checks++;
            page.once('dialog', d=>d.accept()); await page.goBack(); await page.locator('#cards').waitFor(); checks++;
            await page.close();
        }
        console.log(JSON.stringify({synthetic:true,checks,viewports:[1280,390],syntheticSubmissions:submissions,productionWrites:0}));
    } finally { if(browser) await browser.close(); await new Promise(r=>server.close(r)); }
})().catch(error=>{console.error(error);process.exitCode=1;});
