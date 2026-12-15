'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH || '../../../backend/node_modules/playwright');
const {fixture,fakeImage,id,sample}=require('../../../backend/tests/jest/helpers/scam-records-fixture');
async function main(){
    const origin='http://127.0.0.1:18197', url=origin+'/scam-records/';
    const f=fixture({png:await fakeImage(),origin});
    f.rows().cases.push(
        {id:'10000000-0000-4000-8000-000000000011',state:'public',review_actor:'commander',reviewed_at:new Date(),
            details:{...sample,accountName:'@qa-fake-market-b',accountUrl:'https://www.threads.com/@qa-fake-market-b',
                title:'展示案例：重複貼文要求先付寄送費',classification:'confirmed',lastSeen:'2026-12-14',
                contacts:[],flags:['prepay-shipping','copied-post']}},
        {id:'10000000-0000-4000-8000-000000000012',state:'public',review_actor:'admin',reviewed_at:new Date(),
            details:{...sample,platform:'Facebook',accountName:'QA 假帳號 C',accountUrl:'https://www.facebook.com/qa.fake.market.c',
                title:'展示案例：低價商品要求立即決定',firstSeen:'2026-12-13',lastSeen:'2026-12-14',
                contacts:[],flags:['unusually-cheap','pressure']}}
    );
    const server=await new Promise(resolve=>{const s=f.app.listen(18197,'127.0.0.1',()=>resolve(s));});
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
    const errors=[],outside=[];
    async function makePage(width,height,admin=false){
        const page=await browser.newPage({viewport:{width,height},locale:'zh-TW',timezoneId:'Asia/Taipei'});
        await page.route('**/*',route=>{
            if(!route.request().url().startsWith(url)){outside.push(route.request().url());return route.abort();}
            return route.continue(admin?{headers:{...route.request().headers(),'x-test-admin':'yes'}}:{});
        });
        page.on('pageerror',error=>errors.push(error.message));return page;
    }
    async function image(page,file,fullPage=true){
        await page.evaluate(()=>document.fonts.ready);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow: '+file);
        if(fullPage)await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:path.join(__dirname,'core-'+file+'.png'),fullPage,animations:'disabled'});
    }
    async function ready(page){await page.locator('article.card').first().waitFor();}
    const clickSearch=async (page,term)=>{
        await page.getByLabel('搜尋帳號、貼文或 LINE ID').fill(term);
        await page.getByRole('button',{name:'搜尋',exact:true}).click();
        await page.getByRole('heading',{name:'搜尋結果'}).waitFor();
        assert(!page.url().includes(encodeURIComponent(term)),'query leaked to URL');
    };
    try{
        const desktop=await makePage(1440,960);
        await desktop.goto(url);await ready(desktop); await image(desktop,'01-desktop-list');
        const phone=await makePage(390,844);
        await phone.goto(url);await ready(phone);await image(phone,'02-mobile-list');
        await clickSearch(phone,'QA.FAKE.LINE.DEMO');
        await phone.getByRole('link',{name:sample.accountName,exact:true}).waitFor();
        assert.equal(await phone.locator('article.card').count(),1);
        await image(phone,'03-mobile-match');
        const evidence=phone.getByRole('link',{name:'查看證據及處理方式'});
        await evidence.scrollIntoViewIfNeeded();
        const scroll=await phone.evaluate(()=>scrollY);
        assert(scroll>0,'scroll check must start below top');
        await evidence.click();
        await phone.getByRole('heading',{name:'同文對照'}).waitFor();
        await phone.getByRole('link',{name:'← 回案例列表'}).click();
        await phone.getByRole('heading',{name:'搜尋結果'}).waitFor();
        await phone.waitForFunction(y=>Math.abs(scrollY-y)<=2,scroll);
        assert.equal(await phone.getByLabel('搜尋帳號、貼文或 LINE ID').inputValue(),'QA.FAKE.LINE.DEMO');
        await clickSearch(phone,'qa-does-not-exist');
        await phone.getByText('查無紀錄，不代表這個帳號安全',{exact:true}).waitFor();
        assert.equal(await phone.locator('.safety-tips .warning-tags li').count(),5);
        await phone.getByRole('link',{name:'165 全民防騙網・檢舉',exact:true}).waitFor();
        await image(phone,'04-mobile-no-match');

        const uploads=phone.getByRole('button',{name:'我要回報可疑帳號',exact:true});
        await uploads.click();
        const dialog=phone.getByRole('dialog');
        await dialog.getByLabel('可疑帳號名稱或個人頁連結').fill('@qa-fixture-report');
        await dialog.getByLabel('貼文連結（選填，每行一個）').fill('https://www.threads.com/@qa-fixture-report/post/fixture-only');
        await dialog.getByLabel('發生了什麼').fill('合成驗收回報：對方說贈送書籍，但要求先付運費。');
        await dialog.getByLabel('截圖（選填，PNG／JPEG／WebP，小於 1.1 MB）').setInputFiles({name:'fake-evidence.png',mimeType:'image/png',buffer:await fakeImage()});
        await image(phone,'05-mobile-report',false);
        await dialog.getByRole('button',{name:'送出回報',exact:true}).click();
        await dialog.getByText('已收到，審核後才會公開。',{exact:true}).waitFor();
        await image(phone,'06-mobile-received',false);
        await dialog.getByRole('button',{name:'完成',exact:true}).click();
        const reportId=f.rows().reports[0].id;
        assert.equal(f.rows().notes.length,1);
        assert.equal(f.rows().notes[0].state,'auto');
        await clickSearch(phone,'qa-fixture-report');
        await phone.getByText('查無紀錄，不代表這個帳號安全',{exact:true}).waitFor();
        assert.equal(await phone.locator('article.card').count(),0);
        assert.equal(await (await phone.request.get(url+'api/cases/'+reportId)).status(),404);
        assert.equal(await (await phone.request.get(url+'api/manage/reports/'+reportId+'/image')).status(),403);

        const admin=await makePage(1440,960,true);
        await admin.goto(url+'#manage');
        await admin.getByRole('link',{name:'Threads · @qa-fixture-report',exact:true}).click();
        await admin.getByRole('heading',{name:'回報待審',exact:true}).waitFor();
        await admin.locator('figure img').evaluate(img=>img.decode());
        await image(admin,'07-admin-pending-report');

        await phone.getByRole('button',{name:'清除篩選',exact:true}).first().click();await ready(phone);
        await phone.locator('.filter').getByLabel('平台',{exact:true}).selectOption('Threads');
        await phone.waitForURL('**/#?platform=Threads');await ready(phone);
        await phone.getByLabel('警訊',{exact:true}).selectOption('prepay-shipping');
        await phone.waitForURL('**/#?platform=Threads&flag=prepay-shipping');await ready(phone);
        const cards=await phone.locator('article.card h3').allTextContents();
        assert.equal(cards.length,2);
        const share=await makePage(390,844);
        await share.goto(phone.url());await ready(share);
        assert.deepEqual(await share.locator('article.card h3').allTextContents(),cards);
        await share.getByRole('link',{name:'查看證據及處理方式'}).first().click();
        await share.getByRole('link',{name:'← 回案例列表'}).click();
        await share.waitForURL('**/#?platform=Threads&flag=prepay-shipping');await ready(share);
        assert.deepEqual(await share.locator('article.card h3').allTextContents(),cards);
        await share.getByLabel('狀態',{exact:true}).selectOption('confirmed');await ready(share);
        assert.equal(await share.locator('article.card').count(),1);
        await share.getByLabel('平台',{exact:true}).selectOption('LINE');
        await share.getByText('沒有符合篩選的紀錄',{exact:true}).waitFor();
        await share.getByRole('button',{name:'清除篩選',exact:true}).first().click();
        await ready(share);assert.equal(await share.locator('article.card').count(),3);
        assert.equal(f.rows().cases.find(x=>x.id===id).state,'public');
        assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
        console.log('7 captures. 390px: LINE lookup/back restores scroll, no result and warnings, private report/photo and info alert, shared filters and back, status filter and clear all. No outbound requests, page errors or overflow.');
    } finally {await browser.close();server.close();}
}
main().catch(e=>{console.error(e);process.exit(1);});
