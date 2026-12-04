'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');
const evidence = process.argv[2];
if (!evidence || !path.isAbsolute(evidence)) throw Error('absolute evidence directory required');
fs.mkdirSync(evidence,{recursive:true});
const here = __dirname, assets = path.join(here,'../../public/AiHankApps/stray-map');
const routes = {'/':['fixture.html','text/html'], '/fixture.js':['fixture.js','text/javascript'], '/fixture-a.svg':['fixture-a.svg','image/svg+xml'], '/fixture-b.svg':['fixture-b.svg','image/svg+xml'], '/marker-motion.js':[path.join(assets,'marker-motion.js'),'text/javascript'], '/marker-motion.css':[path.join(assets,'marker-motion.css'),'text/css']};
const server=http.createServer((req,res)=>{const item=routes[req.url];if(!item){res.writeHead(404).end();return;}res.writeHead(200,{'Content-Type':item[1]});res.end(fs.readFileSync(path.resolve(here,item[0])));});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); let browser, checks=0;
 try {
  browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]) {
   const page=await browser.newPage({viewport,hasTouch:viewport.width===390}), external=[];
   page.on('request',req=>{if(!req.url().startsWith(`http://127.0.0.1:${server.address().port}/`))external.push(req.url());});
   await page.goto(`http://127.0.0.1:${server.address().port}/`);
   const first=page.locator('.sm-motion-marker').nth(0), second=page.locator('.sm-motion-marker').nth(1), panel=page.locator('.sm-motion-panel');
   assert.equal(await first.getAttribute('aria-expanded'),'false'); assert.equal(await panel.getAttribute('aria-hidden'),'true'); checks++;
   assert.equal(await first.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth;}),320); checks++;
   assert.equal(await first.evaluate(el=>getComputedStyle(el.querySelector('img')).objectFit),'contain'); checks++;
   assert.equal(await second.evaluate(el=>{const b=el.getBoundingClientRect(),i=el.querySelector('img').getBoundingClientRect();return i.left>=b.left&&i.right<=b.right&&i.top>=b.top&&i.bottom<=b.bottom;}),true); checks++;
   await first.click();assert.equal(await first.getAttribute('aria-expanded'),'true');assert.equal(await panel.getAttribute('aria-hidden'),'false');assert.match(await panel.innerText(),/合成動物一/);checks++;
   assert.equal(await panel.locator('img').evaluate(el=>getComputedStyle(el).objectFit),'contain');checks++;
   await page.waitForTimeout(350);assert.equal(await panel.evaluate(el=>getComputedStyle(el).opacity),'1');checks++;
   await page.screenshot({path:path.join(evidence,`motion-open-${viewport.width}.png`),fullPage:true});
   await first.click();assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal(await panel.locator('img').getAttribute('src'),null);checks++;
   await first.focus();await page.keyboard.press('Enter');assert.equal(await first.getAttribute('aria-expanded'),'true');checks++;
   await page.keyboard.press('Escape');assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal(await page.evaluate(()=>document.activeElement.className),'sm-motion-marker');checks++;
   await first.click();await page.locator('#map').click({position:{x:15,y:15}});assert.equal(await panel.getAttribute('aria-hidden'),'true');checks++;
   await first.click();const box=await page.locator('#map').boundingBox();await page.mouse.move(box.x+15,box.y+15);await page.mouse.down();await page.mouse.move(box.x+60,box.y+15,{steps:4});await page.mouse.up();assert.equal(await panel.getAttribute('aria-hidden'),'false');checks++;
   await page.evaluate(()=>{const buttons=document.querySelectorAll('.sm-motion-marker');buttons[1].click();buttons[0].click();buttons[1].click();});assert.equal(await second.getAttribute('aria-expanded'),'true');assert.equal(await first.getAttribute('aria-expanded'),'false');assert.match(await panel.innerText(),/合成動物二/);checks++;
   await panel.locator('button').click();assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal(await second.evaluate(el=>el===document.activeElement),true);checks++;
   if(viewport.width===390){const target=await first.boundingBox();await page.touchscreen.tap(target.x+target.width/2,target.y+target.height/2);assert.equal(await first.getAttribute('aria-expanded'),'true');await page.touchscreen.tap(box.x+15,box.y+15);assert.equal(await panel.getAttribute('aria-hidden'),'true');checks++;}
   await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await first.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');assert.equal(await panel.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');checks++;
   await second.click();await page.evaluate(()=>window.fixtureMotion.clear());assert.equal(await page.locator('.sm-motion-marker').count(),0);assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal(await panel.locator('img').getAttribute('src'),null);checks++;
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(external,[]);checks++;await page.close();
  }
  const result={synthetic:true,checks,viewportWidths:[1280,390],externalRequests:0,productionWrites:0};fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 } finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;});
