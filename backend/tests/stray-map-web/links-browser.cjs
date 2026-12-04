'use strict';
// Synthetic-only browser test. It never opens the rendered links.
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { createRouter } = require('../../aihankapps-stray-map-web');
const id = n => 'photo_' + n.toString(16).padStart(32, '0');
const cases = [
    'https://data.gov.tw/dataset/85903',
    'https://data.montgomerycountymd.gov/resource/e54u-qx42/row-abcd-efgh.ijkl.json',
    'https://missionmuseaux.fr/synthetic',
    'https://www.nokillnetwork.org/synthetic',
    'https://data.gov.tw.evil.example/dataset/85903',
    'https://data.gov.tw@evil.example/dataset/85903',
    'https://evil@data.gov.tw/dataset/85903',
    'http://data.gov.tw/dataset/85903',
    'https://data.gov.tw/dataset/85903?private=1',
    'https://data.montgomerycountymd.gov/resource/other/row-abcd-efgh.ijkl.json',
];
const cards = cases.map((url, n) => ({id:id(n+1),title:`合成 ${n}`,animalKind:'DOG',locale:'zh-TW',
    source:{label:'合成來源',url}, location:{countryCode:'TW',regionCode:'TW-TPE'},
    photo:{url:`/external-intake/v1/photo-media/${id(n+1)}`},visibleUntil:new Date(Date.now()+3600000).toISOString()}));
cards[0].claim = {label:'認領',url:'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx'};
cards[0].photo.creditUrl = 'https://data.gov.tw/dataset/85903';
cards[0].photo.licenseUrl = 'https://creativecommons.org/licenses/by/4.0/';
const app = express();
app.use('/api/aihankapps/stray-map', createRouter({fetchImpl:async()=>new Response(JSON.stringify({success:true,cards,nextCursor:null}),{headers:{'content-type':'application/json'}})}));
app.use('/AiHankApps/stray-map',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map')));
(async()=>{
    const server=app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r)); let browser;
    try {
        browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
        const page=await browser.newPage({viewport:{width:390,height:844}});
        await page.route('https://api-production-8bc1.up.railway.app/**',r=>r.fulfill({status:404,body:''}));
        await page.goto(`http://127.0.0.1:${server.address().port}/AiHankApps/stray-map/`);
        await page.waitForFunction(()=>document.querySelectorAll('.card').length===10);
        for(let n=0;n<4;n++) assert.equal(await page.locator('.card').nth(n).getByText('查看來源公告 ↗').getAttribute('href'),cases[n]);
        for(let n=4;n<10;n++) assert.equal(await page.locator('.card').nth(n).getByText('查看來源公告 ↗').count(),0);
        const first=page.locator('.card').first();
        assert.equal(await first.getByText('認領',{exact:true}).getAttribute('href'),cards[0].claim.url);
        assert.equal(await first.getByText('照片署名 ↗').getAttribute('href'),cards[0].photo.creditUrl);
        assert.equal(await first.getByText('照片授權 ↗').getAttribute('href'),cards[0].photo.licenseUrl);
        for (const a of await page.locator('.card a').all()) assert.equal(await a.getAttribute('rel'),'noopener noreferrer');
        console.log(JSON.stringify({synthetic:true,positiveSourceLinks:4,negativeSourceLinks:6,claimCreditLicense:3,writes:0}));
    } finally {if(browser) await browser.close(); await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
