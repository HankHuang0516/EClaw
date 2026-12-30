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
    location: { countryCode: 'TW', regionCode: 'TPE', coordinates: null },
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
    expect(res.text).not.toContain(card(3).id);
});
test('scrub removes phone-like runs, render escapes html', () => {
    expect(scrub('打 0912-345-678 找我')).not.toContain('0912');
    expect(renderCardHtml({ ...card(1), title: '<script>x</script>' })).not.toContain('<script>x');
});
