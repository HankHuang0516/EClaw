'use strict';
// SEO pages for the public Stray Map cards (board card 1385): one server-rendered
// page per public ACTIVE card, a sitemap over the same list, and crawlable links
// on the entrance page. User marks (device-id records) are deliberately excluded:
// they are not anonymous public data and may carry exact positions.
// Only coarse region, kind, dates the source actually has, the photo and the
// source link are rendered. No phone, street address or exact position: text
// from the source is scrubbed of phone-like digit runs before it is printed.
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { strayMapApi } = require('./lib/stray-map-api');

const HOME = 'https://eclawbot.com/AiHankApps/stray-map/';
const ID = /^photo_[a-f0-9]{32}$/;
const CACHE_MS = 60000;
const KINDS = { DOG: '狗', CAT: '貓' };
const TW_REGIONS = { TPE: '台北市', NWT: '新北市', KEE: '基隆市', TAO: '桃園市', HSZ: '新竹市', HSQ: '新竹縣', MIA: '苗栗縣', TXG: '台中市', CHA: '彰化縣', NAN: '南投縣', YUN: '雲林縣', CYI: '嘉義市', CYQ: '嘉義縣', TNN: '台南市', KHH: '高雄市', PIF: '屏東縣', ILA: '宜蘭縣', HUA: '花蓮縣', TTT: '台東縣', PEN: '澎湖縣', KIN: '金門縣', LIE: '連江縣' };

const esc = v => String(v ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
// Drop phone-like runs (9+ digits, allowing spaces/dashes) from source text.
const scrub = v => (typeof v === 'string' ? v.replace(/\+?\d[\d\s-]{7,}\d/g, '').replace(/\s+/g, ' ').trim() : '');
const httpsUrl = v => (typeof v === 'string' && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);
const cardUrl = id => `${HOME}cards/${id}`;
const isActive = c => c && ID.test(c.id || '') && c.caseStatus && c.caseStatus.status === 'ACTIVE';
const countryNames = new Intl.DisplayNames(['zh-Hant-TW'], { type: 'region' });
const regionName = c => {
    const raw = c.location && c.location.regionCode;
    const country = c.location && c.location.countryCode;
    if (country === 'TW') {
        // Real codes carry the country prefix (TW-YUN); strip it before lookup
        // so Taiwan cards show the county, not "TW TW-YUN".
        const code = raw && raw.startsWith('TW-') ? raw.slice(3) : raw;
        if (code && TW_REGIONS[code]) return TW_REGIONS[code];
        return '地區未提供';
    }
    // Foreign cards show the country name only, never a code like "AT 9".
    if (typeof country === 'string' && /^[A-Z]{2}$/.test(country)) {
        try { const name = countryNames.of(country);
            if (name && name !== country && name !== '未知區域') return name; } catch (_) { /* fall through */ }
    }
    return '地區未提供';
};
const kindName = c => KINDS[c.animalKind] || '動物';
const photoUrl = c => httpsUrl(c.photo && c.photo.flickr && (c.photo.flickr.url || c.photo.flickr.thumbnailUrl));
const thumbUrl = c => httpsUrl(c.photo && c.photo.flickr && (c.photo.flickr.thumbnailUrl || c.photo.flickr.url));
// Shelter reference (source.reference) is what tells same-title pages apart.
// A reference that scrubs away (phone-like) is dropped, never printed.
const referenceOf = c => { const r = c.source && typeof c.source.reference === 'string' ? c.source.reference.trim() : '';
    return r && r.length <= 40 && scrub(r) === r ? r : null; };
const dayOf = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

function cardFacts(c) {
    const title = scrub(c.title) || `${kindName(c)}協尋`;
    const seen = dayOf(c.observation && c.observation.value);
    const checked = dayOf(c.caseStatus && c.caseStatus.checkedAt);
    return { title, kind: kindName(c), region: regionName(c), seen, checked, reference: referenceOf(c),
        suffix: String(c.id || '').slice(-6),
        description: scrub(c.description), photo: photoUrl(c), thumb: thumbUrl(c), source: httpsUrl(c.source && c.source.url) };
}
// Unique per page: shelter cards carry their reference; the rest use the
// original title plus region, and only when that still collides with another
// card in the same list does the card-id suffix join (peers = the full list).
function cardHeading(c, peers) {
    const f = cardFacts(c);
    if (f.reference) return `${f.region}收容所的${f.kind}｜編號 ${f.reference}`;
    const base = `${f.title}｜${f.region}的${f.kind}`;
    const clash = Array.isArray(peers) && peers.some(o => o !== c && o.id !== c.id && !referenceOf(o) &&
        `${cardFacts(o).title}｜${regionName(o)}的${kindName(o)}` === base);
    return clash ? `${base}｜卡片 ${f.suffix}` : base;
}

function renderCardHtml(c, peers) {
    const f = cardFacts(c), url = cardUrl(c.id);
    const heading = cardHeading(c, peers);
    const meta = [`${f.region}的${f.kind}協尋照片，公開協尋中`,
        f.reference ? `編號 ${f.reference}` : (heading.includes('卡片 ') ? `卡片 ${f.suffix}` : ''),
        f.seen ? `看到日期 ${f.seen}` : '日期未提供', f.checked ? `最後確認 ${f.checked}` : ''].filter(Boolean).join('。') + '。';
    const ld = { '@context': 'https://schema.org', '@type': 'WebPage', name: heading, description: meta, url,
        ...(f.photo ? { primaryImageOfPage: { '@type': 'ImageObject', contentUrl: f.photo } } : {}),
        ...(f.checked ? { dateModified: f.checked } : {}) };
    return `<!doctype html>\n<html lang="zh-Hant"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${esc(heading)}｜浪浪地圖</title><meta name="description" content="${esc(meta)}">` +
        `<link rel="canonical" href="${url}">` +
        `<meta property="og:type" content="article"><meta property="og:site_name" content="浪浪地圖">` +
        `<meta property="og:title" content="${esc(heading)}"><meta property="og:description" content="${esc(meta)}">` +
        `<meta property="og:url" content="${url}">` +
        (f.photo ? `<meta property="og:image" content="${esc(f.photo)}">` : '') +
        `<meta name="twitter:card" content="${f.photo ? 'summary_large_image' : 'summary'}">` +
        `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>` +
        `<style>body{font-family:system-ui,-apple-system,"Noto Sans TC",sans-serif;margin:0;background:#fff9ec;color:#2b2118}` +
        `main{max-width:760px;margin:0 auto;padding:20px 16px 40px}h1{font-size:26px;line-height:1.35;margin:12px 0}` +
        `img.photo{width:100%;max-width:720px;height:auto;max-height:min(70vh,640px);object-fit:contain;background:#f1ecdf;border-radius:16px;display:block}` +
        `.facts{font-size:17px;line-height:1.7}.back{display:inline-block;min-height:56px;line-height:56px}</style></head><body><main>` +
        `<a class="back" href="${HOME}">← 回浪浪地圖</a><h1>${esc(heading)}</h1>` +
        (f.photo ? `<img class="photo" src="${esc(f.photo)}" alt="${esc(f.title)}" width="720" height="540">` : '') +
        `<div class="facts"><p>種類：${esc(f.kind)}<br>地區：${esc(f.region)}<br>` +
        `${f.seen ? `看到日期：${f.seen}` : '日期未提供'}${f.checked ? `<br>最後確認：${f.checked}` : ''}` +
        `${f.reference ? `<br>收容編號：${esc(f.reference)}` : ''}</p>` +
        (f.description ? `<p>${esc(f.description)}</p>` : '') +
        (f.source ? `<p><a href="${esc(f.source)}" rel="noopener">來源原文</a></p>` : '') +
        `</div></main></body></html>`;
}

function renderNotFoundHtml() {
    return `<!doctype html>\n<html lang="zh-Hant"><head><meta charset="utf-8"><title>找不到這筆協尋｜浪浪地圖</title>` +
        `<meta name="robots" content="noindex"></head><body><main><h1>找不到這筆協尋</h1>` +
        `<p>這筆可能已找到或已下架。</p><p><a href="${HOME}">回浪浪地圖</a></p></main></body></html>`;
}

function renderSitemapXml(cards) {
    const urls = [`<url><loc>${HOME}</loc></url>`].concat(cards.map(c => {
        const day = dayOf(c.caseStatus && c.caseStatus.checkedAt);
        return `<url><loc>${cardUrl(c.id)}</loc>${day ? `<lastmod>${day}</lastmod>` : ''}</url>`;
    }));
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`;
}

// Entrance page: canonical + ItemList + crawlable per-card links (below the app,
// so the interactive layout above does not move when JS takes over).
function injectEntrance(html, cards) {
    const top = cards.slice(0, 50);
    const ld = { '@context': 'https://schema.org', '@type': 'ItemList', name: '浪浪地圖公開協尋',
        itemListElement: top.map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: cardUrl(c.id), name: cardHeading(c, cards) })) };
    // Same look as the list above (page variables, .list-title size, card text
    // sizes); the heading carries the page's own i18n key so its script
    // translates it with the rest of the page. Below the footer, so nothing
    // above it moves.
    const style = `<style>.seo-cards{margin-top:8px;padding-bottom:calc(28px + env(safe-area-inset-bottom))}` +
        `.seo-cards ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}` +
        `@media(min-width:1024px){.seo-cards ul{grid-template-columns:repeat(4,minmax(0,1fr))}}` +
        `.seo-cards a{display:block;min-height:56px;padding:10px;border:1px solid var(--line,#e4e6da);border-radius:14px;background:var(--surface,#fff);color:var(--ink,#24333b);text-decoration:none;font-size:15px;line-height:1.5;overflow-wrap:anywhere}` +
        `.seo-cards img{display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:contain;background:var(--photo,#f1ecdf);border-radius:10px}` +
        `.seo-cards .seo-meta{display:block;margin-top:8px}` +
        `.seo-cards a:hover,.seo-cards a:focus-visible{border-color:var(--teal,#4b9b8a);color:var(--teal-ink,#2c6a5c)}</style>`;
    const links = `<section class="seo-cards" aria-label="公開協尋列表"><h2 class="list-title" data-stray-i18n="listCards">各地公開的協尋照片</h2><ul>` +
        top.map(c => { const f = cardFacts(c); const label = `${f.region}的${f.kind}` +
            (f.reference ? `｜編號 ${f.reference}` : `｜${f.title}`);
            return `<li><a href="cards/${c.id}">` +
            (f.thumb ? `<img src="${esc(f.thumb)}" alt="${esc(label)}" loading="lazy" decoding="async" width="400" height="300">` : '') +
            `<span class="seo-meta">${esc(label)}</span></a></li>`; }).join('') +
        `</ul></section>`;
    html = html.replace('</head>', () => `${style}</head>`);
    let out = html;
    if (!/rel="canonical"/.test(out)) out = out.replace('</head>', () => `<link rel="canonical" href="${HOME}">` +
        `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script></head>`);
    out = out.replace('</main>', () => `${links}</main>`);
    return out;
}

async function fetchAllCards(fetchImpl, upstream) {
    const cards = []; let cursor = null;
    for (let page = 0; page < 50; page++) {
        const url = new URL(upstream);
        url.searchParams.set('limit', '200');
        if (cursor) url.searchParams.set('cursor', cursor);
        const res = await fetchImpl(url.href, { headers: { Accept: 'application/json' }, redirect: 'error' });
        if (!res.ok) throw new Error(`source ${res.status}`);
        const body = await res.json();
        if (!body || body.success !== true || !Array.isArray(body.cards)) throw new Error('source shape');
        cards.push(...body.cards);
        cursor = body.nextCursor;
        if (!cursor) break;
    }
    return cards.filter(isActive);
}

function createRouter({ fetchImpl = globalThis.fetch, upstream = `${strayMapApi()}/external-intake/v1/photo-cards`,
    indexFile = path.join(__dirname, 'public/AiHankApps/stray-map/index.html'), cacheMs = CACHE_MS, now = Date.now,
    stamp = html => html, setHeaders = null } = {}) {
    const router = express.Router();
    // Mounted at /AiHankApps/stray-map, this router also sees the address
    // without its trailing slash, where every relative asset and cards/ link
    // would resolve one level too high. Keep the 301 the static mount gave.
    router.use((req, res, next) => {
        const q = req.originalUrl.indexOf('?');
        if ((q < 0 ? req.originalUrl : req.originalUrl.slice(0, q)) !== '/AiHankApps/stray-map') return next();
        return res.redirect(301, '/AiHankApps/stray-map/' + (q < 0 ? '' : req.originalUrl.slice(q)));
    });
    let cache = null, pending = null;
    const list = () => {
        if (cache && now() - cache.at < cacheMs) return Promise.resolve(cache.cards);
        if (!pending) pending = fetchAllCards(fetchImpl, upstream)
            .then(cards => { cache = { at: now(), cards }; return cards; })
            .catch(err => { if (cache) return cache.cards; throw err; })
            .finally(() => { pending = null; });
        return pending;
    };
    const fail = res => res.status(503).set('Cache-Control', 'no-store').type('html')
        .send(renderNotFoundHtml().replace('找不到這筆協尋', '暫時讀不到協尋資料'));
    router.get('/sitemap.xml', async (_req, res) => {
        try { res.set('Cache-Control', 'public, max-age=300').type('application/xml').send(renderSitemapXml(await list())); }
        catch (_) { res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('unavailable'); }
    });
    router.get('/cards/:id', async (req, res) => {
        if (!ID.test(req.params.id)) return res.status(404).type('html').send(renderNotFoundHtml());
        try {
            const cards = await list();
            const card = cards.find(c => c.id === req.params.id);
            if (!card) return res.status(404).set('Cache-Control', 'public, max-age=60').type('html').send(renderNotFoundHtml());
            return res.set('Cache-Control', 'public, max-age=300').type('html').send(renderCardHtml(card, cards));
        } catch (_) { return fail(res); }
    });
    router.get(['/', '/index.html'], async (req, res, next) => {
        if (req.query.animal || req.query.lang) return next();   // share/lang middleware owns those
        try {
            const [cards, html] = await Promise.all([list(), fs.promises.readFile(indexFile, 'utf8')]);
            // Same shared page handling as the static mount it replaces:
            // cache headers from the AiHankApps policy, asset addresses
            // version-stamped; only the SEO content is inserted.
            if (setHeaders) setHeaders(res, indexFile);
            return res.type('html').send(stamp(injectEntrance(html, cards), '/AiHankApps/stray-map/'));
        } catch (_) { return next(); }   // never keep the map itself from opening
    });
    return router;
}
module.exports = { createRouter, renderCardHtml, cardHeading, cardFacts, renderSitemapXml, renderNotFoundHtml, injectEntrance, fetchAllCards, isActive, scrub, HOME };
