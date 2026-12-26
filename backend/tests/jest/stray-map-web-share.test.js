'use strict';
// The address of one animal on the Stray Map, as a chat shows it before anybody opens it.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const { createSharePage, previewOf, readKinds } = require('../../aihankapps-stray-map-share');
const { createRouter } = require('../../aihankapps-stray-map-app');

const DIR = path.join(__dirname, '../../public/AiHankApps'), PAGE = fs.readFileSync(path.join(DIR, 'stray-map/index.html'), 'utf8');
const ID = 'aaaaaaaa-0000-4000-8000-000000000001', PHOTO = 'https://live.staticflickr.com/1/2_a.jpg';
const cat = extra => ({ id: ID, type: 'cat', status: 'recently_seen', condition: 'possibly_lost_pet', name: '兩津', city: '台北市', district: '大安區', notice: true, lostDate: '2026-12-20', description: '虎斑公貓兩津', photos: [{ id: 'p', url: PHOTO, sensitiveContent: false }], ...extra });
const metaOf = (html, name) => (html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)">`)) || [])[1];
function serve(find, options = {}) {
    const app = express();
    app.use('/AiHankApps', createSharePage({ dir: DIR, find, ...options }));
    app.use('/AiHankApps', express.static(DIR));
    return address => request(app).get(`/AiHankApps/stray-map/${address}`);
}

describe('the preview of one animal', () => {
    test('its name, place, day and picture; the rest of the page is untouched, and no search engine keeps it', async () => {
        const { text, status } = await serve(async () => cat())(`?animal=${ID}`);
        expect(status).toBe(200);
        expect([metaOf(text, 'og:title'), metaOf(text, 'og:description'), metaOf(text, 'og:image'), metaOf(text, 'og:url'), metaOf(text, 'robots')])
            .toEqual(['貓 · 兩津｜台北市 大安區', '走失日期 2026-12-20。飼主在找牠，打開連結看照片和大概位置。', PHOTO, `https://eclawbot.com/AiHankApps/stray-map/?animal=${ID}`, 'noindex']);
        expect(text).toContain('｜浪浪地圖</title>'); expect(text).not.toContain('og:image:width');
        expect(text.slice(text.indexOf('</head>'))).toBe(PAGE.slice(PAGE.indexOf('</head>')));
    });
    test('an animal that may be hurt is shown by the map\'s own picture', async () => {
        for (const extra of [{ condition: 'injured' }, { condition: 'severely_injured' }, { condition: 'trapped' }, { hasSensitivePhoto: true }, { photos: [{ url: PHOTO, sensitiveContent: false }, { url: PHOTO, sensitiveContent: true }] }, { photos: [] }, { photos: [{ url: 'http://example.com/a.jpg' }] }]) {
            const { text } = await serve(async () => cat(extra))(`?animal=${ID}`);
            expect(metaOf(text, 'og:image')).toBe('https://eclawbot.com/AiHankApps/og/stray-map.jpg'); expect(metaOf(text, 'og:title')).toBe('貓 · 兩津｜台北市 大安區');
        }
    });
    test('without a name or a place; a kind the page does not know; what was found or only seen is not "looked for"', () => {
        const kinds = readKinds(DIR);
        expect(previewOf(cat({ name: undefined, city: null, district: null }), kinds).title).toBe('貓');
        expect(previewOf(cat({ type: 'dragon', name: undefined }), kinds).title).toBe('其他｜台北市 大安區');
        expect(previewOf(cat({ status: 'adopted' }), kinds).description).not.toMatch(/在找/);
        expect(previewOf(cat({ notice: false, lostDate: undefined, spotted: true, seenDate: '2026-12-24' }), kinds).description).toBe('有人看到 2026-12-24。打開連結看牠的照片和大概位置。');
    });
    test('what somebody wrote stays text', async () => {
        const { text } = await serve(async () => cat({ name: '"><script>alert(1)</script>', city: '$1<b>' }))(`?animal=${ID}`);
        expect(text).not.toContain('<script>alert(1)'); expect(text).not.toContain('<b>');
    });
    test('gone, unreadable, too slow, or no address of an animal: the page as it always was', async () => {
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
        const asked = [], never = () => new Promise(() => {});
        for (const [find, address] of [[async () => null, `?animal=${ID}`], [async () => { throw new Error('down'); }, `?animal=${ID}`], [never, `?animal=${ID}`], [async id => { asked.push(id); return cat(); }, '?animal=1'], [async id => { asked.push(id); return cat(); }, ''], [async id => { asked.push(id); return cat(); }, `?animal=${ID}&animal=${ID}`]]) {
            const { text, status } = await serve(find, { waitMs: 50 })(address); expect([status, text]).toEqual([200, PAGE]);
        }
        expect(asked).toEqual([]); quiet.mockRestore();
    });
    test('the record comes from the map\'s own reading: once for all who ask, without house numbers', async () => {
        const reads = [], record = { id: ID, type: 'cat', status: 'recently_seen', condition: 'possibly_lost_pet', city: '台北市', district: '中正路5號', latitude: 25.033964, longitude: 121.564468, lastSeenAt: '2026-12-20T00:00:00.000Z', description: '走失日期 2026-12-20。虎斑公貓兩津，膽小', photos: [], comments: [] };
        const router = createRouter({ visitorPerMinute: 0, fetchImpl: async url => { reads.push(url); return new Response(JSON.stringify(url.includes(ID) ? record : { error: 'not_found' }), { status: url.includes(ID) ? 200 : 404, headers: { 'content-type': 'application/json' } }); } });
        const [one, other] = await Promise.all([router.animal(ID), router.animal(ID)]);
        expect([one.name, one.district, one.lostDate, other.name, reads.length]).toEqual(['兩津', '中正路', '2026-12-20', '兩津', 1]);
        expect(await router.animal('bbbbbbbb-0000-4000-8000-000000000001')).toBeNull();
    });
});
