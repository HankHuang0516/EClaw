'use strict';
// Browser checks for marking an animal from the Stray Map web page, as the App does: the real pages and the real
// bridge (backend/aihankapps-stray-map-app.js), with a stand-in for the App API that keeps its records in memory.
// Map tiles, photos, the place search and the downloaded photo addresses are answered here. Only Leaflet itself is
// read from its CDN, so these checks need network access to cdn.jsdelivr.net and a local Google Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const express = require('express');
const sharp = require('sharp');
const { chromium, webkit } = require('playwright');
const cardsBridge = require('../../aihankapps-stray-map-web');
const appBridge = require('../../aihankapps-stray-map-app');
const { setAiHankAppsCacheHeaders } = require('../../aihankapps-cache-policy');

const PUBLIC = path.resolve(__dirname, '../../public/AiHankApps');
const catalog = require(path.join(PUBLIC, 'stray-map-i18n/catalog.json'));
const zh = catalog['zh-Hant'];
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// STRAY_BROWSER=webkit runs the same checks on Playwright's WebKit, Safari's engine.
const ENGINE = process.env.STRAY_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const MEDIA = 'https://api-production-8bc1.up.railway.app';
const FLICKR = 'https://live.staticflickr.com/65535';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#9fbf9a"/></svg>';
const TERMS = { terms: '2026-09-14.1', guidelines: '2026-09-14.1' };
const SPOT = { latitude: 25.033964, longitude: 121.564468 };
const PHOTO_URL = 'https://photos.example/dog.jpg', PAGE_URL = 'https://photos.example/album.html';
const LANGUAGES = ['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id'];
let JPEG, PNG;

// ---- the App API, as far as the page uses it ----
let api, bridge = null, newBridge;
function reset() {
    bridge = null;
    api = { accepted: new Set(), accepts: [], animals: new Map(), creates: [], nearby: [], sightings: [], reports: [], uploads: new Map(), deletes: [],
        downloads: new Map(), plan: {}, log: [] };
}
const OTHER = randomUUID();
function seed(fields = {}) {
    const animal = { id: randomUUID(), type: 'cat', status: 'recently_seen', condition: 'normal', description: '橘色虎斑，很親人', reporterName: '路人', earTipped: null,
        sterilizationStatus: 'unknown', city: '臺北市', district: '信義區', lastSeenAt: new Date(Date.now() - 3600000).toISOString(), device: OTHER,
        photos: [], comments: [], latitude: SPOT.latitude, longitude: SPOT.longitude, ...fields };
    api.animals.set(animal.id, animal);
    return animal;
}
function acceptedDevice() { const device = randomUUID(); api.accepted.add(device); return device; }
const metres = (a, b) => {
    const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLng = (b.longitude - a.longitude) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(h));
};
const summary = animal => ({ id: animal.id, type: animal.type, status: animal.status, condition: animal.condition, latitude: animal.latitude, longitude: animal.longitude,
    lastSeenAt: animal.lastSeenAt, description: animal.description, city: animal.city, district: animal.district,
    photoUrl: animal.photos.find(photo => photo.status === 'approved')?.thumbnailUrl || null });
function detailOf(animal, device) {
    const mine = animal.sightings?.filter(item => item.device === device).map(item => item.at).sort().pop() || null;
    return { ...summary(animal), reporterName: animal.reporterName, earTipped: animal.earTipped, sterilizationStatus: animal.sterilizationStatus,
        sightingsCount: (animal.sightings?.length || 0) + 1, myLastSightedAt: mine, isMine: animal.device === device,
        photos: animal.photos.filter(photo => photo.status === 'approved' || photo.device === device)
            .map(photo => ({ id: photo.id, url: photo.url, thumbnailUrl: photo.thumbnailUrl, isMine: photo.device === device, moderationStatus: photo.status, sensitiveContent: false })),
        comments: animal.comments };
}
async function fakeApi(href, init = {}) {
    const url = new URL(href), method = init.method || 'GET', device = init.headers?.['x-device-id'] || null;
    const route = `${method} ${url.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`;
    api.log.push(route);
    const reply = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const planned = api.plan[route]?.shift();
    if (planned) return reply({ error: 'synthetic' }, planned);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const id = url.pathname.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0], animal = id ? api.animals.get(id) : null;
    const accepted = Boolean(device && api.accepted.has(device));
    const needTerms = () => reply({ error: 'terms_acceptance_required', termsVersion: TERMS.terms, guidelinesVersion: TERMS.guidelines }, 403);
    switch (route) {
        case 'GET /v1/terms': return reply(TERMS);
        case 'GET /v1/me/terms': return reply({ accepted, termsVersion: TERMS.terms, guidelinesVersion: TERMS.guidelines });
        case 'POST /v1/terms/accept':
            // As the App API does: an acceptance of terms that are no longer the current ones is refused.
            if (body.termsVersion !== TERMS.terms || body.guidelinesVersion !== TERMS.guidelines) return reply({ error: 'stale_terms_version', current: TERMS }, 409);
            api.accepts.push({ device, body }); api.accepted.add(device); return reply({ ok: true, acceptedAt: new Date().toISOString() });
        case 'GET /v1/animals': {
            const [west, south, east, north] = ['west', 'south', 'east', 'north'].map(key => Number(url.searchParams.get(key)));
            return reply([...api.animals.values()].filter(item => item.latitude >= south && item.latitude <= north && item.longitude >= west && item.longitude <= east).map(summary));
        }
        case 'GET /v1/animals/nearby': {
            const here = { latitude: Number(url.searchParams.get('latitude')), longitude: Number(url.searchParams.get('longitude')) };
            api.nearby.push({ ...here, type: url.searchParams.get('type'), radius: url.searchParams.get('radiusMeters') });
            return reply([...api.animals.values()].filter(item => item.type === url.searchParams.get('type') && metres(here, item) <= 50)
                .map(item => ({ ...summary(item), distanceMeters: metres(here, item) })));
        }
        case 'GET /v1/animals/:id': return animal ? reply(detailOf(animal, device)) : reply({ error: 'not_found' }, 404);
        case 'GET /v1/me/animals': return reply([...api.animals.values()].filter(item => item.device === device).map(summary));
        case 'POST /v1/animals': {
            if (!accepted) return needTerms();
            api.creates.push(body);
            // The App API keeps each run of spaces and line breaks as one space.
            const created = seed({ ...body, description: body.description.replace(/\s+/g, ' ').trim(), device, latitude: body.location.latitude, longitude: body.location.longitude, lastSeenAt: new Date().toISOString(),
                photos: body.photoUploadIds.map(upload => ({ id: upload, device, status: 'pending', url: `${FLICKR}/${upload}_b.jpg`, thumbnailUrl: `${FLICKR}/${upload}_q.jpg` })) });
            delete created.location; delete created.photoUploadIds;
            return reply({ id: created.id }, 201);
        }
        case 'DELETE /v1/animals/:id':
            if (!animal) return reply({ error: 'not_found' }, 404);
            if (animal.device !== device) return reply({ error: 'forbidden' }, 403);
            api.animals.delete(id); api.deletes.push(id);
            return new Response(null, { status: 204 });
        case 'POST /v1/animals/:id/sightings': {
            if (!animal) return reply({ error: 'not_found' }, 404);
            if (!accepted) return needTerms();
            const last = animal.sightings?.filter(item => item.device === device).map(item => Date.parse(item.at)).sort().pop();
            if (last && Date.now() - last < 600000) return reply({ error: 'sighting_cooldown', retryAfterSeconds: Math.ceil((last + 600000 - Date.now()) / 1000) }, 429);
            const sighting = { id: randomUUID(), device, location: body.location, photoUploadIds: body.photoUploadIds, at: new Date().toISOString() };
            (animal.sightings ||= []).push(sighting); api.sightings.push({ animal: id, ...sighting });
            return reply({ id: sighting.id }, 201);
        }
        case 'POST /v1/reports': {
            if (!accepted) return needTerms();
            const target = api.animals.get(body.targetId);
            if (target?.device === device) return reply({ error: 'cannot_report_own_content' }, 400);
            api.reports.push({ device, ...body });
            return reply({ id: randomUUID(), hiddenFromYou: true }, 201);
        }
        case 'POST /v1/uploads': {
            if (!accepted) return needTerms();
            const file = init.body.get('file');
            const upload = { id: randomUUID(), device, type: file.type, size: file.size };
            api.uploads.set(upload.id, upload);
            return reply({ id: upload.id, url: `${FLICKR}/${upload.id}_b.jpg`, thumbnailUrl: `${FLICKR}/${upload.id}_q.jpg`, moderationStatus: 'pending' }, 201);
        }
        default: return reply({ error: 'not_found' }, 404);
    }
}
// Photo addresses: one real photo, and a web page that is not one.
async function fakeDownload(address) {
    api.downloads.set(address, (api.downloads.get(address) || 0) + 1);
    if (address === PHOTO_URL) return { bytes: JPEG, type: 'image/jpeg' };
    throw Object.assign(new Error('not an image'), { code: 'URL_NOT_IMAGE' });
}

// Two photo cards in Taipei, so the photo-card part of the page has something to show.
function cards() {
    const soon = new Date(Date.now() + 10 * 60000).toISOString();
    return [1, 2].map(n => ({
        id: `photo_${n.toString(16).padStart(32, '0')}`, origin: 'EXTERNAL_PUBLIC_LEAD', type: 'FOUND', animalKind: n === 1 ? 'DOG' : 'CAT', title: `Synthetic title ${n}`,
        description: `Synthetic description ${n}`, locale: 'zh-TW', observation: { value: null, timeZone: null, precision: 'UNKNOWN' },
        location: { countryCode: 'TW', regionCode: 'TW-TPE', coordinates: null }, identifyingFeatures: [],
        caseStatus: { status: 'ACTIVE', checkedAt: new Date(Date.now() - 60000).toISOString() },
        source: { label: 'data.gov.tw', credit: null, url: 'https://data.gov.tw/dataset/85903', reference: `REF-${n}` },
        claim: { label: '查詢收容公告', url: 'https://www.pet.gov.tw/AnimalApp/AnnounceMent_Announce.aspx' }, mapMarkerEligible: false,
        photo: { url: `/external-intake/v1/photo-media/photo_${n.toString(16).padStart(32, '0')}`, credit: null, creditUrl: null, license: null, licenseUrl: null }, visibleUntil: soon,
    }));
}

let server, base, browser;
const origins = new Set();
before(async () => {
    JPEG = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#c08040' } }).jpeg().toBuffer();
    PNG = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#5070a0' } }).png().toBuffer();
    reset();
    const app = express();
    app.use(express.json());
    newBridge = () => appBridge.createRouter({ upstream: 'https://api.test', fetchImpl: fakeApi, download: fakeDownload, origins,
        visitorPerMinute: 0, freshMs: 0, sourcePerMinute: 100000, sourceBurst: 100000, indexOptions: { freshMs: 0, pauseMs: 0 } });
    // The bridge remembers every animal it has read, so each test, which starts with other animals, gets a new one.
    app.use('/api/aihankapps/stray-map/app', (req, res, next) => (bridge ||= newBridge())(req, res, next));
    app.use('/api/aihankapps/stray-map', cardsBridge.createRouter({
        fetchImpl: async () => new Response(JSON.stringify({ success: true, cards: cards(), nextCursor: null }), { headers: { 'content-type': 'application/json' } }),
        freshMs: 0, chainMs: 0, failedMs: 0, sourceBurst: Infinity, strangerBurst: Infinity, visitorPerMinute: 0 }));
    for (const dir of ['stray-map', 'stray-map-settings', 'stray-map-i18n']) app.use(`/AiHankApps/${dir}`, express.static(path.join(PUBLIC, dir), { etag: true, lastModified: true, setHeaders: setAiHankAppsCacheHeaders }));
    app.get(['/AiHankApps/', '/AiHankApps/guides/stray-map/'], (_req, res) => res.type('html').send('<!doctype html><title>stub</title>'));
    server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    base = `http://127.0.0.1:${server.address().port}`;
    origins.add(base);
    browser = ENGINE === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

async function open({ width = 390, height = 844, locale = 'zh-TW', geolocation = SPOT, device = null, page: where = '/AiHankApps/stray-map/' } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, locale, ...(geolocation ? { geolocation, permissions: ['geolocation'] } : {}) });
    const geocoder = [];
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === base || url.hostname === 'cdn.jsdelivr.net') return route.continue();
        if (url.hostname === 'tile.openstreetmap.org') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
        if (url.hostname === 'live.staticflickr.com') return route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPEG });
        if (url.origin === MEDIA) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
        if (url.hostname === 'nominatim.openstreetmap.org') {
            geocoder.push(url);
            const answer = url.pathname === '/reverse' ? { address: { city: '臺北市', borough: '信義區', suburb: '興雅', village: '興雅里', road: '信義路五段' } } : [{ lat: '25.0478', lon: '121.5170', display_name: '臺北車站, 中正區, 臺北市' }];
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
        }
        return route.abort();
    });
    if (device) await context.addInitScript(id => { try { localStorage.setItem('stray-map.device-id', id); } catch (_) { /* none */ } }, device);
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(String(error)));
    await page.goto(`${base}${where}`, { waitUntil: 'domcontentloaded' });
    return { context, page, errors, geocoder };
}
const until = async (check, message, timeout = 20000) => { const end = Date.now() + timeout; while (!(await check())) { if (Date.now() > end) assert.fail(message); await new Promise(resolve => setTimeout(resolve, 50)); } };
const mapReady = page => page.waitForFunction(() => Boolean(window.StrayMapMarks?.map()), null, { timeout: 30000 });
const moveTo = (page, spot) => page.evaluate(({ latitude, longitude }) => window.StrayMapMarks.moveMap(latitude, longitude), spot);
const textOf = locator => locator.innerText().then(value => value.trim());
const shown = (page, id) => page.locator(`#${id}`).waitFor({ state: 'visible', timeout: 20000 });
const gone = (page, id) => page.locator(`#${id}`).waitFor({ state: 'hidden', timeout: 20000 });
async function openForm(page) {
    await page.locator('#report-open-map').click();
    await shown(page, 'report-form');
    return page.locator('#report-form');
}

test('marking: the terms once, the form, a photo file and a photo address, the exact spot; the new record opens in place of the form', async () => {
    reset();
    const { context, page, errors, geocoder } = await open();
    try {
        await mapReady(page);
        await page.locator('#report-open-map').click();
        await shown(page, 'mark-consent');
        const consent = page.locator('#mark-consent');
        assert.equal(await textOf(consent.locator('h2')), zh.termsTitle);
        const agree = consent.locator('.mark-foot button.primary');
        assert.equal(await agree.isDisabled(), true, 'agreeing needs the age box first');
        await consent.locator('#mark-consent-age').check();
        await agree.click();
        await shown(page, 'report-form');
        await gone(page, 'mark-consent');
        assert.equal(api.accepts.length, 1);
        assert.deepEqual(api.accepts[0].body, { termsVersion: TERMS.terms, guidelinesVersion: TERMS.guidelines, ageConfirmed: true, userAgent: 'aihankapps-web' });
        const form = page.locator('#report-form');
        assert.equal(await textOf(form.locator('h2')), zh.addAnimal);

        await form.locator('label.report-choice:has(input[value="dog"])').click();
        await form.locator('#report-description').fill('黑色米克斯，左耳有缺口');
        await form.locator('input[type="file"]:not([capture])').setInputFiles({ name: 'dog.png', mimeType: 'image/png', buffer: PNG });
        await form.locator('button.report-add-photo', { hasText: zh.photoUrl }).click();
        // A web page instead of a photo: said in words at once, and not asked for again.
        await form.locator('#report-photo-url').fill(PAGE_URL);
        await form.locator('.report-url button').click();
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlNotImage, 'a page that is not a photo is explained');
        assert.equal(api.downloads.get(PAGE_URL), 1);
        await form.locator('#report-photo-url').fill(PHOTO_URL);
        await form.locator('#report-photo-url').press('Enter');
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlAdded, 'the photo address is added');
        assert.equal(await form.locator('.report-photos li').count(), 2);
        assert.match(await form.locator('.report-photos li:nth-child(2) img').getAttribute('src'), /^https:\/\/live\.staticflickr\.com\/.+_q\.jpg$/, 'the form shows the photo the server stored');
        // A line already on screen is said again in the language chosen afterwards.
        await page.evaluate(() => window.StrayMapLanguage.setLocale('en'));
        assert.equal(await textOf(form.locator('.report-url .report-help')), catalog.en.photoUrlAdded, 'a status line follows the language');
        await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hant'));
        assert.equal(await textOf(form.locator('.report-url .report-help')), zh.photoUrlAdded);
        await form.locator('label.report-choice:has(input[value="injured"])').click();
        await form.locator('#report-name').fill('阿明');

        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        const place = page.locator('#report-place');
        const confirm = place.locator('.mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'the exact spot from the browser can be confirmed');
        assert.equal(await textOf(place.locator('.report-coords')), '📍 25.03396, 121.56447');
        await confirm.click();

        await shown(page, 'mark-detail');
        const detail = page.locator('#mark-detail');
        await until(async () => (await textOf(detail.locator('h2'))) === '🐶 狗', 'the new record opens');
        await gone(page, 'report-form');
        assert.equal(api.creates.length, 1);
        const sent = api.creates[0];
        assert.deepEqual({ ...sent, photoUploadIds: sent.photoUploadIds.length }, { type: 'dog', condition: 'injured', description: '黑色米克斯，左耳有缺口', reporterName: '阿明',
            status: 'recently_seen', earTipped: null, sterilizationStatus: 'unknown', location: SPOT, city: '臺北市', district: '信義區', photoUploadIds: 2 });
        assert.deepEqual([...sent.photoUploadIds].sort(), [...api.uploads.keys()].sort(), 'the photos are the two the App API stored');
        assert.deepEqual([...api.uploads.values()].map(upload => upload.type).sort(), ['image/jpeg', 'image/jpeg'], 'both photos arrive as JPEG');
        assert.deepEqual(api.nearby.map(check => [check.type, check.radius]), [['dog', '50']], 'the same animal nearby is looked for once, within 50 metres');
        assert.ok(geocoder.some(url => url.pathname === '/reverse' && url.searchParams.get('accept-language') === 'zh-Hant' && url.searchParams.get('zoom') === '10'),
            'the district level: closer in, some places come back without a district');
        assert.equal(await textOf(page.locator('.marks-toast')), zh.createdWithPhotos);
        // Its own photos waiting for review show to the one who marked it, with a note.
        assert.equal(await detail.locator('.mark-badge.pending').count(), 2);

        await page.keyboard.press('Escape');
        await gone(page, 'mark-detail');
        await page.locator('#region-map button.mark[aria-label="狗 · 最近出沒"]').waitFor({ timeout: 20000 });
        await until(async () => /1 隻/.test(await textOf(page.locator('#marks-legend-text'))), 'the line counts it once the answer for this view has come');
        // Back after the record closed does not bring the form or the terms back.
        await page.evaluate(() => history.back());
        await page.waitForTimeout(800);
        assert.equal(await page.locator('#report-form').isHidden(), true);
        assert.equal(await page.locator('#mark-consent').isHidden(), true);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a record and a photo whose answers never arrived are each stored once: the record is looked up, the photo is sent with the same key', async () => {
    reset();
    const device = acceptedDevice();
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let posts = 0, photoPosts = 0;
        const keys = [];
        await page.route('**/api/aihankapps/stray-map/app/animals', async route => {
            if (route.request().method() !== 'POST' || posts++) return route.fallback();
            await route.fetch();                       // the App API creates the record...
            return route.abort('connectionreset');    // ...and the answer is lost on the way back
        });
        await page.route(url => url.pathname === '/api/aihankapps/stray-map/app/uploads', async route => {
            keys.push(new URL(route.request().url()).searchParams.get('key'));
            if (photoPosts++) return route.fallback();
            await route.fetch();                       // the photo is stored...
            return route.abort('connectionreset');    // ...and its answer is lost
        });
        const form = await openForm(page);
        await form.locator('input[type="file"]:not([capture])').setInputFiles({ name: 'cat.png', mimeType: 'image/png', buffer: PNG });
        // A line break in the text: the App API keeps it as a space, and the lookup still finds the record.
        await form.locator('#report-description').fill('三花，\n右前腳跛行');
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'confirm enabled');
        await confirm.click();
        await shown(page, 'mark-detail');
        await until(async () => (await textOf(page.locator('#mark-detail h2'))) === '🐱 貓', 'the record that was created opens');
        assert.equal(api.creates.length, 1, 'sent once');
        assert.equal(posts, 1);
        assert.ok(api.log.lastIndexOf('GET /v1/me/animals') > api.log.indexOf('POST /v1/animals'), 'this browser\'s records were read back after the record was sent');
        assert.equal(photoPosts, 2, 'the photo was sent again after its answer was lost');
        assert.ok(keys[0] && keys[0] === keys[1], 'with the same key');
        assert.equal(api.uploads.size, 1, 'and stored once');
        assert.deepEqual(api.creates[0].photoUploadIds, [...api.uploads.keys()]);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a lost answer is never taken for the same animal marked before from this browser with the same words at the same spot', async () => {
    reset();
    const device = acceptedDevice();
    const earlier = seed({ device, description: '三花，右前腳跛行' });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let posts = 0;
        await page.route('**/api/aihankapps/stray-map/app/animals', route => {
            if (route.request().method() !== 'POST' || posts++) return route.fallback();
            return route.abort('connectionreset');    // the record never reaches the App API
        });
        const form = await openForm(page);
        await form.locator('#report-description').fill('三花，右前腳跛行');
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'confirm enabled');
        await confirm.click();
        const nearby = form.locator('.report-nearby');
        await nearby.waitFor({ state: 'visible' });
        await nearby.locator('button.secondary').last().click();   // the earlier record is listed; the visitor still creates a new one
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'the record is sent again, since it is not there');
        assert.equal(posts, 2);
        assert.equal([...api.animals.values()].filter(item => item.device === device).length, 2, 'the earlier record and the new one');
        assert.ok(api.animals.has(earlier.id));
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('an App API that is busy is waited out: the form says it is reconnecting, then sends by itself', async () => {
    reset();
    const device = acceptedDevice();
    api.plan['POST /v1/animals'] = [503];
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        const form = await openForm(page);
        await form.locator('#report-description').fill('黃狗，戴紅色項圈');
        await form.locator('label.report-choice:has(input[value="dog"])').click();
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'confirm enabled');
        await confirm.click();
        await until(async () => (await textOf(form.locator('.mark-foot .mark-status'))) === zh.reconnecting, 'the form says it is reconnecting');
        assert.equal(await form.locator('#report-description').inputValue(), '黃狗，戴紅色項圈', 'what was filled in stays');
        await shown(page, 'mark-detail');
        assert.equal(api.creates.length, 1);
        assert.equal(api.log.filter(entry => entry === 'POST /v1/animals').length, 2, 'the busy answer, then the record');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('the same kind of animal within 50 metres is shown first; the visitor can open it, or still create a new record', async () => {
    reset();
    const device = acceptedDevice();
    const near = seed({ type: 'cat', description: '白底黑斑的貓', latitude: SPOT.latitude + 0.00018 });
    seed({ type: 'dog', description: '不同種類', latitude: SPOT.latitude + 0.0001 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        const form = await openForm(page);
        await form.locator('#report-description').fill('另一隻貓');
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        await until(() => page.locator('#report-place .mark-foot button.primary').isEnabled(), 'confirm enabled');
        await page.locator('#report-place .mark-foot button.primary').click();
        const box = form.locator('.report-nearby');
        await box.waitFor({ state: 'visible' });
        assert.equal(api.creates.length, 0, 'nothing is created before the visitor decides');
        assert.equal(await box.locator('.mark-choice').count(), 1, 'only the same kind of animal');
        assert.match(await textOf(box.locator('.mark-choice')), /白底黑斑的貓[\s\S]*約 20 公尺/);
        assert.equal(await page.evaluate(() => document.activeElement?.closest('.report-nearby') !== null), true, 'focus moves to the notice');
        await box.locator('.mark-choice').click();
        await shown(page, 'mark-detail');
        await until(async () => (await textOf(page.locator('#mark-detail .mark-description'))) === '白底黑斑的貓', 'the nearby record opens over the form');
        await page.keyboard.press('Escape');
        await gone(page, 'mark-detail');
        assert.equal(await form.locator('#report-description').inputValue(), '另一隻貓');
        await box.locator('button.secondary', { hasText: zh.createAnyway }).click();
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'created after the visitor said so');
        assert.notEqual(api.creates[0].description, near.description);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('Back closes one sheet at a time, the form keeps what was typed, and leaving the page with a draft asks first', async () => {
    reset();
    const device = acceptedDevice();
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        const form = await openForm(page);
        await form.locator('#report-description').click();
        await form.locator('#report-description').fill('尚未送出的描述');
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        await page.evaluate(() => history.back());
        await gone(page, 'report-place');
        assert.equal(await form.isVisible(), true, 'Back from the spot returns to the form');
        await page.evaluate(() => history.back());
        await gone(page, 'report-form');
        await page.locator('#report-open-map').click();
        await shown(page, 'report-form');
        assert.equal(await form.locator('#report-description').inputValue(), '尚未送出的描述', 'closing the form keeps the draft, as in the App');
        // Leaving is allowed after the question, so the page really closes and nothing is left half-closed.
        const asked = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => { const type = dialog.type(); await dialog.accept(); return type; });
        const closed = page.waitForEvent('close', { timeout: 10000 });
        await page.close({ runBeforeUnload: true });
        assert.equal(await asked, 'beforeunload', 'the browser asks before a draft is lost');
        await closed;
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a record: I saw it too and the ten-minute wait, reporting someone else\'s record, deleting one\'s own after a question', async () => {
    reset();
    const device = acceptedDevice();
    const theirs = seed({ type: 'cat', longitude: SPOT.longitude - 0.002, photos: [{ id: randomUUID(), device: OTHER, status: 'approved', url: `${FLICKR}/a_b.jpg`, thumbnailUrl: `${FLICKR}/a_q.jpg` }] });
    const mine = seed({ type: 'dog', status: 'not_seen_recently', longitude: SPOT.longitude + 0.002, device });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        await moveTo(page, SPOT);
        const theirMark = page.locator('#region-map button.mark[aria-label="貓 · 最近出沒"]');
        await theirMark.waitFor({ timeout: 20000 });
        await until(async () => /2 隻/.test(await textOf(page.locator('#marks-legend-text'))), 'the line counts it once the answer for this view has come');
        assert.match(await theirMark.locator('img').getAttribute('src'), /_q\.jpg$/, 'the marker shows the approved photo');
        await theirMark.click();
        await shown(page, 'mark-detail');
        const detail = page.locator('#mark-detail');
        await until(async () => (await textOf(detail.locator('.mark-description'))) === theirs.description, 'the record opens');
        assert.equal(await detail.locator('button.danger').count(), 0, 'no delete on someone else\'s record');

        await detail.locator('button.mark-saw').click();
        await until(() => api.sightings.length === 1, 'the sighting is recorded');
        assert.deepEqual({ animal: api.sightings[0].animal, location: api.sightings[0].location, photos: api.sightings[0].photoUploadIds }, { animal: theirs.id, location: SPOT, photos: [] });
        await until(async () => /^👀 (09:5\d|10:00) 後可再次記錄$/.test(await textOf(detail.locator('button.mark-saw'))), 'the button counts down the ten minutes');
        assert.equal(await detail.locator('button.mark-saw').isDisabled(), true);

        await detail.locator('.mark-actions button.mark-link').click();
        await shown(page, 'mark-report');
        const report = page.locator('#mark-report');
        const send = report.locator('.mark-foot button.primary');
        assert.equal(await send.isDisabled(), true, 'a reason comes first');
        await report.locator('input[name="mark-report-reason"][value="unsafe_location"]').check();
        await report.locator('#mark-report-details').fill('這是救援現場');
        await send.click();
        await gone(page, 'mark-report');
        await gone(page, 'mark-detail');
        assert.deepEqual(api.reports, [{ device, targetType: 'animal', targetId: theirs.id, reason: 'unsafe_location', details: '這是救援現場' }]);
        assert.equal(await textOf(page.locator('.marks-toast')), zh.reportSent);
        await until(async () => (await theirMark.count()) === 0, 'the reported record leaves this visitor\'s map');

        await page.locator('#region-map button.mark[aria-label="狗 · 一段時間沒看到"]').click();
        await shown(page, 'mark-detail');
        await until(async () => (await detail.locator('button.danger').count()) === 1, 'one\'s own record can be deleted');
        await detail.locator('button.danger').click();
        await shown(page, 'mark-confirm');
        assert.equal(await textOf(page.locator('#mark-confirm h2')), zh.deleteConfirmTitle);
        assert.equal(api.deletes.length, 0, 'nothing is deleted before the answer');
        await page.locator('#mark-confirm .mark-foot button.danger').click();
        await gone(page, 'mark-detail');
        assert.deepEqual(api.deletes, [mine.id]);
        assert.equal(await textOf(page.locator('.marks-toast')), zh.deleted);
        await until(async () => (await page.locator('#region-map button.mark').count()) === 0, 'the deleted record leaves the map');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('Settings lists this browser\'s records, opens one on the map, and deletes one after a question', async () => {
    reset();
    const device = acceptedDevice();
    const first = seed({ type: 'rabbit', description: '公園裡的白兔', device });
    const second = seed({ type: 'turtle', description: '水溝旁的烏龜', device, latitude: SPOT.latitude + 0.01 });
    seed({ type: 'cat', description: '別人的貓' });
    const { context, page, errors } = await open({ device, page: '/AiHankApps/stray-map-settings/' });
    try {
        const list = page.locator('.sm-mine-list');
        await until(async () => (await list.locator('li').count()) === 2, 'only this browser\'s records are listed');
        assert.match(await textOf(list), /公園裡的白兔/);
        assert.doesNotMatch(await textOf(list), /別人的貓/);
        page.once('dialog', dialog => { assert.match(dialog.message(), new RegExp(zh.deleteConfirmTitle)); void dialog.accept(); });
        await list.locator('li', { hasText: '水溝旁的烏龜' }).locator('button.sm-danger').click();
        await until(async () => (await list.locator('li').count()) === 1, 'the deleted record leaves the list');
        assert.deepEqual(api.deletes, [second.id]);
        await list.locator('li', { hasText: '公園裡的白兔' }).locator('button.sm-secondary').click();
        await page.waitForURL(/\/AiHankApps\/stray-map\/$/);
        await shown(page, 'mark-detail');
        await until(async () => (await textOf(page.locator('#mark-detail .mark-description'))) === first.description, 'the map page opens that record');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

// Text inside every sheet fits at phone, tablet and desktop widths in all eight languages: nothing overflows the page
// or its sheet, no label is cut off, and text keeps at least 6 pixels from the edge of a framed control.
async function fit(page, selector) {
    return page.evaluate(sheet => {
        const panel = document.querySelector(`${sheet} .mark-panel`), problems = [];
        if (document.documentElement.scrollWidth > window.innerWidth) problems.push('the page scrolls sideways');
        if (/\b(null|undefined|NaN)\b/.test(panel.innerText)) problems.push(`stray text: ${panel.innerText.match(/.{0,30}\b(null|undefined|NaN)\b/)[0]}`);
        if (panel.scrollWidth > panel.clientWidth + 1) problems.push('the sheet scrolls sideways');
        const describe = node => `${node.tagName}.${node.className} "${node.textContent.trim().slice(0, 40)}"`;
        const textRects = (node, deep) => {
            const rects = [], walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                if (!text.textContent.trim() || (!deep && text.parentNode !== node)) continue;
                const range = document.createRange(); range.selectNodeContents(text);
                rects.push(...[...range.getClientRects()].filter(rect => rect.width > 0));
            }
            return rects;
        };
        for (const node of panel.querySelectorAll('button, label, p, h2, h3, dt, dd, a, strong, span, li')) {
            if (!node.offsetParent || node.closest('.leaflet-container, .sr-only')) continue;
            const box = node.getBoundingClientRect(), style = getComputedStyle(node);
            const inner = { left: box.left + parseFloat(style.borderLeftWidth), right: box.right - parseFloat(style.borderRightWidth),
                top: box.top + parseFloat(style.borderTopWidth), bottom: box.bottom - parseFloat(style.borderBottomWidth) };
            // Text that runs past its own box is cut off, or crosses its frame.
            if (textRects(node, false).some(rect => rect.left < inner.left - 1 || rect.right > inner.right + 1)) problems.push(`cut off: ${describe(node)}`);
            // In a framed control, text keeps at least 6 pixels from the frame on every side.
            const framed = parseFloat(style.borderLeftWidth) > 0 || !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(style.backgroundColor);
            if (framed && /^(BUTTON|LABEL)$/.test(node.tagName) && !node.matches('.icon-button, .report-photo-remove, .mark-check')) {
                const near = textRects(node, true).some(rect => rect.left - inner.left < 5.5 || inner.right - rect.right < 5.5 || rect.top - inner.top < 5.5 || inner.bottom - rect.bottom < 5.5);
                if (near) problems.push(`text near the frame: ${describe(node)}`);
            }
        }
        return [...new Set(problems)];
    }, selector);
}
test('the terms, the form, the spot and a record fit at 390, 768 and 1280 pixels in every language', async () => {
    reset();
    seed({ type: 'cat', condition: 'severely_injured', description: '後腳受傷，躲在機車下面，需要救援協助'.repeat(3),
        photos: [{ id: randomUUID(), device: OTHER, status: 'approved', url: `${FLICKR}/b_b.jpg`, thumbnailUrl: `${FLICKR}/b_q.jpg` }],
        comments: [{ id: randomUUID(), displayName: '熱心鄰居', body: '昨天晚上還在', createdAt: new Date(Date.now() - 7200000).toISOString(), isMine: false }] });
    for (const width of [390, 768, 1280]) {
        const { context, page, errors } = await open({ width, height: width < 768 ? 844 : 900 });
        try {
            await mapReady(page);
            const check = async (sheet, lang) => { const problems = await fit(page, sheet); assert.deepEqual(problems, [], `${sheet} ${lang} ${width}px`); };
            const each = async (sheet, before = null) => {
                for (const lang of LANGUAGES) { await page.evaluate(locale => window.StrayMapLanguage.setLocale(locale), lang); if (before) await before(); await check(sheet, lang); }
                await page.evaluate(() => window.StrayMapLanguage.setLocale('zh-Hant'));
            };
            await page.locator('#report-open-map').click();
            await shown(page, 'mark-consent');
            await each('#mark-consent');
            await page.locator('#mark-consent-age').check();
            await page.locator('#mark-consent .mark-foot button.primary').click();
            await shown(page, 'report-form');
            await page.locator('#report-form button.report-more').click();
            await page.locator('#report-form button.report-add-photo', { hasText: zh.photoUrl }).click();
            await page.locator('#report-form input[type="file"]:not([capture])').setInputFiles({ name: 'cat.png', mimeType: 'image/png', buffer: PNG });
            await each('#report-form');
            await page.locator('#report-description').fill('測試');
            await page.locator('#report-form .report-next').click();
            await shown(page, 'report-place');
            await until(() => page.locator('#report-place .mark-foot button.primary').isEnabled(), 'confirm enabled');
            await each('#report-place');
            await page.evaluate(() => history.go(-2));
            await gone(page, 'report-form');
            await moveTo(page, SPOT);
            await page.locator('#region-map button.mark').first().click();
            await shown(page, 'mark-detail');
            await until(async () => (await page.locator('#mark-detail .mark-facts').count()) === 1, 'the record is read');
            await each('#mark-detail');
            await page.locator('#mark-detail .mark-actions button.mark-link').click();
            await shown(page, 'mark-report');
            await each('#mark-report');
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});


// ---- found in the second review: each of these fails on the version before it was fixed ----
async function toThePlace(page, form, description) {
    await form.locator('#report-description').fill(description);
    await form.locator('.report-next').click();
    await shown(page, 'report-place');
    const confirm = page.locator('#report-place .mark-foot button.primary');
    await until(() => confirm.isEnabled(), 'the spot can be confirmed');
    return confirm;
}

test('a record that reaches the App API late is looked up once more just before it would be sent again, and is stored once', async () => {
    reset();
    const device = acceptedDevice();
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let posts = 0;
        await page.route('**/api/aihankapps/stray-map/app/animals', route => {
            if (route.request().method() !== 'POST' || posts++) return route.fallback();
            // The page loses this request at once, but it is still on its way and reaches the App API a second later,
            // after the first look found nothing and before the page would send the record again.
            const body = route.request().postData();
            setTimeout(() => { void fetch(`${base}/api/aihankapps/stray-map/app/animals`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': device }, body }); }, 1000);
            return route.abort('connectionreset');
        });
        const form = await openForm(page);
        await (await toThePlace(page, form, '玳瑁貓，在騎樓下')).click();
        await shown(page, 'mark-detail');
        await until(async () => (await textOf(page.locator('#mark-detail .mark-description'))) === '玳瑁貓，在騎樓下', 'the record that came in late opens');
        assert.equal(posts, 1, 'never sent again');
        assert.equal(api.creates.length, 1, 'stored once');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('nearby records whose answer cannot be read are asked for again, and a spot moved after "still create a new one" is checked again', async () => {
    reset();
    const device = acceptedDevice();
    const here = seed({ description: '這裡的三花' });
    const station = seed({ description: '車站前的三花', latitude: 25.04782, longitude: 121.51702 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let reads = 0;
        await page.route(url => url.pathname === '/api/aihankapps/stray-map/app/animals/nearby', route => (reads++ ? route.fallback()
            : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })));   // an answer that is not a list
        const form = await openForm(page);
        await (await toThePlace(page, form, '一隻三花')).click();
        const nearby = form.locator('.report-nearby');
        await nearby.waitFor({ state: 'visible', timeout: 20000 });
        assert.match(await textOf(nearby), /這裡的三花/);
        assert.equal(reads, 2, 'the answer that could not be read was asked for again');
        assert.equal(api.creates.length, 0, 'nothing went out unchecked');
        // Still a new one, but the App API refuses it this time; the visitor then picks another spot.
        api.plan['POST /v1/animals'] = [422];
        await nearby.locator('button.secondary').last().click();
        await until(async () => api.log.includes('POST /v1/animals') && await form.locator('.report-next').isEnabled(), 'the refusal is back');
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        await page.locator('#report-place-search').fill('臺北車站');
        await page.locator('#report-place-search').press('Enter');
        await page.locator('.report-search-result').first().click();
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'the new spot can be confirmed');
        await confirm.click();
        await until(async () => /車站前的三花/.test(await textOf(nearby)), 'the record near the new spot is shown first');
        assert.equal(api.nearby.length, 2, 'the new spot was checked');
        assert.ok(Math.abs(api.nearby[1].latitude - 25.0478) < 0.001 && Math.abs(api.nearby[1].longitude - 121.517) < 0.001);
        assert.equal(api.creates.length, 0);
        assert.ok(api.animals.has(here.id) && api.animals.has(station.id));
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a photo address still on its way holds the next step, so the record never goes out without it', async () => {
    reset();
    const device = acceptedDevice();
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route(url => url.pathname === '/api/aihankapps/stray-map/app/uploads/from-url', async route => { await held; return route.fallback(); });
        const form = await openForm(page);
        await form.locator('#report-description').fill('公園裡的黑貓');
        await form.locator('button.report-add-photo', { hasText: zh.photoUrl }).click();
        await form.locator('#report-photo-url').fill(PHOTO_URL);
        await form.locator('.report-url button').click();
        const next = form.locator('.report-next');
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlFetching, 'the photo is on its way');
        assert.equal(await next.isDisabled(), true, 'the next step waits for the photo');
        release();
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlAdded, 'the photo is in');
        assert.equal(await next.isEnabled(), true);
        await next.click();
        await shown(page, 'report-place');
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'the spot can be confirmed');
        await confirm.click();
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'the record is sent');
        assert.equal(api.creates[0].photoUploadIds.length, 1, 'with the photo');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a report answered after the visitor went back closes neither the record they went back to nor a report sheet opened again', async () => {
    reset();
    const device = acceptedDevice();
    const reported = seed({ type: 'cat', longitude: SPOT.longitude - 0.002 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        await moveTo(page, SPOT);
        const reportedMark = page.locator('#region-map button.mark[aria-label="貓 · 最近出沒"]');
        await reportedMark.waitFor({ timeout: 20000 });
        await reportedMark.click();
        const detail = page.locator('#mark-detail');
        await until(async () => (await textOf(detail.locator('.mark-description'))) === reported.description, 'the record opens');
        await detail.locator('.mark-actions button.mark-link').click();
        await shown(page, 'mark-report');
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route('**/api/aihankapps/stray-map/app/reports', async route => { await held; return route.fallback(); });
        await page.locator('#mark-report input[name="mark-report-reason"][value="spam"]').check();
        await page.locator('#mark-report .mark-foot button.primary').click();
        // While the report is on its way, the visitor goes back to the record, then opens a report sheet for it again.
        await page.goBack(); await gone(page, 'mark-report');
        await detail.locator('.mark-actions button.mark-link').click();
        await shown(page, 'mark-report');
        release();
        await until(() => api.reports.length === 1, 'the report arrives');
        await until(async () => (await reportedMark.count()) === 0, 'the reported record leaves this visitor\'s map');
        await page.waitForTimeout(800);
        assert.equal(await page.locator('#mark-report').isVisible(), true, 'the sheet opened again stays open');
        // The sheet a report was sent from is still that sheet after Back and Forward: its answer closes it.
        let releaseAgain;
        const heldAgain = new Promise(resolve => { releaseAgain = resolve; });
        await page.unroute('**/api/aihankapps/stray-map/app/reports');
        await page.route('**/api/aihankapps/stray-map/app/reports', async route => { await heldAgain; return route.fallback(); });
        await page.locator('#mark-report input[name="mark-report-reason"][value="spam"]').check();
        await page.locator('#mark-report .mark-foot button.primary').click();
        await page.goBack(); await gone(page, 'mark-report');
        await page.goForward(); await shown(page, 'mark-report');
        releaseAgain();
        await until(() => api.reports.length === 2, 'the second report arrives');
        await gone(page, 'mark-report');
        await gone(page, 'mark-detail');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a record that cannot be read at first is read again by itself, without an unhandled error', async () => {
    reset();
    const device = acceptedDevice();
    const theirs = seed({ type: 'cat', longitude: SPOT.longitude - 0.002 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        await moveTo(page, SPOT);
        const mark = page.locator('#region-map button.mark[aria-label="貓 · 最近出沒"]');
        await mark.waitFor({ timeout: 20000 });
        api.plan['GET /v1/animals/:id'] = [502, 502];
        await mark.click();
        await shown(page, 'mark-detail');
        await until(async () => (await textOf(page.locator('#mark-detail .mark-description'))) === theirs.description, 'the record opens after two failed reads', 40000);
        assert.ok(api.log.filter(route => route === 'GET /v1/animals/:id').length >= 3);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('terms that changed a moment ago are accepted as they are now, and ticking the box again while sending does not offer the button again', async () => {
    reset();
    const before = { ...TERMS };
    const device = randomUUID();
    const { context, page, errors } = await open({ device });
    try {
        await (await fetch(`${base}/api/aihankapps/stray-map/app/terms`)).json();   // the server has read the terms as they were
        Object.assign(TERMS, { terms: '2026-12-10.1', guidelines: '2026-12-10.1' });   // ...and they change
        await mapReady(page);
        let release, accepts = 0;
        const held = new Promise(resolve => { release = resolve; });
        await page.route(url => url.pathname === '/api/aihankapps/stray-map/app/terms/accept', async route => { if (!accepts++) await held; return route.fallback(); });
        await page.locator('#report-open-map').click();
        const consent = page.locator('#mark-consent');
        await consent.waitFor({ state: 'visible', timeout: 20000 });
        const age = consent.locator('#mark-consent-age'), agree = consent.locator('.mark-foot button.primary');
        await age.check();
        await agree.click();
        await until(() => accepts === 1, 'the acceptance is on its way');
        await age.uncheck(); await age.check();
        assert.equal(await agree.isDisabled(), true, 'the button stays off while the acceptance is on its way');
        release();
        await shown(page, 'report-form');
        assert.equal(accepts, 2);
        assert.equal(api.accepts.length, 1);
        assert.equal(api.accepts[0].body.termsVersion, '2026-12-10.1', 'the terms as they are now');
        assert.deepEqual(errors, []);
    } finally { Object.assign(TERMS, before); await context.close(); }
});

test('a refusal in Settings is said again in the language chosen afterwards, with the same time', async () => {
    reset();
    const device = acceptedDevice();
    seed({ type: 'rabbit', description: '公園裡的白兔', device });
    const { context, page, errors } = await open({ device, page: '/AiHankApps/stray-map-settings/' });
    try {
        const list = page.locator('.sm-mine-list');
        await until(async () => (await list.locator('li').count()) === 1, 'the record is listed');
        api.plan['DELETE /v1/animals/:id'] = [429];
        page.once('dialog', dialog => { void dialog.accept(); });
        await list.locator('li button.sm-danger').click();
        const line = page.locator('.sm-mine > p[role="status"]');
        await until(async () => /^已達操作次數上限，\d\d:\d\d 後就能繼續。$/.test(await textOf(line)), 'the limit is said with a time');
        const time = (await textOf(line)).match(/\d\d:\d\d/)[0];
        await page.evaluate(() => window.StrayMapLanguage.setLocale('en'));
        await until(async () => (await textOf(line)) === catalog.en.limitUntil.replace('{time}', time), 'the same line in English, with the same time');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('two photos that both find the terms changed share one question, and both go out after it', async () => {
    reset();
    const device = acceptedDevice();
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        const form = await openForm(page);
        await form.locator('#report-description').fill('兩張照片的橘貓');
        await form.locator('input[type="file"]:not([capture])').setInputFiles([{ name: 'a.png', mimeType: 'image/png', buffer: PNG }, { name: 'b.png', mimeType: 'image/png', buffer: PNG }]);
        await until(async () => (await form.locator('.report-photos li').count()) === 2, 'two photos');
        api.accepted.delete(device);   // the terms change after the form opened: both photos are refused for it
        await form.locator('.report-next').click();
        await shown(page, 'report-place');
        const confirm = page.locator('#report-place .mark-foot button.primary');
        await until(() => confirm.isEnabled(), 'the spot can be confirmed');
        await confirm.click();
        const consent = page.locator('#mark-consent');
        await consent.waitFor({ state: 'visible', timeout: 20000 });
        await until(() => api.log.filter(route => route === 'POST /v1/uploads').length === 2, 'both photos were refused for the terms');
        await page.waitForTimeout(1000);   // both refusals have reached the page
        await consent.locator('#mark-consent-age').check();
        await consent.locator('.mark-foot button.primary').click();
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'the record is sent');
        assert.equal(api.creates[0].photoUploadIds.length, 2, 'with both photos');
        assert.equal(api.accepts.length, 1, 'one question, one answer');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('"still create a new one" also waits for a photo address still on its way', async () => {
    reset();
    const device = acceptedDevice();
    seed({ description: '這裡的三花' });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route(url => url.pathname === '/api/aihankapps/stray-map/app/uploads/from-url', async route => { await held; return route.fallback(); });
        const form = await openForm(page);
        await (await toThePlace(page, form, '另一隻三花')).click();
        const nearby = form.locator('.report-nearby');
        await nearby.waitFor({ state: 'visible', timeout: 20000 });
        await form.locator('button.report-add-photo', { hasText: zh.photoUrl }).click();
        await form.locator('#report-photo-url').fill(PHOTO_URL);
        await form.locator('.report-url button').click();
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlFetching, 'the photo is on its way');
        const still = nearby.locator('button.secondary').last();
        assert.equal(await still.isDisabled(), true, '"still create a new one" waits for the photo');
        release();
        await until(async () => (await textOf(form.locator('.report-url .report-help'))) === zh.photoUrlAdded, 'the photo is in');
        await until(() => still.isEnabled(), 'then it can be pressed');
        await still.click();
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'the record is sent');
        assert.equal(api.creates[0].photoUploadIds.length, 1, 'with the photo');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a sighting answered after its record was closed does not cut off the record opened since', async () => {
    reset();
    const device = acceptedDevice();
    const first = seed({ type: 'cat', longitude: SPOT.longitude - 0.002 });
    const second = seed({ type: 'dog', description: '黃色的狗', longitude: SPOT.longitude + 0.002 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        await moveTo(page, SPOT);
        const firstMark = page.locator('#region-map button.mark[aria-label="貓 · 最近出沒"]');
        await firstMark.waitFor({ timeout: 20000 });
        await firstMark.click();
        const detail = page.locator('#mark-detail');
        await until(async () => (await textOf(detail.locator('.mark-description'))) === first.description, 'the first record opens');
        let releaseSighting, releaseRead, sent = false, reading = false;
        const sightingHeld = new Promise(resolve => { releaseSighting = resolve; });
        const readHeld = new Promise(resolve => { releaseRead = resolve; });
        await page.route(url => url.pathname.endsWith('/sightings'), async route => { sent = true; await sightingHeld; try { await route.fallback(); } catch (_) { /* gone */ } });
        await detail.locator('button.mark-saw').click();
        await until(() => sent, 'the sighting is on its way');
        await page.goBack(); await gone(page, 'mark-detail');
        await page.route(url => url.pathname === `/api/aihankapps/stray-map/app/animals/${second.id}`, async route => { reading = true; await readHeld; try { await route.fallback(); } catch (_) { /* cut off */ } });
        await page.locator('#region-map button.mark[aria-label="狗 · 最近出沒"]').click();
        await shown(page, 'mark-detail');
        await until(() => reading, 'the second record is being read');
        releaseSighting();
        await until(() => api.sightings.length === 1, 'the sighting arrives');
        await page.waitForTimeout(500);
        releaseRead();
        await until(async () => (await textOf(detail.locator('.mark-description'))) === second.description, 'the record opened since still loads');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a record of this browser\'s that a sighting moves to the spot meanwhile is not taken for the new one', async () => {
    reset();
    const device = acceptedDevice();
    const elsewhere = seed({ device, description: '三花，右前腳跛行', latitude: SPOT.latitude + 0.01 });
    const { context, page, errors } = await open({ device });
    try {
        await mapReady(page);
        let posts = 0;
        await page.route('**/api/aihankapps/stray-map/app/animals', route => {
            if (route.request().method() !== 'POST' || posts++) return route.fallback();
            // The record never reaches the App API, and meanwhile someone's sighting moves the older record to this spot.
            const sent = JSON.parse(route.request().postData());
            Object.assign(api.animals.get(elsewhere.id), { latitude: sent.location.latitude, longitude: sent.location.longitude });
            return route.abort('connectionreset');
        });
        const form = await openForm(page);
        await (await toThePlace(page, form, '三花，右前腳跛行')).click();
        await shown(page, 'mark-detail');
        await until(() => api.creates.length === 1, 'the record is sent again, since it is not there');
        assert.equal(posts, 2);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});
