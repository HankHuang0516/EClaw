'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { chromium } = require('playwright');
const { createRouter } = require('../../aihankapps-stray-map-web');
const evidence = process.argv[2];
if (!evidence || !path.isAbsolute(evidence)) throw Error('absolute evidence directory required');
fs.mkdirSync(evidence, { recursive: true });
const id = n => 'photo_' + n.toString(16).padStart(32, '0');
const future = new Date(Date.now() + 3600000).toISOString();
const card = n => ({ id: id(n), title: n === 1 ? '<script>window.INJECTED=1</script> 小黑' : `合成線索 ${n}`,
    description: '合成資料', locale: 'zh-TW', animalKind: n === 2 ? 'CAT' : 'DOG', observation: { precision: 'DATE', value: '2026-12-01' },
    location: { countryCode: n === 2 ? 'US' : 'TW', regionCode: n === 2 ? 'US-WA' : 'TW-TPE', coordinates: null }, source: { label: '合成來源', reference: `CASE-${n}`, url: 'https://evil.example/unsafe' },
    photo: { url: `/external-intake/v1/photo-media/${id(n)}`, credit: '合成照片' }, visibleUntil: future });
let mode = 'list', calls = 0;
const app = express();
app.use('/api/aihankapps/stray-map', createRouter({ fetchImpl: async url => {
    calls++;
    if (mode === 'offline') throw Error('offline');
    if (mode === 'bulk' || mode === 'bulkOffline') {
        const params = new URL(url).searchParams, cursor = params.get('cursor');
        const start = cursor ? parseInt(cursor.slice(6), 16) : 0;
        if (mode === 'bulkOffline' && start >= 200) throw Error('offline');
        const end = Math.min(start + Number(params.get('limit') || 10), 1005);
        return new Response(JSON.stringify({success:true,cards:Array.from({length:end-start},(_,i)=>card(start+i+1)),nextCursor:end<1005?id(end):null}),{headers:{'content-type':'application/json'}});
    }
    let body;
    if (mode === 'empty') body = { success: true, cards: [], nextCursor: null };
    else if (mode === 'expired') body = { success: true, cards: [{...card(1),visibleUntil:new Date(Date.now() - 1000).toISOString()}], nextCursor: null };
    else if (mode === 'withdrawn') body = { success: true, cards: [card(2)], nextCursor: null };
    else if (new URL(url).searchParams.has('cursor')) body = { success: true, cards: [card(10),card(11)], nextCursor: null };
    else body = { success: true, cards: Array.from({ length: 10 }, (_, i) => card(i + 1)), nextCursor: id(10) };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
} }));
app.use('/AiHankApps/stray-map', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map')));
app.use('/AiHankApps/stray-map-settings', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map-settings')));
(async () => {
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    let browser;
    try {
        browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
        let checks = 0;
        for (const viewport of [{width:1280,height:900},{width:390,height:844}]) {
            mode = 'list'; const page = await browser.newPage({ viewport });
            await page.route('https://api-production-8bc1.up.railway.app/**', route => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#dae4d9"/><circle cx="200" cy="130" r="55" fill="#6b806d"/></svg>' }));
            await page.goto(`http://127.0.0.1:${server.address().port}/AiHankApps/stray-map/`);
            await page.waitForSelector('.card'); assert.equal(await page.locator('.card').count(),11); checks++;
            assert.equal(await page.evaluate(() => window.INJECTED), undefined); assert.equal(await page.locator('script').count(),1); checks++;
            assert.equal(await page.locator('a[href*="evil.example"]').count(),0); assert.equal(await page.locator('.card a[href*="photo-media"]').count(),0); checks++;
            assert.match(await page.locator('.card').first().innerText(), /TW · TW-TPE/); assert.equal(await page.locator('iframe, canvas, .leaflet-marker-icon').count(), 0); checks++;
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true); checks++;
            await page.screenshot({path:path.join(evidence, `synthetic-${viewport.width}.png`),fullPage:true});
            await page.locator('#search').fill('小黑'); assert.equal(await page.locator('.card').count(),1); checks++;
            await page.locator('#search').fill('CASE-2'); assert.equal(await page.locator('.card').count(),1); checks++;
            await page.getByRole('link', {name:'設定', exact:true}).click();
            await page.getByRole('heading', {name:'設定', exact:true}).waitFor();
            await page.getByRole('link', {name:'返回浪浪地圖'}).click();
            await page.waitForURL('**/AiHankApps/stray-map/');
            await page.waitForFunction(() => document.querySelector('#search')?.value === 'CASE-2');
            assert.equal(await page.locator('.card').count(),1); checks++;
            await page.locator('#search').fill(id(2)); assert.equal(await page.locator('.card').count(),1); checks++;
            await page.locator('#search').fill(''); await page.locator('#kind').selectOption('CAT'); assert.equal(await page.locator('.card').count(),1); checks++;
            await page.locator('#kind').selectOption(''); await page.locator('#region').selectOption('US · US-WA'); assert.equal(await page.locator('.card').count(),1); checks++;
            await page.locator('#region').selectOption(''); assert.equal(await page.locator('#more').isHidden(),true); checks++;
            mode = 'withdrawn'; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForFunction(() => document.querySelectorAll('.card').length === 1); assert.match(await page.locator('.card').innerText(), /合成線索 2/); checks++;
            mode = 'offline'; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForFunction(() => document.querySelector('#status').textContent.includes('連不上')); assert.equal(await page.locator('.card').count(),0); assert.equal(await page.locator('#more').isHidden(),true); assert.match(await page.locator('#status').innerText(), /上次成功/); checks++;
            mode = 'empty'; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForFunction(() => !document.querySelector('#empty').hidden); assert.match(await page.locator('#empty').innerText(), /目前沒有公開/); checks++;
            await page.close();
        }
        mode = 'list'; const timed = await browser.newPage({viewport:{width:390,height:844}});
        await timed.route('https://api-production-8bc1.up.railway.app/**', route => route.fulfill({status:404,body:''}));
        await timed.clock.install({time:Date.now()});
        await timed.goto(`http://127.0.0.1:${server.address().port}/AiHankApps/stray-map/`);
        await timed.waitForFunction(() => document.querySelectorAll('.card').length === 11);
        mode = 'withdrawn'; await timed.clock.fastForward(60000);
        await timed.waitForFunction(() => document.querySelectorAll('.card').length === 1);
        assert.match(await timed.locator('.card').innerText(), /合成線索 2/); checks++;
        mode = 'expired'; await timed.evaluate(() => window.dispatchEvent(new Event('online')));
        await timed.waitForFunction(() => !document.querySelector('#empty').hidden);
        assert.equal(await timed.locator('.card').count(),0); checks++;
        await timed.close();
        mode = 'bulk'; const bulk = await browser.newPage({ viewport:{width:390,height:844} });
        await bulk.route('https://api-production-8bc1.up.railway.app/**', route => route.fulfill({status:404, body:''}));
        await bulk.goto(`http://127.0.0.1:${server.address().port}/AiHankApps/stray-map/`);
        await bulk.waitForFunction(() => document.querySelector('#status').textContent.includes('已載入 1000 則'), null, {timeout:30000});
        assert.match(await bulk.locator('#status').innerText(), /只涵蓋已載入/); checks++;
        await bulk.locator('#search').fill(id(1005)); assert.equal(await bulk.locator('.card').count(),0);
        assert.match(await bulk.locator('#empty').innerText(), /還有更多/); checks++;
        await bulk.locator('#more').click(); await bulk.waitForFunction(() => document.querySelector('#status').textContent.includes('已載入 1005 則'));
        assert.equal(await bulk.locator('.card').count(),1); assert.equal(await bulk.locator('#more').isHidden(),true); checks++;
        await bulk.locator('#search').fill('CASE-1005'); assert.equal(await bulk.locator('.card').count(),1); checks++;
        mode = 'bulkOffline'; await bulk.evaluate(() => window.dispatchEvent(new Event('online')));
        await bulk.waitForFunction(() => document.querySelector('#status').textContent.includes('連不上'));
        assert.equal(await bulk.locator('.card').count(),0); assert.equal(await bulk.locator('#more').isHidden(),true); checks++;
        await bulk.close();
        fs.writeFileSync(path.join(evidence, 'browser-result.json'), JSON.stringify({ synthetic:true, checks, viewportWidths:[1280,390], upstreamFixtureRequests:calls, productionWrites:0 },null,2));
        console.log(JSON.stringify({synthetic:true, checks, viewportWidths:[1280,390], productionWrites:0}));
    } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
