'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const evidence=process.argv[2];if(!evidence||!path.isAbsolute(evidence))throw Error('absolute evidence directory required');
fs.mkdirSync(evidence,{recursive:true});
const dir=__dirname,assets=path.join(dir,'../../public/AiHankApps/stray-map');
const files={'/':['facility-fixture.html','text/html'],'/facility-fixture.js':['facility-fixture.js','text/javascript'],'/marker-motion.js':[path.join(assets,'marker-motion.js'),'text/javascript'],'/marker-motion.css':[path.join(assets,'marker-motion.css'),'text/css'],'/facility-history.js':[path.join(assets,'facility-history.js'),'text/javascript'],'/facility-map.js':[path.join(assets,'facility-map.js'),'text/javascript'],'/facility-map.css':[path.join(assets,'facility-map.css'),'text/css']};
const server=http.createServer((req,res)=>{const file=files[req.url];if(!file){res.writeHead(404).end();return;}res.writeHead(200,{'content-type':file[1]});res.end(fs.readFileSync(path.resolve(dir,file[0])));});
const tile='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#edf2eb"/><path d="M0 128h256M128 0v256" stroke="#d9e3d7" stroke-width="2"/></svg>';
const id=n=>'photo_'+String(n).padStart(32,'0');
const photo=n=>'/external-intake/v1/facility-map/photo/'+id(n);
function fixture(now,count=5){return {coverage:'CHECKED_SUBSET',facility:count?{id:'KING_COUNTY_PET_ADOPTION_CENTER',location:{latitude:47.4084,longitude:-122.2548,precision:'APPROXIMATE_FACILITY'},semantics:'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION'}:null,reports:Array.from({length:count},(_,i)=>({id:id(i+1),animalKind:i%2?'CAT':'DOG',latestFacilityCheckAt:new Date(now-1000).toISOString(),visibleUntil:new Date(now+60000).toISOString(),facilityValidUntil:new Date(now+60000).toISOString(),photo:{url:photo(i+1)}})),nextCursor:null};}
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser,checks=0;
try{
 browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  const page=await browser.newPage({viewport,hasTouch:viewport.width===390});page.setDefaultTimeout(5000);const now=Date.now();await page.clock.install({time:now});let body=fixture(now),code=200,mediaCode=200,tiles=0,external=[],gate=null,gateSeen=null;
  await page.route('**/*',async route=>{const u=new URL(route.request().url());
   if(u.hostname==='tile.openstreetmap.org'){tiles++;assert.equal(route.request().headers().referer,`http://127.0.0.1:${server.address().port}/`);return route.fulfill({status:200,contentType:'image/svg+xml',body:tile});}
   if(u.hostname==='cdn.jsdelivr.net'){const css=u.pathname.endsWith('.css');return route.fulfill({status:200,contentType:css?'text/css':'text/javascript',body:fs.readFileSync(css?'/tmp/stray-leaflet-1.9.4.css':'/tmp/stray-leaflet-1.9.4.js')});}
   if(u.hostname==='api-production-8bc1.up.railway.app'){assert.match(u.pathname,/^\/external-intake\/v1\/facility-map\/photo\/photo_[a-f0-9]{32}$/);return route.fulfill({status:mediaCode,headers:{'cache-control':'no-store'},contentType:mediaCode===200?'image/svg+xml':'application/json',body:mediaCode===200?fs.readFileSync(path.join(dir,u.pathname.endsWith('2')?'fixture-b.svg':'fixture-a.svg')):'{}'});}
   if(u.hostname==='127.0.0.1'&&u.pathname==='/api/aihankapps/stray-map/facility-map'){assert.equal(u.search,'?west=-123&south=47&east=-122&north=48&limit=100');if(gate){gateSeen?.();await gate;}try{return await route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(body)});}catch(_){return;}}
   if(u.hostname==='127.0.0.1')return route.continue();external.push(u.href);return route.abort();});
  await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.locator('.facility-cluster').waitFor();
  assert.ok(tiles>0);assert.equal(await page.locator('.leaflet-tile').first().getAttribute('referrerpolicy'),'strict-origin-when-cross-origin');checks++;
  assert.match(await page.locator('.leaflet-control-attribution').innerText(),/OpenStreetMap contributors/);checks++;
  assert.match(await page.locator('#status').innerText(),/收容所約略位置，非拾獲地點/);assert.equal(await page.locator('.facility-count').innerText(),'5');checks++;
  const cluster=page.locator('.facility-cluster'),group=page.locator('.facility-group'),panel=page.locator('.sm-motion-panel');
  assert.equal(await cluster.locator('img').evaluate(async x=>{await x.decode();return x.naturalWidth>0;}),true);checks++;
  await cluster.click();assert.equal(await group.isVisible(),true);assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),4);assert.equal(await cluster.getAttribute('aria-expanded'),'true');checks++;
  await page.evaluate(()=>{const b=document.querySelectorAll('.facility-grid .sm-motion-marker');b[0].click();b[0].click();b[1].click();});
  await page.waitForFunction(expected=>history.state.strayMapFacilityNav.depth===2&&history.state.strayMapFacility.selectedId===expected,id(2));assert.match(await panel.innerText(),new RegExp(id(2)));checks++;
  await page.locator('.facility-grid .sm-motion-marker').nth(1).click();await page.waitForFunction(()=>history.state.strayMapFacilityNav.depth===1);
  await page.screenshot({path:path.join(evidence,`facility-grid-${viewport.width}.png`),fullPage:true});
  await page.locator('.facility-paging button').nth(1).click();assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),1);assert.match(await page.locator('.facility-paging').innerText(),/2 \/ 2/);checks++;
  await page.locator('.facility-paging button').nth(0).click();await page.locator('.facility-grid .sm-motion-marker').first().click();assert.equal(await panel.getAttribute('aria-hidden'),'false');assert.match(await panel.innerText(),/收容所約略位置，非拾獲地點/);checks++;
  await page.waitForTimeout(350);await page.screenshot({path:path.join(evidence,`facility-detail-${viewport.width}.png`),fullPage:true});
  assert.equal(await panel.evaluate(el=>{const p=el.getBoundingClientRect(),m=document.querySelector('#map').getBoundingClientRect();return p.left>=m.left&&p.right<=m.right;}),true);checks++;
  await page.locator('.facility-grid .sm-motion-marker').nth(1).click();assert.match(await panel.innerText(),new RegExp(id(2)));checks++;
  assert.deepEqual(await page.evaluate(()=>window.fixtureMap.getState()),{groupOpen:true,page:0,selectedId:id(2)});checks++;
  await page.evaluate(()=>{history.replaceState({...history.state,strayMapList:{search:'狗',region:'US-WA',kind:'DOG',pages:10,y:220},strayMapMode:'map'},'');window.fixtureHistory.remember();});
  await page.reload();await page.locator('.facility-cluster').waitFor();assert.equal(await group.isVisible(),true);assert.match(await panel.innerText(),new RegExp(id(2)));
  assert.deepEqual(await page.evaluate(()=>history.state.strayMapList),{search:'狗',region:'US-WA',kind:'DOG',pages:10,y:220});assert.equal(await page.evaluate(()=>history.state.strayMapMode),'map');checks++;
  await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await group.isVisible(),true);assert.match(await panel.innerText(),new RegExp(id(2)));checks++;
  body=fixture(now);body.reports=body.reports.filter(r=>r.id!==id(2));await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await group.isVisible(),true);assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal((await page.evaluate(()=>window.fixtureMap.getState())).selectedId,null);checks++;
  body=fixture(now);await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await panel.getAttribute('aria-hidden'),'true');await page.locator('.facility-grid .sm-motion-marker').nth(1).click();assert.match(await panel.innerText(),new RegExp(id(2)));checks++;
  await page.goBack({waitUntil:'commit'});assert.equal(await group.isVisible(),true);assert.equal(await panel.getAttribute('aria-hidden'),'true');checks++;
  await page.goBack({waitUntil:'commit'});assert.equal(await group.isHidden(),true);assert.equal(await panel.getAttribute('aria-hidden'),'true');checks++;
  assert.deepEqual(await page.evaluate(()=>history.state.strayMapList),{search:'狗',region:'US-WA',kind:'DOG',pages:10,y:220});assert.equal(await page.evaluate(()=>history.state.strayMapMode),'map');checks++;
  await cluster.focus();await page.keyboard.press('Enter');assert.equal(await group.isVisible(),true);checks++;
  await page.locator('.facility-grid .sm-motion-marker').first().focus();await page.keyboard.press('Enter');assert.equal(await panel.getAttribute('aria-hidden'),'false');await page.keyboard.press('Escape');await page.waitForFunction(()=>history.state.strayMapFacilityNav.depth===1);assert.equal(await panel.getAttribute('aria-hidden'),'true');assert.equal(await group.isVisible(),true);checks++;
  await page.keyboard.press('Escape');await page.waitForFunction(()=>history.state.strayMapFacilityNav.depth===0);assert.equal(await group.isHidden(),true);checks++;
  await cluster.click();
  await page.locator('#map').click({position:{x:10,y:200}});assert.equal(await group.isHidden(),true);checks++;
  if(viewport.width===390){const b=await cluster.boundingBox();await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);assert.equal(await group.isVisible(),true);await page.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);assert.equal(await group.isHidden(),true);checks++;}
  await page.emulateMedia({reducedMotion:'reduce'});await cluster.click();assert.equal(await page.locator('.facility-grid .sm-motion-marker').first().evaluate(el=>getComputedStyle(el).transitionDuration),'0s');checks++;
  let release;gate=new Promise(resolve=>{release=resolve;});await page.evaluate(()=>{void window.fixtureMap.refresh();});await page.waitForTimeout(50);assert.equal(await page.locator('.facility-cluster').count(),0);assert.equal(await page.locator('.facility-grid img').count(),0);gate=null;release();await page.locator('.facility-cluster').waitFor();checks++;
  const started=new Promise(resolve=>{gateSeen=resolve;});gate=new Promise(resolve=>{release=resolve;});await page.evaluate(()=>{void window.fixtureMap.refresh();});await started;await page.clock.fastForward(8100);assert.match(await page.locator('#status').innerText(),/無法確認/);assert.equal(await page.locator('.facility-cluster').count(),0);gate=null;gateSeen=null;release();checks++;
  code=503;await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);assert.equal(await page.locator('.facility-grid img').count(),0);assert.match(await page.locator('#status').innerText(),/無法確認/);checks++;
  code=200;body=fixture(now,0);await page.evaluate(()=>window.fixtureMap.refresh());assert.match(await page.locator('#status').innerText(),/沒有可顯示/);assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now);body.facility.location.latitude=0;await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);assert.match(await page.locator('#status').innerText(),/無法確認/);checks++;
  body=fixture(now);body.facility.id='UNKNOWN_SOURCE';await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now);body.reports[0].photo.url='https://example.invalid/bad';await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now);body.reports[1].id=body.reports[0].id;await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now);body.nextCursor=id(5);await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now);await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),1);await page.clock.fastForward(61000);assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  body=fixture(now+61000);body.reports[0].id=id(99);body.reports[0].photo.url=photo(99);mediaCode=404;await page.evaluate(()=>window.fixtureMap.refresh());await page.locator('.facility-cluster').waitFor({state:'detached'});assert.match(await page.locator('#status').innerText(),/照片資料目前無法確認/);checks++;
  assert.deepEqual(external,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;await page.evaluate(()=>window.fixtureMap.destroy());await page.close();
 }
 const result={synthetic:true,checks,viewports:[1280,390],osmRealTileRequests:0,productionWrites:0};fs.writeFileSync(path.join(evidence,'facility-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
