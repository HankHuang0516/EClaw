'use strict';
// The address of one animal on the web map, /AiHankApps/stray-map/?animal=<id>, as a chat or a social site shows it:
// those read the page's <head> and run none of its scripts, so its title, its words and its picture are put there
// here. Everything else about the page is the page's own (stray-map/marks.js opens the animal).
//   - Only what the map shows everybody: the kind, the name, the county or city and the district, and the day.
//   - The picture is the animal's own, unless it may show an injury; then it is the map's.
//   - An animal that is gone, a read that fails or takes too long: the page as it is. Nobody waits longer than waitMs.
//   - Search engines are asked to keep none of them: a notice is taken down once the animal is home.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = '/stray-map/', HOME = 'https://eclawbot.com/AiHankApps/stray-map/';
const OPEN = new Set(['recently_seen', 'not_seen_recently', 'unknown']);   // nothing said yet of what became of it
const HURT = new Set(['injured', 'severely_injured', 'trapped']);
const escapeHtml = value => String(value).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const clean = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

// kinds: the App's kinds of animal in Chinese, as the page's own dictionary has them.
function previewOf(animal, kinds) {
    const kind = kinds[animal.type] || kinds.other, place = [clean(animal.city), clean(animal.district)].filter(Boolean).join(' ');
    const day = animal.lostDate ? `走失日期 ${animal.lostDate}` : animal.seenDate ? `有人看到 ${animal.seenDate}` : '';
    const photos = Array.isArray(animal.photos) ? animal.photos : [];
    const hurt = HURT.has(animal.condition) || animal.hasSensitivePhoto === true || photos.some(photo => photo && photo.sensitiveContent === true);
    const shown = photos.find(photo => photo && !photo.isMine && /^https:\/\//.test(photo.url || photo.thumbnailUrl || ''));
    return { title: [[kind, clean(animal.name).slice(0, 40)].filter(Boolean).join(' · '), place].filter(Boolean).join('｜'),
        description: [day, animal.notice && OPEN.has(animal.status) ? '飼主在找牠，打開連結看照片和大概位置。' : '打開連結看牠的照片和大概位置。'].filter(Boolean).join('。'),
        image: !hurt && shown ? shown.url || shown.thumbnailUrl : null };
}
function withPreview(html, id, { title, description, image }) {
    const end = html.indexOf('</head>');
    if (end < 0) return html;
    let head = html.slice(0, end);
    const set = (name, content) => { head = head.replace(new RegExp(`(<meta (?:name|property)="${name}" content=")[^"]*(">)`), (_all, before, after) => before + escapeHtml(content) + after); };
    head = head.replace(/(<title\b[^>]*>)[^<]*/, (_all, tag) => `${tag}${escapeHtml(title)}｜浪浪地圖`);
    set('description', description); set('og:title', title); set('og:description', description); set('og:url', `${HOME}?animal=${id}`); set('og:type', 'article');
    if (image) { set('og:image', image); head = head.replace(/<meta property="og:image:(?:width|height)" content="[^"]*">\n?/g, ''); }   // the size written there is that of the map's own picture
    return `${head}<meta name="robots" content="noindex">\n${html.slice(end)}`;
}

// find(id): the animal as the page gets it, or null. Middleware for /AiHankApps, before its static files.
function createSharePage({ dir, find, stamp = html => html, setHeaders, waitMs = 2500 }) {
    const file = path.join(dir, PAGE, 'index.html');
    let kinds = null;
    return async function sharePage(req, res, next) {
        const id = req.query.animal;
        if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.replace(/index\.html$/, '') !== PAGE || typeof id !== 'string' || !ID.test(id)) return next();
        let timer;
        try {
            const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); });
            const animal = await Promise.race([Promise.resolve(find(id.toLowerCase())).catch(() => null), late]);
            if (!animal) return next();
            const html = withPreview(await fs.promises.readFile(file, 'utf8'), id.toLowerCase(), previewOf(animal, kinds ||= readKinds(dir)));
            if (setHeaders) setHeaders(res, file);
            return res.type('html').send(stamp(html, req.baseUrl + req.path));
        } catch (error) {
            console.error('[stray-map-share]', error.message);   // the preview must never keep the page from opening
            return next();
        } finally { clearTimeout(timer); }
    };
}
// The page's own words for each kind: animals.js names the key, the dictionary the word.
function readKinds(dir) {
    const words = JSON.parse(fs.readFileSync(path.join(dir, 'stray-map-i18n/catalog.json'), 'utf8'))['zh-Hant'];
    const table = fs.readFileSync(path.join(dir, 'stray-map/animals.js'), 'utf8').match(/ANIMALS = \{([\s\S]*?)\};/)[1];
    return Object.fromEntries([...table.matchAll(/(\w+): \['(\w+)'/g)].map(([, type, key]) => [type, words[key]]));
}

module.exports = { createSharePage, previewOf, withPreview, readKinds };
