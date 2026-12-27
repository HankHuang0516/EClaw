'use strict';
// Browser checks for the Stray Map web page: the real bridge module and the real pages, with synthetic cards.
// Photos and map tiles are answered locally. Only Leaflet itself is read from its CDN, as on the live site,
// so these checks need network access to cdn.jsdelivr.net and a local Google Chrome (CHROME_PATH to use another one).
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
const FLICKR = 'https://live.staticflickr.com';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#9fbf9a"/><circle cx="200" cy="150" r="70" fill="#5f8f6a"/></svg>';
const ATTACK = '<img src=x onerror="globalThis.pwned=1">';
const id = n => `photo_${n.toString(16).padStart(32, '0')}`;

// Links a source must never be able to get onto the page: another host dressed up as an allowed one, a port,
// extra query text on a link whose exact form is documented, plain http, and schemes that run code.
const HOSTILE_LINKS = ['https://data.gov.tw@evil.example/dataset/85903', 'https://data.gov.tw:8443/dataset/85903',
    'https://data.gov.tw/dataset/85903?next=https://evil.example', 'https://data.gov.tw/dataset/1', 'http://www.pet.gov.tw/AnimalApp/',
    'https://www.pet.gov.tw.evil.example/', '//evil.example/x', 'data:text/html,<script>alert(1)</script>', ' javascript:alert(1)'];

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
    HOSTILE_LINKS.forEach((url, index) => {
        const card = cards[index + 1];
        card.source = { ...card.source, url }; card.claim = { label: '查詢', url }; card.photo = { ...card.photo, creditUrl: url, licenseUrl: url };
    });
    return cards;
}
// A larger set for paging: every card in New Taipei, cats and dogs in turn.
function manyCards(total) {
    const template = makeCards()[20];
    return Array.from({ length: total }, (_unused, index) => ({ ...template, id: id(index + 1), animalKind: index % 2 ? 'CAT' : 'DOG',
        source: { ...template.source, reference: `REF-${index + 1}` }, photo: { ...template.photo, url: `/external-intake/v1/photo-media/${id(index + 1)}` } }));
}

// marks: the animals App users marked, as the marking bridge would answer; null leaves that bridge out, as in most tests here.
// whole: what the bridge answers when it knows every animal, as a function of the question; null: a server without it.
const state = { cards: makeCards(), marks: null, partial: false, whole: null, asked: [], list: null, listed: [], records: [], down: false, calls: 0, feedback: [], feedbackPlan: [] };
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
    app.post('/api/aihankapps/stray-map/app/animals/list', express.json(), async (req, res, next) => {
        if (!state.list) return next();
        state.listed.push({ url: req.originalUrl, body: req.body });
        const answer = await state.list(req.body);
        return typeof answer === 'number' ? res.status(answer).json({ error: 'upstream_unavailable' }) : res.json(answer);
    });
    app.get('/api/aihankapps/stray-map/app/animals/:id([0-9a-f-]{36})', (req, res, next) => { const found = state.records.find(item => item.id === (state.sameAs?.[req.params.id] || req.params.id)); return found ? res.json({ sightingsCount: 1, photos: [], comments: [], isMine: false, ...found }) : next(); });
    app.all('/api/aihankapps/stray-map/app/animals/view', express.json(), async (req, res, next) => {
        if (!state.whole) return next();
        const question = req.method === 'POST' ? req.body : req.query;
        state.asked.push({ ...question, url: req.originalUrl });
        if (state.hold) await state.hold;
        const answer = state.whole(question);
        return typeof answer === 'number' ? res.status(answer).json({ error: 'upstream_unavailable' }) : res.json(answer);
    });
    app.get('/api/aihankapps/stray-map/app/animals', (_req, res, next) => state.marks ? res.json({ animals: state.marks, partial: state.partial }) : next());
    // These tests change the synthetic source from one moment to the next, so here the bridge keeps nothing and
    // counts nothing. What it keeps and counts is tested in tests/jest/stray-map-web-cards.test.js.
    app.use('/api/aihankapps/stray-map', createRouter({ fetchImpl, freshMs: 0, chainMs: 0, failedMs: 0, sourceBurst: Infinity, strangerBurst: Infinity, visitorPerMinute: 0 }));
    // Same cache headers as production: HTML is no-store, so going Back to the page reloads it instead of reviving it from memory.
    for (const dir of ['stray-map', 'stray-map-settings', 'stray-map-i18n']) app.use(`/AiHankApps/${dir}`, express.static(path.join(PUBLIC, dir), { etag: true, lastModified: true, setHeaders: setAiHankAppsCacheHeaders }));
    app.get(['/AiHankApps/', '/AiHankApps/guides/stray-map/'], (_req, res) => res.type('html').send('<!doctype html><title>stub</title>'));
    server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

async function open({ width = 390, height = 844, locale = 'zh-TW', timezone = 'Asia/Taipei', leaflet = true, holdLibrary = null, holdCards = null, brokenPhotos = [], touch = false, init = null, query = '', counted = true } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, locale, timezoneId: timezone, hasTouch: touch });
    // A test may change these while the page is open. holdLibrary, holdCards and holdPhoto.until are promises the
    // matching requests wait for, so a test decides when (or whether) a slow answer arrives.
    const net = { leaflet, holdLibrary, holdCards, holdPhoto: null };
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === base) {
            if (net.holdCards && url.pathname === '/api/aihankapps/stray-map/cards') await net.holdCards;
            return route.continue();
        }
        if (url.hostname === 'cdn.jsdelivr.net') {
            if (!net.leaflet) return route.abort();
            if (net.holdLibrary) await net.holdLibrary;
            return route.continue();
        }
        if (url.hostname === 'tile.openstreetmap.org') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
        if (url.origin === FLICKR && brokenPhotos.includes(url.href)) return route.fulfill({ status: 404, body: '' });
        if (url.origin === FLICKR) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
        if (url.origin === MEDIA) {
            if (net.holdPhoto && url.pathname.endsWith(net.holdPhoto.id)) { await net.holdPhoto.until; return route.fulfill({ status: 404, body: '' }); }
            return brokenPhotos.some(part => url.pathname.endsWith(part)) ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
        }
        return route.abort();
    });
    const page = await context.newPage();
    if (init) await page.addInitScript(init.script, init.arg);
    const errors = [], photos = [], flickr = []; page.on('pageerror', error => errors.push(String(error)));
    page.on('request', request => {
        if (request.url().startsWith(MEDIA)) photos.push(request.url());
        else if (request.url().startsWith(`${FLICKR}/`)) flickr.push(request.url());
    });
    // Not the load event: that also waits for the map library, which the page itself does not wait for.
    await page.goto(`${base}/AiHankApps/stray-map/${query}`, { waitUntil: 'domcontentloaded' });
    if (!holdCards && counted) await page.waitForFunction(() => /\d/.test(document.getElementById('status').textContent));
    return { context, page, errors, photos, flickr, net };
}
const text = (page, selector) => page.locator(selector).innerText();
const pins = page => page.evaluate(() => [...document.querySelectorAll('.pin')].map(pin => ({ label: pin.getAttribute('aria-label'), count: Number(pin.querySelector('.pin-count').textContent.replace(/\D/g, '')) })));
const clickPin = (page, part) => page.evaluate(wanted => { const pin = [...document.querySelectorAll('.pin')].find(node => node.getAttribute('aria-label').includes(wanted)); if (!pin) throw Error(`no pin ${wanted}`); pin.click(); }, part);
const refresh = page => page.evaluate(() => window.dispatchEvent(new Event('online')));
const saved = page => page.evaluate(() => history.state.sm);
// A promise a test can settle later, for the gates in open().
const gate = () => { let release; const until = new Promise(resolve => { release = resolve; }); return { until, release }; };
// The marked animals' part of the list says that it is reading until it has its answer, here that the server has none.
const listSettled = page => page.waitForFunction(() => window.StrayMapList.state().settled);
const until = async (check, message, timeout = 15000) => { const end = Date.now() + timeout; while (!(await check())) { if (Date.now() > end) assert.fail(message); await new Promise(resolve => setTimeout(resolve, 50)); } };
// A shared thumbnail opens its photos instead of zooming, so tests that need Taipei and New Taipei apart use the zoom button.
const zoomUntilApart = async page => {
    for (let i = 0; i < 6 && (await pins(page)).some(pin => /個地區共 80 隻/.test(pin.label)); i++) { await page.locator('.leaflet-control-zoom-in').click(); await page.waitForTimeout(700); }
};
const pinCentre = (page, part) => page.evaluate(wanted => {
    const box = [...document.querySelectorAll('.pin')].find(node => node.getAttribute('aria-label').includes(wanted)).getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}, part);
const noOverflow = async (page, name) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `horizontal overflow: ${name}`);
// A thumbnail grows into place as it appears. A tap the test driver tries before that is tried again with the page and
// the map scrolled to other alignments, which moves what the map shows for a moment, so taps that depend on where a
// thumbnail is wait for the thumbnails to settle first.
const pinsSettled = page => page.waitForFunction(() => {
    const shown = [...document.querySelectorAll('.pin')];
    return shown.length > 0 && shown.every(pin => pin.getAnimations().every(animation => animation.playState === 'finished'));
});
// With the photos out over the map, the zoom buttons and the map's attribution stay uncovered and the marking button
// is out of the way; when they fold away, the marking button comes back. Returns the side the photos opened on.
const mapControlsClear = async (page, name, open = true) => {
    await page.waitForTimeout(250);   // the marking button's fade
    const seen = await page.evaluate(() => {
        const rect = selector => { const node = document.querySelector(selector), box = node?.getBoundingClientRect(); return box && box.width ? box : null; };
        const sheet = rect('#region-sheet'), meets = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const report = document.getElementById('report-open-map'), style = report && getComputedStyle(report);
        return { side: document.getElementById('region-sheet').dataset.side, zoom: meets(sheet, rect('.leaflet-control-zoom')),
            attribution: meets(sheet, rect('.leaflet-control-attribution')), reportShown: Boolean(style && style.visibility === 'visible' && Number(style.opacity) > 0.9) };
    });
    if (open) assert.deepEqual([seen.zoom, seen.attribution, seen.reportShown], [false, false, false], `${name}: the photos cover nothing of the map's own: ${JSON.stringify(seen)}`);
    else assert.equal(seen.reportShown, true, `${name}: the marking button is back`);
    return seen.side;
};

test('map: every card with a known place sits under exactly one thumbnail, and the counts add up', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        assert.match(await text(page, '#status'), /^協尋照片 123 隻 · \d{2}:\d{2} 更新$/);
        const shown = await pins(page);
        // 122 cards name a country; the one with no place at all is counted in the note instead.
        assert.equal(shown.reduce((sum, pin) => sum + pin.count, 0), 122);
        assert.equal(await text(page, '#map-extra'), '另有 1 隻無法放上地圖，請切到列表查看。');
        assert.equal(await text(page, '[data-stray-i18n="mapNote"]'), '縮圖放在縣市或地區的中心，不是拾獲地點。');
        assert.ok(shown.some(pin => pin.label.includes('高雄市') && pin.count === 20), JSON.stringify(shown));
        assert.ok(shown.some(pin => pin.label.includes('美國 · Washington') && pin.count === 10));
        // The French card whose region has no name is the rest of France, because Île-de-France is named beside it.
        assert.ok(shown.some(pin => pin.label === '法國（其他地區），1 隻，查看照片'), JSON.stringify(shown));
        assert.ok(shown.some(pin => pin.label === '日本，1 隻，查看照片'));
        assert.equal(await page.locator('head script[src*="leaflet"]').count(), 1, 'the map library is added by the page after it is up, once');
        assert.equal(await page.locator('.leaflet-control-zoom-in').getAttribute('aria-label'), '放大地圖');
        assert.match(await text(page, '.leaflet-control-attribution'), /OpenStreetMap/);
        await noOverflow(page, 'map 390');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('map: one tap on a thumbnail shared by neighbouring regions opens all their photos in place, in piles, without zooming', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        const shared = (await pins(page)).find(pin => /個地區共/.test(pin.label));
        assert.ok(shared, 'Taipei and New Taipei start as one thumbnail');
        assert.match(shared.label, /^2 個地區共 80 隻，查看照片$/, 'the label says what a tap will do');
        const before = await pins(page);
        await clickPin(page, '個地區共 80 隻');
        await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '2 個地區 · 80 隻');
        // Dogs first (50: 30 in New Taipei, 20 in Taipei), then cats (30), 30 photos at a time in that order.
        assert.deepEqual(await page.locator('.pile-title').allInnerTexts(), ['🐶 狗 · 50 隻']);
        assert.deepEqual(await page.locator('.pile-region').allInnerTexts(), ['台灣 · 新北市 · 30 隻']);
        assert.equal(await page.locator('#region-grid .thumb').count(), 30);
        await page.evaluate(() => { const body = document.getElementById('region-body'); body.scrollTop = body.scrollHeight; });
        await page.waitForFunction(() => document.querySelectorAll('#region-grid .thumb').length === 60);
        assert.deepEqual(await page.locator('.pile-title').allInnerTexts(), ['🐶 狗 · 50 隻', '🐱 貓 · 30 隻']);
        assert.deepEqual(await page.locator('.pile-region').allInnerTexts(), ['台灣 · 新北市 · 30 隻', '台灣 · 台北市 · 20 隻', '台灣 · 新北市 · 30 隻']);
        assert.deepEqual(await pins(page), before, 'the map did not zoom: the same thumbnails are there');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('map: the photos fly out of the thumbnail into a column beside it, the thumbnail stays in sight, and a tap on the map folds them back into it', async () => {
    const sides = [];
    for (const width of [390, 1280]) {
        const { context, page, errors } = await open({ width, height: width > 700 ? 800 : 844 });
        try {
            await page.waitForSelector('.pin');
            await pinsSettled(page);
            // Where the thumbnail is at the moment of the tap (the map may still be settling before that), taken
            // against the map, which does not move when the page scrolls.
            await page.evaluate(() => {
                const pin = [...document.querySelectorAll('.pin')].find(node => node.getAttribute('aria-label').includes('高雄市'));
                pin.addEventListener('click', () => {
                    const map = document.getElementById('region-map').getBoundingClientRect(), box = pin.getBoundingClientRect();
                    window.pinAtTap = { x: box.left + box.width / 2 - map.left, y: box.top + box.height / 2 - map.top };
                    // The first photo's flight is held as it starts, so a slow machine cannot let it end before it is looked at.
                    const animate = Element.prototype.animate;
                    Element.prototype.animate = function (...args) {
                        const flight = animate.apply(this, args);
                        if (this.matches('#region-grid .thumb .photo')) { flight.pause(); window.heldFlight = { photo: this, flight }; Element.prototype.animate = animate; }
                        return flight;
                    };
                }, { capture: true, once: true });
            });
            await page.locator('.pin[aria-label^="台灣 · 高雄市"]').click();
            await page.waitForSelector('#region-sheet.open');
            const within = await page.evaluate(() => window.pinAtTap);
            // At the start of its flight the first photo sits on the thumbnail it came out of.
            const start = await page.evaluate(() => {
                const held = window.heldFlight, map = document.getElementById('region-map').getBoundingClientRect();
                if (!held) return null;
                held.flight.currentTime = 0;
                const box = held.photo.getBoundingClientRect(), centre = { x: box.left + box.width / 2 - map.left, y: box.top + box.height / 2 - map.top };
                held.flight.finish(); return centre;
            });
            assert.ok(start, `${width}: the photo flies`);
            assert.ok(Math.abs(start.x - within.x) < 3 && Math.abs(start.y - within.y) < 3, `${width}: starts on the thumbnail: ${JSON.stringify({ start, within })}`);
            await page.waitForTimeout(800);
            // After the photos are out, the thumbnail is beside the column, not under it, and the map kept its zoom.
            const sheet = await page.locator('#region-sheet').boundingBox(), pin = await pinCentre(page, '高雄市');
            assert.ok(pin.x < sheet.x - 20 || pin.x > sheet.x + sheet.width + 20, `${width}: the thumbnail is in sight: ${JSON.stringify({ sheet, pin })}`);
            assert.ok((await pins(page)).some(item => /^2 個地區共 80 隻/.test(item.label)), `${width}: no zoom: Taipei and New Taipei still share a thumbnail`);
            sides.push(await mapControlsClear(page, `${width}`));
            // A pointer on a photo draws the line to its region's centre, which is where the thumbnail is.
            if (width > 700) {
                await page.locator('#region-grid .thumb').first().hover();
                await page.waitForSelector('#region-line.on');
                const end = await page.evaluate(() => { const frame = document.querySelector('.map-frame').getBoundingClientRect(), line = document.querySelector('#region-line line'); return { x: frame.left + Number(line.getAttribute('x2')), y: frame.top + Number(line.getAttribute('y2')) }; });
                assert.ok(Math.abs(end.x - pin.x) < 3 && Math.abs(end.y - pin.y) < 3, `the line ends on the thumbnail: ${JSON.stringify({ end, pin })}`);
                await page.mouse.move(pin.x, pin.y + 80);
                await page.waitForSelector('#region-line.on', { state: 'detached', timeout: 2000 }).catch(() => {});
                assert.equal(await page.locator('#region-line').evaluate(node => node.classList.contains('on')), false, 'the line goes when the pointer leaves');
            }
            // A tap on the map beside the column, where there is no thumbnail, folds the photos back toward the thumbnail.
            const spot = await page.evaluate(() => {
                const map = document.getElementById('region-map').getBoundingClientRect(), sheet = document.getElementById('region-sheet').getBoundingClientRect();
                const pinBoxes = [...document.querySelectorAll('.pin')].map(node => node.getBoundingClientRect());
                const [from, to] = sheet.left - map.left > map.right - sheet.right ? [map.left + 12, sheet.left - 12] : [sheet.right + 12, map.right - 12];
                for (let y = map.bottom - 50; y > map.top + 100; y -= 20) for (let x = from; x <= to; x += 16) {
                    if (!pinBoxes.some(box => x > box.left - 12 && x < box.right + 12 && y > box.top - 12 && y < box.bottom + 12)) return { x, y };
                }
                return null;
            });
            assert.ok(spot, `${width}: there is open map beside the column`);
            await page.mouse.click(spot.x, spot.y);
            await page.waitForSelector('#region-sheet.closing', { state: 'attached' });
            // Measured from the column's untransformed place: while it shrinks, its box moves but the point it shrinks toward does not.
            const origin = await page.evaluate(() => {
                const node = document.getElementById('region-sheet'), frame = node.offsetParent.getBoundingClientRect();
                const [x, y] = getComputedStyle(node).transformOrigin.split(' ').map(parseFloat);
                return { x: frame.left + node.offsetLeft + x, y: frame.top + node.offsetTop + y };
            });
            assert.ok(Math.abs(origin.x - pin.x) < 3 && Math.abs(origin.y - pin.y) < 3, `${width}: folds toward the thumbnail: ${JSON.stringify({ origin, pin })}`);
            await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
            assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pin')), true, `${width}: focus goes back to the thumbnail`);
            await mapControlsClear(page, `${width} folded`, false);
            await noOverflow(page, `map ${width}`);
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
    assert.deepEqual(sides, ['right', 'right'], 'beside a thumbnail on the left half the photos open on the right');
    // Beside a thumbnail on the right half they open on the left, in the zoom buttons' corner: the buttons move across.
    for (const width of [390, 1280]) {
        const { context, page, errors } = await open({ width, height: width > 700 ? 800 : 844 });
        try {
            await page.waitForSelector('.pin');
            await page.waitForTimeout(800);
            await pinsSettled(page);
            const right = await page.evaluate(() => {
                const map = document.getElementById('region-map').getBoundingClientRect();
                const inside = [...document.querySelectorAll('.pin')].map(node => ({ node, box: node.getBoundingClientRect() }))
                    .filter(({ box }) => box.left > map.left && box.right < map.right && box.top > map.top && box.bottom < map.bottom);
                const { node, box } = inside.sort((a, b) => b.box.left - a.box.left)[0];
                return { label: node.getAttribute('aria-label'), x: box.left + box.width / 2 - map.left, half: map.width / 2 };
            });
            assert.ok(right.x > right.half, `${width}: a thumbnail on the right half: ${JSON.stringify(right)}`);
            await page.locator(`.pin[aria-label="${right.label}"]`).click();
            await page.waitForSelector('#region-sheet.open');
            await page.waitForTimeout(800);
            assert.equal(await mapControlsClear(page, `${width} right-hand thumbnail`), 'left');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
            await mapControlsClear(page, `${width} right-hand thumbnail folded`, false);
            // Back on their own side once the photos are away.
            const zoom = await page.evaluate(() => { const map = document.getElementById('region-map').getBoundingClientRect(), box = document.querySelector('.leaflet-control-zoom').getBoundingClientRect(); return box.left - map.left; });
            assert.ok(zoom < 20, `${width}: the zoom buttons are back on the left: ${zoom}`);
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('map: with reduced motion the photos appear in place without flying', async () => {
    const { context, page } = await open();
    try {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForSelector('.pin');
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open');
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('#region-sheet *')].reduce((sum, node) => sum + node.getAnimations().length, 0)), 0);
        await page.locator('#region-close').click();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
    } finally { await context.close(); }
});

// ---- a visitor whose own country has no photo card: 14 cards in Vienna and one in Washington, as on 2026-12-24 ----
const elsewhereCards = () => {
    const vienna = makeCards()[20];
    return Array.from({ length: 15 }, (_unused, index) => ({ ...vienna, id: id(index + 1), animalKind: index % 2 ? 'CAT' : 'DOG',
        location: { countryCode: index < 14 ? 'AT' : 'US', regionCode: index < 14 ? 'AT-9' : 'US-WA', coordinates: null },
        photo: { ...vienna.photo, url: `/external-intake/v1/photo-media/${id(index + 1)}` } }));
};
const markAt = (latitude, longitude, n, extra = {}) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, type: 'cat', status: 'stray', condition: 'healthy',
    description: 'synthetic', latitude, longitude, lastSeenAt: new Date().toISOString(), photoUrl: null, ...extra });
const inBox = (query, item) => item.latitude > Number(query.south) && item.latitude < Number(query.north) && item.longitude > Number(query.west) && item.longitude < Number(query.east);
// The bridge's answer once it knows every animal: numbers for places up to zoom 13, animals from there on.
const wholeOf = (cells, world, single = []) => query => {
    const kinds = { CAT: 'cat', DOG: 'dog' }, close = Number(query.zoom) >= 14;
    const shown = cells.filter(cell => inBox(query, cell)).map(cell => ({ ...cell, count: query.kind ? cell[query.kind] || 0 : cell.count })).filter(cell => cell.count);
    const alone = single.filter(item => inBox(query, item) && (!query.kind || kinds[query.kind] === item.type));
    return { complete: true, animals: alone, cells: close ? [] : shown, total: shown.reduce((sum, cell) => sum + cell.count, alone.length), partial: false, world: query.kind ? Math.round(world / 4) : world, refreshSeconds: 60 };
};
const withElsewhere = async (marks, options, run) => {
    const before = state.cards;
    try {
        state.cards = elsewhereCards(); state.marks = marks;
        options.before?.();
        const opened = await open(options);
        try { await opened.page.waitForSelector('.leaflet-container'); await run(opened); assert.deepEqual(opened.errors, []); } finally { await opened.context.close(); }
    } finally { state.cards = before; state.marks = null; state.partial = false; state.whole = null; state.asked = []; state.list = null; state.listed = []; state.records = []; state.sameAs = null; state.hold = null; }
};
// The part of the world on the map, once it has stopped moving.
const mapView = async page => {
    let last = '';
    await until(async () => { const now = await page.evaluate(() => window.StrayMapMarks.map().getBounds().toBBoxString()), still = now === last; last = now; if (!still) await page.waitForTimeout(250); return still; }, 'the map comes to rest');
    const [west, south, east, north] = last.split(',').map(Number);
    return { west, south, east, north, shows: ([lat, lng]) => lat > south && lat < north && lng > west && lng < east };
};
const note = page => page.evaluate(() => { const box = document.getElementById('map-notice'), of = name => { const node = document.getElementById(name); return node.hidden ? '' : node.textContent; };
    return box.hidden ? null : [of('map-notice-text'), of('map-notice-go')]; });
const noteIs = async (page, wanted, message) => { let seen; await until(async () => JSON.stringify(seen = await note(page)) === JSON.stringify(wanted), message).catch(error => { error.message += `: ${JSON.stringify(seen)}`; throw error; }); };
// The four ends of Taiwan, and Vienna.
const TAIWAN = [[25.29, 121.53], [21.91, 120.85], [25.0, 122.0], [23.6, 119.6]], VIENNA = [48.21, 16.37];
// Where animals are marked furthest apart: Hawaii, Alaska, Britain, Tasmania and Sydney.
const WORLD_ENDS = [[21.3, -157.9], [61.2, -149.9], [53, -2], [-43, 147], [-33.9, 151.2]];

test('home: a country without animals opens on that country, says so kindly, and the whole world is one press away and one step back', async () => {
    for (const width of [360, 390, 1280]) await withElsewhere([], { width, height: width === 360 ? 640 : 900 }, async ({ page }) => {
        await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], `${width}: the note`);
        let view = await mapView(page);
        for (const end of TAIWAN) assert.ok(view.shows(end), `${width}: all of Taiwan is on the map: ${JSON.stringify([end, view])}`);
        assert.ok(!view.shows(VIENNA), `${width}: not Austria`);
        assert.equal(await text(page, '#marks-legend-text'), '有彩色外框的圓形標記，是使用者標註，或網路協尋文整理的大概位置。', 'no "0 animals" under the map');
        assert.match(await text(page, '#status'), /^其他國家協尋照片 15 隻 · \d{2}:\d{2} 更新$/, 'every photo card is in another country, and no "0" for this one');
        // The visitor moves the map a little, so that Back has something exact to come back to.
        await page.locator('.leaflet-control-zoom-in').click();
        const left = await mapView(page);

        await page.locator('#map-notice-go').dblclick();
        await noteIs(page, ['', '回到台灣'], `${width}: the way back`);
        view = await mapView(page);
        for (const place of [...TAIWAN, ...WORLD_ENDS]) assert.ok(view.shows(place), `${width}: the whole world: ${JSON.stringify([place, view])}`);
        assert.equal((await pins(page)).find(pin => pin.label.includes('Wien')).count, 14);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await noteIs(page, ['', '回到台灣'], `${width}: still there after a reload`);
        view = await mapView(page);
        for (const place of WORLD_ENDS) assert.ok(view.shows(place), `${width}: the same world after a reload: ${JSON.stringify([place, view])}`);

        // Photos opened there are a step of their own; Back closes them, then goes home to exactly what was left.
        await clickPin(page, 'Wien'); await page.waitForSelector('#region-sheet.open');
        await page.waitForFunction(() => getComputedStyle(document.getElementById('map-notice')).visibility === 'hidden');   // out of the photos' way
        await page.goBack(); await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.ok((await mapView(page)).shows(VIENNA), `${width}: closing the photos does not move the map`);
        await page.goBack();
        await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], `${width}: home again`);
        view = await mapView(page);
        for (const side of ['west', 'south', 'east', 'north']) assert.ok(Math.abs(view[side] - left[side]) < 0.05, `${width}: the view that was left: ${side} ${view[side]} ${left[side]}`);

        // The button does the same as Back, and leaves no step behind: one more Back leaves the page.
        await page.waitForTimeout(700); await page.locator('#map-notice-go').click(); await noteIs(page, ['', '回到台灣'], 'away'); await mapView(page);
        const depth = await page.evaluate(() => history.length);
        await page.waitForTimeout(700); await page.locator('#map-notice-go').click();
        await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], `${width}: home by the button`);
        assert.ok((await mapView(page)).shows([23.7, 121]));
        assert.equal(await page.evaluate(() => history.length), depth); assert.equal((await saved(page)).away, '');
        await noOverflow(page, `note ${width}`);
    });
});

test('home: on a wide screen all of Taiwan, from Keelung to the southern cape, is in the part of the map seen first, and in its middle', async () => {
    // The kinds come with the first answer and push the map down: it is fitted once more.
    const three = [1, 2, 3].map(n => markAt(23 + n / 2, 120.6, n, { old: false }));
    for (const kinds of [false, true]) for (const [width, height] of [[1280, 800], [1440, 900], [1280, 650], [820, 1180]]) await withElsewhere([], { width, height, before: () => { if (kinds) state.whole = () => honestAnswer(three, { kinds: ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'] }); } }, async ({ page }) => {
        if (kinds) { await until(async () => await page.locator('.chip').count() === 6, 'the kinds'); await statusIs(page, '這個範圍 3 隻 · 全世界 2,123 隻', 'counted'); } else await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], `${width}: the note`);
        await page.waitForTimeout(300); await mapView(page);
        const seen = await page.evaluate(places => { const map = window.StrayMapMarks.map(), box = document.getElementById('region-map').getBoundingClientRect(), note = document.getElementById('map-notice').getBoundingClientRect();
            const at = places.map(place => { const point = map.latLngToContainerPoint(place); return { x: point.x, y: box.top + point.y }; });
            return { at, bottom: Math.min(box.bottom, innerHeight), mapBottom: box.bottom, note: note.bottom, middle: box.width / 2, scrolled: scrollY }; }, [[25.3, 121.54], [21.9, 120.86], [23.7, 121]]);
        const [north, south, centre] = seen.at, said = `${width}×${height}: ${JSON.stringify(seen)}`;
        assert.equal(seen.scrolled, 0); assert.ok(north.y >= seen.note, `the north is below the note: ${said}`);
        assert.ok(south.y <= (height === 650 ? seen.mapBottom : seen.bottom) - 12, `the south has some room under it: ${said}`);
        assert.ok(Math.abs(centre.x - seen.middle) < 3, `in the middle: ${said}`); assert.ok(south.y - north.y > 230, `and not small: ${said}`);
        await noOverflow(page, said);
    });
});
test('home: with a list step in between, the way back goes home and never to the list', async () => {
    await withElsewhere([], {}, async ({ page }) => {
        await page.locator('#map-notice-go').click(); await noteIs(page, ['', '回到台灣'], 'away'); await mapView(page);
        await page.locator('#show-list').click(); assert.equal(await page.locator('.card').count(), 15, 'the list has every country');
        await page.locator('#show-map').click(); await page.waitForTimeout(700);
        await page.locator('#map-notice-go').click();
        await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], 'home');
        assert.equal(await page.locator('#map-view').isVisible(), true);
        assert.ok((await mapView(page)).shows([23.7, 121]));
    });
});

test('home: animals marked by App users are animals too: the page does not say nobody has marked one', async () => {
    await withElsewhere([markAt(25.04, 121.53, 1), markAt(22.63, 120.3, 2)], {}, async ({ page }) => {
        await noteIs(page, ['', '看全世界'], 'only the button');
        const view = await mapView(page);
        for (const end of TAIWAN) assert.ok(view.shows(end), JSON.stringify([end, view]));
        assert.match(await text(page, '#marks-legend-text'), /這個範圍內有 2 隻/);
        assert.equal(await page.locator('.mark').count(), 2);
        // Zoomed in on one of them, the button is out of the way; the legend counts what is in view.
        await page.evaluate(() => window.StrayMapMarks.map().setView([25.04, 121.53], 12, { animate: false }));
        await noteIs(page, null, 'no note over a part of the country with animals');
        // A search that leaves none of them: the words are about the search.
        await page.evaluate(() => window.StrayMapMarks.map().setView([23.7, 121], 7, { animate: false }));
        await page.locator('#search').fill('Wien');
        await noteIs(page, ['沒有符合的動物。', '看全世界'], 'a search');
    });
    // Also on short and narrow phones, where Taiwan only just fits.
    for (const height of [560, 600, 640, 680, 740]) await withElsewhere([markAt(25.04, 121.53, 1)], { width: 360, height }, async ({ page }) => {
        await noteIs(page, ['', '看全世界'], `360x${height}`);
    });
    // The marked animals could not be read: the page does not claim to know.
    await withElsewhere(null, {}, async ({ page }) => { await noteIs(page, ['', '看全世界'], 'unknown'); });
});

test('home: the clock says where the visitor is; a country with animals opens as before, without a note', async () => {
    await withElsewhere([], { locale: 'en-US', timezone: 'Asia/Taipei' }, async ({ page }) => {
        await noteIs(page, ['No animals marked around here yet. If you see a stray, you can mark it.', 'See the whole world'], 'English in Taipei');
        assert.ok((await mapView(page)).shows([23.7, 121]));
    });
    for (const [locale, timezone, place] of [['de-AT', 'Europe/Vienna', VIENNA], ['de', 'Europe/Vienna', VIENNA], ['en-US', 'America/Los_Angeles', [47.4, -121.49]], ['en-US', 'UTC', [47.4, -121.49]]]) {
        await withElsewhere([], { locale, timezone }, async ({ page }) => {
            const view = await mapView(page);
            assert.ok(view.shows(place), `${locale} ${timezone}: ${JSON.stringify(view)}`); assert.equal(await note(page), null, `${locale} ${timezone}`);
            assert.ok(view.east - view.west < 12, 'zoomed to the region with animals, not to the whole country');
        });
    }
});

test('home: a country the page has no outline of starts on its continent, one it cannot tell on the world; never on Vienna alone', async () => {
    const LONDON = [51.5, -0.1], KYIV = [50.4, 30.5], NAIROBI = [-1.3, 36.8], FIJI = [-18.1, 178.4];
    for (const width of [390, 1280]) for (const [locale, timezone, shown, note0, back] of [
        ['uk-UA', 'Europe/Kiev', [KYIV, VIENNA, LONDON], '', '回到歐洲'], ['en-US', 'Europe/Kiev', [KYIV, VIENNA, LONDON], '', 'Back to Europe'],
        ['sw-KE', 'Africa/Nairobi', [NAIROBI], '', '回到非洲'],
        ['en-FJ', 'Pacific/Fiji', [FIJI, [-33.9, 151.2]], 'No animals marked around here yet. If you see a stray, you can mark it.', 'Back to Oceania'], ['es-MX', 'America/Bogota', [[4.7, -74]], '', '回到美洲']]) {
        await withElsewhere([], { width, height: 900, locale, timezone }, async ({ page }) => {
            const name = `${locale} ${timezone} ${width}`, go = locale.startsWith('en') ? 'See the whole world' : '看全世界', already = timezone.startsWith('America') && width === 1280;
            if (already) { assert.ok((await mapView(page)).shows(LONDON)); assert.equal(await note(page), null, `${name}: the world is on screen as it is`); return; }
            await noteIs(page, [note0, go], `${name}: the note`);
            const start = await mapView(page), across = start.east - start.west;
            for (const place of shown) assert.ok(start.shows(place), `${name}: ${JSON.stringify([place, start])}`);
            assert.ok(start.east - start.west > 40, `${name}: the whole of it, not one city`);
            await page.locator('#map-notice-go').click();
            await noteIs(page, ['', back], `${name}: the way back`);
            const near = await mapView(page);
            for (const place of WORLD_ENDS) assert.ok(near.shows(place), `${name}: ${JSON.stringify([place, near])}`);
            await page.goBack();
            await noteIs(page, [note0, go], `${name}: home by Back`);
            const again = await mapView(page);
            // Fitted below the taller note the first time and below the same note again: the same place, within a sliver.
            for (const side of ['west', 'south', 'east', 'north']) assert.ok(Math.abs(again[side] - start[side]) < across / 10, `${name}: ${side} ${again[side]} ${start[side]}`);
        });
    }
    // Neither the clock nor the language says anything: the world, with nothing left to offer.
    for (const width of [390, 1280]) await withElsewhere([], { width, height: 900, locale: 'eo', timezone: 'UTC' }, async ({ page }) => {
        await page.waitForSelector('.pin');
        const view = await mapView(page);
        for (const place of [...WORLD_ENDS, VIENNA, [23.7, 121]]) assert.ok(view.shows(place), `${width}: ${JSON.stringify([place, view])}`);
        assert.equal(await note(page), null);
    });
});

const statusIs = async (page, wanted, message) => { let seen; await until(async () => (seen = (await text(page, '#status')).replace(/ · (Updated )?\d{2}:\d{2}.*$/, '')) === wanted, message).catch(error => { error.message += `: ${seen}`; throw error; }); };
test('count: over the map it is what is on screen, both kinds of animal, and then the photo cards that are not; over the list, the photo cards', async () => {
    const marks = [markAt(25.04, 121.53, 1), markAt(22.63, 120.3, 2, { type: 'dog', description: 'zebrastripe' })];
    await withElsewhere(marks, {}, async ({ page }) => {
        await statusIs(page, '這個範圍 2 隻 · 其他國家協尋照片 15 隻', 'Taiwan');
        assert.match(await text(page, '#marks-legend-text'), /這個範圍內有 2 隻/, 'the same number as under the map');
        assert.equal(await page.locator('#announce').innerText(), '這個範圍 2 隻 · 其他國家協尋照片 15 隻');
        // Dogs: one marked, eight photo cards. The list has the cards alone, and says how many.
        await page.locator('.chip[data-kind="DOG"]').click();
        await statusIs(page, '這個範圍 1 隻 · 其他國家協尋照片 8 隻', 'dogs');
        await page.locator('#show-list').click();
        await statusIs(page, '符合 8 隻（共 15 隻）', 'dogs in the list'); assert.equal(await page.locator('#cards .card').count(), 8);
        await page.locator('.chip[data-kind=""]').click();
        await statusIs(page, '協尋照片 15 隻', 'the list'); assert.equal(await page.locator('#cards .card').count(), 15);
        await page.locator('#show-map').click();
        await statusIs(page, '這個範圍 2 隻 · 其他國家協尋照片 15 隻', 'the map again');
        // A search only a marked animal answers: nothing on the page says that nothing matches.
        await page.locator('#search').fill('zebrastripe');
        await statusIs(page, '這個範圍 1 隻', 'a search'); assert.equal(await page.locator('#map-extra').isVisible(), false);
        await page.locator('#search').fill('nothing like this');
        await statusIs(page, '這個範圍沒有動物', 'a search nothing answers'); assert.equal(await text(page, '#map-extra'), '沒有符合的動物。');
        await page.locator('#search').fill('Wien');
        await statusIs(page, '其他國家協尋照片 14 隻', 'a search only photo cards abroad answer');
        await page.locator('#search').fill('');
        // Another country, then a street in Taipei: only what is there.
        await page.evaluate(() => window.StrayMapMarks.map().setView([48.21, 16.37], 8, { animate: false }));
        await statusIs(page, '這個範圍 14 隻 · 其他地方協尋照片 1 隻', 'Vienna');
        assert.equal((await pins(page)).find(pin => pin.label.includes('Wien')).count, 14);
        await page.evaluate(() => window.StrayMapMarks.map().setView([25.04, 121.53], 14, { animate: false }));
        await statusIs(page, '這個範圍 1 隻 · 其他國家協尋照片 15 隻', 'a street in Taipei');
    });
    // The source sent only the newest of a longer list.
    state.partial = true;
    await withElsewhere(marks, { width: 360, height: 640 }, async ({ page }) => {
        await statusIs(page, '這個範圍 2 隻以上 · 其他國家協尋照片 15 隻', 'at least');
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('#status span')].filter(span => {
            const node = span.firstChild, top = index => { const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1); return range.getBoundingClientRect().top; };
            return node.length > 2 && node.data.endsWith(' ·') && Math.abs(top(node.length - 1) - top(node.length - 3)) > 2;
        }).length), 0, 'no dot alone on a line');
        assert.ok(await page.evaluate(() => document.getElementById('status').getBoundingClientRect().height < 70), 'three short lines at most on the narrowest phone');
    });
    state.partial = true;
    await withElsewhere([], {}, async ({ page }) => {
        await noteIs(page, ['附近最近沒有新的標註，看到浪浪可以幫牠標一個。', '看全世界'], 'none among the newest is not none at all');
        await statusIs(page, '其他國家協尋照片 15 隻', 'no number for what is not known');
    });
    // The marked animals could not be read: only what is known, and no 0.
    await withElsewhere(null, {}, async ({ page }) => {
        await page.waitForFunction(() => /讀不到/.test(document.getElementById('marks-legend-text').textContent));
        await statusIs(page, '協尋照片 15 隻', 'unknown');
    });
    // A country with photo cards of its own: they are on screen and counted with the marked ones.
    state.marks = marks;
    const { context, page } = await open();
    try { await statusIs(page, '這個範圍 102 隻 · 其他國家協尋照片 22 隻', 'Taiwan with cards'); assert.equal(await text(page, '#map-extra'), '另有 1 隻無法放上地圖，請切到列表查看。'); }
    finally { state.marks = null; await context.close(); }
});

const bubbles = page => page.evaluate(() => [...document.querySelectorAll('.mark')].map(mark => Number(mark.querySelector('.mark-count')?.textContent.replace(/\D/g, '') || 1)));
const cell = (id, latitude, longitude, count, extra = {}) => ({ id, latitude, longitude, count, lastSeenAt: '2026-12-24T10:00:00.000Z', photoUrl: null, ...extra });
test('whole: with every animal known, the bubbles, the count line and the button say the real numbers', async () => {
    const cells = [cell('a', 25.04, 121.53, 1481, { DOG: 242 }), cell('b', 24.15, 120.67, 667, { DOG: 135 }), cell('c', 22.63, 120.35, 868, { DOG: 226 }), cell('uk', 52.5, -1.5, 5779, { DOG: 9 })];
    const one = markAt(23.97, 121.6, 9);
    await withElsewhere([], { width: 390, before: () => { state.whole = wholeOf(cells, 15102, [one]); } }, async ({ page }) => {
        await noteIs(page, ['', '看全世界（15,117）'], 'the world is every marked animal and the 15 photo cards');
        await statusIs(page, '這個範圍 3,017 隻 · 全世界 15,117 隻', 'Taiwan');
        assert.deepEqual((await bubbles(page)).sort((a, b) => a - b), [1, 667, 868, 1481], 'nothing is cut short at 99+');
        assert.match(await text(page, '#marks-legend-text'), /這個範圍內有 3,017 隻/);
        assert.equal(Number(state.asked.at(-1).zoom), 7); assert.equal(state.asked.length, 1, 'one question for the whole country');
        // A kind is asked for, so its numbers are real as well.
        await page.locator('.chip[data-kind="DOG"]').click();
        await statusIs(page, '這個範圍 603 隻 · 全世界 3,784 隻', 'dogs');
        assert.equal(state.asked.at(-1).kind, 'DOG'); assert.deepEqual((await bubbles(page)).sort((a, b) => a - b), [135, 226, 242]);
        await noteIs(page, ['', '看全世界（3,784）'], 'the button follows');
        await page.locator('.chip[data-kind=""]').click();
        await statusIs(page, '這個範圍 3,017 隻 · 全世界 15,117 隻', 'all again');
        // A number for a place opens by coming closer, where the animals are sent by themselves; one animal opens at once.
        await page.evaluate(() => [...document.querySelectorAll('.mark-cluster')].find(mark => mark.textContent.includes('1,481')).click());
        await until(async () => Number(state.asked.at(-1).zoom) === 9, 'closer');
        assert.equal(await page.locator('.mark-choices').count(), 0, 'no list of animals it does not have');
        await page.evaluate(() => window.StrayMapMarks.map().setView([23.97, 121.6], 15, { animate: false }));
        await until(async () => Number(state.asked.at(-1).zoom) === 15 && JSON.stringify(await bubbles(page)) === '[1]', 'the animal by itself');
        await statusIs(page, '這個範圍 1 隻 · 全世界 15,117 隻', 'one street');
    });
    // The world holds as many on screen as the button promised.
    for (const width of [360, 1280]) await withElsewhere([], { width, height: 800, before: () => { state.whole = wholeOf([...cells, cell('us', 40, -80, 6000), cell('au', -37.8, 145, 306)], 15102, [one]); } }, async ({ page }) => {
        await noteIs(page, ['', '看全世界（15,117）'], 'home'); await page.locator('#map-notice-go').click();
        await noteIs(page, ['', '回到台灣'], 'the way back');
        await statusIs(page, '這個範圍 15,117 隻', `${width}: the world`);
        assert.equal([...await bubbles(page), ...(await pins(page)).map(pin => pin.count)].reduce((sum, count) => sum + count, 0), 15117);
    });
});
test('whole: while the server is still counting, or cannot, the map does what it did before, and never goes blank', async () => {
    const marks = [markAt(25.04, 121.53, 1), markAt(22.63, 120.3, 2)];
    let ready = false, stopped = false;
    const counting = () => ({ complete: false, animals: marks, cells: [], total: null, partial: true, world: null, kinds: ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'], refreshSeconds: stopped ? 60 : 3 });
    await withElsewhere(marks, { before: () => { state.whole = query => ready ? wholeOf([cell('a', 25.04, 121.53, 1481), cell('c', 22.63, 120.35, 868)], 15102)(query) : counting(); } }, async ({ page }) => {
        // Two of the 2,349 have been found so far: that is not how many there are, and every kind can still turn out to be there.
        await statusIs(page, '動物資料還在整理，好了會自動更新 · 其他國家協尋照片 15 隻', 'still counting'); assert.doesNotMatch(await text(page, '#marks-legend-text'), /\d/); assert.equal((await bubbles(page)).length, 2, 'what was found is on the map');
        assert.deepEqual(await page.locator('.mark-count:visible').allTextContents(), [], 'no circle writes a number that is not complete yet (#1208)');
        assert.deepEqual(await page.locator('.chip').evaluateAll(nodes => nodes.map(node => node.dataset.kind)), ['', 'DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'], 'all of them, before it is known');
        await noteIs(page, ['', '看全世界'], 'no number that is not known');
        ready = true;
        await statusIs(page, '這個範圍 2,349 隻 · 全世界 15,117 隻', 'by itself, soon after');
        // It stopped before it had read everything (nothing more to ask within seconds): what it has, as "or more".
        ready = false; stopped = true; await page.evaluate(() => window.StrayMapMarks.refreshMarks());
        await statusIs(page, '這個範圍 2 隻以上 · 其他國家協尋照片 15 隻', 'it goes no further');
        ready = true; await page.evaluate(() => window.StrayMapMarks.refreshMarks()); await statusIs(page, '這個範圍 2,349 隻 · 全世界 15,117 隻', 'and on again');
        // The source stops answering: what is on the map stays, and no 0 is written.
        state.whole = () => 502;
        await page.evaluate(() => window.StrayMapMarks.refreshMarks());
        await page.waitForFunction(() => /讀不到/.test(document.getElementById('marks-legend-text').textContent));
        assert.deepEqual((await bubbles(page)).sort((a, b) => a - b), [868, 1481]); assert.doesNotMatch(await text(page, '#status'), /(^|\D)0 隻/);
        // A server that does not have this question yet is asked the old one.
        state.whole = null; await page.evaluate(() => window.StrayMapMarks.refreshMarks());
        await statusIs(page, '這個範圍 2 隻 · 其他國家協尋照片 15 隻', 'the old question'); assert.equal((await bubbles(page)).length, 2);
    });
    // A search is asked of the server, which knows every animal, with the words in the body and never in the address.
    await withElsewhere([], { before: () => { const all = wholeOf([cell('a', 25.04, 121.53, 1481)], 15102), found = wholeOf([], 7, [markAt(25.04, 121.53, 1, { description: '台北市的貓' })]); state.whole = question => question.words?.length ? found(question) : all(question); } }, async ({ page }) => {
        await statusIs(page, '這個範圍 1,481 隻 · 全世界 15,117 隻', 'all');
        await page.locator('#search').fill('臺北 狗');
        await statusIs(page, '這個範圍 1 隻 · 全世界 7 隻', 'a search');
        const { words, url } = state.asked.at(-1);
        assert.deepEqual(words, [{ text: '台北', types: [] }, { text: '狗', types: ['dog'] }]);
        assert.ok(!/words|%E5|台|臺/.test(url), url);
        await page.locator('#search').fill('');
        await statusIs(page, '這個範圍 1,481 隻 · 全世界 15,117 隻', 'all again');
    });
});

// ---- while the server has just started ----
test('starting: while the animals are still being read, the page says so in words and shows the numbers by itself', async () => {
    let ready = false;
    const marks = [markAt(25.04, 121.53, 1)], full = wholeOf([cell('a', 25.04, 121.53, 1481)], 15102);
    const before = () => {
        state.whole = question => ready ? full(question) : { complete: false, animals: marks, cells: [], total: null, older: null, partial: true, world: null, worldOlder: null, kinds: ['DOG', 'CAT'], refreshSeconds: 3 };
        state.list = () => listAnswer(ready ? marks : [], { complete: ready, partial: !ready, refreshSeconds: ready ? 60 : 3 });
    };
    await withElsewhere(marks, { before }, async ({ page }) => {
        await statusIs(page, '動物資料還在整理，好了會自動更新 · 其他國家協尋照片 15 隻', 'on the map');
        await page.locator('#show-list').click();
        await until(async () => await text(page, '#marks-list-empty') === '動物資料還在整理，好了會自動更新', 'in the list');
        await page.locator('#show-map').click();
        ready = true;
        await statusIs(page, '這個範圍 1,481 隻 · 全世界 15,117 隻', 'by itself');
    });
});
test('starting: a read refused with 503 is asked again within seconds, and nothing has to be pressed', async () => {
    const asked = [];
    const before = () => { state.down = true; state.whole = question => { asked.push(Date.now()); return state.down ? 503 : wholeOf([cell('a', 25.04, 121.53, 1481)], 15102)(question); }; };
    try {
        await withElsewhere([], { before }, async ({ page }) => {
            await until(async () => /起連不上，會自動重新讀取/.test(await text(page, '#status')), 'says what is wrong');
            await until(async () => asked.length >= 2, 'asked again');
            assert.ok(asked[1] - asked[0] < 3500, `the second read came after ${asked[1] - asked[0]} ms`);
            state.down = false;
            await statusIs(page, '這個範圍 1,481 隻 · 全世界 15,117 隻', 'by itself');
        });
    } finally { state.down = false; }
});
test('starting: a first answer that takes long is not just "loading"', async () => {
    const cards = gate(), { context, page, net } = await open({ holdCards: cards.until });
    try {
        assert.equal(await text(page, '#status'), '正在讀取…', 'at first');
        await until(async () => await text(page, '#status') === '連線比較慢，連上會自動顯示', 'after some seconds');
        net.holdCards = null; cards.release();
        await until(async () => /123|隻/.test(await text(page, '#status')) && !/連線比較慢/.test(await text(page, '#status')), 'by itself');
    } finally { await context.close(); }
});

// ---- from an animal in the list to its place on the map ----
test('show on the map: from the list, from a search and from the map itself, the map is there, at that animal, and Back returns', async () => {
    const taipei = markAt(25.04, 121.53, 1), tainan = markAt(22.99, 120.2, 2, { type: 'dog' });
    const at = page => page.evaluate(() => { const map = window.StrayMapMarks.map(), { lat, lng } = map.getCenter(); return { lat, lng, zoom: map.getZoom(), width: map.getSize().x }; });
    const press = async (page, animal, message) => {
        await page.locator('.mark-place').click();
        await until(async () => await page.locator('#map-view').isVisible() && !await page.locator('#list-view').isVisible(), `${message}: the map is on screen`);
        await until(async () => { const { lat, lng, zoom } = await at(page); return zoom >= 16 && Math.abs(lat - animal.latitude) < 0.002 && Math.abs(lng - animal.longitude) < 0.002; }, `${message}: it is at the animal`);
        assert.equal(await page.locator('#show-map').getAttribute('aria-pressed'), 'true');
        assert.ok((await at(page)).width > 200);
    };
    for (const width of [390, 820, 1280]) await withElsewhere([taipei, tainan], { width, before: () => {
        state.whole = question => honestAnswer([taipei, tainan].filter(item => inBox(question, item)));
        state.list = question => listAnswer([taipei, tainan].filter(item => !question.words.length || item.type === 'dog'));
        state.records = [taipei, tainan];
    } }, async ({ page }) => {
        await page.locator('#show-list').click();
        await page.locator(`[data-id="${tainan.id}"]`).click();
        await press(page, tainan, `${width} list`);
        await page.goBack();
        await until(async () => await page.locator('#list-view').isVisible() && !await page.locator('#map-view').isVisible(), `${width}: Back is the list again`);
        await page.locator('#search').fill('狗');
        await until(async () => await page.locator('.mark-card').count() === 1, `${width}: the search`);
        await page.locator(`[data-id="${tainan.id}"]`).click();
        await press(page, tainan, `${width} search`);
        await page.evaluate(id => window.StrayMapMarks.openAnimal(id), taipei.id);
        await press(page, taipei, `${width} map`);
    });
});
test('show on the map: a visit that starts in the list', async () => {
    const tainan = markAt(22.99, 120.2, 2);
    await withElsewhere([tainan], { before: () => { state.whole = question => honestAnswer(inBox(question, tainan) ? [tainan] : []); state.list = () => listAnswer([tainan]); state.records = [tainan]; } }, async ({ page }) => {
        await page.locator('#show-list').click(); await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator(`[data-id="${tainan.id}"]`).click(); await page.locator('.mark-place').click();
        await page.waitForSelector('.leaflet-container');
        await until(async () => { const centre = await page.evaluate(() => { const map = window.StrayMapMarks.map(); return map && [map.getCenter().lat, map.getCenter().lng, map.getZoom()]; }); return centre && centre[2] >= 16 && Math.abs(centre[0] - 22.99) < 0.002 && Math.abs(centre[1] - 120.2) < 0.002; }, 'at the animal');
        assert.equal(await page.locator('#map-view').isVisible(), true);
    });
});

// ---- what is old is not shown as new, and the list holds what the map holds ----
const notice = (n, lostDate, extra = {}) => markAt(25.03 + n / 1000, 121.5 + n / 500, n, { status: 'recently_seen', condition: 'possibly_lost_pet', notice: true, lostDate, old: !lostDate || lostDate < '2026-09-25', city: '台北市', district: '大安區', description: `協尋 ${n}`, ...extra });
const honestAnswer = (marks, more = {}) => ({ complete: true, animals: marks, cells: [], total: marks.filter(item => !item.old).length, older: marks.filter(item => item.old).length, partial: false, world: 2108, worldOlder: 13085, kinds: ['DOG', 'CAT', 'BIRD', 'OTHER'], refreshSeconds: 60, ...more });
test('old notices: the map and every number leave them out until the visitor asks for them, and nothing calls them seen lately', async () => {
    const recent = notice(1, '2026-12-08'), old = notice(40, '2016-06-25'), undated = notice(80, null, { lostDay: '06-03' }), seen = markAt(22.63, 120.3, 4, { status: 'recently_seen', notice: false, old: false, city: '高雄市', district: '鹽埕區' });
    await withElsewhere([], { width: 390, before: () => { state.whole = () => honestAnswer([recent, old, undated, seen]); state.records = [recent, old, undated, seen]; } }, async ({ page }) => {
        await statusIs(page, '這個範圍 2 隻 · 全世界 2,123 隻', 'the last 90 days');
        assert.equal(await text(page, '#older'), '也看以前的協尋（2）'); assert.equal(await page.locator('#older').getAttribute('aria-checked'), 'false');
        await noteIs(page, ['', '看全世界（2,123）'], 'the world counts the same way');
        assert.equal((await bubbles(page)).reduce((sum, count) => sum + count, 0), 2);
        assert.match(await text(page, '#marks-legend-text'), /使用者標註，或網路協尋文整理的大概位置；這個範圍內有 2 隻/);
        const asked = state.asked.length;
        await page.locator('#older').click();
        await statusIs(page, '這個範圍 4 隻 · 全世界 15,208 隻', 'with the old ones'); await noteIs(page, ['', '看全世界（15,208）'], 'the world too');
        assert.equal((await bubbles(page)).reduce((sum, count) => sum + count, 0), 4); assert.equal(state.asked.length, asked, 'it asks for nothing more');
        await page.reload({ waitUntil: 'domcontentloaded' }); await statusIs(page, '這個範圍 4 隻 · 全世界 15,208 隻', 'still on after a reload');
        // Each one opened says when it was lost, and what it is.
        for (const [animal, when, status, line] of [[old, '📅 走失日期 2016-06-25', '很久以前的協尋', '整理上網'], [undated, '📅 走失日期 6月3日（沒寫年份）', '很久以前的協尋', '整理上網'], [recent, '📅 走失日期 2026-12-08', '最近的協尋', '整理上網'], [seen, null, '最近出沒', '最後目擊']]) {
            await page.evaluate(id => window.StrayMapMarks.openAnimal(id), animal.id);
            const sheet = page.locator('.mark-meta'); await sheet.waitFor();
            await until(async () => (await page.locator('.mark-facts').innerText()).includes(status), status);
            const words = await sheet.innerText();
            assert.equal(words.includes('走失日期'), Boolean(when)); if (when) assert.ok(words.includes(when), words);
            assert.ok(words.includes(line), words); assert.ok(words.includes(animal === seen ? '最後目擊位置' : '大概位置'), words); assert.equal((await page.locator('.mark-facts').innerText()).includes('目擊次數'), animal === seen); if (animal !== seen) assert.ok(!(await page.locator('.mark-facts').innerText()).includes('最近出沒'));
            await page.goBack(); await sheet.waitFor({ state: 'hidden' }); await page.waitForTimeout(350);
        }
    });
});
test('list: what the map shows, newest first and a page at a time, then the photo cards; a search finds what is anywhere', async () => {
    const all = Array.from({ length: 70 }, (_unused, index) => notice(index + 1, index < 45 ? `2026-12-${String(20 - Math.floor(index / 3)).padStart(2, '0')}` : '2016-06-25', { type: index % 3 ? 'cat' : 'bird' }));
    const listOf = body => {
        const found = all.filter(item => (!body.kind || body.kind === (item.type === 'cat' ? 'CAT' : 'BIRD')) && (body.words || []).every(word => item.city.includes(word.text) || word.types.includes(item.type)));
        const shown = found.filter(item => body.old || !item.old), offset = body.offset || 0, page = shown.slice(offset, offset + body.limit);
        return { complete: true, animals: page, total: found.filter(item => !item.old).length, older: found.filter(item => item.old).length, next: offset + page.length < shown.length ? offset + page.length : null, partial: false, kinds: ['CAT', 'BIRD'], refreshSeconds: 60 };
    };
    for (const width of [360, 1280]) await withElsewhere([], { width, height: 800, before: () => { state.whole = () => honestAnswer(all); state.list = listOf; state.records = all; } }, async ({ page }) => {
        const tiles = page.locator('#marks-list-grid .card');
        await statusIs(page, '這個範圍 45 隻 · 全世界 2,123 隻', 'the map');
        await page.locator('#show-list').click();
        await until(async () => await tiles.count() === 30, 'the first page');
        await statusIs(page, '這個範圍 45 隻 · 協尋照片 15 隻', 'the same number as the map, and the photo cards');
        assert.equal(await text(page, '#marks-list-title'), '這個範圍的標註'); assert.equal(await page.locator('#cards-title').isVisible(), false, 'nothing from elsewhere before the end');
        assert.equal(await page.locator('#cards .card').first().isVisible(), false); assert.equal(await text(page, '#marks-list-more'), '載入更多（還有 15 隻）');
        const { body } = state.listed.at(-1);
        assert.ok(body.south < 21.9 && body.north > 25.3 && body.west < 119.6 && body.east > 122, `the area of the map: ${JSON.stringify(body)}`);
        assert.match(await tiles.first().innerText(), /🐦 鳥\s+走失日期 2026-12-20\s+台北市 大安區/);
        await page.locator('#marks-list-more').click();
        await until(async () => await tiles.count() === 45, 'the second page'); assert.equal(await page.locator('#marks-list-more').isVisible(), false);
        assert.equal(await text(page, '#cards-title'), '各地公開的協尋照片'); assert.equal(await page.locator('#cards .card').count(), 15);
        assert.equal(await text(page, '#cards-note'), '以上是這個範圍全部 45 隻。以下是其他地區。');
        // A record opens over the list, and Back is where the visitor was.
        await tiles.nth(40).scrollIntoViewIfNeeded(); const y = await page.evaluate(() => window.scrollY);
        await tiles.nth(40).click(); await page.locator('.mark-meta').waitFor();
        await page.goBack(); await page.waitForTimeout(400);
        assert.equal(await tiles.count(), 45); assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - y) < 3);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await until(async () => await tiles.count() === 45, 'as many as before a reload');
        await until(async () => Math.abs(await page.evaluate(() => window.scrollY) - y) < 40, 'and where the visitor was');
        // Old ones, a kind, a search: the numbers follow.
        await page.evaluate(() => window.scrollTo(0, 0)); await page.locator('#older').click();
        await statusIs(page, '這個範圍 70 隻 · 協尋照片 15 隻', 'old ones too'); await page.locator('#older').click();
        await page.locator('.chip[data-kind="BIRD"]').click(); await statusIs(page, '這個範圍 15 隻', 'birds'); assert.equal(await text(page, '#older'), '也看以前的協尋（9）');
        await page.locator('.chip[data-kind=""]').click();
        await page.locator('#search').fill('臺北');
        await statusIs(page, '符合 45 隻', 'a search'); assert.equal(await text(page, '#marks-list-title'), '找到的動物');
        const last = state.listed.at(-1);
        assert.deepEqual([last.body.words, last.body.west, last.url], [[{ text: '台北', types: [] }], undefined, '/api/aihankapps/stray-map/app/animals/list'], 'anywhere, and the words are not in the address');
        await page.locator('#search').fill('no such words');
        await statusIs(page, '符合 0 隻', 'nothing'); assert.equal(await text(page, '#marks-list-empty'), '沒有符合的動物。'); assert.equal(await page.locator('#empty').isVisible(), false, 'said once');
        await noOverflow(page, `list ${width}`);
    });
    // A server without the list: the photo cards are the list, as before.
    await withElsewhere([], {}, async ({ page }) => { await page.locator('#show-list').click(); await statusIs(page, '協尋照片 15 隻', 'before'); assert.equal(await page.locator('#marks-list').isVisible(), false); assert.equal(await page.locator('#cards-title').isVisible(), false); });
});
const listAnswer = (animals, more = {}) => ({ complete: true, animals, total: animals.length, older: 0, next: null, partial: false, kinds: ['CAT', 'DOG'], refreshSeconds: 60, ...more });
test('list: scrolled to the end it goes on until every animal of the area has been shown, only then come other places, and Back finds the same spot', async () => {
    const all = Array.from({ length: 640 }, (_unused, index) => notice(index + 1, index < 579 ? `2026-1${index < 200 ? 2 : 1}-${String(19 - Math.floor((index % 200) / 20)).padStart(2, '0')}` : '2016-06-25', { type: index % 3 ? 'cat' : 'dog' }));
    let gone = [], added = [], fail = false;
    const listOf = body => {
        if (fail) return 502;
        assert.ok(body.limit >= 1 && body.limit <= 300, `one read asks for ${body.limit}`);   // the server refuses more
        const shown = [...added, ...all].filter(item => !gone.includes(item.id) && (body.old || !item.old)), page = shown.slice(body.offset, body.offset + body.limit);
        const recent = shown.filter(item => !item.old).length;
        return { complete: true, animals: page, total: recent, older: 61, next: body.offset + page.length < shown.length ? body.offset + page.length : null, partial: false, kinds: ['CAT', 'DOG'], refreshSeconds: fail === null ? 60 : 3 };
    };
    const end = page => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    for (const width of [390, 1280]) { gone = []; added = []; fail = false; await withElsewhere([], { width, height: 800, before: () => { state.whole = () => honestAnswer(all); state.list = listOf; state.records = all; } }, async ({ page }) => {
        const tiles = page.locator('#marks-list-grid .card'), more = page.locator('#marks-list-more'), others = page.locator('#cards .card').first(), noted = page.locator('#cards-note');
        await page.locator('#show-list').click(); await until(async () => await tiles.count() === 30, 'the first page');
        assert.equal(await text(page, '#marks-list-more'), '載入更多（還有 549 隻）'); assert.equal(await others.isVisible(), false);
        // Past the 300 where it used to stop, without a press; a connection that breaks on the way is waited out.
        for (let round = 0; round < 60 && await tiles.count() < 330; round++) { assert.equal(await others.isVisible(), false, 'no other place in between'); await end(page); await page.waitForTimeout(60); }
        assert.ok(await tiles.count() >= 330, `${await tiles.count()} shown`);
        fail = true; const reads = state.listed.length; await end(page); await page.waitForTimeout(1500);
        assert.ok(state.listed.length - reads <= 3, `asked ${state.listed.length - reads} times while it could not be read`); assert.ok(await tiles.count() >= 330); fail = false;
        const deadline = Date.now() + 40000; while (Date.now() < deadline && await tiles.count() < 579) { await end(page); await page.waitForTimeout(80); }
        assert.equal(await tiles.count(), 579, 'every animal of the area'); assert.equal(await more.isVisible(), false);
        assert.equal(await text(page, '#cards-note'), '以上是這個範圍全部 579 隻。以下是其他地區。'); await until(async () => await others.isVisible(), 'and then the others');
        const order = await page.evaluate(() => ['marks-list-grid', 'cards-note', 'cards-title', 'cards'].map(name => document.getElementById(name).getBoundingClientRect().top)); assert.deepEqual(order, [...order].sort((a, b) => a - b));
        assert.equal(new Set(await tiles.evaluateAll(nodes => nodes.map(node => node.dataset.id))).size, 579, 'each once');
        await noOverflow(page, `the end ${width}`);
        // A record opened far down, and Back; then the page left and come back to.
        await tiles.nth(450).scrollIntoViewIfNeeded(); await page.waitForTimeout(200); const y = await page.evaluate(() => window.scrollY); assert.ok(y > 5000);
        await tiles.nth(450).click(); await page.locator('.mark-meta').waitFor(); await page.goBack(); await page.locator('.mark-meta').waitFor({ state: 'hidden' }); await page.waitForTimeout(400);
        assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - y) < 3, 'Back from a record');
        await page.locator('#settings-link').evaluate(link => link.click()); await page.waitForURL(/stray-map-settings/); await page.goBack({ waitUntil: 'domcontentloaded' });
        await until(async () => await tiles.count() === 579, 'all of them again'); await until(async () => Math.abs(await page.evaluate(() => window.scrollY) - y) < 40, 'and where the visitor was');
        // The regular read renews the newest ones only, and loses none of the rest: one is new, one was taken down.
        added = [{ ...all[0], id: '00000000-0000-4000-8000-00000000ffff', lostDate: '2026-12-20' }]; gone = [all[7].id];
        await until(async () => await tiles.first().getAttribute('data-id') === added[0].id, 'the new one is there', 15000);
        const ids = await tiles.evaluateAll(nodes => nodes.map(node => node.dataset.id)); assert.equal(ids.length, 579); assert.ok(!ids.includes(gone[0])); assert.ok(ids.includes(all[578].id) && ids.includes(all[299].id));
        assert.equal(await others.isVisible(), true, 'still the end');
        // With the older ones: all of those too.
        await page.evaluate(() => window.scrollTo(0, 0)); await page.locator('#older').click(); await until(async () => await tiles.count() === 30, 'from the top');
        assert.equal(await text(page, '#marks-list-more'), '載入更多（還有 610 隻）'); assert.equal(await others.isVisible(), false);
    }); }
    // A visitor whose own area holds photo cards is not told that they are from elsewhere, and a search is not about an area.
    const near = notice(1, '2026-12-08'); near.latitude = 48.2; near.longitude = 16.3;
    await withElsewhere([], { locale: 'de-AT', timezone: 'Europe/Vienna', before: () => { state.whole = () => honestAnswer([near]); state.list = () => listAnswer([near]); } }, async ({ page }) => {
        await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hant')); await page.locator('#show-list').click(); await until(async () => await page.locator('#cards-note').isVisible(), 'the end of the area');
        assert.equal(await text(page, '#cards-note'), '以上是這個範圍全部 1 隻。'); await page.locator('#search').fill('狗'); await until(async () => !await page.locator('#cards-note').isVisible(), 'a search');
    });
});
test('list: a card cuts a tall photo nearer its top, not Flickr\'s square out of its middle, and has the square where there is no other', async () => {
    const photo = (n, size) => `${FLICKR}/65535/${54000 + n}_0123456789_${size}.jpg`, broken = [photo(2, 'm')];
    const animals = [1, 2].map(n => markAt(25.05, 121.52 + n / 100, n, { collected: true, sighted: false, notice: false, old: false, photoUrl: photo(n, 'q') }));
    await withElsewhere([], { width: 1280, height: 800, brokenPhotos: broken, before: () => { state.whole = () => honestAnswer(animals); state.list = () => listAnswer(animals); state.records = animals; } }, async ({ page }) => {
        await page.locator('#show-list').click();
        const images = page.locator('#marks-list-grid .card img'), sources = () => images.evaluateAll(list => list.map(img => img.getAttribute('src')).sort());
        await until(async () => await images.count() === 2 && (await sources())[1] === photo(2, 'q'), 'the square, when the whole one does not come');
        assert.deepEqual(await sources(), [photo(1, 'm'), photo(2, 'q')]);
        assert.equal(await images.first().evaluate(img => getComputedStyle(img).objectPosition), '50% 25%');
    });
});
test('list: an animal whose photo may show an injury says so where its photo would be, and only its own page has the photo', async () => {
    const secret = `${FLICKR}/65535/54321_0123456789_b.jpg`;
    const hurt = markAt(25.05, 121.52, 3, { type: 'dog', condition: 'injured', collected: true, sighted: false, notice: false, old: false, city: '台北市', district: '士林區', photoUrl: null, hasSensitivePhoto: true });
    const plain = markAt(25.06, 121.53, 5, { condition: 'injured', collected: true, sighted: false, notice: false, old: false, photoUrl: null, hasSensitivePhoto: false });
    for (const [locale, width] of [['zh-TW', 360], ['zh-TW', 1280], ['en-US', 360], ['th-TH', 360], ['vi-VN', 360], ['id-ID', 360], ['ja-JP', 390], ['ko-KR', 390], ['zh-CN', 390]]) await withElsewhere([], { width, height: 800, locale, before: () => {
        state.whole = () => honestAnswer([hurt, plain]); state.list = () => listAnswer([hurt, plain]);
        state.records = [{ ...hurt, photos: [{ id: '11111111-1111-4111-8111-111111111111', url: secret, sensitiveContent: true, moderationStatus: 'approved' }] }];
    } }, async ({ page, flickr }) => {
        await page.locator('#show-list').click();
        const tiles = page.locator('#marks-list-grid .card'); await until(async () => await tiles.count() === 2, 'the list');
        if (locale === 'zh-TW') assert.equal(await tiles.first().locator('.photo-veil').innerText(), '有照片，可能受傷，點開看');
        assert.ok((await tiles.first().getAttribute('aria-label')).endsWith(await tiles.first().locator('.photo-veil').innerText()));
        assert.equal(await tiles.first().locator('img').count(), 0); assert.equal(await tiles.nth(1).locator('.photo-veil').count(), 0, 'without a photo it says nothing');
        // The words are inside their box, and the box inside the picture's place, with room to spare.
        const room = await tiles.first().evaluate(tile => { const words = tile.querySelector('.photo-veil'), box = words.getBoundingClientRect(), top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); if (top !== words) return { inside: -1, covered: top?.className }; const a = words.getBoundingClientRect(), b = tile.querySelector('.photo').getBoundingClientRect(); return { inside: Math.min(a.left - b.left, b.right - a.right, a.top - b.top, b.bottom - a.bottom), cut: words.scrollWidth > words.clientWidth || words.scrollHeight > words.clientHeight }; });
        assert.ok(room.inside >= 6 && !room.cut, `${locale} ${width}: ${JSON.stringify(room)}`);
        await noOverflow(page, `veiled ${locale} ${width}`);
        assert.deepEqual(flickr, [], 'no photo is asked for');
        await tiles.first().click(); await page.locator('.mark-reveal').waitFor();
        assert.equal(await page.locator('.mark-photo-slide.sensitive').count(), 1);
        if (locale === 'zh-TW') assert.match(await page.locator('.mark-reveal').innerText(), /可能含有受傷畫面/);
        await page.locator('.mark-reveal').click(); await until(async () => await page.locator('.mark-photo-slide.sensitive').count() === 0, 'shown when asked for');
        await page.goBack(); await page.waitForTimeout(350); assert.equal(await tiles.count(), 2);
    });
});
test('list: it says that it is reading, or cannot be read; only an answer says that nothing matches', async () => {
    const found = notice(1, '2026-12-08');
    const said = page => page.evaluate(() => [document.getElementById('marks-list-empty'), document.getElementById('empty'), document.getElementById('status')].filter(node => node.getClientRects().length).map(node => node.textContent).join('|'));
    for (const width of [360, 390, 1280]) {
        const hold = gate();
        try { await withElsewhere([], { width, height: 800, before: () => { state.whole = () => honestAnswer([found]); state.list = async () => { await hold.until; return listAnswer([found]); }; } }, async ({ page }) => {
            const tiles = page.locator('#marks-list-grid .card'), empty = page.locator('#marks-list-empty'), again = page.locator('#marks-list-again');
            await page.locator('#show-list').click();
            await until(async () => await empty.isVisible(), 'reading'); assert.equal(await empty.innerText(), '正在讀取…'); assert.equal(await again.isVisible(), false);
            hold.release(); await until(async () => await tiles.count() === 1, 'the answer'); assert.equal(await empty.isVisible(), false);
            // A search that gets no answer: not "nothing matches", not a number, and not the last question's animals.
            state.list = () => 502; await page.locator('#search').fill('台北');
            await until(async () => await again.isVisible(), 'it could not be read');
            assert.doesNotMatch(await text(page, '#older'), /\d/, 'no number that belongs to another question');
            assert.equal(await empty.innerText(), '暫時讀不到，會自動重新讀取。'); assert.equal(await again.innerText(), '現在重新讀取'); assert.equal(await tiles.count(), 0);
            assert.doesNotMatch(await said(page), /沒有符合|(^|\D)0 隻|符合/); await noOverflow(page, `unread ${width}`);
            const cards = state.calls; await refresh(page); await until(async () => state.calls > cards, 'the photo cards are read again'); await page.waitForTimeout(400);   // no photo card fits the search, which is not all there is
            assert.doesNotMatch(await said(page), /沒有符合|(^|\D)0 隻|符合/);
            const box = await again.boundingBox(); assert.ok(box.height >= 44, 'large enough to press');
            // Pressed, it reads at once; left alone, it reads by itself.
            state.list = () => listAnswer([found]); await again.click(); await until(async () => await tiles.count() === 1, 'pressed');
            assert.equal(await again.isVisible(), false); await until(async () => /符合 1 隻/.test(await text(page, '#status')), 'the number');
            state.list = () => 502; await page.locator('#search').fill('台中'); await until(async () => await again.isVisible(), 'again unread');
            state.list = () => listAnswer([]); await until(async () => await empty.innerText() === '沒有符合的動物。', 'by itself, and now it is known that there is none', 9000);
            assert.equal(await again.isVisible(), false); assert.match(await said(page), /符合 0 隻/);
            // A later read of the same question that fails takes nothing off the screen.
            state.list = () => listAnswer([found], { refreshSeconds: 3 }); await page.locator('#search').fill('台北'); await until(async () => await tiles.count() === 1, 'found');
            const reads = state.listed.length; state.list = () => 502; await until(async () => state.listed.length > reads, 'read again', 9000); await page.waitForTimeout(200);
            assert.equal(await tiles.count(), 1); assert.equal(await again.isVisible(), false);
        }); } finally { hold.release(); }   // a check that fails first must not leave the server waiting
    }
});
test('when: "last seen" is written only of a sighting; what was copied says the day in its words or when it was put here, and nobody is called Anonymous', async () => {
    const twoWeeks = new Date(Date.now() - 14 * 86400000).toISOString(), base = { collected: true, sighted: false, notice: false, old: false, status: 'recently_seen', lastSeenAt: twoWeeks, city: '台北市', district: '南港區', reporterName: 'Anonymous', photoUrl: null };
    // Without a day in its words, the day it was put here; or, where the original's address says it, the month that was posted in.
    const added = `沒寫日期，${new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', ...(new Date(twoWeeks).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: 'long', day: 'numeric' }).format(new Date(twoWeeks))}整理`, posted = '沒寫日期，原文 2026年12月刊登';
    const cases = [
        [markAt(25.01, 121.51, 1, { ...base }), added, [`📅 ${added}`], '不確定'],
        [markAt(25.11, 121.61, 11, { ...base, notice: true, lostDate: null }), added, [`📅 ${added}`], '日期不明的協尋'],
        [markAt(25.12, 121.62, 12, { ...base, notice: true, lostDate: null, posted: '2026-12' }), posted, [`📅 ${posted}`, '◷ 整理上網 · 2 週前'], '日期不明的協尋'],
        [markAt(25.13, 121.63, 13, { ...base, notice: true, lostDate: null, posted: '2024-03', old: true }), '沒寫日期，原文 2024年3月刊登', ['📅 沒寫日期，原文 2024年3月刊登', '◷ 整理上網 · 2 週前'], '很久以前的協尋'],
        [markAt(25.14, 121.64, 14, { ...base, notice: true, lostDate: null, lostDay: '12' }), '走失日期 12月（沒寫年份）', ['📅 走失日期 12月（沒寫年份）', '◷ 整理上網 · 2 週前'], '最近的協尋'],
        [markAt(25.15, 121.65, 15, { ...base, notice: true, lostDate: null, collected: false, sighted: true }), '走失日期不明', ['📅 走失日期不明', '◷ 最後目擊 · 2 週前'], '日期不明的協尋'],
        [markAt(25.02, 121.52, 2, { ...base, writtenDay: '09-02' }), '原文日期 9月2日（沒寫年份）', ['📅 原文日期 9月2日（沒寫年份）', '◷ 整理上網 · 2 週前'], '不確定'],
        [markAt(25.03, 121.53, 3, { ...base, writtenDate: '2026-12-15' }), '原文日期 2026-12-15', ['📅 原文日期 2026-12-15', '◷ 整理上網 · 2 週前'], '最近出沒'],
        [markAt(25.04, 121.54, 4, { ...base, notice: true, lostDate: '2026-12-01' }), '走失日期 2026-12-01', ['📅 走失日期 2026-12-01', '◷ 整理上網 · 2 週前'], '最近的協尋'],
        // Somebody met it: the day it was seen is not said to be the day an owner lost it.
        [markAt(25.08, 121.58, 8, { ...base, spotted: true, seenDate: '2026-12-24' }), '有人看到 2026-12-24', ['📅 有人看到 2026-12-24', '◷ 整理上網 · 2 週前'], '最近出沒'],
        [markAt(25.09, 121.59, 9, { ...base, spotted: true, seenDate: null, seenDay: '11-02', old: true }), '有人看到 11月2日（沒寫年份）', ['📅 有人看到 11月2日（沒寫年份）', '◷ 整理上網 · 2 週前'], '一段時間沒看到'],
        [markAt(25.1, 121.6, 10, { ...base, spotted: true, seenDate: null }), added, [`📅 ${added}`], '不確定'],
        [markAt(25.05, 121.55, 5, { ...base, sighted: true }), '最後目擊 · 2 週前', ['◷ 最後目擊 · 2 週前'], '最近出沒'],
        [markAt(25.06, 121.56, 6, { ...base, collected: false, sighted: true, reporterName: '小美' }), '最後目擊 · 2 週前', ['◷ 最後目擊 · 2 週前'], '最近出沒'],
        // An App API that does not say: as before.
        [markAt(25.07, 121.57, 7, { ...base, collected: undefined, sighted: undefined }), '最後目擊 · 2 週前', ['◷ 最後目擊 · 2 週前'], '最近出沒'],
    ], animals = cases.map(([animal]) => animal);
    await withElsewhere([], { before: () => { state.whole = () => honestAnswer(animals); state.list = () => listAnswer(animals); state.records = animals.map(animal => ({ ...animal, comments: [{ id: '22222222-2222-4222-8222-222222222222', displayName: 'Anonymous', body: '看到了', createdAt: twoWeeks }] })); } }, async ({ page }) => {
        await page.locator('#show-list').click();
        const tiles = page.locator('#marks-list-grid .card'); await until(async () => await tiles.count() === cases.length, 'the list');
        for (const [index, [animal, when, lines, status]] of cases.entries()) {
            assert.equal(await tiles.nth(index).locator('.card-when').innerText(), when);
            await tiles.nth(index).click(); const meta = page.locator('.mark-meta'); await meta.waitFor();
            const facts = await page.locator('.mark-facts').innerText(), sheet = await page.locator('.sheet-body:visible').last().innerText();
            assert.deepEqual((await meta.innerText()).split('\n').map(line => line.trim()).filter(line => /^[📅◷]/u.test(line)), lines);
            assert.ok(facts.includes(status), `${when}: ${facts}`); assert.ok(facts.includes(animal.collected ? '來源' : animal.reporterName === 'Anonymous' ? '匿名' : '小美')); assert.doesNotMatch(sheet, /Anonymous/i);
            assert.equal((await meta.innerText()).includes('最後目擊位置'), when.startsWith('最後目擊'));
            await page.goBack(); await meta.waitFor({ state: 'hidden' }); await page.waitForTimeout(300);
        }
    });
});
test('one animal: called by its name where there is one, its day written once, and nothing said of what nobody knows', async () => {
    const base = { type: 'cat', collected: true, sighted: false, notice: true, old: false, lostDate: '2026-12-20', status: 'recently_seen', condition: 'possibly_lost_pet', city: '台北市', district: '大安區', photoUrl: null, description: '走失日期 2026-12-20。虎斑公貓兩津，膽小' };
    const cases = [
        [{ name: '兩津', earTipped: null, sterilizationStatus: 'unknown' }, '🐱 貓 · 兩津', '虎斑公貓兩津，膽小', []],
        [{ earTipped: true, sterilizationStatus: 'yes', description: '虎斑公貓，12月20日走失' }, '🐱 貓', '虎斑公貓，12月20日走失', ['有剪耳？', '已結紮？']],
        [{ earTipped: false, sterilizationStatus: 'unknown', lostDate: '2026-12-19' }, '🐱 貓', '走失日期 2026-12-20。虎斑公貓兩津，膽小', ['有剪耳？']],   // another day than the one above: both stay
        [{ notice: false, spotted: true, lostDate: undefined, seenDate: '2026-12-20', description: '看到日期 2026-12-20。橘貓被目擊' }, '🐱 貓', '橘貓被目擊', []],
    ], animals = cases.map(([extra], n) => markAt(25 + n / 100, 121.5 + n / 100, n + 1, { ...base, ...extra }));
    for (const width of [390, 820, 1280]) await withElsewhere([], { width, before: () => { state.whole = () => honestAnswer(animals); state.list = () => listAnswer(animals); state.records = animals; } }, async ({ page }) => {
        await page.locator('#show-list').click();
        const tiles = page.locator('#marks-list-grid .card'); await until(async () => await tiles.count() === cases.length, 'the list');
        for (const [index, [, title, words, facts]] of cases.entries()) {
            assert.equal(await tiles.nth(index).locator('.card-kind').innerText(), title);
            await tiles.nth(index).click(); await page.locator('.mark-facts').waitFor();
            assert.equal(await page.locator('#mark-detail h2').innerText(), title); assert.equal(await page.locator('.mark-description').innerText(), words);
            assert.deepEqual((await page.locator('.mark-facts dt').allInnerTexts()).filter(term => /剪耳|結紮/.test(term)), facts);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out');
            await page.goBack(); await page.locator('.mark-facts').waitFor({ state: 'hidden' }); await page.waitForTimeout(300);
        }
    });
});
test('slow answers: until the marked animals are counted, the page says only that it is reading, on the map and in the list', async () => {
    const three = [1, 2, 3].map(n => markAt(24 + n / 3, 121, n, { old: false }));
    for (const width of [390, 820, 1280]) {
        const world = gate();
        await withElsewhere([], { width, counted: false, before: () => { state.hold = world.until; state.whole = () => honestAnswer(three); state.list = () => listAnswer(three); } }, async ({ page }) => {
            const seen = [], look = async () => seen.push(await text(page, '#status'));
            await page.waitForFunction(() => window.StrayMapMarks.map()); for (let i = 0; i < 8; i++) { await look(); await page.waitForTimeout(100); }
            assert.deepEqual([...new Set(seen)], ['正在讀取…'], 'no number of the photo cards alone'); await noOverflow(page, `reading at ${width}`);
            await page.locator('#show-list').click(); await look(); assert.equal(seen.at(-1), '正在讀取…', 'the list too');
            await page.locator('#show-map').click(); world.release();
            await until(async () => /^這個範圍 3 隻/.test(await text(page, '#status')), 'then the whole count');
        });
    }
});
test('one animal: where a copied record came from is its source, and nobody is called the one who marked it', async () => {
    const copy = shareableOf(1, { notice: true, sourceUrl: 'https://pets.example.com/2026/12/a.html', reporterName: 'Anonymous' }), post = shareableOf(2, { notice: false, lostDate: undefined, sourceUrl: 'https://pets.example.com/b', reporterName: 'Anonymous' }), own = shareableOf(3, { collected: false, sighted: true, notice: false, reporterName: 'Anonymous' });
    for (const width of [390, 820, 1280]) await withElsewhere([], { width, before: () => { state.whole = () => honestAnswer([copy, post, own]); state.records = [copy, post, own]; } }, async ({ page }) => {
        for (const [animal, wanted] of [[copy, '來源\n網路協尋文'], [post, '來源\n網路貼文'], [own, '標註者\n匿名']]) {
            await page.evaluate(id => window.StrayMapMarks.openAnimal(id), animal.id); const facts = page.locator('#mark-detail .mark-facts');
            await until(async () => await facts.count() && (await facts.innerText()).includes(wanted), wanted.replace('\n', '：')); await noOverflow(page, `${wanted} at ${width}`);
            if (animal !== own) assert.doesNotMatch(await facts.innerText(), /標註者|匿名/);
            await page.locator('#mark-detail .icon-button').click(); await page.locator('#mark-detail').waitFor({ state: 'hidden' });
        }
    });
});
// ---- one animal has an address of its own ----
const shareableOf = (n, extra) => markAt(25.04, 121.53, n, { name: '兩津', city: '台北市', district: '大安區', notice: true, old: false, lostDate: '2026-12-20', status: 'recently_seen', condition: 'possibly_lost_pet', collected: true, sighted: false, description: '走失日期 2026-12-20。虎斑公貓兩津，膽小', ...extra }), shareable = shareableOf(1);
const withShareable = (options, run) => withElsewhere([], { ...options, before: () => { state.whole = () => honestAnswer([shareable]); state.list = () => listAnswer([shareable]); state.records = [shareable]; } }, run);
const addressIs = (page, id) => until(async () => new URL(page.url()).searchParams.get('animal') === id, `the address is ${id ? 'that of the animal' : 'the map\'s'}: ${page.url()}`);
const sheetIs = (page, title) => until(async () => await page.locator('#mark-detail').isVisible() && await page.locator('#mark-detail h2').innerText() === title, title);
test('an address of its own: opened in a new window it is that animal, Back and the close button lead to the map, and a reload keeps it', async () => {
    for (const width of [390, 820, 1280]) await withShareable({ width, query: `?animal=${shareable.id.toUpperCase()}` }, async ({ page, errors }) => {
        await sheetIs(page, '🐱 貓 · 兩津'); await addressIs(page, shareable.id); await noOverflow(page, `the animal at ${width}`);
        await page.reload({ waitUntil: 'domcontentloaded' }); await sheetIs(page, '🐱 貓 · 兩津'); await addressIs(page, shareable.id);
        await page.goBack(); await page.locator('#mark-detail').waitFor({ state: 'hidden' }); await addressIs(page, null);
        assert.equal(await page.locator('#map-view').isVisible(), true); assert.equal(new URL(page.url()).pathname, '/AiHankApps/stray-map/');
        // From the list too, and the list is what is under it.
        await page.locator('#show-list').click(); await page.locator('#marks-list-grid .card').first().click(); await sheetIs(page, '🐱 貓 · 兩津'); await addressIs(page, shareable.id);
        await page.locator('#mark-detail .icon-button').click(); await page.locator('#mark-detail').waitFor({ state: 'hidden' }); await addressIs(page, null);
        assert.equal(await page.locator('#list-view').isVisible(), true); assert.deepEqual(errors, []);
    });
});
test('share: the address is copied on a computer; a phone offers its own apps, and closing those does nothing', async () => {
    const stub = answer => ({ script: kind => { window.shared = []; window.copied = [];
        Object.defineProperty(navigator, 'share', { configurable: true, value: async data => { window.shared.push(data); if (kind === 'closed') throw new DOMException('', 'AbortError'); if (kind === 'broken') throw new DOMException('', 'NotAllowedError'); } });
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { if (kind === 'nothing') throw new DOMException('', 'NotAllowedError'); window.copied.push(text); } } });
        if (kind === 'nothing') document.execCommand = () => false; }, arg: answer });
    const said = page => page.evaluate(() => ({ shared: window.shared, copied: window.copied, toast: document.querySelector('.marks-toast.shown')?.textContent || '' }));
    for (const [kind, touch] of [['computer', false], ['phone', true], ['closed', true], ['broken', true], ['nothing', false]]) await withShareable({ width: touch ? 390 : 1280, touch, init: stub(kind) }, async ({ page }) => {
        const address = `${base}/AiHankApps/stray-map/?animal=${shareable.id}`, wanted = { title: '貓 · 兩津｜台北市 大安區', text: '貓 · 兩津｜台北市 大安區', url: address };
        await page.evaluate(id => window.StrayMapMarks.openAnimal(id), shareable.id); await sheetIs(page, '🐱 貓 · 兩津');
        // The test browser calls every pointer a fine one.
        await page.evaluate(coarse => { const real = window.matchMedia.bind(window); window.matchMedia = query => query === '(pointer: coarse)' ? { matches: coarse } : real(query); }, touch);
        const button = page.locator('.mark-share'); assert.equal(await button.innerText(), '🔗 分享'); await button.click(); await page.waitForTimeout(200);
        const { shared, copied, toast } = await said(page), copies = ['computer', 'broken'].includes(kind);
        assert.deepEqual(shared, touch ? [wanted] : []); assert.deepEqual(copied, copies ? [address] : []); assert.equal(toast, copies ? '連結已複製，可以貼給別人了。' : '');
        assert.equal(await page.locator('.mark-address-text').count(), kind === 'nothing' ? 1 : 0); if (kind === 'nothing') assert.equal(await page.locator('.mark-address-text').innerText(), address);
        await noOverflow(page, kind);
    });
});
test('an address of an animal that was taken down says so and leads to the map; one that became another record opens that one', async () => {
    const gone = 'aaaaaaaa-0000-4000-8000-0000000000ff', merged = 'aaaaaaaa-0000-4000-8000-0000000000ee';
    for (const width of [390, 820, 1280]) await withShareable({ width, query: `?animal=${gone}` }, async ({ page }) => {
        const body = page.locator('#mark-detail .sheet-body'); await until(async () => /這筆已經收起來了/.test(await body.innerText()), 'taken down'); await noOverflow(page, `gone at ${width}`);
        await body.locator('button', { hasText: '回地圖' }).click(); await page.locator('#mark-detail').waitFor({ state: 'hidden' }); await addressIs(page, null);
        assert.equal(await page.locator('#map-view').isVisible(), true);
        // From the list the same button leads to the map as well.
        await page.locator('#show-list').click(); await page.evaluate(id => window.StrayMapMarks.openAnimal(id), gone);
        await body.locator('button', { hasText: '回地圖' }).click(); await until(async () => await page.locator('#map-view').isVisible(), 'the map');
    });
    await withElsewhere([], { width: 390, query: `?animal=${merged}`, before: () => { state.whole = () => honestAnswer([shareable]); state.records = [shareable]; state.sameAs = { [merged]: shareable.id }; } }, async ({ page }) => {
        await sheetIs(page, '🐱 貓 · 兩津'); await addressIs(page, shareable.id);
        await page.goBack(); await page.locator('#mark-detail').waitFor({ state: 'hidden' }); await addressIs(page, null);
    });
});
test('search, then the list at once, while the server is still reading everything: what was found is on screen, and the line says how many so far', async () => {
    const found = notice(1, '2026-12-20'), counting = { complete: false, partial: true, refreshSeconds: 4 };
    await withElsewhere([], { width: 390, before: () => { state.whole = () => honestAnswer([found], { ...counting, world: null, worldOlder: null }); state.list = body => listAnswer(body.words.length ? [found] : [], counting); } }, async ({ page }) => {
        await page.locator('#search').fill('大安'); await page.locator('#show-list').click();
        await until(async () => await page.locator('#marks-list-grid .card').count() === 1, 'found');
        await until(async () => /^符合 1 隻以上/.test(await text(page, '#status')), 'as many as were found so far'); assert.doesNotMatch(await text(page, '#status'), /正在讀取/);
        // None found so far is not none.
        state.list = () => listAnswer([], counting); await page.locator('#search').fill('大安區'); await until(async () => /還在整理/.test(await text(page, '#status')), 'still reading');
    });
});
test('an owner looking for a lost pet: "lost", not "may be lost"; an animal somebody only saw stays "may be lost"', async () => {
    const LOST = '走失，飼主在找', MAY_BE = '疑似走失寵物', base = { condition: 'possibly_lost_pet', status: 'not_seen_recently', old: false, collected: true, sighted: false, city: '台北市', district: '大安區', photoUrl: null };
    const cases = [
        [{ notice: true, lostDate: '2026-12-20' }, LOST],
        [{ notice: true, lostDate: null, lostDay: '12-20' }, LOST],                       // its day is written, without the year
        [{ notice: true, lostDate: '2026-12-20', collected: false, sighted: true }, LOST],
        [{ notice: true, lostDate: null }, MAY_BE],
        [{ notice: false, spotted: true, seenDate: '2026-12-24' }, MAY_BE],
        [{ notice: false, collected: false, sighted: true }, MAY_BE],
        [{ notice: true, lostDate: '2026-12-20', status: 'adopted' }, MAY_BE],               // home: nobody is looking any more
        [{ notice: true, lostDate: '2026-12-20', condition: 'injured' }, '疑似受傷'],
    ], animals = cases.map(([extra], n) => markAt(25 + n / 100, 121.5 + n / 100, n + 1, { ...base, ...extra }));
    await withElsewhere([], { width: 390, before: () => { state.whole = () => honestAnswer(animals); state.list = () => listAnswer(animals); state.records = animals; } }, async ({ page }) => {
        await page.locator('#show-list').click();
        const tiles = page.locator('#marks-list-grid .card'); await until(async () => await tiles.count() === cases.length, 'the list');
        const said = () => page.locator('.mark-facts > div').nth(1).locator('dd').innerText();
        for (const [index, [, words]] of cases.entries()) {
            await tiles.nth(index).click(); await page.locator('.mark-facts').waitFor();
            assert.equal(await said(), words, `${index}`);
            if (!index) {
                const all = await page.evaluate(() => window.StrayMapLanguage.labels('conditionLostOwnerLooking')); assert.equal(new Set(all).size, 8);
                await page.evaluate(() => window.StrayMapLanguage.setLocale('en')); await until(async () => await said() === 'Lost, owner is looking', 'English');
                await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hant'));
            }
            await page.goBack(); await page.locator('.mark-facts').waitFor({ state: 'hidden' }); await page.waitForTimeout(300);
        }
    });
});
test('a copied record: its original one press away, or whom to tell when nobody kept the address; never on what somebody saw themselves', async () => {
    const original = 'https://pets.example.com/2026/12/orange.html', base = { collected: true, sighted: false, notice: true, old: false, lostDate: '2026-12-20', status: 'not_seen_recently', city: '台北市', district: '南港區', photoUrl: null, description: '走失日期 2026-12-20。橘貓小橘' };
    const hint = '這是從網路整理的協尋，看到牠請通報當地動物保護單位。', stray = '這是從網路整理的通報，想幫牠請聯絡當地動物保護單位。';
    const cases = [
        [{ sourceUrl: original, inTaiwan: true }, '看原本的協尋文 ↗', original],
        [{ sourceUrl: null, inTaiwan: true }, `${hint}\n📞 可撥 1959 動保專線`, 'tel:1959'],
        [{ sourceUrl: null, inTaiwan: false, city: 'Portland' }, hint, null],
        [{ sourceUrl: original, inTaiwan: true, notice: false, lostDate: undefined, description: '橋下的貓' }, '看原本的貼文 ↗', original],
        [{ sourceUrl: null, inTaiwan: true, notice: false, lostDate: undefined, description: '橋下的貓' }, `${stray}\n📞 可撥 1959 動保專線`, 'tel:1959'],
        [{ sourceUrl: null, inTaiwan: true, notice: false, spotted: true, lostDate: undefined, seenDate: '2026-12-24', description: '看到日期 2026-12-24。橘貓被目擊，疑似走失' }, '這是從網路整理的：有人看到牠，可能是走失的。認得牠，或又看到牠，請通報當地動物保護單位。\n📞 可撥 1959 動保專線', 'tel:1959'],
        [{ sourceUrl: original, inTaiwan: true, notice: false, spotted: true, lostDate: undefined, seenDate: '2026-12-24' }, '看原本的貼文 ↗', original],
        [{ sourceUrl: null, inTaiwan: true, status: 'adopted' }, null, null],
        [{ sourceUrl: null, inTaiwan: true, collected: false, sighted: true }, null, null],
        // An App API or a server that does not say: only what is certain.
        [{ collected: true }, hint, null],
        [{ sourceUrl: 'javascript:alert(1)', inTaiwan: false }, hint, null],
    ], animals = cases.map(([extra], n) => markAt(25 + n / 100, 121.5 + n / 100, n + 1, { ...base, ...extra }));
    for (const width of [360, 390, 1280]) await withElsewhere([], { width, before: () => { state.whole = () => honestAnswer(animals); state.list = () => listAnswer(animals); state.records = animals; } }, async ({ page }) => {
        await page.locator('#show-list').click();
        const tiles = page.locator('#marks-list-grid .card'); await until(async () => await tiles.count() === cases.length, 'the list');
        for (const [index, [, words, address]] of (width === 390 ? [...cases.entries()] : [...cases.entries()].slice(0, 2))) {
            await tiles.nth(index).click(); await page.locator('.mark-meta').waitFor();
            const box = page.locator('.mark-origin'); assert.equal(await box.count(), words ? 1 : 0, `${index}`);
            if (words) {
                assert.equal((await box.innerText()).split('\n').map(line => line.trim()).filter(Boolean).join('\n'), words);
                const link = box.locator('a'); assert.equal(await link.count(), address ? 1 : 0);
                if (address) {
                    assert.equal(await link.getAttribute('href'), address); assert.ok(await link.evaluate(node => node.offsetHeight) >= 44, 'room for a thumb');
                    assert.deepEqual([await link.getAttribute('target'), await link.getAttribute('rel')], address.startsWith('tel:') ? [null, null] : ['_blank', 'noopener noreferrer nofollow']);
                }
                assert.ok(await box.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth));
                assert.ok(await box.evaluate(node => node.previousElementSibling?.classList.contains('mark-description') && node.nextElementSibling?.classList.contains('mark-facts')), 'right under the words');
            }
            assert.equal(await page.locator('.mark-actions button.mark-saw').count(), 1); assert.equal(await page.locator('.mark-actions button.mark-link').count(), 1);
            await page.goBack(); await page.locator('.mark-meta').waitFor({ state: 'hidden' }); await page.waitForTimeout(300);
        }
    });
});
test('list: none of a kind here but some elsewhere says so once, with how many and the way there, and Back returns to the area', async () => {
    const rabbits = Array.from({ length: 6 }, (_unused, index) => notice(index + 1, '2026-12-08', { type: 'rabbit', latitude: -37.8 - index / 10, longitude: 145.2, city: 'Melbourne', district: 'Ringwood' }));
    const cat = notice(9, '2026-12-08', { type: 'cat' }), NONE = '沒有符合的動物。';
    let there = rabbits;
    const found = question => question.kind === 'RABBIT' ? there.filter(animal => !question.region && (question.south === undefined || animal.latitude >= question.south)) : question.kind === 'BIRD' ? [] : question.region ? [] : [cat];
    const kinds = ['CAT', 'BIRD', 'RABBIT'], of = question => ({ ...honestAnswer(found(question), { kinds, world: question.kind === 'RABBIT' ? there.length : question.kind === 'BIRD' ? 0 : 7, worldOlder: 0 }) });
    const shown = page => page.evaluate(() => ['marks-list-empty', 'marks-list-world', 'empty', 'empty-world'].map(name => document.getElementById(name)).filter(node => node && node.getClientRects().length).map(node => node.textContent.trim()));
    const says = async (page, wanted, message) => { let seen; await until(async () => JSON.stringify(seen = await shown(page)) === JSON.stringify(wanted), message).catch(error => { error.message += `: ${JSON.stringify(seen)}`; throw error; }); };
    const before = () => { there = rabbits; state.whole = of; state.list = question => listAnswer(found(question), { kinds }); state.records = rabbits; };
    for (const width of [390, 1280]) await withElsewhere([], { width, height: 800, before }, async ({ page }) => {
        const tiles = page.locator('#marks-list-grid .card'), chip = kind => page.locator(`.chip[data-kind="${kind}"]`);
        // The map's own button first, then the list: six animals, and nothing that says there are none.
        await chip('RABBIT').click(); await noteIs(page, ['', '看全世界（6）'], 'the map offers it'); await page.locator('#map-notice-go').click(); await mapView(page);
        await page.locator('#show-list').click(); await until(async () => await tiles.count() === 6, 'the six'); await says(page, [], 'nothing about none');
        await page.locator('#show-map').click(); await page.waitForTimeout(800); await page.locator('#map-notice-go').click(); await mapView(page);
        // The list of Taiwan: none, and where the six are.
        await page.locator('#show-list').click(); await says(page, ['這個範圍沒有兔子，全世界有 6 隻。', '看全世界（6）'], 'none here, six elsewhere'); await noOverflow(page, `elsewhere ${width}`);
        const box = await page.locator('#marks-list-world').boundingBox(); assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= width);
        await page.locator('#marks-list-world').click(); await until(async () => await tiles.count() === 6, 'there'); await says(page, [], 'and nothing about none'); assert.equal(await page.locator('#marks-list').isVisible(), true, 'still the list');
        await page.goBack(); await says(page, ['這個範圍沒有兔子，全世界有 6 隻。', '看全世界（6）'], 'Back: Taiwan again'); assert.equal(await tiles.count(), 0);
        // A kind there is none of anywhere: as before, without a button.
        await chip('BIRD').click(); await says(page, [NONE], 'none in the world');
        // A county: its name does not matter, the way there does, and Back brings the county back.
        await chip('RABBIT').click(); await page.locator('#region').selectOption({ label: '澎湖縣' }); await says(page, ['這個範圍沒有兔子，全世界有 6 隻。', '看全世界（6）'], 'a county');
        await page.waitForTimeout(800); await page.locator('#marks-list-world').click(); await until(async () => await tiles.count() === 6, 'from the county'); assert.equal(await page.locator('#region').inputValue(), '');
        await page.goBack(); await until(async () => /^TW\//.test(await page.locator('#region').inputValue()), 'the county again'); await says(page, ['這個範圍沒有兔子，全世界有 6 隻。', '看全世界（6）'], 'and what it said');
    });
    // While the server is still counting the world: the way there without a number, as on the map, and the number once it is known.
    let counting = true;
    await withElsewhere([], { width: 390, height: 800, before: () => { before(); state.whole = question => ({ ...of(question), ...(counting ? { world: null, worldOlder: null, refreshSeconds: 4 } : {}) }); state.list = question => listAnswer(found(question), { kinds, complete: !(counting && question.south === undefined) }); } }, async ({ page }) => {
        await page.locator('.chip[data-kind="RABBIT"]').click(); await noteIs(page, ['', '看全世界'], 'the map, without a number'); await page.locator('#show-list').click(); await says(page, [NONE, '看全世界'], 'the list too');
        counting = false; await says(page, ['這個範圍沒有兔子，全世界有 6 隻。', '看全世界（6）'], 'by itself, once it is known');
        counting = true; await page.locator('#marks-list-world').click(); await until(async () => await page.locator('#marks-list-grid .card').count() === 6, 'there');
    });
    await withElsewhere([], { locale: 'en-US', timezone: 'Asia/Taipei', before }, async ({ page }) => {
        await page.locator('.chip[data-kind="RABBIT"]').click(); await page.locator('#show-list').click();
        await until(async () => (await shown(page)).length === 2, 'English'); const [line, button] = await shown(page); assert.match(line, /rabbit/i); assert.match(line, /\b6\b/); assert.match(button, /6/); assert.ok(!/[\u4e00-\u9fff{}]/.test(line + button), line);
    });
});
test('regions: every county of Taiwan comes first in the menu, by its own name, and choosing one asks for the animals there', async () => {
    const taipei = notice(1, '2026-12-08'), hurt = markAt(22.63, 120.3, 2, { city: '高雄市', district: '鹽埕區', notice: false, old: false, collected: true, sighted: false, photoUrl: null, hasSensitivePhoto: true });
    const of = question => question.region === 'TW/TPE' ? [taipei] : question.region === 'TW/KHH' ? [hurt] : question.region ? [] : [taipei, hurt];
    for (const width of [360, 390, 1280]) await withElsewhere([], { width, height: 800, before: () => { state.whole = question => honestAnswer(of(question), { world: of(question).length }); state.list = question => listAnswer(of(question), { older: question.region === 'TW/TPE' ? 271 : 0 }); } }, async ({ page }) => {
        const menu = await page.evaluate(() => [...document.querySelectorAll('#region optgroup')].map(group => [group.label, [...group.children].map(option => option.textContent)]));
        assert.deepEqual(menu.map(([name]) => name), ['台灣', '其他國家的協尋照片']); assert.equal(menu[0][1].length, 22);
        assert.deepEqual(menu[0][1].slice(0, 4), ['台北市', '新北市', '基隆市', '桃園市']); assert.ok(menu[1][1].includes('奧地利 · Wien'));
        assert.equal(await page.locator('#region option').first().innerText(), '所有地區');
        // On the map: asked for by the county, and the map goes there.
        await page.locator('#region').selectOption({ label: '台北市' });
        await until(async () => state.asked.at(-1)?.region === 'TW/TPE', 'the map asks for the county');
        await until(async () => (await mapView(page)).shows([25.04, 121.56]) && !(await mapView(page)).shows([22.6, 120.3]), 'the map goes there');
        await until(async () => JSON.stringify(await bubbles(page)) === '[1]', 'only what is there'); await statusIs(page, '這個範圍 1 隻', 'on the map');
        // In the list: all of the county, not only what the map showed.
        await page.locator('#show-list').click(); const tiles = page.locator('#marks-list-grid .card');
        await until(async () => await tiles.count() === 1, 'the list'); await statusIs(page, '符合 1 隻', 'the county'); assert.match(await tiles.first().innerText(), /台北市 大安區/);
        const { body } = state.listed.at(-1); assert.deepEqual([body.region, body.south, body.words], ['TW/TPE', undefined, []]);
        assert.equal(await text(page, '#marks-list-title'), '找到的動物'); assert.equal(await text(page, '#older'), '也看以前的協尋（271）');
        await page.locator('#region').selectOption({ label: '高雄市' }); await until(async () => /高雄市/.test(await tiles.first().innerText().catch(() => '')), 'another county');
        await page.reload({ waitUntil: 'domcontentloaded' }); await until(async () => /高雄市/.test(await tiles.first().innerText().catch(() => '')), 'kept over a reload'); assert.equal(await page.locator('#region').inputValue(), 'TW/KHH');
        await page.locator('#region').selectOption({ label: '澎湖縣' }); await until(async () => await text(page, '#marks-list-empty') === '這個範圍沒有符合的動物，全世界有 17 隻。', 'a county without any: the two marked elsewhere and the fifteen photo cards');
        // A region of another country is one of the photo cards' own.
        await page.locator('#region').selectOption({ label: '奧地利 · Wien' }); await until(async () => !await page.locator('#marks-list').isVisible(), 'only photo cards'); assert.ok(await page.locator('#cards .card').count() > 0);
        await page.locator('#region').selectOption(''); await until(async () => await tiles.count() === 2, 'all again');
        await noOverflow(page, `regions ${width}`);
    });
});
test('still counting: how many older ones there are, and that nothing matches, is said once the server has read everything', async () => {
    const recent = notice(1, '2026-12-08'), old = notice(40, '2016-06-25');
    for (const width of [360, 390, 1280]) {
        let ready = false;
        await withElsewhere([], { width, height: 800, before: () => {
            state.whole = () => honestAnswer([recent, old], ready ? { older: 3167, animals: [recent], cells: [cell('o', 24, 121, 3167, { old: true })] } : { complete: false, total: null, older: null, partial: true, world: null, worldOlder: null, refreshSeconds: 3 });
            state.list = question => question.words.length ? listAnswer(ready ? [recent] : [], { complete: ready, partial: !ready, refreshSeconds: 3 }) : listAnswer([recent], { complete: ready, older: ready ? 3167 : 212, partial: !ready, refreshSeconds: 3 });
        } }, async ({ page }) => {
            await statusIs(page, '動物資料還在整理，好了會自動更新 · 其他國家協尋照片 15 隻', 'still counting'); assert.equal(await text(page, '#older'), '也看以前的協尋');
            await page.locator('#show-list').click(); await statusIs(page, '動物資料還在整理，好了會自動更新 · 協尋照片 15 隻', 'the list too'); assert.equal(await text(page, '#older'), '也看以前的協尋');
            // Nothing found among those read so far is not nothing.
            await page.locator('#search').fill('台北'); await until(async () => (await text(page, '#marks-list-empty').catch(() => '')) === '動物資料還在整理，好了會自動更新' && /^動物資料還在整理/.test(await text(page, '#status')), 'none so far');
            ready = true;
            await statusIs(page, '符合 1 隻', 'by itself, once it is known'); assert.equal(await page.locator('#marks-list-empty').isVisible(), false);
            await page.locator('#search').fill(''); await until(async () => await text(page, '#older') === '也看以前的協尋（3,167）', 'the real number');
            await page.locator('#show-map').click(); await until(async () => await text(page, '#older') === '也看以前的協尋（3,167）', 'on the map as well');
        });
    }
});
test('kinds: birds and others can be chosen when the map has them, and the controls fit in every language', async () => {
    for (const width of [360, 1280]) for (const [locale, timezone] of [['zh-TW', 'Asia/Taipei'], ['en-US', 'Asia/Taipei'], ['ja-JP', 'Asia/Taipei'], ['ko-KR', 'Asia/Taipei'], ['th-TH', 'Asia/Taipei'], ['vi-VN', 'Asia/Taipei'], ['id-ID', 'Asia/Taipei'], ['zh-CN', 'Asia/Taipei']]) await withElsewhere([], { width, height: 800, locale, timezone, before: () => { state.whole = () => honestAnswer([notice(1, '2026-12-08')], { older: 3167, animals: [notice(1, '2026-12-08')], cells: [cell('o', 24, 121, 3167, { old: true })] }); } }, async ({ page }) => {
        await until(async () => await page.locator('.chip').count() === 5 && /3[,.]167/.test(await text(page, '#older')), `${locale} ${width}`);
        assert.deepEqual(await page.locator('.chip').evaluateAll(nodes => nodes.map(node => node.dataset.kind)), ['', 'DOG', 'CAT', 'BIRD', 'OTHER']);
        const boxes = await page.evaluate(() => ['#region', '#older', '#older-text', '#search', '#kinds'].map(selector => { const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect(); return { left, right, top, bottom }; }));
        const [region, older, words, search] = boxes, meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        assert.ok(!meets(region, older) && !meets(older, search) && !meets(older, boxes[4]) && region.right - region.left >= 90, `${locale} ${width}: ${JSON.stringify(boxes)}`);
        assert.ok(words.left >= older.left + 6 && words.right <= older.right - 6 && words.top >= older.top + 2 && words.bottom <= older.bottom - 2 && older.bottom - older.top <= 72, `${locale} ${width}: the words stay inside the switch ${JSON.stringify([older, words])}`);
        await noOverflow(page, `${locale} ${width}`);
    });
});

test('home: in every language the note fits beside the zoom buttons and above the marking button, and the region menu still moves the map', async () => {
    const places = [['zh-TW', 'Asia/Taipei'], ['zh-CN', 'Asia/Shanghai'], ['en-GB', 'Europe/London'], ['ja-JP', 'Asia/Tokyo'], ['ko-KR', 'Asia/Seoul'], ['th-TH', 'Asia/Bangkok'], ['vi-VN', 'Asia/Saigon'], ['id-ID', 'Asia/Jakarta']];
    for (const width of [360, 1280]) for (const [locale, timezone] of places) await withElsewhere([], { width, height: 800, locale, timezone, before: () => { state.whole = wholeOf([], 15102); } }, async ({ page }) => {
        await until(async () => { const seen = await note(page); return seen && /15[,.]117/.test(seen[1]); }, `${locale} ${width}: the note`);
        // A large country, or a near one, on a wide map may also show Vienna: with animals in sight, only the button.
        await page.waitForTimeout(400);
        const vienna = (await mapView(page)).shows(VIENNA);
        assert.ok(!vienna || (['zh-CN', 'en-GB'].includes(locale) && width === 1280), `${locale} ${width}: Vienna`); assert.equal((await note(page))[0] === '', vienna, `${locale} ${width}: the words`);
        const boxes = await page.evaluate(() => Object.fromEntries([['note', '#map-notice'], ['go', '#map-notice-go'], ['zoom', '.leaflet-control-zoom'], ['mark', '#report-open-map'], ['frame', '.map-frame']].map(([name, selector]) => { const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect(); return [name, { left, right, top, bottom }]; })));
        const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, inside = (a, b) => a.left >= b.left + 6 && a.right <= b.right - 6 && a.top >= b.top + 6 && a.bottom <= b.bottom - 6;
        assert.ok(!meets(boxes.note, boxes.zoom) && !meets(boxes.note, boxes.mark) && inside(boxes.note, boxes.frame) && (vienna || inside(boxes.go, boxes.note)), `${locale} ${width}: ${JSON.stringify(boxes)}`);
        assert.ok(boxes.go.bottom - boxes.go.top >= 44, 'large enough to press');
        // The count line keeps clear of the map and list buttons, also with both numbers and "or more" in it.
        const line = await page.evaluate(() => { const [a, b] = ['#status', '.view-switch'].map(selector => document.querySelector(selector).getBoundingClientRect()); return { apart: a.right <= b.left || a.bottom <= b.top || b.bottom <= a.top, height: a.height, out: [...document.querySelectorAll('#status span')].some(span => span.scrollWidth > span.parentElement.clientWidth + 1) }; });
        assert.ok(line.apart && !line.out && line.height <= 110, `${locale} ${width}: the count line ${JSON.stringify(line)}`);
        await noOverflow(page, `${locale} ${width}`);
    });
    await withElsewhere([], {}, async ({ page }) => {
        await noteIs(page, ['附近還沒有人標註，看到浪浪可以幫牠標一個。', '看全世界'], 'home');
        await page.locator('#region').selectOption('AT/9');
        await noteIs(page, ['', '回到台灣'], 'the region menu took the map there');
        assert.ok((await mapView(page)).shows(VIENNA));
        await page.locator('#map-notice-go').click();
        await noteIs(page, ['沒有符合的動物。', '看全世界'], 'home, with the region still chosen');
    });
});

test('regions: every country with a centre has corners around that centre', () => {
    const { context } = { context: { window: {} } };
    require('node:vm').runInNewContext(require('node:fs').readFileSync(path.join(PUBLIC, 'stray-map/regions.js'), 'utf8'), context);
    const Regions = context.window.StrayMapRegions;
    let countries = 0;
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
        const country = String.fromCharCode(a, b), centre = Regions.centre(`${country}/`), corners = Regions.bounds(country);
        assert.equal(Boolean(centre), Boolean(corners), country);
        if (!centre) continue;
        countries++;
        const [[south, west], [north, east]] = corners;
        assert.ok(centre[0] > south && centre[0] < north && centre[1] > west && centre[1] < east, `${country}: ${JSON.stringify([centre, corners])}`);
    }
    assert.ok(countries >= 42);
    assert.equal(Regions.bounds('constructor'), null);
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

test('a slow map library does not hold the page back: the list is there first', async () => {
    const library = gate();
    const { context, page, errors } = await open({ holdLibrary: library.until, counted: false });
    try {
        assert.equal(await text(page, '#status'), '正在讀取…', 'the photo cards alone are not the count');
        assert.equal(await page.locator('.pin').count(), 0, 'the map is still on its way');
        assert.equal(await text(page, '#map-extra'), '正在讀取…');
        await page.locator('#show-list').click();
        await until(async () => await page.locator('#cards .card').count() === 30, 'the photo cards');
        await page.locator('#show-map').click();
        library.release();
        await page.waitForSelector('.pin', { timeout: 15000 });
        assert.equal((await pins(page)).reduce((sum, pin) => sum + pin.count, 0), 122);
        // The library's stylesheet sits in front of the page's own, so the page's rules for the map box still win.
        assert.equal(await page.evaluate(() => { const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href')); return links.findIndex(href => href.includes('leaflet')) < links.findIndex(href => href.includes('style.css')); }), true);
        assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('region-map')).backgroundColor), 'rgb(230, 237, 226)');
        assert.deepEqual(errors, []);
    } finally { library.release(); await context.close(); }
});

test('a map library that arrives after the page gave up on waiting is still used: the Map button comes back', async () => {
    const library = gate();
    const { context, page, photos } = await open({ holdLibrary: library.until });
    try {
        // Eight seconds without the library: the list takes over and the page says why.
        await page.waitForFunction(() => /無法載入/.test(document.getElementById('status').textContent), null, { timeout: 15000 });
        assert.equal(await page.locator('#list-view').isVisible(), true);
        assert.equal(await page.locator('#show-map').isDisabled(), true);
        const before = await page.locator('head script[src*="leaflet"]').count();
        library.release();
        await page.waitForSelector('#show-map:not([disabled])', { timeout: 10000 });
        assert.equal(await page.locator('head script[src*="leaflet"]').count(), before, 'the request already under way was used; it was not asked for again');
        assert.equal(await page.locator('#list-view').isVisible(), true);
        await page.locator('#show-map').click();
        await page.waitForSelector('.pin');
        assert.ok(photos.length > 0);
    } finally { library.release(); await context.close(); }
});

test('layers: region photos, then one photo, and Back closes one layer at a time', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        const start = await page.evaluate(() => history.length);
        // A real pointer click: the thumbnail has to be reachable through the map's own layers.
        await page.locator('.pin[aria-label^="台灣 · 高雄市"]').click();
        await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '台灣 · 高雄市 · 20 隻');
        assert.equal(await page.locator('#region-grid .thumb').count(), 20);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'region-close', 'focus moves into the sheet that opened');
        assert.equal(await page.locator('.pin[aria-label^="台灣 · 高雄市"]').getAttribute('aria-expanded'), 'true');
        await page.locator('#region-grid .thumb').first().click();
        await page.waitForSelector('#detail.open');
        assert.equal(await page.evaluate(() => history.length), start + 2, 'one step for the region and one for the photo');
        assert.equal(await text(page, '#detail-title'), '🐱 貓 · 拾獲');
        assert.equal(await text(page, '#detail-place'), '📍 台灣 · 高雄市（概略區域）');
        assert.match(await text(page, '#detail-checked'), /^\d{1,2}月\d{1,2}日 \d{2}:\d{2} 查核，來源仍在公告中$/);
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
        assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pin')), true, 'focus returns to the thumbnail the sheet belonged to');
        await page.goForward();   // forward reopens what Back closed
        await page.waitForSelector('#region-sheet.open');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('layers: a second region replaces the open sheet, a double tap opens one layer, and several closes at once close one', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        await zoomUntilApart(page);
        const start = await page.evaluate(() => history.length);
        // Two activations in the same instant, as a double tap gives, open the sheet once.
        await page.evaluate(() => { const pin = [...document.querySelectorAll('.pin')].find(node => node.getAttribute('aria-label').startsWith('台灣 · 新北市')); pin.click(); pin.click(); });
        await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '台灣 · 新北市 · 60 隻');
        assert.equal(await page.evaluate(() => history.length), start + 1);
        // Looking at another region swaps the sheet. It is not one more step for Back to undo.
        await clickPin(page, '台灣 · 台北市');
        await page.waitForFunction(() => document.getElementById('region-title').textContent === '台灣 · 台北市 · 20 隻');
        assert.equal(await page.evaluate(() => history.length), start + 1);
        assert.deepEqual((await saved(page)).layers, [{ t: 'region', keys: ['TW/TPE'] }]);
        assert.equal(await page.locator('#region-grid .thumb').count(), 20);
        // A photo is open; close is asked for three times at once. Only the photo closes.
        await page.locator('#region-grid .thumb').first().click(); await page.waitForSelector('#detail.open');
        await page.evaluate(() => {
            document.getElementById('detail-close').click(); document.getElementById('detail-close').click();
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        await page.waitForTimeout(900);
        assert.equal(await page.locator('#region-sheet').isVisible(), true, 'the region sheet is still open');
        assert.equal(await text(page, '#region-title'), '台灣 · 台北市 · 20 隻');
        // One close takes the sheet away and leaves the map.
        await page.locator('#region-close').click();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.deepEqual((await saved(page)).layers, []);
        assert.equal(await page.locator('#map-view').isVisible(), true);
        // The thumbnail of an open sheet closes it again.
        await clickPin(page, '台灣 · 台北市'); await page.waitForSelector('#region-sheet.open');
        await page.waitForTimeout(500);
        await clickPin(page, '台灣 · 台北市');
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a double click on a close button closes that one layer and reaches nothing behind it', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open');
        await page.locator('#region-grid .thumb').first().click(); await page.waitForSelector('#detail.open');
        await page.waitForTimeout(400);
        await page.locator('#detail-close').dblclick();
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        await page.waitForTimeout(700);
        assert.equal(await page.locator('#detail').isHidden(), true, 'the second click opened no other photo');
        assert.equal(await page.locator('#region-sheet').isVisible(), true, 'the second click did not close the region sheet');
        assert.deepEqual((await saved(page)).layers, [{ t: 'region', keys: ['TW/KHH'] }]);
        await page.locator('#region-close').dblclick();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        await page.waitForTimeout(700);
        assert.deepEqual((await saved(page)).layers, []);
        assert.equal(await page.locator('#map-view').isVisible(), true);
        assert.equal(await page.locator('#region-sheet').isHidden(), true, 'the second click opened no other region');
        assert.equal(new URL(page.url()).pathname, '/AiHankApps/stray-map/');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a second tap just after closing a photo does not land on the photo behind the close button', async () => {
    const { context, page, errors } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.evaluate(() => window.scrollTo(0, 700)); await page.waitForTimeout(300);
        const openNinth = async () => { await page.evaluate(() => document.querySelector('#cards .card:nth-child(9)').click()); await page.waitForSelector('#detail.open'); await page.waitForTimeout(400); };
        await openNinth();
        const box = await page.locator('#detail-close').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        // Put a photo tile exactly behind where the close button will be.
        const behind = await page.evaluate(([px, py]) => { for (let i = 0; i < 12; i++) { if (document.elementFromPoint(px, py)?.closest('.card')) return true; window.scrollBy(0, 30); } return false; }, [x, y]);
        assert.equal(behind, true, 'a tile lies behind the close button');
        await page.waitForTimeout(300);
        await openNinth();
        // Two taps on the same spot, a little apart: the second arrives while the sheet is fading.
        await page.mouse.click(x, y); await page.waitForTimeout(120); await page.mouse.click(x, y);
        await page.waitForTimeout(900);
        assert.equal(await page.locator('#detail').isHidden(), true, 'the second tap did not open the photo that was behind the button');
        assert.deepEqual((await saved(page)).layers, []);
        assert.equal(await page.locator('#list-view').isVisible(), true);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a photo opened while the last one is still fading starts at its top, with focus inside', async () => {
    const { context, page } = await open({ height: 520 });
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#cards .card >> nth=1').click(); await page.waitForSelector('#detail.open'); await page.waitForTimeout(400);
        await page.evaluate(() => { document.querySelector('#detail .sheet-body').scrollTop = 200; });
        assert.ok(await page.evaluate(() => document.querySelector('#detail .sheet-body').scrollTop) > 100, 'in this short window the photo sheet scrolls');
        // Close it, and open another inside the 300 ms the first takes to fade.
        await page.evaluate(async () => {
            document.getElementById('detail-close').click();
            await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
            await new Promise(resolve => setTimeout(resolve, 30));
            document.querySelector('#cards .card:nth-child(3)').click();
        });
        await page.waitForSelector('#detail.open');
        assert.equal(await page.evaluate(() => document.querySelector('#detail .sheet-body').scrollTop), 0);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'detail-close');
        await page.waitForTimeout(500);
        assert.equal(await page.locator('#detail').isVisible(), true, 'the earlier fade does not hide the new photo');
    } finally { await context.close(); }
});

test('when the browser refuses a history entry, no layer opens without one, and the page keeps working', async () => {
    const { context, page, errors } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.evaluate(() => { window.realPush = history.pushState; history.pushState = () => { throw new DOMException('too many calls', 'SecurityError'); }; });
        await page.locator('#cards .card >> nth=3').click();
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#detail').isHidden(), true, 'a photo with no step behind it would trap Back');
        assert.deepEqual((await saved(page)).layers, []);
        await page.locator('#show-map').click(); await page.waitForTimeout(300);
        assert.equal(await page.locator('#list-view').isVisible(), true, 'the view does not change without a step either');
        await page.evaluate(() => { history.pushState = window.realPush; });
        await page.locator('#cards .card >> nth=3').click(); await page.waitForSelector('#detail.open');
        await page.goBack(); await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.equal(await page.locator('#list-view').isVisible(), true);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('closing a sheet keeps the search and the filter chosen while it was open', async () => {
    const { context, page } = await open({ width: 1280, height: 800 });
    try {
        await page.waitForSelector('.pin');
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open');
        await page.locator('#kinds .chip', { hasText: '狗' }).click();
        assert.match(await text(page, '#status'), /^符合 62 隻（共 123 隻）/);
        assert.equal(await text(page, '#region-title'), '台灣 · 高雄市 · 0 隻');
        assert.equal(await text(page, '#region-grid'), '沒有符合的動物。');
        await page.locator('#search').fill('taipei');
        await page.locator('#region-close').click();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.equal(await page.locator('#kinds .chip[aria-pressed="true"]').innerText(), '🐶 狗', 'the filter was not taken back');
        assert.equal(await page.locator('#search').inputValue(), 'taipei');
        assert.match(await text(page, '#status'), /^符合 50 隻（共 123 隻）/);
        assert.deepEqual((await saved(page)).filters, { search: 'taipei', region: '', kind: 'DOG' });
    } finally { await context.close(); }
});

test('touch: a tap on a thumbnail, on a photo and outside the photo each do one thing', async () => {
    const { context, page, errors } = await open({ touch: true });
    try {
        await page.waitForSelector('.pin');
        await page.locator('.pin[aria-label^="台灣 · 高雄市"]').tap();
        await page.waitForSelector('#region-sheet.open');
        await page.waitForTimeout(400);
        await page.locator('#region-grid .thumb').first().tap();
        await page.waitForSelector('#detail.open');
        await page.waitForTimeout(400);
        const top = (await page.locator('#detail .detail').boundingBox()).y;
        assert.ok(top > 24, 'there is a dimmed strip above the photo sheet to tap');
        await page.touchscreen.tap(195, Math.floor(top / 2));
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.equal(await page.locator('#region-sheet').isVisible(), true);
        // Back among the photos, the one just looked at stays marked, with the line to where it is on the map.
        assert.equal(await page.locator('#region-grid .thumb').first().evaluate(node => node.classList.contains('pointed')), true);
        assert.equal(await page.locator('#region-line').evaluate(node => node.classList.contains('on')), true, 'the line shows');
        await page.locator('#region-close').tap();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('list: photo first, place names a person can read, no technical text, and rows appear as you scroll', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click();
        await page.waitForSelector('#cards .card'); await listSettled(page);
        assert.equal(await page.locator('#cards .card').count(), 30);
        const first = await text(page, '#cards .card >> nth=0');
        assert.match(first, /🐶 狗\s+台灣 · 新北市/);
        const all = await text(page, '#cards');
        assert.doesNotMatch(all, /photo_|\d{4}-\d{2}-\d{2}T|TW-NWT|Synthetic|REF-/);
        assert.equal(await page.locator('#cards .card >> nth=0').getAttribute('aria-label'), '狗 · 台灣 · 新北市，查看照片與資料');
        const box = await page.locator('#cards .card .photo >> nth=0').boundingBox();
        assert.ok(Math.abs(box.width / box.height - 1 / 1.02) < 0.05, 'near-square photo');
        // At most 30 more each time the end of the list comes into view.
        for (const wanted of [60, 90, 120, 123]) {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.waitForFunction(count => document.querySelectorAll('#cards .card').length === count, wanted);
        }
        await noOverflow(page, 'list 390');
    } finally { await context.close(); }
});

test('list: a scroll bar held at the bottom gets every row, not only the first ones', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card'); await listSettled(page);
        // To the end again in the very moment rows are added, before the browser has looked where the end is now.
        await page.evaluate(() => { const down = () => window.scrollTo(0, document.documentElement.scrollHeight); new MutationObserver(down).observe(document.getElementById('cards'), { childList: true }); down(); });
        await until(async () => await page.locator('#cards .card').count() === 123, 'all of them');
    } finally { await context.close(); }
});
test('a region sheet shows its photos 30 at a time, more as it is scrolled', async () => {
    const { context, page } = await open();
    try {
        await page.waitForSelector('.pin');
        await zoomUntilApart(page);
        await clickPin(page, '台灣 · 新北市'); await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '台灣 · 新北市 · 60 隻');
        assert.equal(await page.locator('#region-grid .thumb').count(), 30);
        await page.evaluate(() => { const body = document.getElementById('region-body'); body.scrollTop = body.scrollHeight; });
        await page.waitForFunction(() => document.querySelectorAll('#region-grid .thumb').length === 60);
    } finally { await context.close(); }
});

test('photos come straight from Flickr; a card without a Flickr copy, or with an address that is not Flickr\'s, uses the old one', async () => {
    const original = state.cards;
    const rendition = (index, suffix) => `${FLICKR}/65535/${9000 + index}_0a1b2c3d4e${suffix}.jpg`;
    state.cards = original.map((card, index) => {
        if (index === 4) return card;   // saved before the move: its photo has no Flickr copy yet
        const flickr = index === 3
            ? { url: 'https://evil.example/65535/1_0a1b2c3d4e_b.jpg', thumbnailUrl: `${FLICKR}.evil.example/65535/1_0a1b2c3d4e.jpg`, pageUrl: 'https://www.flickr.com/photos/x/1' }
            : { url: rendition(index, '_b'), thumbnailUrl: rendition(index, ''), pageUrl: `https://www.flickr.com/photos/12345678@N01/${9000 + index}` };
        return { ...card, photo: { ...card.photo, flickr } };
    });
    const { context, page, photos, flickr, errors } = await open();
    const source = nth => page.locator(`#cards .card:nth-child(${nth}) img`).getAttribute('src');
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await until(async () => (await source(5)) !== null, 'the photos in view are asked for');
        assert.equal(await source(1), rendition(0, ''));
        assert.equal(await source(4), `${MEDIA}/external-intake/v1/photo-media/${id(4)}`);
        assert.equal(await source(5), `${MEDIA}/external-intake/v1/photo-media/${id(5)}`);
        // The photo sheet shows the larger rendition.
        await page.locator('#cards .card >> nth=0').click(); await page.waitForSelector('#detail.open');
        await until(async () => (await page.locator('#detail-photo img').getAttribute('src')) !== null, 'the open photo is asked for');
        assert.equal(await page.locator('#detail-photo img').getAttribute('src'), rendition(0, '_b'));
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.ok(flickr.length > 0 && flickr.every(url => /^https:\/\/live\.staticflickr\.com\/65535\/\d+_0a1b2c3d4e(_b)?\.jpg$/.test(url)), JSON.stringify(flickr));
        assert.deepEqual([...new Set(photos)].sort(), [id(4), id(5)].map(n => `${MEDIA}/external-intake/v1/photo-media/${n}`),
            'only the two cards without a usable Flickr copy ask the Stray Map API');
        assert.deepEqual(errors, []);
    } finally { state.cards = original; await context.close(); }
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
        assert.ok(options.includes('新北市') && options.includes('美國 · Washington') && options.includes('日本'), options.join());
        assert.deepEqual(options.filter(option => option.startsWith('法國')).sort(), ['法國 · Île-de-France', '法國（其他地區）'].sort(), 'the unnamed French region is one entry, and it is not called all of France');
        assert.ok(!options.some(option => /[A-Z]{2}-/.test(option)), 'no raw region codes');
    } finally { await context.close(); }
});

test('two spellings of one region are one region', async () => {
    const original = state.cards;
    const place = (card, regionCode) => ({ ...card, location: { ...card.location, regionCode } });
    state.cards = makeCards().map((card, index) => index === 100 ? place(card, 'FR-974') : index === 101 ? place(card, 'FR-RE') : card);
    const { context, page } = await open();
    try {
        await page.waitForSelector('.pin');
        const options = await page.locator('#region option').allInnerTexts();
        assert.equal(options.filter(option => option.includes('La Réunion')).length, 1, options.join());
        await page.locator('#region').selectOption({ label: '法國 · La Réunion' });
        assert.match(await text(page, '#status'), /^符合 2 隻（共 123 隻）/);
        assert.ok((await pins(page)).some(pin => pin.label === '法國 · La Réunion，2 隻，查看照片'), JSON.stringify(await pins(page)));
    } finally { state.cards = original; await context.close(); }
});

test('a refresh keeps photos already on screen, drops withdrawn cards, and an open photo says it was removed', async () => {
    const original = state.cards;
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click();
        await page.waitForSelector('#cards .card img');
        await page.evaluate(() => { document.querySelector('#cards .card:nth-child(2) img').dataset.kept = 'yes'; });
        // The source corrects the second card's region. The new words appear on the same tile, around the same photo element.
        const corrected = original.map((card, index) => index === 1 ? { ...card, location: { ...card.location, regionCode: 'TW-TPE' } } : card);
        state.cards = corrected;
        let calls = state.calls;
        await refresh(page);
        await page.waitForFunction(() => /台北市/.test(document.querySelector('#cards .card:nth-child(2)').textContent));
        assert.ok(state.calls > calls, 'the cards were read again');
        assert.equal(await page.evaluate(() => document.querySelector('#cards .card:nth-child(2) img').dataset.kept), 'yes', 'the same photo element stays in place');
        await page.locator('#cards .card >> nth=2').click(); await page.waitForSelector('#detail.open');
        state.cards = corrected.filter((_card, index) => index !== 2);
        calls = state.calls;
        await refresh(page);
        await page.waitForFunction(() => !document.getElementById('detail-removed').hidden);
        assert.ok(state.calls > calls, 'it was a read from the source that said the card is gone');
        assert.equal(await text(page, '#detail-removed'), '這則已不在目前的公開清單中。');
        assert.equal(await page.locator('#detail-photo img').count(), 0, 'a withdrawn photo leaves the screen');
        assert.match(await text(page, '#status'), /^協尋照片 122 隻/);
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.equal(await page.locator(`#cards .card[data-id="${id(3)}"]`).count(), 0, 'the withdrawn card left the list');
        assert.equal(await page.locator('#cards .card').count(), 30);
    } finally { state.cards = original; await context.close(); }
});

test('a photo is called removed only after a read says so; while the connection is down its sheet says so and can be closed, then shows the photo', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#cards .card >> nth=4').click(); await page.waitForSelector('#detail.open');
        // The same tab opened again later: nothing remembered, and the connection is down.
        await page.evaluate(() => sessionStorage.clear());
        state.down = true;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => /連不上/.test(document.getElementById('status').textContent));
        // The layer the history entry stands for is on screen, so Back and the close button have something to close.
        assert.equal(await page.locator('#detail').isVisible(), true);
        assert.match(await text(page, '#detail-removed'), /^\d{2}:\d{2} 起連不上，會自動重新讀取$/);
        assert.doesNotMatch(await page.locator('body').innerText(), /已不在目前的公開清單/);
        assert.equal(await page.locator('#detail-photo img').count(), 0);
        state.down = false;
        await page.waitForFunction(() => !document.getElementById('detail-content').hidden, null, { timeout: 20000 });
        assert.equal(await page.locator('#detail-removed').isHidden(), true);
        assert.equal(await text(page, '#detail-title'), '🐶 狗 · 拾獲');
        await page.locator('#detail-close').click();
        await page.waitForFunction(() => document.getElementById('detail').hidden);
        assert.equal(await page.locator('#cards .card').count(), 30);
    } finally { state.down = false; await context.close(); }
});

test('a photo that slips beyond the pages read is looked for further down, not called removed', async () => {
    const original = state.cards, all = manyCards(1150);
    state.cards = all;
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#cards .card >> nth=5').click(); await page.waitForSelector('#detail.open');
        // From here on, keep every notice the photo sheet ever shows in place of the photo.
        await page.evaluate(() => {
            window.notices = [];
            new MutationObserver(() => { const node = document.getElementById('detail-removed'); if (!node.hidden) window.notices.push(node.textContent); })
                .observe(document.getElementById('detail'), { subtree: true, childList: true, attributes: true, characterData: true });
        });
        // 1,100 newer animals arrive in front of it: it is now on the sixth page, beyond the five usually read.
        state.cards = [...manyCards(2250).slice(1150), ...all];
        let calls = state.calls;
        await refresh(page);
        await until(() => state.calls >= calls + 6, 'the page read on past its usual five pages to find the open photo');
        await page.waitForTimeout(600);
        assert.deepEqual(await page.evaluate(() => window.notices), [], 'the photo was never replaced by a notice');
        assert.equal(await page.locator('#detail-photo img').count(), 1);
        assert.equal(await page.locator('#detail-content').isVisible(), true);
        // When the source really drops it, a read of every page says so.
        state.cards = state.cards.filter(card => card.id !== id(6));
        calls = state.calls;
        await refresh(page);
        await page.waitForFunction(() => !document.getElementById('detail-removed').hidden && document.getElementById('detail-removed').textContent === '這則已不在目前的公開清單中。', null, { timeout: 20000 });
        assert.ok(state.calls >= calls + 12, 'every page was read before saying so');
    } finally { state.cards = original; await context.close(); }
});

test('with the connection down past the cards\' time limit, photos leave the screen but nothing is called removed or empty; they return by themselves', async () => {
    const original = state.cards;
    state.cards = makeCards().map(card => ({ ...card, visibleUntil: new Date(Date.now() + 9000).toISOString() }));
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        await page.locator('#cards .card >> nth=12').click(); await page.waitForSelector('#detail.open');
        state.down = true; await refresh(page);
        // Every card runs out of time while nothing can be read.
        await page.waitForFunction(() => document.querySelectorAll('#cards .card').length === 0, null, { timeout: 30000 });
        assert.match(await text(page, '#status'), /^\d{2}:\d{2} 起連不上，會自動重新讀取$/, 'no count is claimed');
        assert.equal(await page.locator('#empty').isHidden(), true, 'the list does not claim there are no animals');
        assert.match(await text(page, '#detail-removed'), /^\d{2}:\d{2} 起連不上，會自動重新讀取$/);
        assert.equal(await page.locator('#detail-photo img').count(), 0, 'a photo past its time is not kept on screen');
        assert.doesNotMatch(await page.locator('body').innerText(), /已不在目前的公開清單|目前沒有公開的動物照片/);
        state.cards = makeCards(); state.down = false;
        await refresh(page);   // the network is back
        await page.waitForFunction(() => !document.getElementById('detail-content').hidden && document.querySelector('#detail-photo img'), null, { timeout: 20000 });
        assert.equal(await text(page, '#detail-title'), '🐶 狗 · 拾獲');
        assert.match(await text(page, '#status'), /^協尋照片 123 隻/);
    } finally { state.cards = original; state.down = false; await context.close(); }
});

test('an earlier photo whose request fails late does not wipe the photo now on screen', async () => {
    const hold = gate();
    const { context, page, net } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        // Card 28 is far down the first 30, so only its own sheet asks for its photo; that request hangs, then fails.
        net.holdPhoto = { id: id(28), until: hold.until };
        await page.evaluate(wanted => document.querySelector(`#cards .card[data-id="${wanted}"]`).click(), id(28));
        await page.waitForSelector('#detail.open');
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        await page.locator('#cards .card >> nth=2').click(); await page.waitForSelector('#detail.open');
        await page.waitForFunction(() => { const img = document.querySelector('#detail-photo img'); return img && img.complete && img.naturalWidth > 0; });
        hold.release();
        await page.waitForTimeout(800);
        assert.equal(await page.locator('#detail-photo img').evaluate(img => img.complete && img.naturalWidth > 0), true);
        assert.equal(await page.locator('#detail-photo.missing').count(), 0);
    } finally { hold.release(); await context.close(); }
});

test('a read that hangs is given up after fifteen seconds and tried again', async () => {
    const { context, page, net } = await open();
    try {
        net.holdCards = new Promise(() => {});   // the next read gets no answer at all
        await refresh(page);
        await page.waitForTimeout(8000);
        assert.doesNotMatch(await text(page, '#status'), /連不上/, 'not yet: a slow answer is still an answer');
        await page.waitForFunction(() => /連不上/.test(document.getElementById('status').textContent), null, { timeout: 12000 });
        net.holdCards = null;
        await page.waitForFunction(() => /更新$/.test(document.getElementById('status').textContent), null, { timeout: 15000 });
        assert.match(await text(page, '#status'), /^協尋照片 123 隻/);
    } finally { await context.close(); }
});

test('a mistake while drawing is not reported as a lost connection, and reading goes on', async () => {
    const { context, page, errors } = await open();
    try {
        await page.waitForSelector('.pin');
        await page.evaluate(() => {
            window.realFormat = Object.getOwnPropertyDescriptor(Intl.NumberFormat.prototype, 'format');
            Object.defineProperty(Intl.NumberFormat.prototype, 'format', { configurable: true, get() { throw new Error('synthetic drawing fault'); } });
        });
        let calls = state.calls;
        await refresh(page);
        await until(() => state.calls > calls, 'the read still happened');
        await page.waitForTimeout(500);
        assert.doesNotMatch(await text(page, '#status'), /連不上/);
        await page.evaluate(() => { Object.defineProperty(Intl.NumberFormat.prototype, 'format', window.realFormat); });
        calls = state.calls;
        await refresh(page);
        await until(() => state.calls > calls, 'and the next read happens too');
        await page.waitForFunction(() => /^協尋照片 123 隻 · \d{2}:\d{2} 更新$/.test(document.getElementById('status').textContent));
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a card whose time is up leaves by itself, without waiting for the next read', async () => {
    const original = state.cards;
    state.cards = makeCards(); state.cards[100].visibleUntil = new Date(Date.now() + 8000).toISOString();
    const { context, page } = await open();
    try {
        assert.match(await text(page, '#status'), /^協尋照片 123 隻/);
        const calls = state.calls;
        await page.waitForFunction(() => /^協尋照片 122 隻/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
        assert.equal(state.calls, calls, 'no read was needed for it to go');
    } finally { state.cards = original; await context.close(); }
});

test('a device clock that is days off does not hide the cards: their time limit follows the server clock', async () => {
    const shift = {
        script: offset => {
            const Real = Date;
            class Shifted extends Real { constructor(...args) { if (args.length) super(...args); else super(Real.now() + offset); } static now() { return Real.now() + offset; } }
            window.Date = Shifted;
        },
        arg: 2 * 86400000,
    };
    const { context, page, errors } = await open({ init: shift });
    try {
        assert.equal(await page.evaluate(() => Date.now() - performance.timeOrigin > 86400000), true, 'the page really sees a clock two days ahead');
        assert.match(await text(page, '#status'), /^協尋照片 123 隻/);
        await page.waitForSelector('.pin');
        assert.equal((await pins(page)).reduce((sum, pin) => sum + pin.count, 0), 122);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('more than a thousand cards: a thousand at first, the rest as the list is scrolled, and a filter reads them all', async () => {
    const original = state.cards;
    state.cards = manyCards(1150);
    const scrollUntil = (page, wanted) => page.evaluate(async total => {
        for (let i = 0; i < 160 && document.querySelectorAll('#cards .card').length < total; i++) {
            window.scrollTo(0, document.documentElement.scrollHeight); await new Promise(resolve => setTimeout(resolve, 150));
        }
        return document.querySelectorAll('#cards .card').length;
    }, wanted);
    try {
        let { context, page } = await open();
        try {
            assert.match(await text(page, '#status'), /^協尋照片 1,000 隻 · \d{2}:\d{2} 更新 · 還有更多$/);
            // A filter has to cover every card, so the remaining pages are read without being asked.
            await page.locator('#kinds .chip', { hasText: '貓' }).click();
            await page.waitForFunction(() => /^符合 575 隻（共 1,150 隻）/.test(document.getElementById('status').textContent));
            assert.doesNotMatch(await text(page, '#status'), /還有更多/);
            // With the filter off, the page goes back to reading only as much as the visitor asked for.
            await page.locator('#kinds .chip', { hasText: '全部' }).click();
            await refresh(page);
            await page.waitForFunction(() => /^協尋照片 1,000 隻 · .*還有更多$/.test(document.getElementById('status').textContent));
            // Scrolling to the end of the list brings in the rest.
            await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
            assert.equal(await scrollUntil(page, 1150), 1150);
            assert.match(await text(page, '#status'), /^協尋照片 1,150 隻 · \d{2}:\d{2} 更新$/);
        } finally { await context.close(); }

        // Cards a filter brought in, then scrolled deep into: that is asking for them, so later reads keep bringing that many.
        ({ context, page } = await open());
        try {
            await page.locator('#kinds .chip', { hasText: '貓' }).click();
            await page.waitForFunction(() => /^符合 575 隻（共 1,150 隻）/.test(document.getElementById('status').textContent));
            await page.locator('#kinds .chip', { hasText: '全部' }).click();
            await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
            const shown = await scrollUntil(page, 1020);
            assert.ok(shown >= 1020 && shown < 1150, `stopped part way down the list, at ${shown}`);
            const calls = state.calls;
            await refresh(page);
            await until(() => state.calls >= calls + 6, 'the next read brought six pages, enough for the cards scrolled to');
            await page.waitForTimeout(500);
            assert.match(await text(page, '#status'), /^協尋照片 1,150 隻 · \d{2}:\d{2} 更新$/);
            assert.ok(await page.locator('#cards .card').count() >= 1020);
        } finally { await context.close(); }
    } finally { state.cards = original; }
});

test('an outage keeps current cards, says since when, and the page reads again by itself', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        state.down = true; await refresh(page);
        await until(async () => /^協尋照片 123 隻 · \d{2}:\d{2} 起連不上，會自動重新讀取$/.test(await text(page, '#status')), 'the cards are kept, and since when they could not be read');
        assert.doesNotMatch(await text(page, 'body'), /重試|稍後再試|再試一次/);
        assert.equal(await page.locator('#cards .card').count(), 30);
        // A photo that is still listed is shown as usual; nothing calls it removed because the connection is down.
        await page.locator('#cards .card >> nth=5').click(); await page.waitForSelector('#detail.open');
        assert.equal(await page.locator('#detail-removed').isHidden(), true);
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        state.down = false;
        await page.waitForFunction(() => /更新$/.test(document.getElementById('status').textContent), null, { timeout: 15000 });
    } finally { state.down = false; await context.close(); }
});

test('a visit to Settings and back restores the view, the filter and the scroll position', async () => {
    const { context, page } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card'); await listSettled(page);
        await page.locator('#kinds .chip', { hasText: '狗' }).click(); await listSettled(page);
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
        // Back to the map from the list: the map view is where it was left, not scrolled to wherever the list was.
        await page.goBack();
        await page.waitForFunction(() => !document.getElementById('map-view').hidden);
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.scrollY), 0);
    } finally { await context.close(); }
});

test('a visit to Settings and back from the map restores the open region and where the visitor moved the map', async () => {
    const { context, page } = await open();
    try {
        await page.waitForSelector('.pin');
        await page.locator('.leaflet-control-zoom-in').click(); await page.waitForTimeout(700);
        await clickPin(page, '高雄市'); await page.waitForSelector('#region-sheet.open');
        const before = await saved(page);
        assert.equal(typeof before.view.zoom, 'number');
        await page.locator('#settings-link').click();
        await page.waitForSelector('.sm-settings');
        await page.locator('.sm-back').click();
        await page.waitForSelector('#region-sheet.open');
        assert.equal(await text(page, '#region-title'), '台灣 · 高雄市 · 20 隻');
        const after = await saved(page);
        assert.equal(after.view.zoom, before.view.zoom);
        assert.ok(Math.abs(after.view.lat - before.view.lat) < 0.01 && Math.abs(after.view.lng - before.view.lng) < 0.01, JSON.stringify([before.view, after.view]));
        assert.equal(await page.locator('.pin[aria-expanded="true"]').count(), 1);
        // The sheet is still one step on top of the map: closing it shows the map, not Settings.
        await page.locator('#region-close').click();
        await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        assert.equal(await page.locator('#map-view').isVisible(), true);
        assert.equal(new URL(page.url()).pathname, '/AiHankApps/stray-map/');
    } finally { await context.close(); }
});

test('a saved list position is not applied to the map when the visitor goes Back before the cards arrive', async () => {
    const { context, page, net } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card'); await listSettled(page);
        await page.evaluate(() => window.scrollTo(0, 900)); await page.waitForTimeout(400);
        // The same tab loaded again with nothing remembered and a slow first read.
        await page.evaluate(() => sessionStorage.clear());
        const cards = gate(); net.holdCards = cards.until;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.getElementById('show-list').getAttribute('aria-pressed') === 'true');
        await page.goBack();   // to the map, while the list's cards are still on their way
        await page.waitForFunction(() => !document.getElementById('map-view').hidden);
        net.holdCards = null; cards.release();
        await page.waitForFunction(() => /\d+ 隻/.test(document.getElementById('status').textContent));
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => window.scrollY), 0, 'the map stays where the map was left');
        // Forward to the list again: now it has its cards and is put back where it was.
        await page.goForward();
        await page.waitForFunction(() => Math.abs(window.scrollY - 900) < 4);
    } finally { await context.close(); }
});

test('when the map cannot be loaded, the list that takes over is where the visitor last left the list', async () => {
    const { context, page, net } = await open();
    try {
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card'); await listSettled(page);
        await page.evaluate(() => window.scrollTo(0, 900)); await page.waitForTimeout(400);
        // Back to the map with Back, which leaves the list where it is (reaching for the Map button would scroll it).
        await page.goBack(); await page.waitForFunction(() => !document.getElementById('map-view').hidden); await page.waitForTimeout(400);
        assert.equal((await saved(page)).listY, 900);
        net.leaflet = false;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => /無法載入/.test(document.getElementById('status').textContent));
        assert.equal(await page.locator('#list-view').isVisible(), true);
        await page.waitForFunction(() => Math.abs(window.scrollY - 900) < 4);
        await page.evaluate(() => window.scrollTo(0, 950)); await page.waitForTimeout(500);
        assert.equal((await saved(page)).listY, 950, 'and scrolling the list from there is remembered as the list\'s position');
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
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        // Cards 2 to 10 each carry one disguised or unsafe link as their source, claim, photo credit and licence link.
        for (let index = 1; index <= HOSTILE_LINKS.length; index++) {
            await page.locator(`#cards .card >> nth=${index}`).click(); await page.waitForSelector('#detail.open');
            assert.equal(await page.locator('#detail a[href]').count(), 0, `no link for ${HOSTILE_LINKS[index - 1]}`);
            await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        }
        // The next card has ordinary links, so the check above was not passing for want of links.
        await page.locator(`#cards .card >> nth=${HOSTILE_LINKS.length + 1}`).click(); await page.waitForSelector('#detail.open');
        assert.equal(await page.locator('#detail-actions a').count(), 2);
    } finally { await context.close(); }
});

test('language: labels, counts, dates and place names follow the chosen language', async () => {
    const { context, page } = await open({ locale: 'en-US' });
    try {
        await page.waitForSelector('.pin');
        assert.match(await text(page, '#status'), /^Photos: 123 animals · Updated \d{2}:\d{2}$/);
        // One animal is "1 animal".
        assert.equal(await text(page, '#map-extra'), '1 animal cannot be placed on the map. Switch to the list to see every photo.');
        assert.ok((await pins(page)).some(pin => pin.label === 'Japan: 1 animal, view photos'));
        assert.ok((await pins(page)).some(pin => pin.label === '80 animals in 2 regions, view photos'));
        await page.locator('#show-list').click(); await page.waitForSelector('#cards .card');
        assert.match(await text(page, '#cards .card >> nth=0'), /🐶 Dog\s+Taiwan · New Taipei City/);
        await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hans'));
        assert.match(await text(page, '#cards .card >> nth=0'), /🐶 狗\s+台湾 · 新北市/);
        await page.evaluate(() => window.StrayMapLanguage.setLocale('ja'));
        assert.match(await text(page, '#status'), /^公開写真 123匹/);
        assert.equal(await page.title(), '動物マップ｜迷子・保護動物の写真');
        // Thai writes the same calendar year as every other language, not the Buddhist-era one.
        await page.evaluate(() => window.StrayMapLanguage.setLocale('th'));
        await page.locator(`#cards .card >> nth=${HOSTILE_LINKS.length + 1}`).click(); await page.waitForSelector('#detail.open');
        const year = new Date().getFullYear(), verify = await page.locator('#detail-verify').textContent();
        assert.ok(verify.includes(String(year)) && !verify.includes(String(year + 543)), verify);
        await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('detail').hidden);
        for (const lang of ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id']) {
            await page.evaluate(value => window.StrayMapLanguage.setLocale(value), lang);
            await noOverflow(page, `list ${lang}`);
        }
    } finally { await context.close(); }
});

test('photos: only those in view are requested, and reopening a region, changing language or a new count asks for none again', async () => {
    const original = state.cards;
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
        // One Kaohsiung animal fewer: the number on its thumbnail changes and its picture is not fetched again.
        await page.locator('#region-close').click(); await page.waitForFunction(() => document.getElementById('region-sheet').hidden);
        await page.waitForTimeout(400);
        const beforeCount = photos.length;
        state.cards = original.filter((_card, index) => index !== 85);
        await refresh(page);
        await page.waitForFunction(() => [...document.querySelectorAll('.pin')].some(pin => pin.getAttribute('aria-label').startsWith('Taiwan · Kaohsiung City: 19 animals')));
        await page.waitForTimeout(400);
        assert.equal(photos.length, beforeCount, 'the thumbnail kept its photo');
    } finally { state.cards = original; await context.close(); }
});

test('without the map library the page says so and the list still works; once the library can be reached the map is offered again', async () => {
    const { context, page, net } = await open({ leaflet: false });
    try {
        await page.waitForFunction(() => /無法載入/.test(document.getElementById('status').textContent));
        assert.match(await text(page, '#status'), /^協尋照片 123 隻 · \d{2}:\d{2} 更新 · 地圖目前無法載入。$/);
        assert.equal(await page.locator('#list-view').isVisible(), true);
        assert.equal(await page.locator('#show-map').isDisabled(), true);
        assert.equal(await page.locator('#cards .card').count(), 30);
        assert.doesNotMatch(await text(page, 'body'), /重試|稍後再試|再試一次/);
        net.leaflet = true;   // the page asks again by itself; the visitor does nothing
        await page.waitForSelector('#show-map:not([disabled])', { timeout: 20000 });
        assert.doesNotMatch(await text(page, '#status'), /無法載入/);
        assert.equal(await page.locator('#list-view').isVisible(), true, 'the visitor is left on the list they were reading');
        await page.locator('#show-map').click();
        await page.waitForSelector('.pin');
        assert.equal((await pins(page)).reduce((sum, pin) => sum + pin.count, 0), 122);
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

test('five kinds of animal: the filter row fits at phone, tablet and desktop widths in every language', async () => {
    const original = state.cards, kinds = ['DOG', 'CAT', 'BIRD', 'RABBIT', 'OTHER'];
    state.cards = makeCards().map((card, index) => ({ ...card, animalKind: kinds[index % kinds.length] }));
    try {
        for (const width of [390, 768, 1024, 1280]) {
            const { context, page } = await open({ width, height: 800 });
            try {
                assert.equal(await page.locator('#kinds .chip').count(), 6);
                for (const lang of ['zh-Hant', 'en', 'ja', 'ko', 'th', 'vi', 'id']) {
                    await page.evaluate(value => window.StrayMapLanguage.setLocale(value), lang);
                    await noOverflow(page, `five kinds ${width} ${lang}`);
                    const fields = await page.locator('.search, .region-filter').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().width)));
                    assert.ok(fields[0] >= 160 && fields[1] >= 96, `search and region keep a usable width at ${width} ${lang}: ${fields}`);
                    if (width < 768) continue;   // on a phone the kinds are one row that scrolls sideways
                    const chips = await page.locator('#kinds .chip').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.right)]; }));
                    assert.ok(chips.every(([left, right]) => left >= 0 && right <= width), `every kind is on screen at ${width} ${lang}: ${JSON.stringify(chips)}`);
                }
            } finally { await context.close(); }
        }
    } finally { state.cards = original; }
});

test('settings: language and feedback that sends itself again; no sponsorship that cannot be given', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
    try {
        const page = await context.newPage();
        const dialogs = []; page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.accept(); });
        await page.goto(`${base}/AiHankApps/stray-map-settings/`);
        await page.waitForSelector('.sm-settings');
        assert.deepEqual(await page.locator('.sm-settings h1, .sm-settings h2, .sm-settings .sm-heading').allInnerTexts(), ['設定', '語言', '已標註過的動物', '回饋與建議']);
        assert.doesNotMatch(await page.locator('body').innerText(), /贊助|資金|0 元/);
        assert.doesNotMatch(await text(page, 'body'), /待確認|重試|稍後再試/);
        await page.locator('#sm-feedback-message').fill('短');
        await page.locator('.sm-settings button[type=submit]').click();
        assert.match(await text(page, 'form [role=status]'), /請檢查內容長度/);
        assert.equal(state.feedback.length, 0, 'nothing is sent until the text is long enough');
        // The server rejects the first id as taken, then is briefly down, then accepts: all without the visitor doing anything.
        state.feedbackPlan = [409, 503];
        await page.locator('#sm-feedback-category').selectOption('feature');
        await page.locator('#sm-feedback-message').fill('合成測試：希望可以依照顏色篩選。');
        await page.locator('.sm-settings button[type=submit]').click();
        await page.waitForFunction(() => /已收到/.test(document.querySelector('form [role=status]').textContent), null, { timeout: 10000 });
        assert.equal(state.feedback.length, 3);
        assert.notEqual(state.feedback[0].id, state.feedback[1].id, 'a new id after the conflict');
        assert.equal(state.feedback[1].id, state.feedback[2].id, 'the same id when only the connection failed');
        assert.deepEqual([state.feedback[2].category, state.feedback[2].message], ['feature', '合成測試：希望可以依照顏色篩選。']);
        assert.equal(await page.locator('#sm-feedback-message').inputValue(), '');
        await page.locator('#sm-language').selectOption('en');
        assert.deepEqual(await page.locator('.sm-settings h1, .sm-settings h2').allInnerTexts(), ['Settings', 'Animals I marked', 'Feedback and suggestions']);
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
