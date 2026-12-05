'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),express=require('express'),{chromium}=require('playwright');
const {createRouter,FACILITY_UPSTREAM,UPSTREAM}=require('../../aihankapps-stray-map-web');
const evidence=process.argv[2];if(!evidence||!path.isAbsolute(evidence))throw Error('absolute evidence directory required');fs.mkdirSync(evidence,{recursive:true});
const id=n=>'photo_'+n.toString(16).padStart(32,'0');const now=Date.now();let facilityMode='ok',facilityExpiry=now+120000;
const data=Array.from({length:70},(_,i)=>({id:id(i+1),title:`Synthetic cat ${i+1}`,description:'Original source text',locale:'en-US',animalKind:'CAT',type:'FOUND',location:{countryCode:'TW',regionCode:'TW-TPE'},source:{label:'Synthetic source'},photo:{url:`/external-intake/v1/photo-media/${id(i+1)}`},visibleUntil:new Date(now+3600000).toISOString()}));
const facility=()=>({coverage:'CHECKED_SUBSET',facility:facilityMode==='empty'?null:{id:'KING_COUNTY_PET_ADOPTION_CENTER',semantics:'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION',location:{latitude:47.4084,longitude:-122.2548,precision:'APPROXIMATE_FACILITY'}},reports:facilityMode==='empty'?[]:[1,2,3,4,5].map((n)=>({id:id(n),animalKind:n%2?'DOG':'CAT',latestFacilityCheckAt:new Date(now-1000).toISOString(),visibleUntil:new Date(now+120000).toISOString(),facilityValidUntil:new Date(facilityExpiry).toISOString(),photo:{url:`/external-intake/v1/facility-map/photo/${id(n)}`}})),nextCursor:null});
const app=express();let upstreamCalls=0;
const fetchImpl=async (url,options)=>{
    assert.equal(options.method,'GET');assert.deepEqual(options.headers,{Accept:'application/json'});assert.equal(options.redirect,'error');upstreamCalls++;
    if(url.startsWith(FACILITY_UPSTREAM)){assert.match(url,/west=-123&south=47&east=-122&north=48&limit=100/);return facilityMode==='error'?new Response('{}',{status:503,headers:{'Content-Type':'application/json'}}):Response.json(facility());}
    assert.ok(url.startsWith(UPSTREAM));const u=new URL(url),cursor=u.searchParams.get('cursor'),start=cursor?data.findIndex(c=>c.id===cursor)+1:0,cards=data.slice(start,start+10);
    return Response.json({success:true,cards,nextCursor:start+10<data.length?cards.at(-1).id:null});
};
app.use('/api/aihankapps/stray-map',createRouter({fetchImpl}));
for(const name of ['stray-map','stray-map-settings','stray-map-i18n'])app.use(`/AiHankApps/${name}`,express.static(path.resolve(__dirname,`../../public/AiHankApps/${name}`)));
const tile='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#edf2eb"/><path d="M0 128h256M128 0v256" stroke="#d9e3d7"/></svg>';
(async()=>{const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));let browser,checks=0;
try{
 const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  facilityMode='ok';facilityExpiry=now+120000;
  const page=await browser.newPage({viewport,locale:'zh-TW',hasTouch:viewport.width===390});page.setDefaultTimeout(6000);await page.clock.install({time:now});let tiles=0,external=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{const u=new URL(route.request().url());
   if(u.hostname==='tile.openstreetmap.org'){tiles++;assert.equal(route.request().headers().referer,base+'/');return route.fulfill({status:200,contentType:'image/svg+xml',body:tile});}
   if(u.hostname==='cdn.jsdelivr.net'){const css=u.pathname.endsWith('.css');return route.fulfill({status:200,contentType:css?'text/css':'text/javascript',body:fs.readFileSync(css?'/tmp/stray-leaflet-1.9.4.css':'/tmp/stray-leaflet-1.9.4.js')});}
   if(u.hostname==='api-production-8bc1.up.railway.app'){assert.match(u.pathname,/^\/external-intake\/v1\/(facility-map\/photo|photo-media)\/photo_[a-f0-9]{32}$/);return route.fulfill({status:200,headers:{'cache-control':'no-store'},contentType:'image/svg+xml',body:fs.readFileSync(path.resolve(__dirname,'map-specimen/media/a.svg'))});}
   if(u.hostname==='127.0.0.1')return route.continue();external.push(u.href);return route.abort();});
  await page.goto(base+'/AiHankApps/stray-map/');await page.waitForFunction(()=>document.querySelectorAll('.card').length===50);
  assert.equal(await page.locator('#list-view').isVisible(),true);assert.equal(await page.locator('#map-view').isHidden(),true);assert.equal(tiles,0);checks++;
  await page.locator('#more').click();await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);
  await page.locator('#search').fill('Synthetic cat');await page.locator('#kind').selectOption('CAT');await page.locator('#region').selectOption('TW · TW-TPE');
  await page.evaluate(()=>scrollTo(0,1400));const listY=await page.evaluate(()=>scrollY);assert.ok(listY>300);checks++;
  await page.locator('#show-map').evaluate(e=>e.click());await page.locator('.facility-cluster').waitFor();assert.ok(tiles>0);assert.equal(await page.locator('.toolbar').isHidden(),true);assert.match(await page.locator('.scope').innerText(),/收容所/);checks++;
  await page.goBack();assert.equal(await page.locator('#list-view').isVisible(),true);assert.equal(await page.locator('#search').inputValue(),'Synthetic cat');checks++;
  await page.goForward();await page.locator('.facility-cluster').waitFor();assert.equal(await page.locator('#map-view').isVisible(),true);checks++;
  assert.equal(await page.locator('.leaflet-tile').first().getAttribute('referrerpolicy'),'strict-origin-when-cross-origin');assert.match(await page.locator('.leaflet-control-attribution').innerText(),/OpenStreetMap contributors/);checks++;
  await page.locator('.facility-cluster').click();assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),4);await page.locator('.facility-grid .sm-motion-marker').nth(1).click();assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'false');checks++;
  await page.locator('.facility-grid .sm-motion-marker').nth(2).click();assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(3)));checks++;
  await page.goBack();assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));checks++;
  await page.goBack();assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'true');assert.equal(await page.locator('.facility-group').isVisible(),true);checks++;
  await page.goForward();assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));await page.goForward();assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(3)));checks++;
  await page.locator('.sm-motion-close').click();try{await page.waitForFunction(id=>document.querySelector('.sm-motion-copy')?.textContent.includes(id),id(2));}catch(e){console.error('CLOSE_STATE',await page.evaluate(()=>({history:history.state,panel:document.querySelector('.sm-motion-copy')?.textContent})));throw e;}checks++;
  await page.locator('.sm-motion-close').click();await page.waitForFunction(()=>document.querySelector('.sm-motion-panel')?.getAttribute('aria-hidden')==='true');checks++;
  await page.locator('.facility-grid .sm-motion-marker').nth(1).click();
  await page.locator('.facility-paging button').last().click();assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),1);assert.match(await page.locator('.facility-paging span').innerText(),/2\s*\/\s*2/);assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'true');checks++;
  await page.goBack();assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),4);await page.goForward();assert.equal(await page.locator('.facility-grid .sm-motion-marker').count(),1);checks++;
  await page.locator('.facility-group-close').click();await page.waitForFunction(()=>document.querySelector('.facility-group')?.hidden);assert.equal(await page.locator('#map-view').isVisible(),true);checks++;
  await page.locator('.facility-cluster').click();await page.locator('.facility-paging button').first().click();await page.locator('.facility-grid .sm-motion-marker').nth(1).click();
  await page.waitForTimeout(350);await page.screenshot({path:path.join(evidence,`host-map-${viewport.width}.png`),fullPage:true});
  for(const lang of ['zh-Hant','zh-Hans','en','ja','ko','th','vi','id']){
   await page.locator('[data-language-select]').selectOption(lang);
   assert.equal(await page.locator('#show-map').innerText(),await page.evaluate(()=>window.StrayMapLanguage.t('mapView')));
   assert.equal(await page.locator('.facility-group-header strong').innerText(),await page.evaluate(()=>window.StrayMapLanguage.t('mapAnimals')));
   assert.equal(await page.locator('.sm-motion-close').getAttribute('aria-label'),await page.evaluate(()=>window.StrayMapLanguage.t('mapClosePhoto')));
   assert.equal(await page.locator('.facility-group-close').getAttribute('aria-label'),await page.evaluate(()=>window.StrayMapLanguage.t('mapCloseList')));
   assert.equal(await page.locator('.facility-paging button').first().innerText(),await page.evaluate(()=>window.StrayMapLanguage.t('mapPrev')));
   assert.equal(await page.locator('.leaflet-control-zoom-in').getAttribute('aria-label'),await page.evaluate(()=>window.StrayMapLanguage.t('mapZoomIn')));
   assert.equal(await page.locator('#map-view h2').innerText(),await page.evaluate(()=>window.StrayMapLanguage.t('mapHeading')));
   assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'false');
   assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));
   assert.equal(await page.locator('#map-status').innerText(),await page.evaluate(()=>window.StrayMapLanguage.t('mapDataCount',{count:5})));checks++;
  }
  await page.locator('[data-language-select]').selectOption('zh-Hant');
  await page.locator('#show-list').evaluate(e=>e.click());await page.waitForFunction(y=>Math.abs(scrollY-y)<4,listY);assert.equal(await page.locator('#search').inputValue(),'Synthetic cat');
  await page.locator('#show-map').evaluate(e=>e.click());await page.locator('.facility-cluster').waitFor();await page.waitForFunction(()=>document.querySelector('.sm-motion-panel')?.getAttribute('aria-hidden')==='false');assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));checks++;
  await page.locator('.sm-motion-close').click();assert.equal(await page.locator('.facility-group').isVisible(),true);assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'true');checks++;
  await page.locator('.facility-group-close').click();assert.equal(await page.locator('#map-view').isVisible(),true);assert.equal(await page.locator('.facility-group').isHidden(),true);checks++;
  await page.goBack();assert.equal(await page.locator('#list-view').isVisible(),true);await page.goForward();await page.locator('.facility-cluster').waitFor();assert.equal(await page.locator('.facility-group').isHidden(),true);checks++;
  await page.locator('.facility-cluster').click();await page.locator('.facility-grid .sm-motion-marker').nth(1).click();
  await page.locator('#settings-link').evaluate(e=>e.click());await page.waitForURL('**/stray-map-settings/');await page.getByRole('link',{name:'返回浪浪地圖'}).click();await page.waitForURL('**/stray-map/');
  await page.locator('.facility-cluster').waitFor();await page.waitForFunction(()=>document.querySelector('.sm-motion-panel')?.getAttribute('aria-hidden')==='false');
  assert.equal(await page.locator('#map-view').isVisible(),true);assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));checks++;
  await page.goBack();assert.equal(await page.locator('.facility-group').isVisible(),true);assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'true');checks++;
  await page.goBack();assert.equal(await page.locator('.facility-group').isHidden(),true);checks++;
  await page.goBack();assert.equal(await page.locator('#list-view').isVisible(),true);checks++;
  await page.goBack();await page.locator('.facility-cluster').waitFor();await page.waitForFunction(()=>document.querySelector('.sm-motion-panel')?.getAttribute('aria-hidden')==='false');assert.match(await page.locator('.sm-motion-panel').innerText(),new RegExp(id(2)));checks++;
  await page.goBack();assert.equal(await page.locator('.facility-group').isVisible(),true);assert.equal(await page.locator('.sm-motion-panel').getAttribute('aria-hidden'),'true');checks++;
  await page.goBack();assert.equal(await page.locator('.facility-group').isHidden(),true);assert.equal(await page.locator('#map-view').isVisible(),true);checks++;
  await page.locator('#show-list').evaluate(e=>e.click());await page.waitForFunction(()=>document.querySelectorAll('.card').length===70);await page.waitForFunction(y=>Math.abs(scrollY-y)<4,listY);
  assert.equal(await page.locator('#search').inputValue(),'Synthetic cat');assert.equal(await page.locator('#kind').inputValue(),'CAT');assert.equal(await page.locator('#region').inputValue(),'TW · TW-TPE');assert.equal(await page.locator('.card h3').first().innerText(),'Synthetic cat 1');checks++;
  await page.locator('#show-map').evaluate(e=>e.click());await page.locator('.facility-cluster').waitFor();
  facilityMode='error';await page.clock.fastForward(16000);await page.waitForFunction(()=>document.querySelector('#map-status').textContent.includes('無法確認'));assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  await page.context().setOffline(true);await page.clock.fastForward(16000);await page.waitForFunction(()=>document.querySelector('#map-status').textContent.includes('沒有網路'));assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  facilityMode='empty';await page.context().setOffline(false);await page.waitForFunction(()=>document.querySelector('#map-status').textContent.includes('沒有可顯示'));assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  facilityMode='ok';facilityExpiry=await page.evaluate(()=>Date.now()+20000);await page.clock.fastForward(16000);await page.locator('.facility-cluster').waitFor();await page.clock.fastForward(5000);await page.waitForFunction(()=>document.querySelector('#map-status').textContent.includes('無法確認'));assert.equal(await page.locator('.facility-cluster').count(),0);checks++;
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;
  await page.screenshot({path:path.join(evidence,`host-${viewport.width}.png`),fullPage:true});await page.close();
 }
 const noLeaflet=await browser.newPage({viewport:{width:390,height:844},locale:'en-US'});let strayTiles=0;
 await noLeaflet.route('**/*',async route=>{const u=new URL(route.request().url());if(u.hostname==='cdn.jsdelivr.net')return route.abort();if(u.hostname==='tile.openstreetmap.org'){strayTiles++;return route.abort();}if(u.hostname==='api-production-8bc1.up.railway.app')return route.fulfill({status:404,body:''});return u.hostname==='127.0.0.1'?route.continue():route.abort();});
 await noLeaflet.goto(base+'/AiHankApps/stray-map/');await noLeaflet.waitForFunction(()=>document.querySelectorAll('.card').length===50);await noLeaflet.locator('#show-map').click();assert.equal(await noLeaflet.locator('#map-status').innerText(),'The map could not be loaded.');await noLeaflet.locator('#show-list').click();assert.equal(await noLeaflet.locator('#list-view').isVisible(),true);assert.equal(strayTiles,0);checks++;await noLeaflet.close();
 const result={synthetic:true,checks,viewports:[1280,390],languages:8,bridge:'real local router with mocked upstream',upstreamCalls,osmRealTileRequests:0,productionWrites:0};fs.writeFileSync(path.join(evidence,'host-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
