'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const { createRouter, renderCardHtml, scrub } = require('../../aihankapps-stray-map-seo');

const card = (n, status = 'ACTIVE') => ({
    id: `photo_${String(n).padStart(32, '0')}`, animalKind: 'DOG', title: `協尋犬 ${n}`,
    description: '在公園附近看到，聯絡 0912-345-678', observation: { value: null },
    location: { countryCode: 'TW', regionCode: 'TW-TPE', coordinates: null },
    caseStatus: { status, checkedAt: '2026-12-30T00:00:00.000Z' },
    source: { url: 'https://example.org/post' },
    photo: { flickr: { url: 'https://live.staticflickr.com/x.jpg' } },
});
const fetchImpl = async () => ({ ok: true, status: 200,
    json: async () => ({ success: true, cards: [card(1), card(2), card(3, 'RESOLVED')], nextCursor: null }) });
const indexFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stray-seo-')), 'index.html');
fs.writeFileSync(indexFile, '<html><head><title>浪浪地圖</title></head><body><main>map</main></body></html>');
const app = express().use('/AiHankApps/stray-map', createRouter({ fetchImpl, upstream: 'https://source.example/cards', indexFile }));

test('card page is server-rendered with per-card meta and no phone', async () => {
    const res = await request(app).get(`/AiHankApps/stray-map/cards/${card(1).id}`).expect(200);
    expect(res.text).toContain('協尋犬 1');
    expect(res.text).toContain('台北市');
    expect(res.text).toContain('日期未提供');
    expect(res.text).toContain(`rel="canonical" href="https://eclawbot.com/AiHankApps/stray-map/cards/${card(1).id}"`);
    expect(res.text).toContain('property="og:image"');
    expect(res.text).toContain('application/ld+json');
    expect(res.text).toContain('https://example.org/post');
    expect(res.text).not.toContain('0912');
});
test('non-ACTIVE and unknown cards are 404 noindex', async () => {
    for (const id of [card(3).id, card(9).id, 'nope']) {
        const res = await request(app).get(`/AiHankApps/stray-map/cards/${id}`).expect(404);
        expect(res.text).toContain('noindex');
    }
});
test('sitemap lists exactly the ACTIVE cards plus the entrance', async () => {
    const res = await request(app).get('/AiHankApps/stray-map/sitemap.xml').expect(200);
    expect(res.text).toContain(card(1).id);
    expect(res.text).toContain(card(2).id);
    expect(res.text).not.toContain(card(3).id);
    expect((res.text.match(/<loc>/g) || []).length).toBe(3);
});
test('entrance gains canonical, ItemList and crawlable links', async () => {
    const res = await request(app).get('/AiHankApps/stray-map/').expect(200);
    expect(res.text).toContain('rel="canonical"');
    expect(res.text).toContain('ItemList');
    expect(res.text).toContain(`href="cards/${card(1).id}"`);
    expect(res.text).toContain('台北市');
    expect(res.text).not.toContain('TW-');
    expect(res.text).not.toContain(card(3).id);
});
test('scrub removes phone-like runs, render escapes html', () => {
    expect(scrub('打 0912-345-678 找我')).not.toContain('0912');
    expect(renderCardHtml({ ...card(1), title: '<script>x</script>' })).not.toContain('<script>x');
});

test('entrance without trailing slash keeps the 301 (relative paths stay under stray-map/)', async () => {
    const res = await request(app).get('/AiHankApps/stray-map').expect(301);
    expect(res.headers.location).toBe('/AiHankApps/stray-map/');
    const q = await request(app).get('/AiHankApps/stray-map?x=1').expect(301);
    expect(q.headers.location).toBe('/AiHankApps/stray-map/?x=1');
});
test('entrance goes through the shared page handling (cache headers + asset stamp)', async () => {
    const seen = [];
    const shared = express().use('/AiHankApps/stray-map', createRouter({ fetchImpl, upstream: 'https://source.example/cards', indexFile,
        stamp: (html, pagePath) => { seen.push(pagePath); return html.replace('</head>', '<!--stamped--></head>'); },
        setHeaders: res => res.set('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate') }));
    const res = await request(shared).get('/AiHankApps/stray-map/').expect(200);
    expect(res.headers['cache-control']).toBe('no-store, no-cache, max-age=0, must-revalidate');
    expect(seen).toEqual(['/AiHankApps/stray-map/']);
    expect(res.text).toContain('<!--stamped-->');
});
test('entrance list is styled like the page, heading uses the page i18n key, card photo is not cropped', async () => {
    const res = await request(app).get('/AiHankApps/stray-map/').expect(200);
    expect(res.text).toContain('class="seo-cards"');
    expect(res.text).toContain('data-stray-i18n="listCards"');
    expect(res.text).toContain('.seo-cards a{');
    expect(renderCardHtml(card(1))).toContain('object-fit:contain');
    expect(renderCardHtml(card(1))).not.toContain('object-fit:cover');
});

test('five same-title cards get distinct titles and descriptions from shelter reference', () => {
    const cards = [1, 2, 3, 4, 5].map(n => ({ ...card(n), title: '收容所公告的狗',
        location: { countryCode: 'TW', regionCode: 'TW-NWT', coordinates: null },
        source: { url: 'https://example.org/post', reference: `111-H06${n}D` } }));
    const pages = cards.map(c => renderCardHtml(c, cards));
    const titles = pages.map(p => p.match(/<title>([^<]+)<\/title>/)[1]);
    const metas = pages.map(p => p.match(/name="description" content="([^"]+)"/)[1]);
    expect(new Set(titles).size).toBe(5);
    expect(new Set(metas).size).toBe(5);
    expect(titles[0]).toContain('新北市收容所的狗｜編號 111-H061D｜浪浪地圖');
    expect(metas[0]).toContain('編號 111-H061D');
    expect(metas[0]).toContain('最後確認 2026-12-30');
    expect(pages[0]).toContain('收容編號：111-H061D');
    expect(pages[0]).not.toContain('新北市狗');
});
test('no-reference duplicates fall back to card id suffix; phone-like reference is dropped', () => {
    const a = { ...card(11), title: '民眾協尋' }, b = { ...card(12), title: '民眾協尋' };
    expect(renderCardHtml(a, [a, b])).toContain('民眾協尋｜台北市的狗｜卡片 000011');
    expect(renderCardHtml(b, [a, b])).toContain('卡片 000012');
    const phone = { ...card(13), source: { url: null, reference: '0912-345-678' } };
    expect(renderCardHtml(phone, [phone])).not.toContain('0912');
});
test('entrance photo cards lazy-load uncropped thumbnails in 2 / 4+ columns, $& title survives replace', async () => {
    const { injectEntrance } = require('../../aihankapps-stray-map-seo');
    const html = injectEntrance('<html><head></head><body><main></main></body></html>',
        [{ ...card(21), source: { url: null, reference: '111-H021D' } }, { ...card(22), title: '找 $& 狗' }]);
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('object-fit:contain');
    expect(html).toContain('aspect-ratio:4/3');
    expect(html).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
    expect(html).toContain('@media(min-width:1024px)');
    expect(html).toContain('repeat(4,minmax(0,1fr))');
    expect(html).toContain('台北市的狗');
    expect(html).toContain('編號 111-H021D');
    expect(html).toContain('找 $&amp; 狗');
});
test('foreign region shows Chinese country name only, unknown shows 地區未提供', () => {
    const { injectEntrance } = require('../../aihankapps-stray-map-seo');
    const at = { ...card(31), title: 'Gefundener Hund',
        location: { countryCode: 'AT', regionCode: 'AT-9', coordinates: null } };
    const page = renderCardHtml(at, [at]);
    expect(page).toContain('奧地利的狗');
    expect(page).toContain('地區：奧地利');
    expect(page).not.toContain('AT 9');
    const html = injectEntrance('<html><head></head><body><main></main></body></html>', [at]);
    expect(html).toContain('奧地利的狗');
    expect(html).not.toContain('AT 9');
    const unknown = { ...card(32), location: { countryCode: 'XX', regionCode: 'XX-1', coordinates: null } };
    expect(renderCardHtml(unknown, [unknown])).toContain('地區未提供的狗');
    expect(renderCardHtml(unknown, [unknown])).not.toContain('XX');
});
test('photo card img height is auto so the 4/3 box is not fixed at 300px', async () => {
    const res = await request(app).get('/AiHankApps/stray-map/').expect(200);
    expect(res.text).toContain('.seo-cards img{display:block;width:100%;height:auto;aspect-ratio:4/3;');
});
