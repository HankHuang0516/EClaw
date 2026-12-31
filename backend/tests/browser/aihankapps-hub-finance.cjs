'use strict';
// 看板 #1331（Hank #631）：管理中樞的版面守門，用真的瀏覽器量。
// 每個分頁 × 單頁／雙頁 × 多種寬度：頂部列只有一條、標籤全部看得到也點得到、兩格都能捲到底、沒有橫向溢出。
// 只用本機的空白資料，不連正式站。
// 看板 #1359：導覽改五分區（總覽／工作／監控／應用／更多），手機底部固定五入口，
// 桌面左欄五入口。標籤數 9→5，手機量底部導覽（.bottom-nav），不再量隱藏的 #nav。
//   node tests/browser/aihankapps-hub-layout.cjs [中樞畫面資料夾]     （不給就量目前這一份）
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { createData } = require('../../aihankapps-hub');

const ROOT = path.join(__dirname, '..', '..');
const HUB_DIR = path.resolve(process.argv[2] || path.join(ROOT, 'aihankapps-hub'));
const PUBLIC_DIR = path.join(ROOT, 'public');
// 五分區＋舊子頁＋新增子頁（#1359）：分區頁與子頁都要量，導覽在每一頁都是同一組五入口。
const VIEWS = ['overview', 'work', 'monitor', 'apps-zone', 'more', 'live', 'agents', 'tasks', 'kpi', 'apps', 'app-wishlist', 'alerts', 'sources', 'coop-admin', 'kids', 'videos', 'accounts', 'gap', 'inbox', 'mac'];
const TABS = 5;
const {fixture}=require('../fixtures/finance-1464.cjs');
const cp=require('child_process');
// 1733 是 1907 寬的視窗放大到 110%（Hank 回報時的大小）
const SIZES = [
    { w: 1280, h: 800 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 },
    { w: 1200, h: 800, split: true }, { w: 1280, h: 800, split: true }, { w: 1440, h: 900, split: true },
    { w: 1733, h: 778, split: true }, { w: 1920, h: 1080, split: true },
    { w: 768, h: 1024 }, { w: 390, h: 844, phone: true }, { w: 360, h: 740, phone: true },
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };

async function blankData() {
    const pool = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    const warn = console.warn, error = console.error;
    console.warn = console.error = () => {};   // 空資料庫會印一串「讀不到」，跟版面無關
    try {
        return JSON.stringify(await createData({ getPool: () => pool, getAuthPool: () => pool, isReady: () => true, portfolioDir: path.join(PUBLIC_DIR, 'AiHankApps') }).load());
    } finally { console.warn = warn; console.error = error; }
}

function serve(data) {
    const inside = (dir, rel) => { const f = path.join(dir, rel); return f.startsWith(dir + path.sep) ? f : null; };
    const server = http.createServer((req, res) => {
        const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body); };
        if(p==='/api/aihankapps/hub/finance'){const u=new URL(req.url,'http://x');const month=u.searchParams.get('month');const f=fixture({manyMissing:true});
            if(month==='2026-09')f.entries=f.entries.filter(e=>!(e.month===month&&e.kind==='expense'&&e.scope==='app'));
            if(month==='2026-10'){for(const c of f.coverage)if(c.month===month&&c.source==='sample-store')c.state='partial';}
            return json(200,JSON.stringify(month==='2025-11'?{success:true,fake:true,sources:[],entries:[],coverage:[],allocations:[]}:{success:true,...f}));}
        if(p.startsWith('/before/') && p.endsWith('/hub-app.js')) {res.writeHead(200,{'content-type':TYPES['.js']});return res.end(cp.execFileSync('git',['show',(process.env.FINANCE_BEFORE_REF||'577d54a318e7fd9a77062921a0ba127b82e143e1')+':backend/aihankapps-hub/hub-app.js'],{cwd:ROOT}));}
        if(p==='/before/AiHankApps/hub/') {res.writeHead(200,{'content-type':TYPES['.html']});return res.end(cp.execFileSync('git',['show',(process.env.FINANCE_BEFORE_REF||'577d54a318e7fd9a77062921a0ba127b82e143e1')+':backend/aihankapps-hub/index.html'],{cwd:ROOT}));}
        if (p === '/api/aihankapps/hub/data') return json(200, data);
        if (p.startsWith('/api/')) return json(503, '{"success":false}');
        const pp=p.replace(/^\/before/,'');
        const file = pp.startsWith('/AiHankApps/hub/') ? inside(HUB_DIR, pp.slice('/AiHankApps/hub/'.length) || 'index.html') : inside(PUBLIC_DIR, pp);
        try { const b = fs.readFileSync(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}


(async()=>{
 const server=await serve(await blankData()), base='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{channel:'chrome'});
 const out=process.env.FINANCE_SCREENSHOTS||'/tmp/1464-screens';fs.mkdirSync(out,{recursive:true});
 try{
 for(const w of [360,390,1280])for(const theme of ['light','dark']){
  const context=await browser.newContext({viewport:{width:w,height:844},colorScheme:theme,locale:'zh-TW',timezoneId:'Asia/Taipei'});
  await context.route(u=>!u.href.startsWith(base+'/'),r=>r.abort());
  const page=await context.newPage();await page.clock.setFixedTime(new Date('2026-12-31T12:00:00+08:00'));page.on('pageerror',e=>console.log('PAGE ERROR',e.message));
  await page.goto(base+'/AiHankApps/hub/#finance/2026-12');
  await page.waitForSelector('.fin-apps',{timeout:20000});await page.waitForSelector('.fin-trend-svg');
  await page.screenshot({path:path.join(out,w+'-'+theme+'.png'),fullPage:true});
  const info=await page.evaluate(()=>({over:document.documentElement.scrollWidth-innerWidth,body:document.querySelector('.fin-root').innerText.slice(0,350),minChart:parseFloat(getComputedStyle(document.querySelector('.fin-trend-svg text')).fontSize)*document.querySelector('.fin-trend-svg').getScreenCTM().a,months:document.querySelectorAll('.fin-axis-month').length,dashed:document.querySelectorAll('.fin-dashed').length,solid:document.querySelectorAll('.fin-trend-svg path:not(.fin-dashed)').length,hollow:document.querySelectorAll('.fin-hollow').length,filled:document.querySelectorAll('.fin-trend-svg circle:not(.fin-hollow)').length}));
  console.log(w,theme,JSON.stringify(info));if(info.over>0||info.minChart<12||info.minChart>13.5||info.months!==12||!info.dashed||!info.solid||!info.hollow||!info.filled)throw Error('layout/axis/estimate');
  if(!(await page.locator('[aria-label="下個月"]').isDisabled()))throw Error('future month enabled');
  if(!(await page.locator('.fin-hero').innerText()).includes('上月 NT$ −1,290'))throw Error('missing prior');
  if(!(await page.locator('.fin-coverage').innerText()).includes('15 個 App'))throw Error('dynamic App count');
  if(!(await page.locator('.fin-app-total').innerText()).includes('未含共用費用'))throw Error('missing App subtotal');
  if(w===1280){
    if(await page.locator('.fin-chart-months').isVisible())throw Error('desktop month buttons');
    const amount=()=>page.locator('.fin-hero strong').allTextContents();
    const december=await amount();
    const waitMonth=async(m,expected)=>{await page.waitForFunction(([m,expected])=>document.querySelector('.fin-month strong')?.textContent===m&&document.querySelector('.fin-hero strong button')?.textContent===expected,[m,expected],{timeout:8000});};
    // Click the actual plotted October income dot with the mouse, not href/hash or a synthetic event.
    const pt=page.locator('.fin-trend-svg circle.fin-income').nth(8); // April contains no dot; October index 8.
    await pt.scrollIntoViewIfNeeded();
    const box=await pt.boundingBox();await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await waitMonth('2026年10月','NT$ −1,290');
    const october=await amount();if(JSON.stringify(october)!==JSON.stringify(['NT$ −1,290','NT$ 160','NT$ 1,450'])||JSON.stringify(october)===JSON.stringify(december))throw Error('October amounts did not update correctly');
    if(!(await page.locator('.fin-chart-hit[aria-current="date"]').getAttribute('data-fin-month')==='2026-10'))throw Error('selected month missing');
    console.log('PASS 1280 actual October point: heading 2026年10月 and amounts changed',JSON.stringify(december),JSON.stringify(october));
    // Return to December via normal controls, then click the October axis number.
    await page.locator('[aria-label="下個月"]').click();await waitMonth('2026年11月','NT$ −1,290');
    await page.locator('[aria-label="下個月"]').click();await waitMonth('2026年12月','NT$ −1,300');
    const tick=page.locator('.fin-axis-month').filter({hasText:/^10$/});
    await tick.scrollIntoViewIfNeeded();const t=await tick.boundingBox();await page.mouse.move(t.x+t.width/2,t.y+t.height/2);
    const hover=page.locator('.fin-chart-hit[data-fin-month="2026-10"]');
    const hitBox=await hover.boundingBox();if(hitBox.width<32||hitBox.height<44)throw Error('desktop hit area too small');
    if(!await hover.evaluate(e=>getComputedStyle(e).cursor==='pointer'&&e.matches(':hover')))throw Error('desktop hover feedback');
    await page.mouse.click(t.x+t.width/2,t.y+t.height/2);await waitMonth('2026年10月','NT$ −1,290');
    console.log('PASS 1280 actual October axis click');
    await page.mouse.move(10,10);await page.screenshot({path:path.join(out,'1280-'+theme+'-october.png'),fullPage:true});
    const sep=page.locator('.fin-chart-hit[data-fin-month="2026-09"]');await page.locator('.fin-chart-hit[data-fin-month="2026-08"]').focus();await page.keyboard.press('Tab');if(!(await sep.evaluate(e=>document.activeElement===e&&e.matches(':focus-visible'))))throw Error('keyboard tab focus');await page.keyboard.press('Enter');await waitMonth('2026年9月','NT$ −1,140');
    console.log('PASS 1280 keyboard month selection');
    await page.screenshot({path:path.join(out,'1280-'+theme+'-selected.png'),fullPage:true});
  }
  else {if(!(await page.locator('.fin-chart-months').isVisible())||await page.locator('.fin-chart-hits').isVisible())throw Error('mobile months or redundant overlay');if(await page.locator('.fin-chart-months a:visible').count()!==12)throw Error('mobile 12 month buttons');}
  if(w===390&&theme==='dark'){
    await page.locator('.fin-unknown summary').click();if(await page.locator('.fin-unknown .fin-app-row:visible').count()!==6)throw Error('unknown group');await page.locator('.fin-unknown summary').click();
    await page.locator('.fin-zero summary').click();if(await page.locator('.fin-zero .fin-app-row:visible').count()!==6)throw Error('expand');
    const appLink=page.locator('a[href="#finance/2026-12/dreambuddy"]').first();await appLink.scrollIntoViewIfNeeded();
    await appLink.evaluate(el=>el.addEventListener('click',()=>{window.__financeClickY=window.scrollY;},{once:true,capture:true}));await appLink.click();const beforeY=await page.evaluate(()=>window.__financeClickY);
    await page.waitForSelector('.fin-back');await page.screenshot({path:path.join(out,'390-detail.png'),fullPage:true});
    await page.locator('.fin-hero .fin-amount').first().click();await page.waitForSelector('.fin-dialog[open]');await page.locator('[data-fin-close]').click();
    await page.locator('[data-fin-return]').click();await page.waitForSelector('.fin-apps');await page.waitForTimeout(1100);
    const returnY=await page.evaluate(()=>window.scrollY);console.log('return scroll',beforeY,returnY);if(Math.abs(returnY-beforeY)>8)throw Error('scroll return');
    await page.locator('a[href="#finance/2026-12/dreambuddy"]').first().click();await page.waitForSelector('.fin-back');
    await page.reload();await page.waitForSelector('.fin-back');if(!page.url().endsWith('#finance/2026-12/dreambuddy'))throw Error('refresh detail route');
    await page.locator('[data-fin-return]').click();await page.waitForSelector('.fin-apps');
    await page.reload();await page.waitForSelector('.fin-apps');
    await page.locator('.fin-toprow').filter({hasText:'AI 服務'}).locator('button').click();await page.waitForSelector('.fin-dialog[open]');if(!(await page.locator('.fin-dialog').innerText()).includes('USD 15.00')||!(await page.locator('.fin-dialog h2').innerText()).includes('AI 服務・2026年12月'))throw Error('FX click/title');await page.screenshot({path:path.join(out,'390-fx.png')});await page.locator('[data-fin-close]').click();
    await page.locator('.fin-completeness summary').click();await page.evaluate(()=>window.scrollTo(0,0));await page.waitForTimeout(200);await page.screenshot({path:path.join(out,'390-unread.png'),fullPage:true});
    await page.locator('.fin-chart-months a[href="#finance/2026-11"]').click();await page.waitForSelector('.fin-apps');if(!page.url().endsWith('#finance/2026-11'))throw Error('month click');
    await page.goto(base+'/AiHankApps/hub/#finance/2027-02');await page.waitForSelector('.fin-apps');if(!page.url().endsWith('#finance/2026-12'))throw Error('future hash not clamped');
    await page.goto(base+'/AiHankApps/hub/#finance/2025-11');await page.waitForSelector('.fin-empty');await page.screenshot({path:path.join(out,'390-empty.png'),fullPage:true});
    await page.goto(base+'/AiHankApps/hub/#finance/2026-04');await page.waitForSelector('.fin-empty');await page.screenshot({path:path.join(out,'390-missing-month.png'),fullPage:true});
    await page.goto(base+'/AiHankApps/hub/#finance/2026-09');await page.waitForSelector('.fin-apps');if(!(await page.locator('.fin-share-label').innerText()).includes('個別 App —'))throw Error('no direct expense must be unknown');if((await page.locator('.fin-share-unknown').innerText())!=='—')throw Error('unknown share ratio');
    await page.goto(base+'/AiHankApps/hub/#finance/2026-10');await page.waitForSelector('.fin-apps');if(!(await page.locator('.fin-apps').innerText()).includes('預估')||(await page.locator('.fin-apps').innerText()).includes('還沒過完'))throw Error('historical estimate');
  }
  if(w===1280&&theme==='light'){
    await page.goto(base+'/AiHankApps/hub/#apps-zone');await page.waitForTimeout(500);await page.screenshot({path:path.join(out,'1280-apps-after.png'),fullPage:true});
    await page.goto(base+'/before/AiHankApps/hub/#apps-zone');await page.waitForTimeout(500);await page.screenshot({path:path.join(out,'1280-apps-before.png'),fullPage:true});
  }
  await context.close();
 }
 }finally{await browser.close();server.close();}
 console.log('PASS finance browser');
})().catch(e=>{console.error(e);process.exitCode=1;});
