'use strict';
// Browser checks for the Stray Map web page: the real bridge module and the real pages, with synthetic cards.
// Photos and map tiles are answered locally. Only Leaflet itself is read from its CDN, as on the live site,
// so these checks need network access to cdn.jsdelivr.net and a local Google Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { createRouter, UPSTREAM } = require('../../aihankapps-stray-map-web');
const { setAiHankAppsCacheHeaders } = require('../../aihankapps-cache-policy');

const PUBLIC = path.resolve(__dirname, '../../public/AiHankApps');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MEDIA = 'https://api-production-8bc1.up.railway.app';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#9fbf9a"/><circle cx="200" cy="150" r="70" fill="#5f8f6a"/></svg>';
const ATTACK = '<img src=x onerror="globalThis.pwned=1">';
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;

// 123 cards: 60 New Taipei, 20 Taipei, 20 Kaohsiung, 10 Île-de-France, 10 Washington, one French region the page
// has no name for, one with a country only, one with no place at all.
function makeCards() {
    const cards = [], soon = () => new Date(Date.now() + 10 * 60000).toISOString();
    const add = (country, region, kind, extra = {}) => {
        const n = cards.length + 1;
        cards.push({
            id: id(n), origin: 'EXTERNAL_PUBLIC_LEAD', type: 'FOUND', animalKind: kind, title: `Synthetic title ${n}`, description: `Synthetic description ${n}`,
            locale: country === 'FR' ? 'fr-FR' : country === 'US' ? 'en-US' : 'zh-TW',
            observation: { value: null, timeZone: null, precision: 'UNKNOWN' }, location: { countryCode: country, regionCode: region, coordinates: null },
            identifyingFeatures: [], caseStatus: { status: 'ACTIVE', checkedAt: new Date(Date.now() - 60000).toISOString() },
            source: { label: 'data.gov.tw', credit: null, url: 'https://data.gov.tw/dataset/85903', reference: `REF-${n}` },
            claim: { label: '查詢收容公告', url: 'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx' }, mapMarkerEligible: false,
            photo: { url: `/external-intake/v1/photo-media/${id(n)}`, credit: null, creditUrl: null, license: null, licenseUrl: null }, visibleUntil: soon(), ...extra,
        });
    };
    for (let i = 0; i < 60; i++) add('TW', 'TW-NWT', i % 2 ? 'CAT' : 'DOG');
    for (let i = 0; i < 20; i++) add('TW', 'TW-TPE', 'DOG');
    for (let i = 0; i < 20; i++) add('TW', 'TW-KHH', 'CAT');
    for (let i = 0; i < 10; i++) add('FR', 'FR-IDF', 'CAT');
    for (let i = 0; i < 10; i++) add('US', 'US-WA', 'DOG');
    add('FR', 'FR-ZZZ', 'DOG'); add('JP', null, 'CAT'); add(null, null, 'DOG');
    // Hostile text and links from a source must stay inert.
    cards[0].title = ATTACK; cards[0].description = `${ATTACK} {time}`;
    cards[0].source = { label: ATTACK, credit: null, url: 'https://evil.example/x', reference: 'REF-ATTACK' };
    cards[0].claim = { label: 'bad', url: 'javascript:alert(1)' };
    return cards;
}

const state = { cards: makeCards(), down: false, calls: 0, feedback: [], feedbackPlan: [] };
let server, base, browser;

before(async () => {
    const app = express();
    const fetchImpl = async url => {
        state.calls++;
        if (state.down) return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
        const query = new URL(url).searchParams, limit = Number(query.get('limit')), cursor = query.get('cursor');
        assert.equal(String(url).split('?')[0], UPSTREAM);
        // The cursor names the last card of the previous page.
        const start = cursor ? state.cards.findIndex(card => card.id === cursor) + 1 : 0, page = state.cards.slice(start, start + limit);
        return new Response(JSON.stringify({ success: true, cards: page, nextCursor: start + limit < state.cards.length ? page[page.length - 1].id : null }), { headers: { 'content-type': 'application/json' } });
    };
    app.post('/api/aihankapps/stray-map/feedback', express.json(), (req, res) => {
        state.feedback.push(req.body);
        const status = state.feedbackPlan.shift() || 201;
        if (status === 201) return res.status(201).json({ success: true, saved: true, id: req.body.id });
        res.status(status).json({ success: false, saved: false, error: 'synthetic' });
    });
    app.use('/api/aihankapps/stray-map', createRouter({ fetchImpl }));
    // Same cache headers as production: HTML is no-store, so going Back to the page reloads it instead of reviving it from memory.
    for (const dir of ['stray-map', 'stray-map-settings', 'stray-map-i18n']) app.use(`/AiHankApps/${dir}`, express.static(path.join(PUBLIC, dir), { etag: true, lastModified: true, setHeaders: setAiHankAppsCacheHeaders }));
    app.get(['/AiHankApps/', '/AiHankApps/guides/stray-map/'], (_req, res) => res.type('html').send('<!doctype html><title>stub</title>'));
    server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

async function open({ width = 390, height = 844, locale = 'zh-TW', leaflet = true, brokenPhotos = [] } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, locale });
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === base) return route.continue();
        if (url.hostname === 'cdn.jsdelivr.net') return leaflet ? route.continue() : route.abort();
        if (url.hostname === 'tile.openstreetmap.org') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
        if (url.origin === MEDIA) return brokenPhotos.some(part => url.pathname.endsWith(part)) ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
        return route.abort();
    });
    const page = await context.newPage();
    const errors = [], photos = []; page.on('pageerror', error => errors.push(String(error)));
    page.on('request', request => { if (request.url().startsWith(MEDIA)) photos.push(request.url()); });
    await page.goto(`${base}/AiHankApps/stray-map/`);
    await page.waitForFunction(() => /\d/.test(document.getElementById('status').textContent));
    return { context, page, errors, photos };
}
const text = (page, selector) => page.locator(selector).innerText();
const pins = page => page.evaluate(() => [...document.querySelectorAll('.pin')].map(pin => ({ label: pin.getAttribute('aria-label'), count: Number(pin.querySelector('.pin-count').textContent.replace(/\D/g, '')) })));
const clickPin = (page, part) => page.evaluate(wanted => { const pin = [...document.querySelectorAll('.pin')].find(node => node.getAttribute('aria-label').includes(wanted)); if (!pin) throw Error(`no pin ${wanted}`); pin.click(); }, part);
const refresh = page => page.evaluate(() => window.dispatchEvent(new Event('online')));
const noOverflow = async (page, name) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `horizontal overflow: ${name}`);

test('map: every card with a known place sits under exactly one thumbnail, and the counts add up', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        assert.match(await text(page, '#status'), /^123 隻 · \d{2}:\d{2} 更新$/);
        const shown = await pins(page);
        // 122 cards name a country; the one with no place at all is counted in the note instead.
        assert.equal(shown.reduce((sum, pin) => sum + pin.count, 0), 122);
        assert.match(await text(page, '#map-extra'), /另有 1 隻沒有地區資料/);
        assert.equal(await text(page, '[data-stray-i18n="mapNote"]'), '縮圖放在縣市或地區的中心，不是拾獲地點。');
        assert.ok(shown.some(pin => pin.label.includes('高雄市') && pin.count === 20), JSON.stringify(shown));
        assert.ok(shown.some(pin => pin.label.includes('美國 · Washington') && pin.count === 10));
        assert.equal(await page.locator('.leaflet-control-zoom-in').getAttribute('aria-label'), '放大地圖');
        assert.match(await text(page, '.leaflet-control-attribution'), /OpenStreetMap/);
        await noOverflow(page, 'map 390');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('map: a thumbnail shared by neighbouring regions zooms in until they separate', async () => {
    const { context, page } = await open();
    try {
        await page.waitForSelector('.pin');
        const shared = (await pins(page)).find(pin => /個地區共/.test(pin.label));
        assert.ok(shared, 'Taipei and New Taipei start as one thumbnail');
        for (let i = 0; i < 4 && (await pins(page)).some(pin => /個地區共 80 隻/.test(pin.label)); i++) {
            await clickPin(page, '個地區共 80 隻');
            await page.waitForTimeout(900);
        }
        const after = await pins(page);
        assert.ok(after.some(pin => pin.label.includes('新北市') && pin.count === 60), JSON.stringify(after));
        assert.ok(after.some(pin => pin.label.includes('台北市') && pin.count === 20));
        assert.equal(await page.locator('#region-sheet').isHidden(), true, 'zooming does not open a sheet');
    } finally { await context.close(); }
});

test('map: when its box changes size after it was drawn, tiles fill the new box and the starting view is worked out again', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
    try {
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin === base || url.hostname === 'cdn.jsdelivr.net') return route.continue();
            if (url.hostname === 'tile.openstreetmap.org') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
            return url.origin === MEDIA ? route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG }) : route.abort();
        });
        const page = await context.newPage();
        // A phone browser can hand the page a short box at first and the full one a moment later, with no window resize.
        // The short box must be in force before the page's own scripts create the map.
        await page.addInitScript(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('#region-map{height:70px !important}'); document.adoptedStyleSheets = [sheet]; });
        await page.goto(`${base}/AiHankApps/stray-map/`);
        await page.waitForSelector('.pin');
        const measure = () => page.evaluate(() => {
            const box = document.getElementById('region-map').getBoundingClientRect();
            const tiles = [...document.querySelectorAll('#region-map img.leaflet-tile')].map(tile => tile.getBoundingClientRect());
            const inside = [...document.querySelectorAll('.pin')].map(pin => pin.getBoundingClientRect()).filter(pin => pin.top >= box.top && pin.bottom <= box.bottom && pin.left >= box.left && pin.right <= box.right).length;
            const kaohsiung = [...document.querySelectorAll('.pin')].find(pin => pin.getAttribute('aria-label').startsWith('台灣 · 高雄市，20 隻'));
            const spot = kaohsiung ? kaohsiung.getBoundingClientRect() : null;
            return { height: Math.round(box.height), tilesReachBottom: Math.max(...tiles.map(tile => tile.bottom)) >= box.bottom - 1, pinsInside: inside, saved: history.state.sm.view,
                kaohsiungInside: Boolean(spot && spot.top >= box.top && spot.bottom <= box.bottom && spot.left >= box.left && spot.right <= box.right) };
        });
        const squeezed = await measure();
        assert.equal(squeezed.height, 70);
        assert.equal(squeezed.kaohsiungInside, false, 'in a 70px box the island is one merged thumbnail');
        await page.evaluate(() => { document.adoptedStyleSheets = []; });
        await page.waitForFunction(() => document.getElementById('region-map').getBoundingClientRect().height > 300);
        await page.waitForTimeout(600);
        const grown = await measure();
        assert.equal(grown.tilesReachBottom, true, 'tiles cover the whole box');
        assert.equal(grown.kaohsiungInside, true, `the view was fitted to the full box, so Kaohsiung has its own thumbnail again: ${JSON.stringify(grown)}`);
        assert.equal(grown.saved, null, 'a view the page chose itself is not stored as if the visitor had chosen it');
        // Once the visitor moves the map, their view is the one that is kept.
        await page.locator('.leaflet-control-zoom-in').click(); await page.waitForTimeout(700);
        assert.equal(typeof (await measure()).saved?.zoom, 'number');
    } finally { await context.close(); }
});

test('layers: region photos, then one photo, and Back closes one layer at a time', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        await clickPin(page, '高雄市');
        await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '台灣 · 高雄市 · 20 隻');
        assert.equal(await page.locator('#region-grid .thumb').count(), 20);
        await page.locator('#region-grid .thumb').first().click();
        await page.waitForSelector('#detail.open');
        assert.equal(await text(page, '#detail-title'), '🐱 貓 · 拾獲');
        assert.equal(await text(page, '#detail-place'), '📍 台灣 · 高雄市（概略區域）');
        assert.match(await text(page, '#detail-checked'), /^\d{1,2}\/\d{1,2} \d{2}:\d{2} 查核，來源仍在公告中$/);
        const links = await page.locator('#detail-actions a').evaluateAll(nodes => nodes.map(node => [node.textContent, node.href, node.target, node.rel]));
        assert.deepEqual(links, [['查詢收容公告 ↗', 'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx', '_blank', 'noopener noreferrer'],
            ['查看來源公告 ↗', 'https://data.gov.tw/dataset/85903', '_blank', 'noopener noreferrer']]);
        assert.equal(await page.locator('#detail-photo img').evaluate(img => img.complete && img.naturalWidth > 0), true);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'detail-close');
        assert.equal(await page.locator('.detail-verify').getAttribute('open'), null, 'technical ids stay folded away');
        // Back, the close button and Escape all take the same single step.
        await page.goBack();
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.equal(await page.locator('#region-sheet').isVisible(), true);
        assert.equal(await page.evaluate(() => document.activeElement.classList.contains('thumb')), true, 'focus returns to the photo that was opened');
        await page.locator('#region-grid .thumb').nth(1).click(); await page.waitForSelector('#detail.open');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        await page.locator('#region-close').click();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.equal(await page.locator('#map-view').isVisible(), true);
        await page.goForward();   // forward reopens what Back closed
        await page.waitForSelector('#region-sheet.open');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('list: photo first, place names a person can read, no technical text, and rows appear as you scroll', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click();
        await page.waitForSelector('#cards .card');
        assert.equal(await page.locator('#cards .card').count(), 60);
        const first = await text(page, '#cards .card >> nth=0');
        assert.match(first, /🐶 狗\s+台灣 · 新北市/);
        const all = await text(page, '#cards');
        assert.doesNotMatch(all, /photo_|\d{4}-\d{2}-\d{2}T|TW-NWT|Synthetic|REF-/);
        assert.equal(await page.locator('#cards .card >> nth=0').getAttribute('aria-label'), '狗 · 台灣 · 新北市，查看照片與資料');
        const box = await page.locator('#cards .card .photo >> nth=0').boundingBox();
        assert.ok(Math.abs(box.width / box.height - 1 / 1.02) < 0.05, 'near-square photo');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForFunction(() => document.querySelectorAll('#cards .card').length === 120);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForFunction(() => document.querySelectorAll('#cards .card').length === 123);
        await noOverflow(page, 'list 390');
    } finally { await context.close(); }
});

test('filters narrow the list, the map and the count together; search understands place names in any language', async () => {
    const { context, page } = await open();
    try {
        await page.waitForSelector('.pin');
        await page.locator('#kinds .chip', { hasText: '貓' }).click();
        assert.match(await text(page, '#status'), /^符合 61 隻（共 123 隻）/);
        assert.equal((await pins(page)).reduce((sum, pin) => sum + pin.count, 0), 61);
        await page.locator('#search').fill('new taipei');
        assert.match(await text(page, '#status'), /^符合 30 隻（共 123 隻）/);
        await page.locator('#show-list').click();
        assert.equal(await page.locator('#cards .card').count(), 30);
        await page.locator('#search').fill('沒有這種動物');
        assert.equal(await text(page, '#empty'), '沒有符合的動物。');
        await page.locator('#search').fill('');
        await page.locator('#kinds .chip', { hasText: '全部' }).click();
        await page.locator('#region').selectOption({ label: '法國 · Île-de-France' });
        assert.match(await text(page, '#status'), /^符合 10 隻（共 123 隻）/);
        const options = await page.locator('#region option').allInnerTexts();
        assert.ok(options.includes('台灣 · 新北市') && options.includes('美國 · Washington') && options.includes('日本'), options.join());
        assert.ok(!options.some(option => /[A-Z]{2}-/.test(option)), 'no raw region codes');
    } finally { await context.close(); }
});

test('a refresh keeps photos already on screen, drops withdrawn cards, and an open photo says it was removed', async () => {
    const original = state.cards;
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click();
        await page.waitForSelector('#cards .card img');
        await page.evaluate(() => { document.querySelector('#cards .card:nth-child(2) img').dataset.kept = 'yes'; });
        await refresh(page);
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => document.querySelector('#cards .card:nth-child(2) img').dataset.kept), 'yes', 'the same photo element stays in place');
        await page.locator('#cards .card >> nth=2').click(); await page.waitForSelector('#detail.open');
        state.cards = original.filter((_card, index) => index !== 2);
        await refresh(page);
        await page.waitForFunction(() => !document.getElementById('detail-removed').hidden);
        assert.equal(await text(page, '#detail-removed'), '這則已由來源下架。');
        assert.equal(await page.locator('#detail-photo img').count(), 0, 'a withdrawn photo leaves the screen');
        assert.match(await text(page, '#status'), /^122 隻/);
    } finally { state.cards = original; await context.close(); }
});

test('an outage keeps current cards, says since when, and the page reads again by itself', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        state.down = true; await refresh(page);
        await page.waitForFunction(() => /連不上/.test(document.getElementById('status').textContent));
        assert.match(await text(page, '#status'), /^123 隻 · \d{2}:\d{2} 起連不上，會自動重新讀取$/);
        assert.doesNotMatch(await text(page, 'body'), /重試|稍後再試|再試一次/);
        assert.equal(await page.locator('#cards .card').count(), 60);
        state.down = false;
        await page.waitForFunction(() => /更新$/.test(document.getElementById('status').textContent), null, { timeout: 15000 });
    } finally { state.down = false; await context.close(); }
});

test('a visit to Settings and back restores the view, the filter and the scroll position', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#kinds .chip', { hasText: '狗' }).click();
        await page.evaluate(() => window.scrollTo(0, 900)); await page.waitForTimeout(400);
        assert.equal(await page.locator('#settings-link').isVisible(), true, 'the header stays in reach while scrolled');
        await page.locator('#settings-link').click();
        await page.waitForSelector('.sm-settings');
        await page.locator('.sm-back').click();
        await page.waitForSelector('#cards .card');
        await page.waitForFunction(() => Math.abs(window.scrollY - 900) < 4);
        assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'back_forward', 'the page was loaded again, as it is in production');
        assert.equal(await page.locator('#show-list').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#kinds .chip[aria-pressed="true"]').innerText(), '🐶 狗');
        assert.match(await text(page, '#status'), /^符合 62 隻/);
    } finally { await context.close(); }
});

test('text from a source is shown as text, and links outside the allowed sources are not offered', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#cards .card >> nth=0').click(); await page.waitForSelector('#detail.open');
        assert.match(await text(page, '#detail-source-text'), /<img src=x onerror=/);
        assert.equal(await page.locator('#detail img[src="x"], #detail script').count(), 0);
        assert.equal(await page.evaluate(() => globalThis.pwned), undefined);
        assert.equal(await page.locator('#detail-actions a').count(), 0);
    } finally { await context.close(); }
});

test('language: labels, counts and place names follow the chosen language', async () => {
    const { context, page } = await open({ locale: 'en-US' });
    try {
        await page.waitForSelector('.pin');
        assert.match(await text(page, '#status'), /^123 animals · Updated \d{2}:\d{2}$/);
        await page.locator('#show-list').click();
        assert.match(await text(page, '#cards .card >> nth=0'), /🐶 Dog\s+Taiwan · New Taipei City/);
        await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hans'));
        assert.match(await text(page, '#cards .card >> nth=0'), /🐶 狗\s+台湾 · 新北市/);
        await page.evaluate(() => window.StrayMapLanguage.setLocale('ja'));
        assert.match(await text(page, '#status'), /^123 匹/);
        for (const lang of ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id']) {
            await page.evaluate(value => window.StrayMapLanguage.setLocale(value), lang);
            await noOverflow(page, `list ${lang}`);
        }
    } finally { await context.close(); }
});

test('photos: only those in view are requested, and reopening a region or changing language asks for none again', async () => {
    const { context, page, photos } = await open();
    try {
        await page.waitForSelector('.pin img');
        await page.waitForTimeout(600);
        assert.ok(photos.length <= 8, `at start only the thumbnails on the visible map are requested, got ${photos.length}`);
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open');
        await page.waitForFunction(() => [...document.querySelectorAll('#region-grid .thumb img')].filter(img => img.complete && img.naturalWidth > 0).length >= 6);
        await page.waitForTimeout(600);
        const afterOpen = photos.length;
        assert.ok(afterOpen < 8 + 20, `a sheet of 20 does not request the photos still below the fold, got ${afterOpen}`);
        assert.equal(new Set(photos).size, photos.length, 'no photo is requested twice');
        await page.locator('#region-close').click(); await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open'); await page.waitForTimeout(600);
        await page.evaluate(() => window.StrayMapLanguage.setLocale('en')); await page.waitForTimeout(400);
        assert.equal(await text(page, '#region-title'), 'Taiwan · Kaohsiung City · 20 animals');
        assert.equal(await page.locator('#region-grid .thumb >> nth=0').getAttribute('aria-label'), 'Cat · Taiwan · Kaohsiung City: view photo and details');
        assert.equal(photos.length, afterOpen, 'reopening the region and changing language reuse the photos already loaded');
    } finally { await context.close(); }
});

test('without the map library the page says so and the list still works', async () => {
    const { context, page } = await open({ leaflet: false });
    try {
        assert.match(await text(page, '#status'), /^123 隻 · \d{2}:\d{2} 更新 · 地圖目前無法載入。$/);
        assert.equal(await page.locator('#list-view').isVisible(), true);
        assert.equal(await page.locator('#show-map').isDisabled(), true);
        assert.equal(await page.locator('#cards .card').count(), 60);
    } finally { await context.close(); }
});

test('a photo that fails to load is replaced by words, not a broken image', async () => {
    const { context, page } = await open({ brokenPhotos: [id(2)] });
    try {
        await page.locator('#show-list').click();
        // The page asks for a failed photo again by itself (after 1.5, 4, 10 and 30 seconds) before it gives up.
        await page.waitForFunction(() => document.querySelector('#cards .card:nth-child(2) .photo.missing'), null, { timeout: 70000 });
        assert.equal(await text(page, '#cards .card:nth-child(2) .photo'), '照片目前無法顯示');
    } finally { await context.close(); }
});

test('desktop: region photos open beside the map, a photo opens as a dialog, and nothing overflows', async () => {
    for (const width of [768, 1280]) {
        const { context, page } = await open({ width, height: 800 });
        try {
            await page.waitForSelector('.pin');
            await noOverflow(page, `map ${width}`);
            await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open'); await page.waitForTimeout(400);
            const sheet = await page.locator('#region-sheet').boundingBox(), frame = await page.locator('.map-frame').boundingBox();
            assert.ok(sheet.x >= frame.x && sheet.x + sheet.width <= frame.x + frame.width + 1, 'the sheet stays inside the map');
            await page.locator('#region-grid .thumb').first().click(); await page.waitForSelector('#detail.open');
            await page.waitForTimeout(400);
            const panel = await page.locator('#detail .detail').boundingBox();
            assert.ok(panel.x > 0 && panel.x + panel.width < width && panel.y >= 0 && panel.y + panel.height <= 800, 'dialog fits the window');
            await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
            await page.locator('#show-list').click(); await noOverflow(page, `list ${width}`);
        } finally { await context.close(); }
    }
});

test('settings: language, feedback that sends itself again, and the sponsorship note', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
    try {
        const page = await context.newPage();
        const dialogs = []; page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.accept(); });
        await page.goto(`${base}/AiHankApps/stray-map-settings/`);
        await page.waitForSelector('.sm-settings');
        assert.deepEqual(await page.locator('.sm-settings h1, .sm-settings h2, .sm-settings .sm-heading').allInnerTexts(), ['設定', '語言', '回饋與建議', '贊助流浪動物']);
        assert.deepEqual(await page.locator('.sm-support p').allInnerTexts(), ['作者將每季把贊助收益捐贈給流浪動物協會，並附上證明文件。', '目前資金：0 元（截至 2026/12/4）']);
        assert.doesNotMatch(await text(page, 'body'), /待確認|重試|稍後再試/);
        await page.locator('#sm-feedback-message').fill('短');
        await page.locator('.sm-settings button[type=submit]').click();
        assert.match(await text(page, '[role=status]'), /請檢查內容長度/);
        assert.equal(state.feedback.length, 0, 'nothing is sent until the text is long enough');
        // The server rejects the first id as taken, then is briefly down, then accepts: all without the visitor doing anything.
        state.feedbackPlan = [409, 503];
        await page.locator('#sm-feedback-category').selectOption('feature');
        await page.locator('#sm-feedback-message').fill('合成測試：希望可以依照顏色篩選。');
        await page.locator('.sm-settings button[type=submit]').click();
        await page.waitForFunction(() => /已收到/.test(document.querySelector('[role=status]').textContent), null, { timeout: 10000 });
        assert.equal(state.feedback.length, 3);
        assert.notEqual(state.feedback[0].id, state.feedback[1].id, 'a new id after the conflict');
        assert.equal(state.feedback[1].id, state.feedback[2].id, 'the same id when only the connection failed');
        assert.deepEqual([state.feedback[2].category, state.feedback[2].message], ['feature', '合成測試：希望可以依照顏色篩選。']);
        assert.equal(await page.locator('#sm-feedback-message').inputValue(), '');
        await page.locator('#sm-language').selectOption('en');
        assert.deepEqual(await page.locator('.sm-settings h1, .sm-settings h2').allInnerTexts(), ['Settings', 'Feedback and suggestions', 'Support stray animals']);
        for (const lang of ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id']) {
            await page.locator('#sm-language').selectOption(lang);
            await noOverflow(page, `settings ${lang}`);
        }
        // A direct link has no page behind it, so Back goes to the map rather than out of the site.
        await page.locator('.sm-back').click();
        await page.waitForURL(`${base}/AiHankApps/stray-map/`);
        assert.deepEqual(dialogs, [], 'no leave warning once the feedback was sent');
    } finally { await context.close(); }
});
