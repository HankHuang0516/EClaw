'use strict';
const express=require('express');
const sharp=require('sharp');
const {createRouter,SCHEMA}=require('../../../scam-records');
const inbox=require('../../../aihankapps-hub-inbox');

const id='10000000-0000-4000-8000-000000000001';
const second='10000000-0000-4000-8000-000000000002';
const imageId='20000000-0000-4000-8000-000000000001';
const firstSource='https://www.threads.com/@qa-fake-shop-a/post/example-A';
const secondSource='https://www.threads.com/@qa-fake-shop-b/post/example-B';
const now=new Date('2026-12-14T08:00:00Z');
const sample={
    platform:'Threads',lastSeen:'2026-12-15',flags:['prepay-shipping','move-to-line','copied-post'],title:'兩篇贈物文都要求先付運費', firstSeen:'2026-12-14',
    accountName:'@qa-fake-shop-a',accountUrl:'https://www.threads.com/@qa-fake-shop-a',classification:'suspected',
    posts:[
        {accountName:'@qa-fake-shop-a',url:firstSource,text:'【展示資料】贈送茶具一組。請先支付運費，才會安排寄送。\n有意者請用貼文公開的 LINE 聯絡。'},
        {accountName:'@qa-fake-shop-b',url:secondSource,text:'【展示資料】贈送書籍數本。請先支付運費，才會安排寄送。\n可寄送，暫不面交。'}
    ],
    basis:'兩個公開帳號張貼不同贈物，卻使用相同的預付運費說明。沒有付款紀錄，這是待查證的線索。',
    handling:'Wishlist 已暫時撤下 2 件展示用刊登，避免訪客誤轉帳。',
    contacts:[{type:'lineId',value:'qa.fake.line.demo'},{type:'link',value:'https://line.me/ti/p/~qa.fake.line.demo'}]
};
async function fakeImage(){
    const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="920" height="280"><rect width="920" height="280" rx="16" fill="#e2eee7"/><rect x="34" y="26" width="265" height="40" rx="10" fill="#22574e"/><text x="53" y="53" font-family="sans-serif" font-size="21" fill="white">SYNTHETIC EVIDENCE</text><rect x="34" y="99" width="640" height="28" fill="#f9fffb"/><text x="40" y="120" font-size="16" font-family="sans-serif">Example: freight must be paid before delivery.</text><rect x="35" y="159" width="650" height="21" rx="4" fill="#526568"/><rect x="35" y="199" width="420" height="21" rx="4" fill="#526568"/></svg>');
    return sharp(svg).png().toBuffer();
}
function fixture({png,origin='http://127.0.0.1:12345'}={}){
    let rows={
        cases:[{ id,state:'public',details:sample,review_actor:'commander',reviewed_at:now,changed_at:now },
            {id:second,state:'draft',details:{...sample,title:'草稿不公開'},changed_at:now}],
        images:png?[{id:imageId,case_id:id,image:png,source_url:firstSource,captured_at:now}]:[],
        events:[],appeals:[],notes:[],reports:[]
    };
    let backup;
    const queries=[];
    function matches(sql,re){return re.test(sql);}
    const query=async (sql,args=[])=>{
        queries.push(sql);
        const [a,b,c,d,e,f]=args;
        if([...SCHEMA,...inbox.SCHEMA].includes(sql))return {rows:[]};
        if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[]};
        if(sql==='BEGIN'){backup=structuredClone(rows);return {rows:[]};}
        if(sql==='COMMIT'){backup=null;return {rows:[]};}
        if(sql==='ROLLBACK'){rows=backup;backup=null;return {rows:[]};}
        let result=[];
        if(matches(sql,/SELECT i.image/)) result=rows.images.filter(x=>x.case_id===a&&x.id===b&&rows.cases.some(t=>t.id===a&&t.state==='public'));
        else if(matches(sql,/SELECT .* FROM scam_record_cases WHERE id/)) result=rows.cases.filter(x=>x.id===a&&(!sql.includes("state='public'")||x.state==='public'));
        else if(matches(sql,/SELECT .* FROM scam_record_cases/)){
            result=rows.cases.filter(x=>!sql.includes("state='public'")||x.state==='public');
            if(sql.includes('lastSeen')||sql.includes('DESC NULLS LAST')){
                result=result.filter(x=>(!a||a===x.details.platform)&&(!b||x.details.flags?.includes(b))&&(!c||c===(x.details.classification||'suspected'))&&
                    (!d||!x.details.searchKeys||d.some(key=>x.details.searchKeys.includes(key))));
                const key=sql.includes("COALESCE(details->>'lastSeen'")?'lastSeen':'firstSeen';
                result.sort((l,r)=>(r.details[key]||r.details.firstSeen).localeCompare(l.details[key]||l.details.firstSeen));
            }
        }
        else if(matches(sql,/SELECT .* FROM scam_record_reports/)){
            result=rows.reports.filter(x=>sql.includes('WHERE fingerprint=')?x.fingerprint===a:sql.includes('WHERE id=')?x.id===a:true)
                .map(x=>({...x,has_image:!!x.image}));
        }
        else if(matches(sql,/INSERT INTO scam_record_reports/))rows.reports.push({id:a,details:JSON.parse(b),fingerprint:c,image:d,created_at:now});
        else if(matches(sql,/UPDATE scam_record_reports/))rows.reports.find(x=>x.id===a).draft_id=b;
        else if(matches(sql,/SELECT .* FROM scam_record_images/)) result=rows.images.filter(x=>x.case_id===a&&(!b||x.id===b)).map(x=>({...x,capturedAt:x.captured_at,sourceUrl:x.source_url}));
        else if(matches(sql,/SELECT .* FROM scam_record_events/)) result=rows.events.filter(x=>x.case_id===a);
        else if(matches(sql,/SELECT .* FROM scam_record_appeals/)) result=rows.appeals.filter(x=>x.case_id===a&&(!b||x.topic===b&&x.reason===c));
        else if(matches(sql,/INSERT INTO scam_record_cases/)) rows.cases.push({id:a,state:'draft',details:JSON.parse(b),changed_at:now});
        else if(matches(sql,/UPDATE scam_record_cases SET details/)) rows.cases.find(x=>x.id===a).details=JSON.parse(b);
        else if(matches(sql,/UPDATE scam_record_cases SET state='public'/)) Object.assign(rows.cases.find(x=>x.id===a),{state:'public',review_actor:b,reviewed_at:now});
        else if(matches(sql,/UPDATE scam_record_cases SET state='withdrawn'/)) rows.cases.find(x=>x.id===a).state='withdrawn';
        else if(matches(sql,/INSERT INTO scam_record_events/)) rows.events.push({case_id:a,actor:b,action:c,changed:d,reason:e,at:now});
        else if(matches(sql,/INSERT INTO scam_record_images/)) rows.images.push({id:a,case_id:b,image:c,captured_at:d,source_url:e});
        else if(matches(sql,/DELETE FROM scam_record_images/)){
            const found=rows.images.find(x=>x.case_id===a&&x.id===b);
            if(found){rows.images=rows.images.filter(x=>x!==found);result=[{id:found.id}];}
        }
        else if(matches(sql,/INSERT INTO scam_record_appeals/)) rows.appeals.push({id:a,case_id:b,topic:c,reason:d,at:now});
        else if(matches(sql,/UPDATE scam_record_appeals/)){
            const found=rows.appeals.find(x=>x.id===a&&x.case_id===b&&!x.resolved_at);
            if(found){found.resolved_at=now;result=[found];}
        }
        else if(matches(sql,/INSERT INTO aihankapps_hub_notes/)){
            if(fixture.rejectAlert) throw new Error('fake failure');
            rows.notes.push({ref:a,note:b,ask:c,state:sql.includes("$1,'auto'")?'auto':'human'});
        }
        else if(matches(sql,/UPDATE aihankapps_hub_notes/)) rows.notes.find(x=>x.ref===a).state='done';
        else throw new Error('Unmodeled SQL: '+sql+' '+f);
        return {rows:result};
    };
    const pool={query,connect:async()=>({query,release(){}})};
    const app=express();
    const secret='local-synthetic-scam-test-secret-not-for-production';
    app.use('/scam-records',createRouter({getPool:()=>pool,isReady:()=>true,
        isAdmin:req=>req.get('x-test-admin')==='yes', secret, origins:[origin], log:{error(){}}}));
    return {app,rows:()=>rows,queries,secret};
}
module.exports={fixture,fakeImage,id,second,imageId,sample,firstSource,secondSource,now};
