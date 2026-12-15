const assert=require('node:assert/strict'), path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH || '../../../backend/node_modules/playwright');
const {fixture,fakeImage,sample}=require('../../../backend/tests/jest/helpers/scam-records-fixture');
(async()=>{
 const base='http://127.0.0.1:18199';
 const f=fixture({png:await fakeImage(),origin:base});
 f.rows().cases.push({id:'10000000-0000-4000-8000-000000000003',state:'public',details:{...sample,accountName:'@qa-fake-shop-c',accountUrl:'https://www.threads.com/@qa-fake-shop-c',title:'展示案例：核對後撤下的重複刊登',classification:'confirmed'},review_actor:'admin',reviewed_at:new Date()});
 const server=await new Promise(resolve=>{const s=f.app.listen(18199,'127.0.0.1',()=>resolve(s));});
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
 try{
  const errors=[],outside=[];
  for (const mobile of [false,true]){
   const ctx=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},extraHTTPHeaders:{'x-test-admin':'yes'}});
   await ctx.route('**/*',route=>{if(route.request().url().startsWith(base+'/'))return route.continue();outside.push(route.request().url());return route.abort();});
   const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
   async function shot(n,fullPage=true){ await p.evaluate(()=>document.fonts.ready); assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow '+n); await p.screenshot({path:path.join(__dirname,n+'.png'),fullPage}); }
   await p.goto(base+'/scam-records/');
   await p.getByRole('link',{name:'@qa-fake-shop-a',exact:true}).waitFor();
   assert.equal(await p.getByRole('link',{name:'@qa-fake-shop-a',exact:true}).getAttribute('href'),sample.accountUrl);
   if(!mobile){assert.equal(await p.getByText('已確認',{exact:true}).count(),1);await shot('01-list-desktop');}
   await p.getByRole('link',{name:'查看證據及處理方式'}).first().click();
   await p.getByText('LINE ID：qa.fake.line.demo',{exact:true}).waitFor();
   await p.locator('figure img').scrollIntoViewIfNeeded();
   await p.waitForFunction(()=>document.querySelector('figure img')?.naturalWidth>0);
   await p.evaluate(()=>window.scrollTo(0,0));
   assert.equal(await p.locator('mark').count(),2);
   await shot(mobile?'03-case-mobile':'02-case-desktop');
   if (mobile){
    await p.getByRole('button',{name:/申請更正/}).click();
    await p.getByRole('dialog').waitFor();await shot('05-appeal-mobile',false);
    await p.getByLabel('要更正的內容').fill('這是合成帳號的測試申訴，請核對紀錄。');
    await p.getByRole('button',{name:'送出更正申請'}).click();
    await p.getByText('已收到更正申請，等待人工核對。').waitFor();
   } else {
    await p.goto(base+'/scam-records/#manage/new');
    await p.getByLabel('公開帳號名稱').fill(sample.accountName);
    await p.getByLabel('公開個人頁連結').fill(sample.accountUrl);
    await p.getByLabel('標題',{exact:true}).fill(sample.title);
    await p.getByLabel('首次發現日期').fill(sample.firstSeen);
    await p.getByLabel('最近出現日期').fill(sample.lastSeen);
    for(const [i,post] of sample.posts.entries()){
      await p.getByLabel('發文帳號名稱').nth(i).fill(post.accountName);
      await p.getByLabel('貼文連結',{exact:true}).nth(i).fill(post.url);
      await p.getByLabel('貼文全文（已遮蔽個資）').nth(i).fill(post.text);
    }
    await p.getByLabel('對方公開的 LINE ID（每行一個，可留空）').fill(sample.contacts[0].value);
    await p.getByLabel('對方公開的 LINE 連結（每行一個，可留空）').fill(sample.contacts[1].value);
    await p.getByLabel('判斷依據').fill(sample.basis);await p.getByLabel('處理方式').fill(sample.handling);
    await shot('04-admin-new');
    await p.getByRole('button',{name:'儲存草稿'}).click();
    await p.getByText('狀態：草稿',{exact:true}).waitFor();
    await p.getByLabel('處理方式').fill('已更新展示草稿。');await p.getByRole('button',{name:'儲存草稿'}).click();
    await p.getByText('草稿已儲存。',{exact:true}).waitFor();
    assert.equal(f.rows().events.filter(r=>r.action==='edited').length,1);
   }
   await ctx.close();
  }
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  console.log('5 screenshots; public evidence, synthetic draft create/edit and appeal verified; no overflow, browser errors, or external requests');
 } finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
