'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../public/AiHankApps');
const catalog = require(path.join(root, 'stray-map-i18n/catalog.json'));
const languages = Object.keys(catalog);
const evidence = process.env.STRAY_I18N_EVIDENCE_DIR;
if (evidence) { if (!path.isAbsolute(evidence)) throw Error('Evidence path must be absolute'); fs.mkdirSync(evidence,{recursive:true}); }
const originalTitle = 'Chat trouvé — quartier du port';
const originalDescription = 'Pelage roux et blanc, information synthétique.';
const cards = [{id:'photo_11111111111111111111111111111111',locale:'fr-FR',title:originalTitle,description:originalDescription,animalKind:'CAT',type:'FOUND',visibleUntil:'2099-01-01T00:00:00Z',location:{countryCode:'FR',regionCode:'FR-NOR'},source:{label:'Source synthétique',url:'https://missionmuseaux.fr/fiches/example/contact'},photo:{url:'/external-intake/v1/photo-media/photo_11111111111111111111111111111111'},caseStatus:{status:'ACTIVE',checkedAt:'2026-12-04T00:00:00Z'}}];
let cardState = 'ok';
let feedbackMode = 'invalid';
const feedbackRequests = [];
const server = http.createServer((req,res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Cache-Control','no-store');
    if (url.pathname === '/api/aihankapps/stray-map/cards') {
        if(cardState === 'failure') {res.statusCode=503; return res.end('{}');}
        res.setHeader('Content-Type','application/json');
        if (cardState === 'paging') {
            const all=Array.from({length:70},(_,i)=>({...cards[0], id:'photo_'+(i+1).toString(16).padStart(32,'0'),title:originalTitle+' '+(i+1)}));
            const start=url.searchParams.has('cursor') ? all.findIndex(c=>c.id===url.searchParams.get('cursor'))+1 : 0;
            const page=all.slice(start,start+10); return res.end(JSON.stringify({success:true,cards:page,nextCursor:start+10<all.length?page.at(-1).id:null}));
        }
        return res.end(JSON.stringify({success:true,cards:cardState === 'empty' ? [] : cards,nextCursor:null}));
    }
    if (url.pathname === '/api/aihankapps/stray-map/feedback') {
        let body=''; req.on('data',chunk=>{body+=chunk;}); req.on('end',()=>{const value=JSON.parse(body);feedbackRequests.push(value);res.setHeader('Content-Type','application/json');if(feedbackMode === 'ok'){res.statusCode=201;res.end(JSON.stringify({success:true,saved:true,id:value.id}));}else{res.statusCode=feedbackMode === 'invalid' ? 400 : 503;res.end(JSON.stringify({success:false}));}}); return;
    }
    if (!url.pathname.startsWith('/AiHankApps/')) { res.statusCode=404; return res.end(); }
    let rel=url.pathname.slice('/AiHankApps/'.length); if(rel.endsWith('/')) rel+='index.html';
    const target=path.resolve(root,rel); if (!target.startsWith(root+path.sep)) {res.statusCode=403; return res.end();}
    fs.readFile(target,(err,contents)=>{ if(err){res.statusCode=404;return res.end();} const type=target.endsWith('.js')?'text/javascript':target.endsWith('.css')?'text/css':target.endsWith('.json')?'application/json':'text/html';res.setHeader('Content-Type',type+'; charset=utf-8');res.end(contents); });
});

test('real photo and settings pages: eight locales on mobile and desktop, synthetic data only', async () => {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port+'/AiHankApps/';
    const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    try {
        for(const width of [390,1280]) {
            const context=await browser.newContext({viewport:{width,height:800},locale:'en-US'});
            await context.route('https://**/*',r=>r.abort());
            const page=await context.newPage(); await page.goto(base+'stray-map/');
            await page.locator('.card').first().waitFor();
            assert.equal(await page.locator('html').getAttribute('lang'),'en');
            for(const lang of languages) {
                await page.locator('[data-language-select]').selectOption(lang);
                assert.equal(await page.locator('h1').textContent(),catalog[lang].appName);
                assert.equal(await page.locator('.scope strong').textContent(),catalog[lang].scopeTitle);
                assert.equal(await page.locator('#search').getAttribute('placeholder'),catalog[lang].searchPlaceholder);
                assert.equal(await page.locator('.card h3').textContent(),originalTitle);
                assert.equal(await page.locator('.card h3').getAttribute('lang'),'fr-FR');
                assert((await page.locator('.card').textContent()).includes(originalDescription));
                assert((await page.locator('#status').textContent()).includes(catalog[lang].autoRefresh));
                assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`photo ${width} ${lang}`);
                if(evidence && lang==='th') await page.screenshot({path:path.join(evidence,`photo-th-${width}.png`),fullPage:true});
            }
            await page.locator('#search').fill('Chat trouvé'); await page.locator('#kind').selectOption('CAT'); await page.locator('#region').selectOption('FR · FR-NOR');
            await page.locator('[data-language-select]').selectOption('th');
            assert.equal(await page.locator('#search').inputValue(),'Chat trouvé'); assert.equal(await page.locator('#kind').inputValue(),'CAT'); assert.equal(await page.locator('#region').inputValue(),'FR · FR-NOR'); assert.equal(await page.locator('.card').count(),1);
            await page.locator('nav a[href="../stray-map-settings/"]').click();
            await page.locator('#sm-feedback-message').waitFor(); assert.equal(await page.locator('html').getAttribute('lang'),'th');
            await page.locator('#sm-feedback-message').fill('Synthetic feedback text'); await page.locator('#sm-feedback-category').selectOption('feature');
            await page.locator('#sm-language').selectOption('vi');
            assert.equal(await page.locator('#sm-feedback-message').inputValue(),'Synthetic feedback text'); assert.equal(await page.locator('#sm-feedback-category').inputValue(),'feature');
            await page.locator('button[type="submit"]').click(); await page.getByRole('status').getByText(catalog.vi.invalid).waitFor();
            await page.locator('#sm-language').selectOption('id'); assert.equal(await page.getByRole('status').textContent(),catalog.id.invalid);
            for(const lang of languages) {
                await page.locator('#sm-language').selectOption(lang);
                assert.equal(await page.locator('h1').textContent(),catalog[lang].settings);
                assert.equal(await page.locator('h2').first().textContent(),catalog[lang].feedback);
                assert((await page.locator('body').innerText()).includes(catalog[lang].funds));
                assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`settings ${width} ${lang}`);
                if(evidence && lang==='vi') await page.screenshot({path:path.join(evidence,`settings-vi-${width}.png`),fullPage:true});
            }
            feedbackMode='unavailable'; feedbackRequests.length=0;
            await page.locator('button[type="submit"]').click(); await page.getByRole('status').getByText(catalog.id.waiting).waitFor();
            await page.locator('#sm-language').selectOption('en'); assert.equal(await page.getByRole('status').textContent(),catalog.en.waiting);
            assert.equal(await page.locator('#sm-feedback-message').inputValue(),'Synthetic feedback text');
            feedbackMode='ok'; await page.getByRole('status').getByText(catalog.en.saved).waitFor({timeout:10000});
            assert(feedbackRequests.length>=2); assert(feedbackRequests.every(x=>x.id===feedbackRequests[0].id));
            assert.equal(await page.locator('#sm-feedback-message').inputValue(),''); feedbackMode='invalid';
            await page.locator('.sm-settings a').click();
            assert.equal(await page.locator('#search').inputValue(),'Chat trouvé'); assert.equal(await page.locator('#kind').inputValue(),'CAT');
            await context.close();
        }
    } finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
});

test('actual page empty and connection failure follow the selected language', async () => {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port+'/AiHankApps/';
    const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    try {
        cardState='empty'; const context=await browser.newContext({viewport:{width:390,height:800}}); await context.route('https://**/*',r=>r.abort()); const page=await context.newPage(); await page.goto(base+'stray-map/');
        await page.locator('#empty:not([hidden])').waitFor();
        for(const lang of languages) {await page.locator('[data-language-select]').selectOption(lang);assert.equal(await page.locator('#empty').textContent(),catalog[lang].empty);}
        cardState='failure'; await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await page.waitForFunction(prefix=>document.querySelector('#status').textContent.includes(prefix),catalog.id.connectionLost.split('{time}')[0]);
        for(const lang of languages) {await page.locator('[data-language-select]').selectOption(lang);assert((await page.locator('#status').textContent()).includes(catalog[lang].autoRefresh));}
        await context.close();
    } finally {cardState='ok';await browser.close();await new Promise(resolve=>server.close(resolve));}
});


test('return, leave guards and five-page batches on the real pages', async () => {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port+'/AiHankApps/';
    const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    try {
        cardState='paging';
        for(const width of [390,1280]) {
            const context=await browser.newContext({viewport:{width,height:800},locale:'en-US'}); await context.route('https://**/*',r=>r.abort()); const page=await context.newPage();
            await page.goto(base+'stray-map/'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===50);
            await page.getByRole('button',{name:catalog.en.loadMore}).click(); await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);
            await page.locator('#search').fill('Chat trouvé'); await page.locator('#kind').selectOption('CAT'); await page.evaluate(()=>window.scrollTo(0,1400));
            const y=await page.evaluate(()=>scrollY); assert(y>300);
            await page.locator('#settings-link').evaluate(el=>el.click()); await page.locator('#sm-feedback-message').waitFor();
            await page.locator('#sm-language').selectOption('th'); await page.locator('.sm-settings a').click();
            await page.waitForURL('**/stray-map/'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);
            await page.waitForFunction(y=>Math.abs(scrollY-y)<3,y); assert.equal(await page.locator('#search').inputValue(),'Chat trouvé'); assert.equal(await page.locator('#kind').inputValue(),'CAT');
            assert.equal(await page.locator('html').getAttribute('lang'),'th');
            await page.goto(base+'stray-map-settings/'); await page.locator('#sm-feedback-message').fill('Synthetic unsent feedback');
            let dialog=page.waitForEvent('dialog'); void page.locator('.sm-settings a').click().catch(()=>{}); let d=await dialog; assert.equal(d.message(),catalog.th.leavePrompt); await d.dismiss();
            await page.waitForURL('**/stray-map-settings/'); assert.equal(await page.locator('#sm-feedback-message').inputValue(),'Synthetic unsent feedback');
            dialog=page.waitForEvent('dialog'); void page.locator('.sm-settings a').click().catch(()=>{}); d=await dialog; await d.accept(); await page.waitForURL('**/stray-map/');
            await page.locator('#settings-link').click(); await page.locator('#sm-feedback-message').fill('Synthetic unsent feedback');
            dialog=page.waitForEvent('dialog'); void page.evaluate(()=>history.back()).catch(()=>{}); d=await dialog; assert.equal(d.type(),'beforeunload'); await d.dismiss();
            await page.waitForURL('**/stray-map-settings/'); assert.equal(await page.locator('#sm-feedback-message').inputValue(),'Synthetic unsent feedback');
            page.once('dialog',e=>e.accept()); await page.goBack(); await page.waitForURL('**/stray-map/'); await context.close();
        }
    } finally {cardState='ok';await browser.close();await new Promise(resolve=>server.close(resolve));}
});
