'use strict';
// Only the simulator-manager assigned Android Chrome; all network is intercepted.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {execFileSync,execFile}=require('node:child_process'),{promisify}=require('node:util'),{chromium}=require('playwright');
const serial=process.env.SIM_MANAGER_SERIAL;if(!serial)throw Error('Android simulator-manager lease required');
const adb=(...args)=>execFileSync(process.env.ADB||'adb',['-s',serial,...args],{encoding:'utf8',timeout:8000}).trim();
const pressBack=()=>promisify(execFile)(process.env.ADB||'adb',['-s',serial,'shell','input','keyevent','4']);
const dir=__dirname,assets=path.join(dir,'../../public/AiHankApps/stray-map'),evidence=process.argv[2];
if(!evidence||!path.isAbsolute(evidence))throw Error('absolute evidence directory required');fs.mkdirSync(evidence,{recursive:true});
const files={'/':['facility-fixture.html','text/html'],'/facility-fixture.js':['facility-fixture.js','text/javascript'],'/marker-motion.js':[path.join(assets,'marker-motion.js'),'text/javascript'],'/marker-motion.css':[path.join(assets,'marker-motion.css'),'text/css'],'/facility-history.js':[path.join(assets,'facility-history.js'),'text/javascript'],'/facility-map.js':[path.join(assets,'facility-map.js'),'text/javascript'],'/facility-map.css':[path.join(assets,'facility-map.css'),'text/css']};
let unavailable=false;
const server=http.createServer((req,res)=>{if(req.url==='/blank'){res.writeHead(200,{'content-type':'text/html'}).end('<title>合成測試</title>');return;}if(req.url.startsWith('/api/aihankapps/stray-map/facility-map?')){const now=Date.now(),id='photo_'+'1'.repeat(32);if(unavailable){res.writeHead(503).end();return;}res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({coverage:'CHECKED_SUBSET',facility:{id:'KING_COUNTY_PET_ADOPTION_CENTER',semantics:'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION',location:{latitude:47.4084,longitude:-122.2548,precision:'APPROXIMATE_FACILITY'}},reports:[{id,animalKind:'DOG',latestFacilityCheckAt:new Date(now-1000).toISOString(),visibleUntil:new Date(now+60000).toISOString(),facilityValidUntil:new Date(now+60000).toISOString(),photo:{url:'/external-intake/v1/facility-map/photo/'+id}}],nextCursor:null}));return;}const f=files[req.url];if(!f){res.writeHead(404).end();return;}res.writeHead(200,{'content-type':f[1]}).end(fs.readFileSync(path.resolve(dir,f[0])));});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;let forward,browser,page,tiles=0,external=[];
try{
 adb('reverse',`tcp:${port}`,`tcp:${port}`);adb('shell','am','start','-a','android.intent.action.VIEW','-d',`http://127.0.0.1:${port}/blank`,'com.android.chrome');
 forward=adb('forward','tcp:0','localabstract:chrome_devtools_remote');
 let lastConnect='';for(let i=0;i<25&&!browser;i++){try{browser=await chromium.connectOverCDP(`http://127.0.0.1:${forward}`,{timeout:3000});}catch(error){lastConnect=error.message;await new Promise(r=>setTimeout(r,500));}}
 if(!browser)throw Error(`Android Chrome DevTools unavailable: ${lastConnect}`);const context=browser.contexts()[0];
 for(let i=0;i<25&&!page;i++){page=context.pages().find(p=>p.url().includes(`127.0.0.1:${port}/blank`));if(!page)await new Promise(r=>setTimeout(r,300));}
 if(!page)throw Error('Synthetic Android page unavailable');page.setDefaultTimeout(10000);
 await page.route('**/*',async route=>{const u=new URL(route.request().url());
  if(u.hostname==='tile.openstreetmap.org'){tiles++;assert.equal(route.request().headers().referer,`http://127.0.0.1:${port}/`);return route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#edf2eb"/></svg>'});}
  if(u.hostname==='cdn.jsdelivr.net'){const css=u.pathname.endsWith('.css');return route.fulfill({status:200,contentType:css?'text/css':'text/javascript',body:fs.readFileSync(css?'/tmp/stray-leaflet-1.9.4.css':'/tmp/stray-leaflet-1.9.4.js')});}
  if(u.hostname==='api-production-8bc1.up.railway.app')return route.fulfill({status:200,headers:{'cache-control':'no-store'},contentType:'image/svg+xml',body:fs.readFileSync(path.join(dir,'fixture-a.svg'))});
  if(u.hostname==='127.0.0.1')return route.continue();external.push(u.href);return route.abort();});
 await page.goto(`http://127.0.0.1:${port}/`);const group=page.locator('.facility-group'),panel=page.locator('.sm-motion-panel');
 await page.locator('.facility-cluster').tap();assert.equal(await group.isVisible(),true);await page.locator('.facility-grid .sm-motion-marker').first().tap();assert.equal(await panel.getAttribute('aria-hidden'),'false');
 await page.screenshot({path:path.join(evidence,'facility-android-detail.png')});
 await pressBack();await page.waitForFunction(()=>document.querySelector('.sm-motion-panel').getAttribute('aria-hidden')==='true');assert.equal(await group.isVisible(),true);
 await pressBack();await page.waitForFunction(()=>document.querySelector('.facility-group').hidden);assert.equal(await group.isHidden(),true);assert.match(page.url(),new RegExp(`127.0.0.1:${port}`));
 unavailable=true;await page.evaluate(()=>window.fixtureMap.refresh());assert.equal(await page.locator('.facility-cluster').count(),0);assert.match(await page.locator('#status').innerText(),/無法確認/);assert.ok(tiles>0);assert.deepEqual(external,[]);
 console.log(JSON.stringify({synthetic:true,platform:'Android Chrome',checks:5,androidBackPresses:2,osmRealTileRequests:0,productionWrites:0}));
}finally{if(page)try{await page.unrouteAll();}catch(_){} if(forward)try{adb('forward','--remove',`tcp:${forward}`);}catch(_){}try{adb('reverse','--remove',`tcp:${port}`);}catch(_){}if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
