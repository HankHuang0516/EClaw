'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const {chromium} = require('playwright');
const evidence = process.argv[2];
if (!evidence || !path.isAbsolute(evidence)) throw Error('absolute evidence directory required');
fs.mkdirSync(evidence,{recursive:true});
const root=path.join(__dirname,'map-specimen'),app=express();
app.use('/fixture-media',express.static(path.join(root,'media')));app.use('/',express.static(root));
(async()=>{
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));let browser;
 try {
  browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});let checks=0;
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
   const page=await browser.newPage({viewport,hasTouch:viewport.width===390});const external=[];
   page.on('request',request=>{if(!request.url().startsWith(`http://127.0.0.1:${server.address().port}/`))external.push(request.url());});
   await page.goto(`http://127.0.0.1:${server.address().port}/`);
   await page.waitForSelector('.marker');assert.match(await page.locator('#map-status').innerText(),/3 筆合成資料/);checks++;
   assert.equal(await page.locator('.marker').count(),2);assert.equal(await page.locator('.marker[data-count="2"]').count(),1);checks++;
   assert.equal(await page.locator('.marker img').count(),2);for(const img of await page.locator('.marker img').all())assert.ok(await img.evaluate(async x=>{await x.decode();return x.naturalWidth>0;}));checks++;
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;
   assert.match(await page.locator('.notice').innerText(),/沒有街道或地理底圖/);checks++;
   await page.screenshot({path:path.join(evidence,`synthetic-map-${viewport.width}.png`),fullPage:true});
   for(let i=0;i<3&&await page.locator('.marker[data-count="2"]').count();i++) await page.locator('.marker[data-count="2"]').click();
   assert.equal(await page.locator('.marker[data-count="2"]').count(),0);assert.equal(await page.locator('.marker').count(),2);checks++;
   await page.locator('.marker').first().focus();await page.keyboard.press('Enter');assert.equal(await page.locator('#detail').isVisible(),true);assert.match(await page.locator('#detail').innerText(),/合成動物/);checks++;
   await page.locator('#reset').click();assert.match(await page.locator('#map-status').innerText(),/縮放 1 倍/);checks++;
   const before=await page.locator('.marker').first().evaluate(el=>el.style.left);await page.locator('#map').focus();await page.keyboard.press('ArrowRight');
   const after=await page.locator('.marker').first().evaluate(el=>el.style.left);assert.notEqual(before,after);checks++;
   await page.locator('#reset').click();const box=await page.locator('#map').boundingBox();
   const old=await page.locator('.marker').first().evaluate(el=>el.style.left);await page.mouse.move(box.x+30,box.y+box.height-30);await page.mouse.down();await page.mouse.move(box.x+70,box.y+box.height-30);await page.mouse.up();
   assert.notEqual(old,await page.locator('.marker').first().evaluate(el=>el.style.left));checks++;
   if(viewport.width===390){
    await page.locator('#reset').click();const touchBox=await page.locator('#map').boundingBox();
    const touchBefore=await page.locator('.marker').first().evaluate(el=>el.style.left);
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:touchBox.x+30,y:touchBox.y+touchBox.height-35}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:touchBox.x+80,y:touchBox.y+touchBox.height-35}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.notEqual(touchBefore,await page.locator('.marker').first().evaluate(el=>el.style.left));checks++;
    await page.touchscreen.tap(touchBox.x+touchBox.width/2,touchBox.y+5);await cdp.detach();
   }
   await page.evaluate(()=>window.syntheticMap.replace(window.syntheticRecords.slice(3)));assert.match(await page.locator('#map-status').innerText(),/0 筆/);assert.equal(await page.locator('#empty').isVisible(),true);assert.equal(await page.locator('.marker').count(),0);checks++;
   const blocked=await page.evaluate(()=>{const base=window.syntheticRecords[0];const variants=[{sensitive:true},{sensitive:undefined},{visibility:'PENDING'},{sourceVerified:false},{allowExactPosition:false},{photoApproved:false},{lat:null},{lat:91},{lon:181},{media:'https://evil.example/a.svg'},{expiresAt:'2020-01-01T00:00:00Z'}];window.syntheticMap.replace(variants.map((v,i)=>({...base,...v,id:`fixture-x${i}`})));return document.querySelectorAll('.marker').length;});
   assert.equal(blocked,0);checks++;
   await page.evaluate(()=>window.syntheticMap.replace([window.syntheticRecords[0]]));assert.equal(await page.locator('.marker').count(),1);await page.locator('.marker').click();
   await page.evaluate(()=>window.syntheticMap.replace([]));assert.equal(await page.locator('.marker').count(),0);assert.equal(await page.locator('#detail').isHidden(),true);checks++;
   assert.deepEqual(external,[]);checks++;await page.close();
  }
  const timed=await browser.newPage({viewport:{width:390,height:844}});await timed.clock.install({time:Date.now()});
  await timed.goto(`http://127.0.0.1:${server.address().port}/`);
  await timed.evaluate(()=>window.syntheticMap.replace([{...window.syntheticRecords[0],expiresAt:new Date(Date.now()+3000).toISOString()}]));
  await timed.locator('.marker').click();assert.equal(await timed.locator('#detail').isVisible(),true);
  await timed.clock.fastForward(6000);assert.equal(await timed.locator('.marker').count(),0);assert.equal(await timed.locator('#detail').isHidden(),true);checks++;
  await timed.close();
  const result={synthetic:true,checks,viewportWidths:[1280,390],externalRequests:0,realMapTiles:false,productionWrites:0};
  fs.writeFileSync(path.join(evidence,'map-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 } finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;});
