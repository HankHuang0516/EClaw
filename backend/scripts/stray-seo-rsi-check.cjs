'use strict';
// Daily RSI check for Stray Map SEO (board card 1385). Compares the sitemap
// against the public ACTIVE denominator, samples at most 30 card pages spread
// across the list, and fetches one page as each major crawler. Prints one JSON
// line; exits 1 when bad > 0 so the daily list turns red. About 37 fetches a
// run, never the whole list. STRAY_SEO_BASE overrides the site (pre-fix replay).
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
    const ids = []; let cursor = null;
    for (let page = 0; page < 50; page++) {
        const url = new URL(`${BASE}/api/aihankapps/stray-map/cards`);
        if (cursor) url.searchParams.set('cursor', cursor);
        const res = await fetch(url);
        const body = await res.json();
        for (const c of body.cards || []) if (c.caseStatus && c.caseStatus.status === 'ACTIVE') ids.push(c.id);
        cursor = body.nextCursor;
        if (!cursor) break;
    }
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
    console.log(JSON.stringify({ denominator: ids.length, sitemapCards: inSitemap.size, sampled: sample.length, bad, notes }));
    process.exit(bad > 0 ? 1 : 0);
})().catch(err => { console.log(JSON.stringify({ bad: 1, notes: [String(err.message || err)] })); process.exit(1); });
