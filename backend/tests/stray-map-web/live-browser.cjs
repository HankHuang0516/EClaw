'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { createRouter } = require('../../aihankapps-stray-map-web');
const app = express(); app.use('/api/aihankapps/stray-map', createRouter());
app.use('/AiHankApps/stray-map', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map')));
(async () => {
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); let browser;
    try {
        browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
        const page = await browser.newPage({ viewport: {width:1280,height:900} });
        const forbidden = []; page.on('request', r => { if (!['GET','HEAD'].includes(r.method())) forbidden.push(r.method()); });
        await page.goto(`http://127.0.0.1:${server.address().port}/AiHankApps/stray-map/`);
        await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已載入'), null, {timeout:45000});
        const count = await page.locator('.card').count(); assert.ok(count > 0);
        const blocked = await page.evaluate(async () => {
            try { await fetch('https://api-production-8bc1.up.railway.app/external-intake/v1/photo-cards', { credentials:'omit' }); return false; }
            catch (_) { return true; }
        }); assert.equal(blocked, true);
        const taiwanLinksObserved = await page.locator('.card a[href="https://data.gov.tw/dataset/85903"]').count();
        const img = page.locator('.card img').first(); await img.scrollIntoViewIfNeeded();
        await img.evaluate(el => el.decode());
        const directImage = await img.evaluate(el => ({complete:el.complete,width:el.naturalWidth,origin:new URL(el.src).origin}));
        assert.ok(directImage.complete && directImage.width > 0); assert.equal(directImage.origin,'https://api-production-8bc1.up.railway.app');
        await page.setViewportSize({width:390,height:844}); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
        assert.deepEqual(forbidden, []);
        console.log(JSON.stringify({ bridgeBrowserRead:true, crossOriginFetchBlocked:blocked, directImageLoaded:true, visibleCards:count, taiwanLinksObserved, desktopAndMobileViewport:true, writes:0 }));
    } finally { if(browser) await browser.close(); await new Promise(r=>server.close(r)); }
})().catch(error => { console.error(error.message); process.exitCode=1; });
