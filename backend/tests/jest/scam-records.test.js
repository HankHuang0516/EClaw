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
