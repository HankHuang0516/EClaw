'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
const {fixture,fakeImage,id}=require('../../../backend/tests/jest/helpers/scam-records-fixture');
async function main(){
    const origin='http://127.0.0.1:4494',base=origin+'/scam-records/';
    const f=fixture({png:await fakeImage(),origin}), server=f.app.listen(4494,'127.0.0.1');
    let browser;
    const errors=[];
    try{
        browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
        async function pageAt(width,height,admin=false){
            const page=await browser.newPage({viewport:{width,height},locale:'zh-TW',timezoneId:'Asia/Taipei'});
            await page.route('**/*',route=>{
                if(!route.request().url().startsWith(base)){errors.push('unexpected outbound request');return route.abort();}
                if(admin)return route.continue({headers:{...route.request().headers(),'x-test-admin':'yes'}});
                return route.continue();
            });
            page.on('pageerror',error=>errors.push(error.message));
            return page;
        }
        async function shot(page,name){
            await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(x=>x.decode()));});
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({path:path.join(__dirname,name+'.png'),fullPage:true,animations:'disabled'});
        }
        const desktop=await pageAt(1440,960);
        await desktop.goto(base);
        await desktop.getByRole('heading',{name:'兩篇贈物文都要求先付運費'}).waitFor();
        assert.equal(await desktop.getByText('草稿不公開').count(),0);
        await shot(desktop,'01-list-desktop');
        await desktop.getByRole('link',{name:'查看證據及處理方式'}).click();
        await desktop.getByRole('heading',{name:'證據對照'}).waitFor();
        assert.equal(await desktop.locator('mark').count(),2);
        assert.equal(await desktop.getByText(/@synthetic/).count(),0);
        await shot(desktop,'02-case-desktop');
        const mobile=await pageAt(390,844);
        await mobile.goto(base+'#case/'+id);
        await mobile.getByRole('heading',{name:'證據對照'}).waitFor();
        await shot(mobile,'03-case-mobile');
        await mobile.getByRole('button',{name:'如果你被列錯了：申請更正'}).click();
        await mobile.getByRole('dialog').waitFor();
        await shot(mobile,'05-appeal-mobile');
        await mobile.getByLabel('要更正的內容').fill('這是一筆假資料申請，請核對描述。');
        await mobile.getByRole('button',{name:'送出更正申請'}).click();
        await mobile.getByText('已收到更正申請，等待人工核對。').waitFor();
        assert.equal(f.rows().notes.length,1);
        const admin=await pageAt(1440,1020,true);
        await admin.goto(base+'#manage/new');
        await admin.getByLabel('標題',{exact:true}).fill('兩篇贈物文都要求先付運費');
        await admin.getByLabel('對照摘要 A（不要填帳號）').fill('展示用假案例：先付運費再寄送。');
        await shot(admin,'04-admin-new');
        await admin.goto(base+'#manage/'+id);
        await admin.getByLabel('核對結果').fill('本機假資料驗收完成。');
        await admin.getByRole('button',{name:'更正申請結案'}).click();
        await admin.getByText('已結案',{exact:true}).waitFor();
        assert.equal(f.rows().notes[0].state,'done');
        assert.deepEqual(errors,[]);
        console.log('PASS list, evidence, mobile layout, draft form, appeal receipt and resolution; 5 screenshots.');
    }finally{if(browser)await browser.close();await new Promise(res=>server.close(res));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
