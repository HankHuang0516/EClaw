'use strict';
const assert = require('node:assert/strict');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execAsync = promisify(execFile);
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const serial = process.env.SIM_MANAGER_SERIAL;
if (!serial) throw Error('A simulator-manager Android lease is required');
const adb = (...args) => execFileSync(process.env.ADB || 'adb',['-s',serial,...args],{encoding:'utf8',timeout:8000}).trim();
const pressBack = () => execAsync(process.env.ADB || 'adb',['-s',serial,'shell','input','keyevent','4']);
const app=express(); app.use(express.json());
const id = n => 'photo_' + n.toString(16).padStart(32,'0');
const data=Array.from({length:50},(_,i)=>({id:id(i+1),title:'合成貓 '+(i+1),animalKind:'CAT',type:'FOUND',location:{countryCode:'TW',regionCode:'TW-TPE'},source:{label:'合成來源'},photo:{},visibleUntil:new Date(Date.now()+3600000).toISOString()}));
app.get('/api/aihankapps/stray-map/cards',(req,res)=>{const start=req.query.cursor?data.findIndex(x=>x.id===req.query.cursor)+1:0;const cards=data.slice(start,start+10);res.json({success:true,cards,nextCursor:start+10<data.length?cards.at(-1).id:null});});
app.post('/api/aihankapps/stray-map/feedback',(req,res)=>res.status(201).json({success:true,saved:true,id:req.body.id}));
app.use('/AiHankApps/stray-map',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map')));
app.use('/AiHankApps/stray-map-settings',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map-settings')));
app.use('/AiHankApps/stray-map-i18n',express.static(path.resolve(__dirname,'../../public/AiHankApps/stray-map-i18n')));
(async()=>{
 const server=app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r)); const port=server.address().port; let forward, browser;
 try {
  console.log('phase: reverse',serial,port); adb('reverse',`tcp:${port}`,`tcp:${port}`);
  console.log('phase: launch'); adb('shell','am','start','-a','android.intent.action.VIEW','-d',`http://127.0.0.1:${port}/AiHankApps/stray-map/`,'com.android.chrome');
  console.log('phase: connect'); forward=adb('forward','tcp:0','localabstract:chrome_devtools_remote');
  for(let i=0;i<8&&!browser;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${forward}`,{timeout:1500})}catch(_){await new Promise(r=>setTimeout(r,300));}}
  if(!browser) throw Error('Android Chrome DevTools unavailable');
  console.log('phase: select'); const context=browser.contexts()[0]; let page;
  for(let i=0;i<25&&!page;i++){page=context.pages().find(p=>p.url().includes(`127.0.0.1:${port}`));if(!page)await new Promise(r=>setTimeout(r,300));}
  if(!page)throw Error('Synthetic page not found on leased emulator');
  await page.evaluate(()=>localStorage.setItem('stray-map.language','zh-Hant')); await page.reload();
  page.setDefaultTimeout(10000); console.log('phase: map'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===50);
  await page.locator('#search').fill('合成貓');await page.locator('#kind').selectOption('CAT');await page.locator('#region').selectOption('TW · TW-TPE');
  await page.evaluate(()=>scrollTo(0,1400)); const y=await page.evaluate(()=>scrollY); assert(y>300);
  await page.locator('#settings-link').evaluate(e=>e.click()); await page.waitForURL('**/stray-map-settings/');
  await pressBack(); await page.waitForURL('**/stray-map/');page.setDefaultTimeout(10000); console.log('phase: map'); await page.waitForFunction(()=>document.querySelectorAll('.card').length===50);await page.waitForFunction(y=>Math.abs(scrollY-y)<4,y);
  assert.equal(await page.locator('#search').inputValue(),'合成貓');assert.equal(await page.locator('#kind').inputValue(),'CAT');assert.equal(await page.locator('#region').inputValue(),'TW · TW-TPE');
  await page.goto(`http://127.0.0.1:${port}/AiHankApps/stray-map-settings/`);await pressBack();await page.waitForURL('**/stray-map/');await page.locator('#cards').waitFor();
  await page.goto(`http://127.0.0.1:${port}/AiHankApps/stray-map-settings/`);await page.locator('#sm-feedback-message').fill('合成測試回饋內容');
  console.log('phase: cancel'); const canceled=page.waitForEvent('dialog');const cancelKey=pressBack();await (await canceled).dismiss();await cancelKey;await page.waitForURL('**/stray-map-settings/');assert.equal(await page.locator('#sm-feedback-message').inputValue(),'合成測試回饋內容');
  console.log('phase: accept'); const accepted=page.waitForEvent('dialog');const acceptKey=pressBack();await (await accepted).accept();await acceptKey;await page.locator('#cards').waitFor();
  console.log(JSON.stringify({synthetic:true,platform:'Android Chrome',checks:6,productionWrites:0}));
 } finally {if(forward)try{adb('forward','--remove',`tcp:${forward}`)}catch(_){} try{adb('reverse','--remove',`tcp:${port}`)}catch(_){} if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
