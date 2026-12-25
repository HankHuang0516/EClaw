'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRouter, UPSTREAM } = require('../../aihankapps-stray-map-web');
const ID = 'photo_' + 'a'.repeat(32);
async function serve(fetchImpl, run) {
    const app = express(); app.use('/api/aihankapps/stray-map', createRouter({ fetchImpl }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try { await run(`http://127.0.0.1:${server.address().port}/api/aihankapps/stray-map`); }
    finally { await new Promise(resolve => server.close(resolve)); }
}
function answer(body, status = 200, type = 'application/json') {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
}
test('GET forwards only fixed origin and validated cursor, never incoming credentials', async () => {
    const seen = [];
    const page = { success: true, cards: [{ id: 'photo_' + 'b'.repeat(32) }], nextCursor: null };
    await serve(async (url, opts) => { seen.push([url, opts]); return answer(page); }, async base => {
        const r = await fetch(`${base}/cards?cursor=${ID}`, { headers: { cookie: 'secret=test', authorization: 'Bearer test' } });
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await r.json(), page);
        assert.equal(seen[0][0], `${UPSTREAM}?cursor=${ID}&limit=200`); assert.deepEqual(seen[0][1].headers, { Accept: 'application/json' });
        assert.equal(seen[0][1].redirect, 'error'); assert.equal(seen[0][1].method, 'GET');
    });
});
test('invalid, duplicate, or unrelated query parameters never reach upstream', async () => {
    let calls = 0; await serve(async () => { calls++; }, async base => {
        for (const query of ['?cursor=https://evil.test', '?x=1', `?cursor=${ID}&cursor=${ID}`, '?cursor=']) {
            assert.equal((await fetch(`${base}/cards${query}`)).status, 400);
        }
        assert.equal(calls, 0); assert.equal((await fetch(`${base}/cards`, { method: 'POST' })).status, 404);
    });
});
test('source outages, bad shapes, oversized responses and wrong MIME fail closed', async () => {
    const bad = [() => { throw Error('offline'); }, () => answer({}, 503), () => answer('{}', 200, 'text/html'),
        () => answer({ success: true, cards: [], nextCursor: 'bad' }),
        () => answer({ success: true, cards: new Array(201).fill({}), nextCursor: null }),
        () => answer(' '.repeat(2 * 1024 * 1024 + 1))];
    for (const fixture of bad) await serve(async () => fixture(), async base => {
        const response = await fetch(`${base}/cards`); assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), { success: false, error: 'SOURCE_UNAVAILABLE' });
    });
});
test('long valid pages are preserved; oversized pages use bounded smaller pages', async () => {
    const card={ title:'🐈'.repeat(120),description:'🐈'.repeat(1000),
        source:{url:'https://example.com/'+ 'a'.repeat(900)} };
    const body={success:true,cards:Array(200).fill(card),nextCursor:null};
    assert.ok(Buffer.byteLength(JSON.stringify(body)) > 1024 * 1024);
    await serve(async()=>answer(body),async base=>{
        const response=await fetch(`${base}/cards`);assert.equal(response.status,200);
        assert.equal((await response.json()).cards.length,200);
    });
    const limits=[];
    await serve(async url=>{
        const limit=Number(new URL(url).searchParams.get('limit'));limits.push(limit);
        return limit===200 ? answer(' '.repeat(2*1024*1024+1)) : answer({success:true,cards:Array(100).fill(card),nextCursor:ID});
    },async base=>{
        const response=await fetch(`${base}/cards`);assert.equal(response.status,200);
        const result=await response.json();assert.equal(result.cards.length,100);assert.equal(result.nextCursor,ID);
    });
    assert.deepEqual(limits,[200,100]);
});
test('the bridge offers the card list and nothing else', async () => {
    let calls = 0;
    await serve(async () => { calls++; return answer({ success: true, cards: [], nextCursor: null }); }, async base => {
        for (const path of ['/facility-map?west=-123&south=47&east=-122&north=48', '/feedback', '/photo-media/' + ID, '/cards/extra']) {
            assert.equal((await fetch(base + path)).status, 404, path);
        }
        assert.equal(calls, 0);
    });
});
