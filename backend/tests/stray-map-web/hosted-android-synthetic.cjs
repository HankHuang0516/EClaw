'use strict';
// Synthetic-only Android browser rehearsal. No App APK, production submissions,
// production animal IDs, credentials, or production image requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const express = require('express');
const { chromium } = require('playwright');
const { createRouter } = require('../../aihankapps-stray-map-web');
const { randomUUID } = require('node:crypto');
const serial = process.env.ANDROID_SERIAL;
const temp = process.env.RUNNER_TEMP;
const out = process.env.STRAY_SAMPLE_OUTPUT;
if (!serial || !/^emulator-[0-9]+$/.test(serial) || !temp || !out || !path.isAbsolute(out)) throw Error('Hosted emulator, RUNNER_TEMP and absolute evidence path are required');
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { timeout: 15000, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;
const cards = Array.from({length:50}, (_,i) => ({ id:id(i+1), title:`SYNTH-ANIMAL-${String(i+1).padStart(2,'0')}`,
    description:`SYNTH-COAT-${String(i+1).padStart(2,'0')}`, locale:'en-US', type:'FOUND', animalKind:i%2?'CAT':'DOG',
    location:{countryCode:'ZZ',regionCode:`ZZ-R${String(i+1).padStart(2,'0')}`,coordinates:null},
    source:{label:`SYNTH-SOURCE-${String(i+1).padStart(2,'0')}`,reference:`SYNTH-REF-${String(i+1).padStart(2,'0')}`},
    photo:{url:`/external-intake/v1/photo-media/${id(i+1)}`}, visibleUntil:new Date(Date.now()+3600000).toISOString() }));
// Self-created synthetic placeholder; it is never represented as a real animal photograph.
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#d6e5d8"/><circle cx="48" cy="48" r="22" fill="#607a63"/></svg>');
const app=express();
app.use('/api/aihankapps/stray-map',createRouter({fetchImpl:async url=>{
    if (new URL(url).pathname.endsWith('/facility-map')) return new Response(JSON.stringify({coverage:'OUTSIDE_FACILITY',facility:null,reports:[],nextCursor:null}),{headers:{'content-type':'application/json'}});
    return new Response(JSON.stringify({success:true,cards,nextCursor:null}),{headers:{'content-type':'application/json'}});
}}));
for(const name of ['stray-map','stray-map-settings','stray-map-i18n']) app.use(`/AiHankApps/${name}`,express.static(path.resolve(__dirname,`../../public/AiHankApps/${name}`)));
(async()=>{
    fs.mkdirSync(out,{recursive:true,mode:0o700});
    const work=path.join(temp,`stray-synthetic-${randomUUID()}`); fs.mkdirSync(work,{mode:0o700});
    const batch=path.join(work,'batch.json'), selection=path.join(work,'selection.json');
    fs.writeFileSync(batch,JSON.stringify({batchLabel:'SYNTHETIC ONLY',receiptIds:cards.map(c=>c.id)}),{mode:0o600,flag:'wx'});
    execFileSync(process.execPath,[path.join(__dirname,'select-batch.cjs'),batch,selection],{stdio:'ignore',timeout:10000});
    const draw=JSON.parse(fs.readFileSync(selection,'utf8')); const chosen=draw.selectedReceiptIds;
    assert.equal(chosen.length,5); assert.equal(new Set(chosen).size,5);
    const results=chosen.map((id,i)=>({id,method:['receipt','region+kind','source','title','reference'][i],status:'NOT_CHECKED'}));
    const save=()=>fs.writeFileSync(path.join(out,'synthetic-results.json'),JSON.stringify({synthetic:true,formalReceiptCount:0,productionWrites:0,
        testedCommit:process.env.GITHUB_SHA || 'unknown',baseline:'37edb6b27ba4e8b39aac0ea9c2ef5fc7f7a64081',
        batchReceiptIds:cards.map(c=>c.id),selectedReceiptIds:chosen,selectedAt:draw.selectedAt,selectionProvenance:'synthetic',
        environment:'GitHub-hosted Android emulator / Chrome; candidate local preview',results},null,2),{mode:0o600});
    save();
    const server=app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r)); const port=server.address().port;
    let forward, browser, reversed=false;
    try {
        adb('reverse',`tcp:${port}`,`tcp:${port}`); reversed=true;
        // Do not alter onboarding, click through account prompts, or install Chrome.
        adb('shell','am','start','-a','android.intent.action.VIEW','-d','about:blank','com.android.chrome');
        forward=adb('forward','tcp:0','localabstract:chrome_devtools_remote');
        for(let i=0;i<10&&!browser;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${forward}`,{timeout:2500});}catch(_){await new Promise(r=>setTimeout(r,500));}}
        if(!browser) throw Error('ANDROID_CHROME_DEVTOOLS_UNAVAILABLE_OR_FIRST_RUN');
        const context=browser.contexts()[0]; if(!context) throw Error('ANDROID_CHROME_CONTEXT_UNAVAILABLE');
        let page;
        for(let i=0;i<15&&!page;i++){page=context.pages().find(p=>p.url()==='about:blank'); if(!page) await new Promise(r=>setTimeout(r,500));}
        if(!page) throw Error('ANDROID_CHROME_PAGE_UNAVAILABLE_OR_FIRST_RUN');
        // No production or arbitrary web requests during synthetic tests. The synthetic
        // images are delivered through the exact media URL the candidate expects.
        await context.route('**/*', route=>{
            const u=new URL(route.request().url());
            if(u.origin===`http://127.0.0.1:${port}`) return route.continue();
            if(u.origin==='https://api-production-8bc1.up.railway.app' && cards.some(c=>u.pathname===c.photo.url) && !u.search && !u.hash)
                return route.fulfill({status:200,contentType:'image/svg+xml',body:svg});
            return route.abort();
        });
        page.setDefaultTimeout(20000); await page.goto(`http://127.0.0.1:${port}/AiHankApps/stray-map/`);
        await page.waitForFunction(()=>document.querySelectorAll('.card').length===50);
        for(let i=0;i<chosen.length;i++){
          try {
            const c=cards.find(x=>x.id===chosen[i]);
            await page.locator('#search').fill(''); await page.locator('#region').selectOption(''); await page.locator('#kind').selectOption('');
            if(i===0) await page.locator('#search').fill(c.id);
            else if(i===1){await page.locator('#region').selectOption(`${c.location.countryCode} · ${c.location.regionCode}`);await page.locator('#kind').selectOption(c.animalKind);}
            else if(i===2) await page.locator('#search').fill(c.source.label);
            else if(i===3) await page.locator('#search').fill(c.title);
            else await page.locator('#search').fill(c.source.reference);
            const matches=page.locator('.card'); await matches.first().waitFor(); assert.equal(await matches.count(),1);
            const item=matches.first(); assert((await item.innerText()).includes(c.id));
            const img=item.locator('img'); await img.waitFor(); await img.evaluate(async e=>{await e.decode(); if(!e.naturalWidth) throw Error('photo did not decode');});
            await item.scrollIntoViewIfNeeded(); await page.bringToFront();
            assert.equal(await page.evaluate(()=>document.visibilityState),'visible');
            if(!/mCurrentFocus=.*com\.android\.chrome/.test(adb('shell','dumpsys','window'))) throw Error('CHROME_NOT_FOREGROUND');
            const screenshot=execFileSync('adb',['-s',serial,'exec-out','screencap','-p'],{timeout:15000,maxBuffer:12*1024*1024});
            if(screenshot.length<100) throw Error('ANDROID_SCREENSHOT_MISSING');
            fs.writeFileSync(path.join(out,`synthetic-${i+1}.png`),screenshot,{mode:0o600});
            results[i].status='PASS'; results[i].imageDecoded=true;
          } catch (_) { results[i].status='FAILED'; }
          save();
        }
        if(results.some(r=>r.status!=='PASS')) throw Error('ONE_OR_MORE_SYNTHETIC_SAMPLES_FAILED');
        console.log('SYNTHETIC ONLY: five of five candidate UI searches and image decodes passed.');
    } finally {
        if(browser) await browser.close().catch(()=>{});
        if(forward) try{adb('forward','--remove',`tcp:${forward}`);}catch(_){}
        if(reversed) try{adb('reverse','--remove',`tcp:${port}`);}catch(_){}
        server.closeAllConnections(); await new Promise(r=>server.close(r));
    }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
