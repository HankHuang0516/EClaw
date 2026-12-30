'use strict';
// Daily RSI check for Stray Map SEO (board card 1385). Compares the sitemap
// against the public ACTIVE denominator, samples at most 30 card pages spread
// across the list, and fetches one page as each major crawler. Prints one JSON
// line; exits 1 when bad > 0 so the daily list turns red. About 37 fetches a
// run, never the whole list. Duplicate page titles are counted over the whole
// denominator from the same public data (mirroring the page heading rules);
// any duplicate title page is bad. STRAY_SEO_BASE overrides the site.
const BASE = (process.env.STRAY_SEO_BASE || 'https://eclawbot.com').replace(/\/$/, '');
const HOME = `${BASE}/AiHankApps/stray-map/`;
const UAS = ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Googlebot', 'Bingbot'];
const get = async (url, ua) => {
    const res = await fetch(url, { headers: ua ? { 'User-Agent': ua } : {}, redirect: 'follow' });
    return { status: res.status, text: await res.text() };
};
(async () => {
    let bad = 0; const notes = [];
    // Denominator: public ACTIVE cards from the same public API the map reads.
    const cards = []; let cursor = null;
    for (let page = 0; page < 50; page++) {
        const url = new URL(`${BASE}/api/aihankapps/stray-map/cards`);
        if (cursor) url.searchParams.set('cursor', cursor);
        const res = await fetch(url);
        const body = await res.json();
        for (const c of body.cards || []) if (c.caseStatus && c.caseStatus.status === 'ACTIVE') cards.push(c);
        cursor = body.nextCursor;
        if (!cursor) break;
    }
    const ids = cards.map(c => c.id);
    // Heading mirror of aihankapps-stray-map-seo cardHeading: shelter reference
    // first, else title+region, card suffix only on a remaining collision.
    const KINDS = { DOG: '狗', CAT: '貓' };
    const TW = { TPE: '台北市', NWT: '新北市', KEE: '基隆市', TAO: '桃園市', HSZ: '新竹市', HSQ: '新竹縣', MIA: '苗栗縣', TXG: '台中市', CHA: '彰化縣', NAN: '南投縣', YUN: '雲林縣', CYI: '嘉義市', CYQ: '嘉義縣', TNN: '台南市', KHH: '高雄市', PIF: '屏東縣', ILA: '宜蘭縣', HUA: '花蓮縣', TTT: '台東縣', PEN: '澎湖縣', KIN: '金門縣', LIE: '連江縣' };
    const scrub = v => (typeof v === 'string' ? v.replace(/\+?\d[\d\s-]{7,}\d/g, '').replace(/\s+/g, ' ').trim() : '');
    const countryNames = new Intl.DisplayNames(['zh-Hant-TW'], { type: 'region' });
    const region = c => { const raw = c.location && c.location.regionCode;
        const country = c.location && c.location.countryCode;
        if (country === 'TW') { const code = raw && raw.startsWith('TW-') ? raw.slice(3) : raw;
            return code && TW[code] ? TW[code] : '地區未提供'; }
        if (typeof country === 'string' && /^[A-Z]{2}$/.test(country)) {
            try { const name = countryNames.of(country);
                if (name && name !== country && name !== '未知區域') return name; } catch (_) { /* fall through */ } }
        return '地區未提供'; };
    const refOf = c => { const r = c.source && typeof c.source.reference === 'string' ? c.source.reference.trim() : '';
        return r && r.length <= 40 && scrub(r) === r ? r : null; };
    const baseOf = c => `${scrub(c.title) || `${KINDS[c.animalKind] || '動物'}協尋`}｜${region(c)}的${KINDS[c.animalKind] || '動物'}`;
    const bases = cards.filter(c => !refOf(c)).map(baseOf);
    const headingOf = c => refOf(c) ? `${region(c)}收容所的${KINDS[c.animalKind] || '動物'}｜編號 ${refOf(c)}`
        : bases.filter(b => b === baseOf(c)).length > 1 ? `${baseOf(c)}｜卡片 ${String(c.id).slice(-6)}` : baseOf(c);
    const titleCounts = new Map();
    for (const c of cards) titleCounts.set(headingOf(c), (titleCounts.get(headingOf(c)) || 0) + 1);
    const duplicateTitlePages = [...titleCounts.values()].filter(n => n > 1).reduce((a, n) => a + n, 0);
    if (duplicateTitlePages > 0) { bad += duplicateTitlePages; notes.push(`duplicate title pages ${duplicateTitlePages}`); }
    const sitemap = await get(`${HOME}sitemap.xml`);
    const locs = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    const inSitemap = new Set(locs.filter(u => u.includes('/cards/')).map(u => u.split('/cards/')[1]));
    const missing = ids.filter(id => !inSitemap.has(id)).length;
    const extra = [...inSitemap].filter(id => !ids.includes(id)).length;
    if (sitemap.status !== 200) { bad++; notes.push(`sitemap ${sitemap.status}`); }
    bad += missing + extra;
    if (missing) notes.push(`sitemap missing ${missing}`);
    if (extra) notes.push(`sitemap extra ${extra}`);
    const robots = await get(`${BASE}/robots.txt`);
    if (!robots.text.includes(`${HOME}sitemap.xml`)) { bad++; notes.push('robots has no stray sitemap'); }
    // Sample up to 30 pages spread across the denominator.
    const step = Math.max(1, Math.floor(ids.length / 30));
    const sample = ids.filter((_, i) => i % step === 0).slice(0, 30);
    for (const id of sample) {
        const page = await get(`${HOME}cards/${id}`);
        const ok = page.status === 200 && page.text.includes(`rel="canonical" href="${HOME}cards/${id}"`) &&
            /<title>[^<]+<\/title>/.test(page.text) && page.text.includes('property="og:title"') &&
            page.text.includes('application/ld+json') && !/\b09\d{2}[- ]?\d{3}[- ]?\d{3}\b/.test(page.text);
        if (!ok) { bad++; notes.push(`card page bad ${page.status}`); }
    }
    if (sample.length) for (const ua of UAS) {
        const page = await get(`${HOME}cards/${sample[0]}`, ua);
        if (page.status !== 200 || !page.text.includes('浪浪地圖')) { bad++; notes.push(`${ua} ${page.status}`); }
    }
    console.log(JSON.stringify({ denominator: ids.length, sitemapCards: inSitemap.size, sampled: sample.length, duplicateTitlePages, bad, notes }));
    process.exit(bad > 0 ? 1 : 0);
})().catch(err => { console.log(JSON.stringify({ bad: 1, notes: [String(err.message || err)] })); process.exit(1); });
