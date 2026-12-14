/* global beforeAll, test, expect */
'use strict';
const request=require('./helpers/local-supertest');
const { passcode }=require('../../aihankapps-hub-mailbox');
const {fixture,fakeImage,id,second,imageId,sample,firstSource}=require('./helpers/scam-records-fixture');

const uri='/scam-records/api', origin='http://127.0.0.1:12345';
let img;
beforeAll(async()=>{img=await fakeImage();});
const setup=()=>fixture({png:img,origin});
const admin=req=>req.set('Origin',origin).set('x-test-admin','yes');
const muse=(req, f)=>req.set('Authorization','Bearer '+passcode(f.secret,'muse-5'));
const manager=(req, f)=>req.set('Authorization','Bearer '+passcode(f.secret,'commander'));
const appeal={topic:'compromised',reason:'這筆紀錄描述的情境有誤，請重新核對原始資料。'};

test('anonymous list and detail project only redacted fields; drafts and images are gated', async()=>{
    const f=setup(), a=await request(f.app);
    const list=await a.get(uri+'/cases').expect(200);
    expect(list.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.body.cases.map(t=>t.id)).toEqual([id]);
    const detail=await a.get(uri+'/cases/'+id).expect(200);
    expect(detail.body.case.images.map(x=>x.id)).toEqual([imageId]);
    expect(detail.body.case.classification).toBe('suspected');
    expect(JSON.stringify(detail.body)).not.toContain(firstSource);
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
    await muse(a.post(resolve),f).send({reason:'經核對已回覆。'}).expect(403);
    await admin(a.post(resolve)).send({reason:'經核對已回覆。'}).expect(200);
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
