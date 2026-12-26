/* global beforeAll, test, expect */
'use strict';
const request=require('./helpers/local-supertest');
const { passcode }=require('../../aihankapps-hub-mailbox');
const {caseSearchKeys,normalizeSearch}=require('../../scam-records');
const {fixture,fakeImage,id,second,imageId,sample,firstSource}=require('./helpers/scam-records-fixture');

const uri='/scam-records/api', origin='http://127.0.0.1:12345';
let img;
beforeAll(async()=>{img=await fakeImage();});
const setup=()=>fixture({png:img,origin});
const admin=req=>req.set('Origin',origin).set('x-test-admin','yes');
const muse=(req, f)=>req.set('Authorization','Bearer '+passcode(f.secret,'muse-5'));
const manager=(req, f)=>req.set('Authorization','Bearer '+passcode(f.secret,'commander'));
const appeal={topic:'compromised',reason:'這筆紀錄描述的情境有誤，請重新核對原始資料。'};

test('public list and detail expose approved evidence; drafts and images are gated', async()=>{
    const f=setup(), a=await request(f.app);
    const list=await a.get(uri+'/cases').expect(200);
    expect(list.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.body.cases.map(t=>t.id)).toEqual([id]);
    const detail=await a.get(uri+'/cases/'+id).expect(200);
    expect(detail.body.case.images.map(x=>x.id)).toEqual([imageId]);
    expect(detail.body.case.classification).toBe('suspected');
    expect(list.body.cases[0]).toMatchObject({accountName:sample.accountName,accountUrl:sample.accountUrl,evidenceCount:2});
    expect(detail.body.case.posts).toEqual(sample.posts);
    expect(detail.body.case.contacts).toEqual(sample.contacts);
    expect(detail.body.case.images[0].sourceUrl).toBe(firstSource);
    expect(JSON.stringify(detail.body)).not.toMatch(/review_actor|changed_at|appeals|captured_at|base64/);
    await a.get(uri+'/cases/'+second).expect(404);
    await a.get(uri+'/cases/'+second+'/images/'+imageId).expect(404);
    await a.get(uri+'/cases/'+id+'/images/'+imageId).expect('content-type',/image\/png/).expect(200);
});
test('admin page denies anonymous access and rejects a foreign origin even with a session',async()=>{
    const f=setup(),a=await request(f.app);
    await a.get(uri+'/manage').expect(403);
    await a.post(uri+'/manage').set('Origin','https://outside.example').set('x-test-admin','yes').send(sample).expect(403);
    await admin(a.get(uri+'/manage')).expect(200);
    await a.get('/scam-records/').expect('x-robots-tag','noindex, nofollow').expect(200);
});
test('muse creates a draft, edits and adds a metadata-stripped image; only manager publishes',async()=>{
    const f=setup(), a=await request(f.app);
    const created=await muse(a.post(uri+'/manage'),f).send(sample).expect(201);
    const target=created.body.id, url=uri+'/manage/'+target;
    await a.get(uri+'/cases/'+target).expect(404);
    await muse(a.put(url),f).send({...sample,handling:'已暫停測試交易。'}).expect(200);
    await muse(a.post(url+'/review'),f).send({action:'publish',redactionReviewed:true}).expect(403);
    await manager(a.post(url+'/review'),f).send({action:'publish',redactionReviewed:true}).expect(409);
    const payload={redacted:true,image:img.toString('base64'),capturedAt:'2026-12-14T08:00:00Z',sourceUrl:firstSource};
    await muse(a.post(url+'/images'),f).send({...payload,redacted:false}).expect(400);
    await muse(a.post(url+'/images'),f).send({...payload,sourceUrl:'https://www.threads.com/@different/post/x'}).expect(400);
    const added=await muse(a.post(url+'/images'),f).send(payload).expect(201);
    await a.get(uri+'/cases/'+target+'/images/'+added.body.id).expect(404);
    await manager(a.post(url+'/review'),f).send({action:'publish',redactionReviewed:true}).expect(200);
    await muse(a.put(url),f).send(sample).expect(409);
    const live=await a.get(uri+'/cases/'+target).expect(200);
    expect(live.body.case.handling).toBe('已暫停測試交易。');
    await admin(a.post(url+'/review')).send({action:'withdraw',reason:'帳號遭盜用，證據已重新核對。'}).expect(200);
    await a.get(uri+'/cases/'+target).expect(404);
    await a.get(uri+'/cases/'+target+'/images/'+added.body.id).expect(404);
    expect(f.rows().events.map(e=>e.action)).toEqual(['created','edited','image-added','published','withdrawn']);
});
test('only manager deletes a draft evidence image, with audit; public image deletion is refused',async()=>{
    const f=setup(), a=await request(f.app);
    const created=await muse(a.post(uri+'/manage'),f).send(sample).expect(201);
    const target=created.body.id, url=uri+'/manage/'+target;
    const payload={redacted:true,image:img.toString('base64'),capturedAt:'2026-12-14T08:00:00Z',sourceUrl:firstSource};
    const first=await muse(a.post(url+'/images'),f).send(payload).expect(201);
    const secondImg=await muse(a.post(url+'/images'),f).send(payload).expect(201);
    // Non-manager (muse) and anonymous cannot delete; image stays.
    await muse(a.delete(url+'/images/'+first.body.id),f).expect(403);
    await a.delete(url+'/images/'+first.body.id).expect(403);
    expect(f.rows().images.map(x=>x.id)).toContain(first.body.id);
    // Commander deletes one draft image; audit event records actor and image id.
    await manager(a.delete(url+'/images/'+first.body.id),f).expect(200,{deleted:true,id:first.body.id});
    expect(f.rows().images.map(x=>x.id)).not.toContain(first.body.id);
    await manager(a.get(url+'/images/'+first.body.id),f).expect(404);
    // Admin deletes the other draft image; repeat deletion is 404 without another audit event.
    await admin(a.delete(url+'/images/'+secondImg.body.id)).expect(200);
    await admin(a.delete(url+'/images/'+secondImg.body.id)).expect(404);
    const deletions=f.rows().events.filter(e=>e.action==='image-deleted');
    expect(deletions.map(e=>[e.actor,e.changed,e.reason])).toEqual([
        ['commander',['images'],'刪除草稿證據圖 '+first.body.id],
        ['admin',['images'],'刪除草稿證據圖 '+secondImg.body.id]
    ]);
    // Once public, deletion is refused and the public image remains available.
    await manager(a.delete(uri+'/manage/'+id+'/images/'+imageId),f).expect(409);
    await admin(a.delete(uri+'/manage/'+id+'/images/'+imageId)).expect(409);
    await a.get(uri+'/cases/'+id+'/images/'+imageId).expect(200);
    expect(f.rows().images.map(x=>x.id)).toContain(imageId);
    expect(f.rows().events.filter(e=>e.case_id===id&&e.action==='image-deleted')).toHaveLength(0);
});
test.each(['加入 LINE ID：測試用值','電子郵件是 qa@example.invalid','https://example.invalid','請致電 0912-345-678'])(
    'draft guard rejects contact material before writes: %s', async input=>{
        const f=setup(), a=await request(f.app);
        const p=await admin(a.post(uri+'/manage')).send({...sample,basis:input}).expect(400);
        expect(p.body.error).toBe('PRIVATE_TEXT');
        expect(f.rows().events).toHaveLength(0);
    });
test('appeal goes into one private alert without reason or contact; manager closes it with an audit event',async()=>{
    const f=setup(),a=await request(f.app),url=uri+'/cases/'+id+'/appeals';
    await a.post(url).send(appeal).expect(403);
    await a.post(url).set('Origin',origin).send(appeal).expect(201,{received:true});
    await a.post(url).set('Origin',origin).send(appeal).expect(409);
    await a.post(url).set('Origin',origin).send({...appeal,reason:'請寄 qa@example.invalid'}).expect(400);
    await a.post(url).set('Origin',origin).send(appeal).expect(429);
    expect(f.rows().notes).toHaveLength(1);
    expect(JSON.stringify(f.rows().notes)).not.toContain(appeal.reason);
    const aid=f.rows().appeals[0].id;
    const p=await muse(a.get(uri+'/manage/'+id),f).expect(200);
    expect(p.body.appeals).toEqual([]);
    const resolve=uri+'/manage/'+id+'/appeals/'+aid+'/resolve';
    await muse(a.post(resolve),f).send({reason:'經核對已回覆。',upheld:false}).expect(403);
    await admin(a.post(resolve)).send({reason:'經核對已回覆。',upheld:false}).expect(200);
    expect(f.rows().notes[0].state).toBe('done');
    expect(f.rows().events[0].action).toBe('appeal-resolved');
});
test('alert write failure rolls back appeal and does not claim success',async()=>{
    const f=setup(),a=await request(f.app);
    fixture.rejectAlert=true;
    try {
        const p=await a.post(uri+'/cases/'+id+'/appeals').set('Origin',origin).send(appeal).expect(503);
        expect(p.body).toEqual({error:'UNAVAILABLE'});
        expect(f.rows().appeals).toHaveLength(0);
    } finally {fixture.rejectAlert=false;}
});

test.each([
    {accountUrl:'javascript:alert(1)'}, {accountUrl:'https://threads.com.evil.invalid/@qa'},
    {accountUrl:'https://www.facebook.com/l.php?u=https://evil.invalid'},
    {contacts:[{type:'link',value:'https://evil.invalid/switch'}]},
    {posts:[sample.posts[0],sample.posts[0]]},
    {posts:[{...sample.posts[0],text:'電話 0912-345-678' },sample.posts[1]]},
    {posts:[{...sample.posts[0],text:'email qa@example.invalid' },sample.posts[1]]}
])('invalid public evidence cannot be saved: %j',async patch=>{
    const f=setup(),a=await request(f.app);
    await admin(a.post(uri+'/manage')).send({...sample,...patch}).expect(400);
    expect(f.rows().events).toHaveLength(0);
});
test('authorized profile and post URLs drop tracking and strip fragments',async()=>{
    const f=setup(),a=await request(f.app);
    const {body}=await admin(a.post(uri+'/manage')).send({...sample,accountUrl:sample.accountUrl+'/?utm_source=private#fragment',
        posts:[{...sample.posts[0],url:firstSource+'?tracking=private#foo'},sample.posts[1]]}).expect(201);
    const record=await admin(a.get(uri+'/manage/'+body.id)).expect(200);
    expect(record.body.case.details.accountUrl).toBe(sample.accountUrl);
    expect(record.body.case.details.posts[0].url).toBe(firstSource);
});
test('confirmed status requires independent manager attestation in addition to redaction',async()=>{
    const f=setup(),a=await request(f.app);
    const {body}=await muse(a.post(uri+'/manage'),f).send({...sample,classification:'confirmed'}).expect(201);
    const path=uri+'/manage/'+body.id;
    await muse(a.post(path+'/images'),f).send({redacted:true,image:img.toString('base64'),capturedAt:'2026-12-14T08:00:00Z',sourceUrl:firstSource}).expect(201);
    await manager(a.post(path+'/review'),f).send({action:'publish',redactionReviewed:true}).expect(409);
    await manager(a.post(path+'/review'),f).send({action:'publish',redactionReviewed:true,confirmationReviewed:true}).expect(200);
    expect((await a.get(uri+'/cases/'+body.id).expect(200)).body.case.classification).toBe('confirmed');
});
test('upheld appeal atomically withdraws the whole case and its image with a possible compromise audit note',async()=>{
    const f=setup(),a=await request(f.app);
    await a.post(uri+'/cases/'+id+'/appeals').set('Origin',origin).send(appeal).expect(201);
    const aid=f.rows().appeals[0].id;
    await admin(a.post(uri+'/manage/'+id+'/appeals/'+aid+'/resolve')).send({reason:'原始帳號已提出可信的更正證據。',upheld:true}).expect(200);
    await a.get(uri+'/cases/'+id).expect(404);
    await a.get(uri+'/cases/'+id+'/images/'+imageId).expect(404);
    expect((await a.get(uri+'/cases')).body.cases).toEqual([]);
    expect(f.rows().events.map(e=>e.action)).toEqual(['appeal-upheld','withdrawn']);
    expect(f.rows().events[1].reason).toContain('帳號可能被盜用');
    expect(f.rows().notes[0].state).toBe('done');
});

const search=(a,q,filters={})=>a.post(uri+'/search').set('Origin',origin).send({q,filters});
const reporting=(a,data)=>a.post(uri+'/reports').set('Origin',origin).send(data);
const tip={
    platform:'Threads',account:'@qa-fake-tip',posts:['https://www.threads.com/@qa-fake-tip/post/mock-tip-1'],
    description:'合成測試：對方說先付運費，再用 LINE 聯絡。'
};

test.each([
    '@QA-FAKE-SHOP-A','qa-fake-shop-a','https://threads.net/@QA-FAKE-SHOP-A?x=y#tip',
    firstSource+'?utm_test=discard#fragment','QA.FAKE.LINE.DEMO',
    'https://line.me/ti/p/~QA.FAKE.LINE.DEMO?from=fixture#id'
])('search normalizes approved accounts, posts and LINE IDs without echo: %s',async q=>{
    const f=setup(),a=await request(f.app);
    const res=await search(a,q,{platform:'Threads'}).expect(200);
    expect(res.body.cases.map(x=>x.id)).toEqual([id]);
    expect(res.body.cases[0]).toMatchObject({lineIds:['qa.fake.line.demo'],lastSeen:'2026-12-15',flags:sample.flags});
    expect(res.body.q).toBeUndefined();
    expect(f.rows().notes).toHaveLength(0);
    expect(f.rows().events).toHaveLength(0);
});
test('search handles semantically meaningful Facebook query identifiers safely',()=>{
    expect(normalizeSearch('https://m.facebook.com/story.php?story_fbid=pfbidQA1&id=123&utm_source=foo#n'))
        .toEqual(['post:facebook.com/permalink.php?story_fbid=pfbidqa1&id=123']);
    expect(normalizeSearch('https://facebook.com/l.php?u=https://threads.com/@qa')).toEqual([]);
    expect(normalizeSearch('https://threads.com.evil.invalid/@qa')).toEqual([]);
});
test('search cannot discover cases in draft/withdrawn or an anonymous report',async()=>{
    const f=setup(),a=await request(f.app);
    f.rows().cases[1].details={...sample,accountName:'qa-draft-only',contacts:[{type:'lineId',value:'qa-draft-line'}]};
    f.rows().cases.push({id:'10000000-0000-4000-8000-000000000030',state:'withdrawn',
        details:{...sample,accountName:'qa-withdrawn-only',contacts:[]}});
    await reporting(a,tip).expect(201);
    for(const q of ['qa-draft-line','qa-withdrawn-only','qa-fake-tip','unknown-account','fake-shop-a']){
        await search(a,q).expect(200,{cases:[]});
    }
});
test('case list filters with stable recent/first sorts and excludes private rows',async()=>{
    const f=setup(),a=await request(f.app),older='10000000-0000-4000-8000-000000000031';
    f.rows().cases.push({id:older,state:'public',details:{...sample,firstSeen:'2026-12-14',lastSeen:'2026-12-14',classification:'confirmed'}});
    f.rows().cases[0].details={...sample,firstSeen:'2026-12-12',searchKeys:caseSearchKeys(sample)};
    const list=await a.get(uri+'/cases?platform=Threads&flag=prepay-shipping').expect(200);
    expect(list.body.cases.map(x=>x.id)).toEqual([id,older]);
    const first=await a.get(uri+'/cases?sort=first').expect(200);
    expect(first.body.cases.map(x=>x.id)).toEqual([older,id]);
    const filtered=await a.get(uri+'/cases?classification=confirmed').expect(200);
    expect(filtered.body.cases.map(x=>x.id)).toEqual([older]);
    await a.get(uri+'/cases?platform=LINE&flag=copied-post').expect(200,{cases:[]});
    await a.get(uri+'/cases?flag=undefined').expect(400);
});
test('search and report are separately rate-limited',async()=>{
    const f=setup(),a=await request(f.app);
    for(let i=0;i<30;i++)await search(a,'qa-fake-shop-a').expect(200);
    expect((await search(a,'qa-fake-shop-a').expect(429)).body.error).toBe('SEARCH_LIMIT');
    for(let i=0;i<3;i++)await reporting(a,{...tip,description:tip.description+' 測試 '+i}).expect(201);
    expect((await reporting(a,tip).expect(429)).body.error).toBe('REPORT_LIMIT');
});
test('anonymous report stores one private image and one content-free info; duplicate stays idempotent',async()=>{
    const f=setup(),a=await request(f.app);
    const data={...tip,image:img.toString('base64')};
    await reporting(a,data).expect(201,{received:true});
    await reporting(a,{...data,account:'QA-FAKE-TIP',posts:[tip.posts[0]+'?utm_source=mock']}).expect(201,{received:true});
    expect(f.rows().reports).toHaveLength(1);
    expect(f.rows().notes).toHaveLength(1);
    expect(f.rows().notes[0].state).toBe('auto');
    expect(JSON.stringify(f.rows().notes)).not.toMatch(/qa-fake-tip|先付運費|mock-tip/);
    const rid=f.rows().reports[0].id;
    const manage=uri+'/manage/reports/'+rid;
    await a.get(manage).expect(403);
    await a.get(manage+'/image').expect(403);
    await a.get(uri+'/cases/'+rid).expect(404);
    await a.get(uri+'/reports/'+rid).expect(404);
    await muse(a.get(manage+'/image'),f).expect('content-type',/image\/png/).expect(200);
    expect((await manager(a.get(manage),f).expect(200)).body.report).toMatchObject({hasImage:true,account:tip.account});
    expect((await admin(a.get(uri+'/manage')).expect(200)).body.reports[0].id).toBe(rid);
    const created=await muse(a.post(uri+'/manage'),f).send({...sample,reportId:rid}).expect(201);
    expect(f.rows().reports[0].draft_id).toBe(created.body.id);
    expect(f.rows().notes[0].state).toBe('done');
    await a.get(uri+'/cases/'+created.body.id).expect(404);
    expect(f.rows().images).toHaveLength(1); // private report image never copied into the draft
    await muse(a.post(uri+'/manage'),f).send({...sample,reportId:rid}).expect(409);
});
test('image validation and alert write failure cannot create a partial report',async()=>{
    const f=setup(),a=await request(f.app);
    await reporting(a,{...tip,image:Buffer.from('<svg/>').toString('base64')}).expect(400);
    fixture.rejectAlert=true;
    try {
        await reporting(a,tip).expect(503,{error:'UNAVAILABLE'});
        expect(f.rows().reports).toHaveLength(0);
    } finally {fixture.rejectAlert=false;}
});
test('public wording uses only the fixed suspected label and select options never repeat',()=>{
    const fs=require('node:fs'), path=require('node:path');
    const app=fs.readFileSync(path.join(__dirname,'../../scam-records/app.js'),'utf8');
    const css=fs.readFileSync(path.join(__dirname,'../../scam-records/style.css'),'utf8');
    expect(app).not.toContain('已確認');
    // Compound terms are allowed; stripping them must leave no standalone old label.
    // Dynamic拼字 never forms the compound, so it is caught here too.
    const stripped=['疑似詐騙','詐騙黑名單','詐騙紀錄'].reduce((text,term)=>text.split(term).join(''),app);
    expect(stripped).not.toContain('詐騙');
    expect(app).toContain("const statusLabel = () => '疑似詐騙';");
    expect(app).not.toContain("field(filter,'狀態'");
    expect(app).not.toContain('全部狀態');
    expect(app).toContain("options:[['suspected','疑似詐騙（一般）'],['confirmed','疑似詐騙（紅字，公開前要核對證據）']]");
    expect(css).toMatch(/\.filter\{display:grid;grid-template-columns:repeat\(3,/);
    // Every literal options:[...] list (public filters and forms) has unique values and labels.
    const lists=[];
    for(const match of app.matchAll(/options:\[/g)){
        let depth=0,end=match.index+'options:'.length;
        for(;end<app.length;end++){
            if(app[end]==='[')depth++;
            else if(app[end]===']'&&--depth===0)break;
        }
        lists.push(app.slice(match.index,end+1));
    }
    expect(lists.length).toBeGreaterThan(0);
    for(const list of lists){
        const pairs=[...list.matchAll(/\['([^']*)','([^']*)'\]/g)].map(m=>[m[1],m[2]]);
        expect(new Set(pairs.map(p=>p[0])).size).toBe(pairs.length);
        expect(new Set(pairs.map(p=>p[1])).size).toBe(pairs.length);
    }
});
test('comparison heading follows shared sentences and keeps fixed suspected wording',()=>{
    const fs=require('node:fs'), path=require('node:path');
    const app=fs.readFileSync(path.join(__dirname,'../../scam-records/app.js'),'utf8');
    const css=fs.readFileSync(path.join(__dirname,'../../scam-records/style.css'),'utf8');
    // Shared sentence across posts -> verbatim comparison; none -> summary heading.
    expect(app).toContain("const comparisonHeading = hasShared => hasShared ? '同文對照' : '相同手法（摘要，原貼文已無法讀取）';");
    expect(app).toContain('const hasShared=sets.some((set,i)=>[...set].some(sentence=>sets.some((other,k)=>k!==i&&other.has(sentence))));');
    expect(app).toContain("node('h3',comparisonHeading(hasShared))");
    expect(app).not.toContain("node('h3','同文對照')");
    // Yellow-highlight note only when something is actually highlighted.
    expect(app).toContain("if(hasShared)panel.append(node('p','相同句子以黃色標示。原文涉及個人資料的部分會遮蔽。','meta'));");
    // Wording guard stays intact: headings add no standalone label.
    expect('同文對照相同手法（摘要，原貼文已無法讀取）').not.toContain('詐騙');
    expect(app).toContain("const statusLabel = () => '疑似詐騙';");
    // Narrow screens: sort field spans both filter columns.
    expect(css).toContain('@media(max-width:560px){.filter{grid-template-columns:repeat(2,minmax(0,1fr))}.filter label:last-child{grid-column:span 2}');
});

test('a photo-heavy screenshot within the upload limit is not refused after conversion',async()=>{
    const sharp=require('sharp'), width=900, height=1200, raw=Buffer.alloc(width*height*3);
    for(let y=0,i=0;y<height;y++)for(let x=0;x<width;x++,i+=3){raw[i]=128+90*Math.sin(x/97+y/61);raw[i+1]=128+90*Math.sin(x/53-y/89);raw[i+2]=128+90*Math.cos(x/71+y/113);}
    const photo=await sharp(raw,{raw:{width,height,channels:3}}).png({adaptiveFiltering:true}).toBuffer();
    expect((await sharp(photo).png().toBuffer()).length).toBeGreaterThan(2_000_000);
    const f=setup(),a=await request(f.app);
    await reporting(a,{...tip,image:photo.toString('base64')}).expect(201);
    expect(f.rows().reports[0].image.length).toBeLessThan(2_000_000);
});

describe('案例頁在瀏覽器裡的行為',()=>{
    const fs=require('node:fs'), path=require('node:path');
    const {openTab}=require('./helpers/mini-dom');
    const app=fs.readFileSync(path.join(__dirname,'../../scam-records/app.js'),'utf8');
    const gone='摘要（2026-12-11 發文，原貼文已無法讀取）：茶具兩套免費送，收錄紀錄記載全新未使用。';
    const quoted='對方原話裡剛好有收錄紀錄記載這幾個字。';
    const record={...sample,id,flags:[],evidenceCount:2,lineIds:[],contacts:[],
        posts:[{...sample.posts[0],text:gone},{...sample.posts[1],text:quoted}],
        basis:'現有收錄紀錄未留完整原話，貼文欄僅以摘要呈現。目前未取得對方公開聯絡方式，故該欄留空。',
        reviewer:'總指揮',reviewedAt:'2026-12-15T15:48:44Z',images:[{id:imageId,capturedAt:'2026-12-15T14:40:31Z',sourceUrl:firstSource}]};
    const flush=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
    const reply=(status,body)=>({ok:status<400,status,json:async()=>body});
    async function visit(hash,answer) {
        const calls=[];
        const tab=openTab({ids:['view'],fetch:async(url,options)=>{calls.push(options.method+' '+url);return answer(url,options);}});
        const first=tab.load('');first.window.location.hash=hash;
        tab.load(app);tab.calls=calls;await flush();return tab;
    }
    const online=url=>url.includes('/cases/')?reply(200,{case:record}):reply(200,{cases:[record]});
    const buttonOf=(tab,text)=>tab.document.querySelectorAll('button').find(b=>b.textContent.includes(text));

    test('整理圖不說是截圖，原文連結寫清楚；站方用語改白話、對方原文不動',async()=>{
        const tab=await visit('#case/'+id,online), text=tab.get('view').textContent;
        expect(text).toContain('證據整理（不是原始截圖）');
        expect(text).toContain('看原文：'+sample.accountName+'（可能已經打不開）');
        expect(text).not.toMatch(/證據截圖|總指揮|審核：|該欄留空|未留完整原話/);
        expect(text).toContain('茶具兩套免費送，我們當時記下的是全新未使用。');
        expect(text).toContain(quoted);
    });
    test.each([['斷線',()=>{throw new TypeError('Failed to fetch');}],['換版中的 503',()=>reply(503,{error:'UNAVAILABLE'})],['回的不是資料',()=>({ok:true,status:200,json:async()=>{throw new SyntaxError('x');}})]])(
        '列表和案例%s：寫白話、真的自動再試，正在打的搜尋字還在',async(_name,broken)=>{
            for(const hash of ['','#case/'+id]){
                let down=true;
                const tab=await visit(hash,url=>down?broken():online(url));
                expect(tab.get('view').textContent).toContain('暫時連不上，會自動再試。');
                expect(tab.get('view').textContent).not.toMatch(/Failed to fetch/);
                const typing=tab.document.querySelector('input');if(typing)typing.value='打到一半';
                expect(tab.timers.map(t=>t.ms)).toEqual([3000]);
                const before=tab.calls.length;tab.tick();await flush();
                expect(tab.calls.length).toBe(before+1);
                expect(tab.timers.map(t=>t.ms)).toEqual([6000]);
                down=false;tab.emit('online');await flush();
                expect(tab.get('view').textContent).toContain(sample.accountName);
                expect(tab.get('view').textContent).not.toContain('暫時連不上');
                if(typing)expect(tab.document.querySelector('input').value).toBe('打到一半');
                expect(tab.timers).toHaveLength(0);
            }
        });
    test('找不到這筆不會一直重試；離開畫面後舊的重試停掉',async()=>{
        const missing=await visit('#case/'+id,()=>reply(404,{error:'NOT_FOUND'}));
        expect(missing.get('view').textContent).toContain('找不到這筆公開紀錄。');
        expect(missing.timers).toHaveLength(0);
        const tab=await visit('#case/'+id,url=>{if(url.includes('/cases/'))throw new TypeError('x');return online(url);});
        tab.window.location.hash='#';await flush();
        const before=tab.calls.length;tab.tick();await flush();
        expect(tab.calls.length).toBe(before);
    });
    test('更正視窗：返回只關視窗，寫到一半的字還在；送出時斷線不自動重送',async()=>{
        const tab=await visit('#case/'+id,(url,options)=>{if(options.method==='POST')throw new TypeError('Failed to fetch');return online(url);});
        const open=()=>buttonOf(tab,'申請更正').click(), dialog=()=>tab.document.querySelector('dialog');
        open();
        const area=dialog().querySelector('textarea');area.value='寫到一半';dialog().querySelector('form').fire('input');
        tab.back();
        expect(dialog()).toBeNull();
        expect(tab.window.location.hash).toBe('#case/'+id);
        expect(tab.get('view').textContent).toContain('證據整理');
        open();
        expect(dialog().querySelector('textarea').value).toBe('寫到一半');
        dialog().querySelector('form').fire('submit');await flush();
        expect(dialog().textContent).toContain('暫時連不上，還不確定有沒有送出。');
        expect(tab.calls.filter(c=>c.startsWith('POST'))).toHaveLength(1);
        expect(tab.timers).toHaveLength(0);
        dialog().close();
        expect(dialog()).toBeNull();
        tab.back();
        expect(tab.window.location.hash).toBe('');
    });

    test('訪客點管理入口：說明是管理員用的，給回列表和登入；頂端寫 EClawbot',async()=>{
        const tab=await visit('#manage',()=>reply(403,{error:'FORBIDDEN'})), view=tab.get('view');
        expect(view.textContent).toContain('這裡是管理員用的，看案例請回列表。');
        expect(view.textContent).not.toContain('相應權限');
        expect(view.querySelectorAll('a').map(a=>[a.textContent,a.href])).toEqual([['回案例列表','#'],['管理員登入','/AiHankApps/hub/']]);
        const page=fs.readFileSync(path.join(__dirname,'../../scam-records/index.html'),'utf8');
        expect(page).toContain('class="brand">EClawbot <span>安全中心</span>');
        expect(page).toContain('<a href="#manage">管理入口</a>');
        expect(page).not.toMatch(/EClaw(?!bot)/);
    });

    describe('回報截圖太大',()=>{
        // 每一點約 1 byte（PNG）、0.25 byte（JPEG），接近有相片的手機截圖。
        const send=async(width,height)=>{
            const sent=[], encoded=[];
            const tab=openTab({ids:['view'],
                fetch:async(url,options)=>{if(options.method==='POST'){sent.push(JSON.parse(options.body));return reply(201,{received:true});}return online(url);},
                canvas:(c,type)=>{const blob={type,width:c.width,height:c.height,size:Math.round(c.width*c.height*(type==='image/png'?1:0.25))};encoded.push(blob);return blob;},
                globals:{createImageBitmap:async file=>{if(!file.width)throw new Error('decode');return file;},
                    FileReader:class{readAsDataURL(blob){this.result='data:x,'+[blob.type,blob.width,blob.height,blob.size].join('/');this.onload();}}}});
            tab.load(app);await flush();
            buttonOf(tab,'我要回報可疑帳號').click();
            const form=tab.document.querySelector('dialog').querySelector('form');
            const file=form.querySelectorAll('input').find(e=>e.type==='file');
            file.files=[{width,height,size:5_000_000,type:'image/png'}];
            form.fire('submit');await flush();
            return {sent,form};
        };
        test('自動縮小到放得下再送，字還看得清楚；表單不再叫人自己處理大小',async()=>{
            const {sent,form}=await send(1290,2796);
            expect(form.textContent).toContain('已收到，審核後才會公開。');
            expect(sent).toHaveLength(1);
            const [,,width,height,size]=sent[0].image.split('/').map(v=>+v||v);
            expect(size).toBeLessThanOrEqual(1_100_000);
            expect(width).toBeGreaterThan(700);
            expect(width/height).toBeCloseTo(1290/2796,2);
            expect(app).not.toContain('請選擇小於 1.1 MB');
        });
        test.each([['縮到看不清楚還是太大',1080,40000,'這張圖縮小後還是太大，傳不上去。請裁到只剩要給我們看的部分，再選一次。'],['打不開的檔',0,0,'這張圖打不開，請換一張 PNG 或 JPEG 截圖。']])(
            '%s才提醒，不送出、內容留著',async(_name,width,height,words)=>{
                const {sent,form}=await send(width,height);
                expect(form.textContent).toContain(words);
                expect(form.textContent).toContain('送出回報');
                expect(sent).toHaveLength(0);
            });
    });
});
