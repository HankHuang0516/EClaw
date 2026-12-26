/* Public photo cards for the web: a thumbnail map, a photo grid and one detail sheet.
   Read-only. Cards come from the same-origin bridge; photos load from Flickr, where the Stray Map API keeps them
   (cards saved before the move still load from the Stray Map API until their photo has moved). */
(() => {
    'use strict';
    const API = '/api/aihankapps/stray-map/cards';
    const MEDIA = 'https://api-production-8bc1.up.railway.app';
    const LEAFLET_CSS = ['https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css', 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='];
    const LEAFLET_JS = ['https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='];
    const ID = /^photo_[a-f0-9]{32}$/;
    const REGION_KEY = /^[A-Z]{2}\/[A-Z0-9]{0,3}$/;
    const SAFE_HOSTS = new Set(['data.kingcounty.gov', 'kingcounty.gov', 'www.pet.gov.tw',
        'data.gov.tw', 'data.montgomerycountymd.gov',
        'www3.montgomerycountymd.gov', 'www.nokillnetwork.org', 'missionmuseaux.fr',
        'creativecommons.org']);
    // GRID_BATCH: photos join the grid and a region sheet at most 30 at a time, more as the visitor scrolls.
    const PAGE_SIZE = 200, PAGE_BATCH = 5, AUTO_PAGES = 20, MAX_PAGES = 50, GRID_BATCH = 30;
    // Only renditions Flickr itself serves, as the Stray Map API reported them.
    const FLICKR_PHOTO = /^https:\/\/live\.staticflickr\.com\/\d{1,6}\/\d{1,20}_[a-f0-9]{6,40}(?:_[a-z0-9]{1,2})?\.jpg$/;
    const REFRESH_MS = 60000, RETRY_FIRST_MS = 2000, RETRY_MAX_MS = 30000, READ_TIMEOUT_MS = 15000, STALE_MS = 15000, MAP_WAIT_MS = 8000, MAP_STALL_MS = 30000, SLOW_MS = 4000;
    const CACHE_KEY = 'stray-map.cards.v1', CACHE_MAX_AGE = 10 * 60 * 1000, CACHE_MAX_CHARS = 2000000;
    const KINDS = { DOG: ['dog', '🐶'], CAT: ['cat', '🐱'], BIRD: ['bird', '🐦'], RABBIT: ['rabbit', '🐰'], OTHER: ['otherAnimal', '🐾'] };
    const TYPES = { FOUND: 'found', LOST: 'lost', SIGHTING: 'sighting' };

    const T = window.StrayMapLanguage, Regions = window.StrayMapRegions;
    const $ = id => document.getElementById(id);
    const el = {
        cards: $('cards'), status: $('status'), announce: $('announce'), empty: $('empty'), search: $('search'), more: $('more'), region: $('region'), kinds: $('kinds'), older: $('older'), olderText: $('older-text'), cardsTitle: $('cards-title'),
        mapView: $('map-view'), listView: $('list-view'), showMap: $('show-map'), showList: $('show-list'), mapRoot: $('region-map'),
        mapExtra: $('map-extra'), sentinel: $('sentinel'), marksList: $('marks-list'), marksWorld: $('marks-list-world'), emptyWorld: $('empty-world'), mapFrame: document.querySelector('.map-frame'), line: $('region-line'),
        notice: $('map-notice'), noticeText: $('map-notice-text'), noticeGo: $('map-notice-go'),
        sheet: $('region-sheet'), sheetTitle: $('region-title'), sheetGrid: $('region-grid'), sheetBody: $('region-body'),
        sheetSentinel: $('region-sentinel'), sheetClose: $('region-close'),
        detail: $('detail'), detailPanel: document.querySelector('#detail .detail'), detailClose: $('detail-close'), detailTitle: $('detail-title'),
        detailNotice: $('detail-removed'), detailContent: $('detail-content'), detailPhoto: $('detail-photo'), detailPlace: $('detail-place'),
        detailChecked: $('detail-checked'), detailActions: $('detail-actions'), detailFacts: $('detail-facts'), detailSource: $('detail-source'),
        detailSourceText: $('detail-source-text'), detailVerify: $('detail-verify'),
    };
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    // ---- state kept in the history entry, so a reload or a return from Settings lands where the visitor was ----
    function cleanLayer(layer) {
        if (layer?.t === 'card' && ID.test(layer.id || '')) return { t: 'card', id: layer.id };
        if (layer?.t === 'region' && Array.isArray(layer.keys) && layer.keys.length > 0 && layer.keys.length <= 80 &&
            layer.keys.every(key => typeof key === 'string' && REGION_KEY.test(key))) return { t: 'region', keys: [...layer.keys] };
        return null;
    }
    function readSaved(state) {
        const sm = state && typeof state === 'object' && state.sm && typeof state.sm === 'object' ? state.sm : null;
        if (!sm) return null;
        const text = value => typeof value === 'string' && value.length <= 500 ? value : '';
        const offset = value => Number.isFinite(value) ? Math.max(0, value) : 0;
        const found = (Array.isArray(sm.layers) ? sm.layers : []).map(cleanLayer).filter(Boolean);
        return {
            mode: sm.mode === 'list' ? 'list' : 'map',
            filters: { search: text(sm.filters?.search), region: REGION_KEY.test(sm.filters?.region || '') ? sm.filters.region : '', kind: Object.hasOwn(KINDS, sm.filters?.kind || '') ? sm.filters.kind : '' },
            pages: Number.isInteger(sm.pages) && sm.pages >= PAGE_BATCH && sm.pages <= MAX_PAGES ? sm.pages : PAGE_BATCH,
            shown: Number.isInteger(sm.shown) && sm.shown >= GRID_BATCH && sm.shown <= 20000 ? sm.shown : GRID_BATCH,
            listY: offset(sm.listY), mapY: offset(sm.mapY),
            view: sm.view && [sm.view.lat, sm.view.lng, sm.view.zoom].every(Number.isFinite) ? { lat: sm.view.lat, lng: sm.view.lng, zoom: sm.view.zoom } : null,
            away: ['step', 'on'].includes(sm.away) ? sm.away : '', old: sm.old === true, listWorld: sm.listWorld === true,
            marksShown: Number.isInteger(sm.marksShown) && sm.marksShown > 0 && sm.marksShown <= 20000 ? sm.marksShown : 0,
            // At most one region sheet with one photo on top of it.
            layers: [found.find(layer => layer.t === 'region'), found.find(layer => layer.t === 'card')].filter(Boolean),
        };
    }
    const saved = readSaved(history.state);
    const filters = saved ? saved.filters : { search: '', region: '', kind: '' };
    let mode = saved ? saved.mode : 'map', shown = saved ? saved.shown : GRID_BATCH;
    let manualPages = saved ? saved.pages : PAGE_BATCH;   // how far the visitor asked to load; filtering reads further on its own
    let listY = saved ? saved.listY : 0, mapY = saved ? saved.mapY : 0, view = saved ? saved.view : null, layers = saved ? saved.layers : [];
    // 'step' in the history entry made by "see the whole world", so Back leads home from it; 'on' in entries made after it.
    let away = saved ? saved.away : '';
    // Entries from "see the whole world" pressed in the list on: Back from there returns to the area, and the county, it was pressed in.
    let listWorld = saved ? saved.listWorld : false;
    // Whether what is older than 90 days, or has no date, is on the map, in the list and in the numbers too.
    let old = saved ? saved.old : false, marksShown = saved ? saved.marksShown : 0;
    let pendingScroll = saved ? (mode === 'list' ? listY : mapY) : null;

    let items = [], filtered = [], cursor = null, clockSkew = 0, lastUpdated = null, failureAt = null;
    // What the last successful read from the source listed. Only this can say a card is gone: a card missing from
    // `items` may just as well have run out of time while the connection was down, or sit beyond the pages read.
    let lastRead = null;   // { ids: Set of card ids, complete: true when every page was read }
    let lastCard = null, detailState = null;   // the open photo's card as last read; 'card', 'removed' or 'waiting'
    let generation = 0, controller = null, refreshTimer = null, retryDelay = RETRY_FIRST_MS, reading = false, pagesLoaded = 0, lastAttemptAt = 0;
    let map = null, mapState = 'idle', mapRetry = RETRY_FIRST_MS, tilesFailed = false, sheetShown = GRID_BATCH, saveTimer = null;
    let namedCountries = new Set();
    let detailTrigger = null, detailOrigin = null, sheetTrigger = null, regionOpenedAt = 0, leaving = false, leavingTimer = null, pressedOnBackdrop = false;
    // sheetOrigin: the thumbnail just tapped, for the photos to fly out of. pointed: the photo whose place is drawn on
    // the map (pointed at, focused, or just looked at); seen: the one the visitor came back from.
    let sheetOrigin = null, pointed = null, seen = null;
    const cardNodes = new Map(), thumbNodes = new Map(), haystacks = new Map();
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    function snapshot() {
        return { mode, filters: { ...filters }, pages: manualPages, shown, listY, mapY, away, old, listWorld, marksShown: window.StrayMapList?.state().shown || marksShown, view: map ? map.getView() : view,
            layers: layers.map(layer => layer.t === 'region' ? { t: 'region', keys: [...layer.keys] } : { t: 'card', id: layer.id }) };
    }
    // Safari refuses more than 100 history writes in 30 seconds. A refused write must not break the page, and a
    // refused push must not leave a layer on screen that Back knows nothing about, so the caller is told.
    function save(push = false, leavingHome = false) {
        clearTimeout(saveTimer);
        const base = history.state && typeof history.state === 'object' ? history.state : {}, before = away;
        if (push) away = leavingHome ? 'step' : away && 'on';
        try { if (push) history.pushState({ ...base, sm: snapshot() }, ''); else history.replaceState({ ...base, sm: snapshot() }, ''); return true; } catch (_) { away = before; return false; }
    }
    function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 250); }
    // Puts the page where the current view was left. A list with no cards yet is put there when they arrive.
    function placeScroll() {
        const y = mode === 'list' ? listY : mapY;
        // The top of the list needs no waiting for; waiting would only pull back a visitor who has scrolled meanwhile.
        if (mode === 'list' && y > 0 && !listReady()) { pendingScroll = y; return; }
        pendingScroll = null; window.scrollTo(0, y);
    }
    // Not while a photo covers the page, and not while a saved position is still waiting for its cards to arrive.
    function rememberScroll() { if (cardLayer() || pendingScroll !== null) return; if (mode === 'list') listY = window.scrollY; else mapY = window.scrollY; }

    // ---- text ----
    const now = () => Date.now() + clockSkew;
    const clean = value => typeof value === 'string' ? value.trim() : '';
    // Thai defaults to the Buddhist calendar; the rest of the page writes Gregorian years.
    const dateLocale = () => T.locale === 'th' ? 'th-u-ca-gregory' : T.locale;
    const number = value => new Intl.NumberFormat(T.locale).format(value);
    const countText = value => T.t(value === 1 ? 'countOne' : 'count', { count: number(value) });
    const clock = date => new Intl.DateTimeFormat(dateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    const dayClock = date => new Intl.DateTimeFormat(dateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    // Object.hasOwn: a card whose kind happened to be "constructor" must not find something on the prototype.
    const kindOf = card => Object.hasOwn(KINDS, card.animalKind) ? KINDS[card.animalKind] : null;
    const typeOf = card => Object.hasOwn(TYPES, card.type) ? TYPES[card.type] : null;
    const kindName = card => kindOf(card) ? T.t(kindOf(card)[0]) : clean(card.animalKind);
    const kindEmoji = card => (kindOf(card) || KINDS.OTHER)[1];
    const kindLine = card => `${kindEmoji(card)} ${kindName(card)}`.trim();
    const typeName = card => typeOf(card) ? T.t(typeOf(card)) : '';
    const regionLine = (card, withCountry) => { const key = Regions.key(card); return key ? Regions.label(key, T.locale, { withCountry }) : ''; };
    // A group whose region the page cannot name, in a country where other regions are named, is the rest of that
    // country and not the whole of it. (One card's own line just says the country: that much is known.)
    function groupLabel(key) {
        const { country, sub } = Regions.split(key);
        return !sub && namedCountries.has(country) ? T.t('regionOther', { country: Regions.countryName(country, T.locale) }) : Regions.label(key, T.locale, { withCountry: true });
    }
    const photoAlt = card => [kindName(card), regionLine(card, true)].filter(Boolean).join(' · ') || T.t('animalPhoto');
    const sourceLanguage = card => clean(card.locale) && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(card.locale) ? card.locale : '';
    // large: the detail sheet; thumbnails everywhere else.
    function photoUrl(card, large = false) {
        if (!ID.test(card.id)) return '';
        const flickr = card.photo?.flickr, chosen = flickr && typeof flickr === 'object' ? (large ? flickr.url : flickr.thumbnailUrl) : null;
        if (typeof chosen === 'string' && FLICKR_PHOTO.test(chosen)) return chosen;
        const expected = `/external-intake/v1/photo-media/${card.id}`;
        return card.photo?.url === expected ? MEDIA + expected : '';
    }
    function safeLink(value) {
        try {
            const url = new URL(value);
            if (url.protocol !== 'https:' || url.username || url.password || url.port || !SAFE_HOSTS.has(url.hostname)) return null;
            // These two source URLs have narrowly documented public contracts.
            if (url.hostname === 'data.gov.tw' && (url.pathname !== '/dataset/85903' || url.search || url.hash)) return null;
            if (url.hostname === 'data.montgomerycountymd.gov' &&
                (!/^\/resource\/e54u-qx42\/row-[a-z\d]{4}[-._~][a-z\d]{4}[-._~][a-z\d]{4}\.json$/.test(url.pathname) || url.search || url.hash)) return null;
            return url.href;
        } catch (_) { return null; }
    }
    function recordedDate(observation) {
        if (!observation || !['DATE', 'INSTANT'].includes(observation.precision)) return '';
        const value = clean(observation.value);
        if (observation.precision === 'DATE') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
        return Number.isFinite(Date.parse(value)) ? dayClock(new Date(value)) : '';
    }
    function paragraph(text, language) {
        const p = document.createElement('p'); if (language) p.lang = language; p.textContent = text; return p;
    }
    function anchor(text, href, className, language) {
        const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        if (className) a.className = className; if (language) a.lang = language; a.textContent = text; return a;
    }

    // ---- photos ----
    // Cards saved before the move to Flickr still load from the media endpoint, which allows each visitor 120 requests
    // a minute, so a page full of photos can run into the limit. Photos therefore load only when they come into view,
    // a few at a time and under that limit, and one that fails is asked for again by itself before the page gives up on it.
    const PHOTO_PARALLEL = 6, PHOTO_PER_MINUTE = 100, PHOTO_RETRIES = [1500, 4000, 10000, 30000];
    const photoQueue = [], photoStamps = [];
    let photoActive = 0, photoTimer = null;
    const photoWatcher = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) { photoWatcher.unobserve(entry.target); queuePhoto(entry.target.photoJob); }
    }, { rootMargin: '300px 0px' }) : null;
    function queuePhoto(job) {
        if (!job || job.queued || job.finished) return;
        job.queued = true; photoQueue.unshift(job);   // newest first: what is on screen now goes before what was scrolled past
        pumpPhotos();
    }
    function pumpPhotos() {
        clearTimeout(photoTimer); photoTimer = null;
        const moment = Date.now();
        while (photoStamps.length && moment - photoStamps[0] >= 60000) photoStamps.shift();
        while (photoActive < PHOTO_PARALLEL && photoQueue.length && photoStamps.length < PHOTO_PER_MINUTE) {
            const job = photoQueue.shift(); job.queued = false;
            // Scrolled away or closed before its turn: wait until it is in view again instead of spending a request.
            if (!job.img.isConnected) { if (photoWatcher) photoWatcher.observe(job.img); continue; }
            photoStamps.push(moment); photoActive++;
            const settle = loaded => {
                job.img.removeEventListener('load', onLoad); job.img.removeEventListener('error', onError);
                photoActive--;
                if (loaded) job.finished = true;
                // Failed after it left the page (a closed sheet, a photo since replaced): nothing to say about it now.
                // A tile is asked for again when it is next in view; a photo opened on its own is simply dropped.
                else if (!job.img.isConnected) { if (photoWatcher && !job.urgent) photoWatcher.observe(job.img); else job.finished = true; }
                else if (job.tries < PHOTO_RETRIES.length) setTimeout(() => queuePhoto(job), PHOTO_RETRIES[job.tries++]);
                else { job.finished = true; job.onFail(); }
                pumpPhotos();
            };
            const onLoad = () => settle(true), onError = () => settle(false);
            job.img.addEventListener('load', onLoad); job.img.addEventListener('error', onError);
            job.img.removeAttribute('src'); job.img.src = job.url;
        }
        if (photoQueue.length) photoTimer = setTimeout(pumpPhotos, photoStamps.length >= PHOTO_PER_MINUTE ? Math.max(500, 60000 - (moment - photoStamps[0])) : 300);
    }
    // urgent: the visitor asked for this very photo (the detail sheet), so it does not wait to scroll into view.
    function loadPhoto(img, url, onFail, urgent = false) {
        img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
        const job = { img, url, onFail, urgent, tries: 0, queued: false, finished: false };
        img.photoJob = job;
        if (urgent || !photoWatcher) queuePhoto(job); else photoWatcher.observe(img);
    }

    // ---- photo tiles: the same button in the grid and in a region sheet ----
    function photoFrame(card) {
        const frame = document.createElement('span'); frame.className = 'photo';
        const missing = () => { frame.classList.add('missing'); frame.replaceChildren(document.createTextNode(T.t('photoUnavailable'))); };
        const url = photoUrl(card);
        if (!url) { missing(); return frame; }
        const img = document.createElement('img'); img.alt = ''; frame.append(img);
        loadPhoto(img, url, missing);
        return frame;
    }
    function tile(first, className, captions) {
        let card = first;
        const button = document.createElement('button'); button.type = 'button'; button.className = className; button.dataset.id = card.id;
        const frame = photoFrame(card); button.append(frame);
        const spans = captions(card).map(([name]) => { const span = document.createElement('span'); span.className = name; button.append(span); return span; });
        // Run again when the language changes or the source corrects a card: the words change, the photo is not requested again.
        button.relabel = () => {
            button.setAttribute('aria-label', T.t('viewAnimal', { name: [kindName(card), regionLine(card, true)].filter(Boolean).join(' · ') }));
            captions(card).forEach(([, text], index) => { spans[index].textContent = text; spans[index].hidden = !text; });
            if (frame.classList.contains('missing')) frame.textContent = T.t('photoUnavailable');
        };
        button.setCard = next => { if (next !== card) { card = next; button.relabel(); } };
        button.relabel();
        button.addEventListener('click', () => openCard(card.id, button));
        return button;
    }
    // One node per card for the grid and one for region sheets, kept while the card is live, so reopening a region
    // or returning to the list does not spend photo requests on pictures already loaded.
    function cached(cache, card, className, captions) {
        let node = cache.get(card.id);
        if (node) node.setCard(card); else { node = tile(card, className, captions); cache.set(card.id, node); }
        return node;
    }
    const gridCard = card => cached(cardNodes, card, 'card', current => [['card-kind', kindLine(current)], ['card-region', regionLine(current, true)]]);
    const sheetThumb = card => cached(thumbNodes, card, 'thumb', current => [['thumb-kind', kindLine(current)]]);
    // Replace children only when the sequence of ids changed, so photos already on screen never reload or flicker.
    function sync(container, list, make) {
        const nodes = list.map(make);
        const have = Array.from(container.children, node => node.dataset.id || '');
        if (have.length === list.length && list.every((card, index) => card.id === have[index])) return;
        // Only more at the end (the next 30 joined): add just those, so nothing on screen is taken out and put back
        // and a photo the keyboard is on keeps the focus.
        if (have.length < list.length && have.every((id, index) => id === list[index].id)) { container.append(...nodes.slice(have.length)); return; }
        container.replaceChildren(...nodes);
    }

    // ---- filters ----
    function haystack(card) {
        let text = haystacks.get(card.id);
        if (text === undefined) {
            const key = Regions.key(card), kind = kindOf(card), type = typeOf(card);
            text = [card.id, card.source?.reference, card.title, card.description, card.type, card.animalKind, card.source?.label,
                ...(kind ? T.labels(kind[0]) : []), ...(type ? T.labels(type) : []), ...(key ? Regions.searchTerms(key) : []),
                ...(Array.isArray(card.identifyingFeatures) ? card.identifyingFeatures.map(feature => feature?.label) : [])]
                .map(clean).filter(Boolean).join('\n').toLocaleLowerCase().replace(/臺/g, '台');
            haystacks.set(card.id, text);
        }
        return text;
    }
    const filtering = () => Boolean(filters.search.trim() || filters.region || filters.kind);
    // While a filter is on, read far enough that it covers every card; afterwards go back to what the visitor asked for.
    const basePages = () => filtering() ? Math.max(manualPages, AUTO_PAGES) : manualPages;
    // An open photo that the loaded pages do not contain may simply be further down the feed, so reading goes on for it.
    function soughtId() { const layer = cardLayer(); return layer && !items.some(card => card.id === layer.id) ? layer.id : ''; }
    const wantedPages = () => soughtId() && cursor ? MAX_PAGES : basePages();
    let anywhere = 0;   // the photo cards that fit the kind and the words, whatever the region chosen
    function applyFilters() {
        const query = filters.search.trim().toLocaleLowerCase().replace(/臺/g, '台');
        const fit = items.filter(card => (!filters.kind || card.animalKind === filters.kind) && (!query || haystack(card).includes(query)));
        anywhere = fit.length; filtered = filters.region ? fit.filter(card => Regions.key(card) === filters.region) : fit;
    }
    function chip(kind, text) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'chip'; button.dataset.kind = kind; button.textContent = text;
        button.addEventListener('click', () => { if (filters.kind === kind) return; filters.kind = kind; shown = GRID_BATCH; render(); save(); });
        return button;
    }
    function renderControls() {
        // Taiwan first, every county of it: the marked animals there say which one they are in. Those of other countries do
        // not, so the other regions are only the photo cards' own, under a heading that says so.
        const keys = [...new Set(items.map(Regions.key).filter(Boolean))];
        if (filters.region && !keys.includes(filters.region)) keys.push(filters.region);
        const elsewhere = keys.filter(key => !Regions.isCounty(key)).map(key => [key, groupLabel(key)]).sort((a, b) => a[1].localeCompare(b[1], T.locale));
        const groups = [[Regions.countryName('TW', T.locale), Regions.TAIWAN.map(key => [key, Regions.label(key, T.locale)])], [T.t('regionElsewhere'), elsewhere]].filter(([, options]) => options.length);
        const regionSignature = `${T.locale}|${elsewhere.map(option => option.join('=')).join(',')}`;
        if (el.region.dataset.signature !== regionSignature) {
            el.region.replaceChildren(new Option(T.t('regionAll'), ''), ...groups.map(([name, options]) => {
                const group = document.createElement('optgroup'); group.label = name; group.append(...options.map(([key, text]) => new Option(text, key))); return group;
            }));
            el.region.dataset.signature = regionSignature;
        }
        el.region.value = filters.region;
        // The kinds among the photo cards and among the animals on the map; every kind until the server has said which there are.
        const marked = window.StrayMapMarks?.kinds() || window.StrayMapList?.state().kinds || Object.keys(KINDS);
        const kinds = Object.keys(KINDS).filter(kind => kind === filters.kind || marked.includes(kind) || items.some(card => card.animalKind === kind));
        const kindSignature = `${T.locale}|${kinds.join(',')}`;
        if (el.kinds.dataset.signature !== kindSignature) {
            el.kinds.replaceChildren(chip('', T.t('all')), ...kinds.map(kind => chip(kind, `${KINDS[kind][1]} ${T.t(KINDS[kind][0])}`)));
            el.kinds.dataset.signature = kindSignature;
        }
        renderOlder();
        for (const node of el.kinds.children) node.setAttribute('aria-pressed', String(node.dataset.kind === filters.kind));
    }

    // The region chosen, when the marked animals can be asked for by it.
    const county = () => Regions.isCounty(filters.region) ? filters.region : '';
    // "Also show older notices", with how many of those there are on the map, or in the list. While the server is still
    // reading, the ones it has found so far are not how many there are, so no number is given.
    function renderOlder() {
        const list = mode === 'list' ? window.StrayMapList?.state() : null, marks = mode === 'map' && map ? window.StrayMapMarks?.inView() : null;
        const count = list ? (list.known && !list.partial ? list.older : null) : marks && marks.state === 'ready' && !marks.partial ? marks.older : null;
        const waiting = list ? list.phase === 'loading' && !list.late : marks?.state === 'loading';
        el.older.setAttribute('aria-checked', String(old));
        if (count === null && el.olderText.textContent && el.olderText.dataset.locale === T.locale && waiting) return;   // for the moment until the answer comes
        el.olderText.textContent = count === null ? T.t('olderToggle') : T.t('olderToggleCount', { count: number(count) }); el.olderText.dataset.locale = T.locale;
    }

    // ---- status line: the count always equals what the grid, map and sheets show ----
    // The list holds the animals of the map's area and the photo cards, and says how many of each. Over the map the line counts
    // what is on screen, both kinds, and then the whole world's number, or, while the
    // server is still counting, the photo cards that are not on screen. It never puts a number on what it could not
    // read, says "or more" when the source sent only the newest of a longer list, and names no country for the marked
    // animals: they come with a spot, not with a country.
    // Until the first answer has come there is no count (null): the photo cards alone would look like all there is.
    let lastCounts = null, lastListCounts = null;
    function countParts() {
        const cards = [filtering() ? T.t('countFiltered', { count: number(filtered.length), total: number(items.length) }) : T.t('photosCount', { count: countText(items.length) })];
        const list = mode === 'list' ? window.StrayMapList?.state() : null;
        if (list?.phase === 'loading' && lastListCounts && !list.late) return lastListCounts;   // for the moment until this question is answered
        // No number for what is not known; that it cannot be read, the list says itself.
        if (list?.phase === 'loading') return null;
        if (list?.phase === 'failed') return filtered.length ? [T.t('photosCount', { count: countText(filtered.length) })] : [];
        if (list?.known) {
            const parts = [], asked = Boolean(filters.search.trim() || county());
            // Still being read: what was found for a search is on screen, so it is at least that many; without one, as on the map, no number.
            if ((list.reading && !asked) || ((list.reading || list.partial) && !list.total)) parts.push(T.t('gathering'));
            else if (asked) parts.push(T.t(list.partial ? 'foundAtLeast' : 'foundCount', { count: countText(list.total) }));
            else if (list.total) parts.push(T.t(list.partial ? 'hereAtLeast' : 'hereCount', { count: countText(list.total) }));
            else if (!filtered.length) parts.push(T.t('hereNone'));
            if (filtered.length) parts.push(T.t('photosCount', { count: countText(filtered.length) }));
            return lastListCounts = parts;
        }
        const marks = map && mode === 'map' ? window.StrayMapMarks?.inView() : null;
        if (mode === 'map' && !map && mapState !== 'failed') return lastCounts;   // the map itself is still on its way
        if (!marks) return cards;
        if (marks.state === 'failed') return lastCounts = cards;
        if (marks.state === 'loading') return lastCounts;   // for the moment until the answer for this view comes
        const total = marks.world === null ? null : marks.world + filtered.length - map.unplacedCount();
        const rest = map.cardsOffScreen(), here = filtered.length - map.unplacedCount() - rest.length + marks.count;
        const parts = [];
        if (marks.reading) parts.push(T.t('gathering'));
        else if (here) parts.push(T.t(marks.partial ? 'hereAtLeast' : 'hereCount', { count: countText(here) }));
        if (total !== null) { if (total > here) parts.push(T.t('worldCount', { count: countText(total) })); }
        else if (rest.length) {
            const abroad = !Regions.isArea(home) && map.homeInView() && !rest.some(card => Regions.split(Regions.key(card)).country === home);
            parts.push(T.t(abroad ? 'elsewhereCountries' : 'elsewherePlaces', { count: countText(rest.length) }));
        }
        if (!parts.length) parts.push(marks.partial || map.unplacedCount() ? cards[0] : T.t('hereNone'));
        return lastCounts = parts;
    }
    const connectionText = () => navigator.onLine ? T.t('connectionLost', { time: clock(failureAt) }) : T.t('offline');
    const unknownList = () => Boolean(failureAt) && items.length === 0;
    let slow = false;   // the first answer has not come for some seconds: the page says why nothing is there yet
    setTimeout(() => { slow = true; if (!failureAt) try { renderStatus(); } catch (error) { console.error(error); } }, SLOW_MS);
    function renderStatus() {
        const parts = [], spoken = [];
        const say = (text, aloud = true) => { parts.push(text); if (aloud) spoken.push(text); };
        // With the connection down and every card past its time, the page does not know the count: it says so by saying nothing.
        const counts = lastUpdated && !unknownList() ? countParts() : [];
        for (const part of counts || []) say(part);
        if (failureAt) say(connectionText());
        else if (lastUpdated && counts) {
            say(T.t('updated', { time: clock(lastUpdated) }), false);   // the clock changes every minute; not worth reading aloud
            if (cursor) say(T.t(reading && pagesLoaded < wantedPages() ? 'loadingMore' : 'moreHint'));
        } else say(T.t(slow && !lastCounts && !lastListCounts ? 'slowConnection' : 'loading'));
        if (mapState === 'failed') say(T.t('mapNoMap'));
        // Each part stays in one piece where it fits, so a narrow screen breaks the line between parts.
        const line = parts.join(' · ');
        if (el.status.textContent !== line) el.status.replaceChildren(...parts.flatMap((part, index) => {
            const span = document.createElement('span'); span.textContent = index < parts.length - 1 ? `${part} ·` : part;
            return index ? [' ', span] : [span];
        }));
        if (el.announce.textContent !== spoken.join(' · ')) el.announce.textContent = spoken.join(' · ');
    }

    // ---- list ----
    function renderGrid() {
        sync(el.cards, filtered.slice(0, shown), gridCard);
        el.more.hidden = !(lastUpdated && cursor && shown >= filtered.length && manualPages < MAX_PAGES);
        el.more.disabled = reading;
    }
    // Whether there is anything, said once. Decided after the list above has been told what is asked, and again when it
    // has its answer: while it has anything to say, or animals to show, the words down here would contradict it.
    function renderEmpty() {
        const above = mode === 'list' && window.StrayMapList?.state().phase;
        el.empty.hidden = Boolean(above) || filtered.length > 0 || !lastUpdated || unknownList();
        const far = mode === 'list' && !el.empty.hidden && filters.region ? window.StrayMapList?.elsewhere(question()) : null;
        el.empty.textContent = far ? far.line : T.t(filtering() ? 'emptyFiltered' : 'empty');
        el.emptyWorld.hidden = !far; if (far) el.emptyWorld.textContent = far.button;
    }
    function loadMore() {
        if (reading || !cursor || manualPages >= MAX_PAGES) return;
        manualPages = Math.min(MAX_PAGES, Math.max(manualPages, pagesLoaded) + PAGE_BATCH);
        void update();
    }

    // ---- map: the map library is fetched after the page is up, so a slow CDN can never hold the whole page back ----
    const home = (() => {
        let zone = '';
        try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { /* go by the language */ }
        return Regions.placeOf(zone, navigator.language);
    })();
    const mapFiles = { css: null, js: null };
    function mapFile(kind) {
        if (!mapFiles[kind]) mapFiles[kind] = new Promise(resolve => {
            const [url, integrity] = kind === 'css' ? LEAFLET_CSS : LEAFLET_JS;
            const node = document.createElement(kind === 'css' ? 'link' : 'script');
            if (kind === 'css') { node.rel = 'stylesheet'; node.href = url; } else node.src = url;
            node.integrity = integrity; node.crossOrigin = 'anonymous';
            let settled = false;
            const settle = ok => {
                if (settled) return;
                settled = true; clearTimeout(timer);
                if (!ok) { node.remove(); mapFiles[kind] = null; }   // forgotten, so the next attempt asks for it again
                resolve(ok);
            };
            // A request that neither arrives nor fails is given up on as well.
            const timer = setTimeout(settle, MAP_STALL_MS, false);
            node.addEventListener('load', () => settle(true)); node.addEventListener('error', () => settle(false));
            // The library's stylesheet goes in front of the page's own, so the page's rules for the map keep the last word.
            const own = kind === 'css' ? document.querySelector('link[rel="stylesheet"]') : null;
            if (own) own.before(node); else document.head.append(node);
        });
        return mapFiles[kind];
    }
    const mapLibrary = () => Promise.all([mapFile('css'), mapFile('js')]).then(([css, js]) => css && js && Boolean(window.L && window.StrayRegionMap));
    async function ensureMap() {
        if (map) { map.invalidate(); return; }
        if (mapState !== 'idle') return;
        mapState = 'loading'; renderMapNotes();
        const library = mapLibrary();
        const ok = await Promise.race([library, new Promise(resolve => setTimeout(resolve, MAP_WAIT_MS, false))]);
        if (ok) map = window.StrayRegionMap.create({
            root: el.mapRoot, photoUrl, loadPhoto, fallbackText: kindEmoji, countText: number, initialView: view, homeCountry: home,
            reduceMotion: () => reduceMotion.matches, topRoom: noticeRoom,
            zoomText: () => [T.t('mapZoomIn'), T.t('mapZoomOut')],
            describe: ({ keys, count }) => keys.length === 1
                ? T.t('mapClusterOne', { region: groupLabel(keys[0]), count: countText(count) })
                : T.t('mapClusterManyOpen', { count: countText(count), regions: number(keys.length) }),
            onOpen: openRegion,
            onMove: zooming => placeLine(zooming),
            onBlankClick: () => { if (layers.length === 1 && layers[0].t === 'region') closeTop(); },
            onViewChange: next => { view = next; saveSoon(); },
            onTiles: ok => { tilesFailed = !ok; renderMapNotes(); },
        });
        if (map && listWorld && !view) map.visitWorld();   // asked for in the list, before there was a map
        if (map) { mapState = 'ready'; mapRetry = RETRY_FIRST_MS; render(); return; }
        // Blocked, offline or too slow: show the photos as a list instead of an empty box, and keep asking quietly.
        mapState = 'failed'; el.showMap.disabled = true;
        if (mode === 'map') { rememberScroll(); layers = layers.filter(layer => layer.t !== 'region'); applyMode('list'); save(); render(); placeScroll(); }
        else render();
        awaitMapLibrary(library);
    }
    // When the library does arrive (late, or on a later attempt) the Map button works again; the visitor's
    // current view is left alone.
    function awaitMapLibrary(attempt) {
        void attempt.then(ok => {
            if (mapState !== 'failed') return;
            if (ok) { mapState = 'idle'; mapRetry = RETRY_FIRST_MS; el.showMap.disabled = false; render(); return; }
            setTimeout(() => awaitMapLibrary(document.hidden || !navigator.onLine ? Promise.resolve(false) : mapLibrary()), mapRetry);
            mapRetry = Math.min(mapRetry * 2, RETRY_MAX_MS);
        });
    }
    function renderMapNotes() {
        const lines = [];
        if (mapState === 'loading') lines.push(T.t('loading'));
        if (tilesFailed) lines.push(T.t('mapTileFail'));
        const unplaced = map ? map.unplacedCount() : 0;
        if (unplaced) lines.push(T.t('mapNoRegion', { count: countText(unplaced) }));
        // The filter is also for the animals App users marked: with some of those on screen, something does match.
        if (lastUpdated && !filtered.length && !unknownList() && !(map && window.StrayMapMarks?.inView().count)) lines.push(T.t(filtering() ? 'emptyFiltered' : 'empty'));
        el.mapExtra.hidden = lines.length === 0; el.mapExtra.textContent = lines.join(' ');
    }

    // ---- the note over the map while no photo card is in the visitor's own country ----
    // At home it offers the whole world, and says nobody has marked an animal there when that is so; anywhere else
    // it offers the way back. A country with photo cards never sees it. It says "nobody yet" only when both sources
    // have really answered and nothing at all is on screen; with animals in sight (marked by App users, or just over
    // the border) it is only the button, and that steps aside once the visitor has zoomed in on part of the country.
    let noticeMovedAt = 0, noticeRoomUsed = 0;
    // How much of the map's top the note takes, at least the height of its button alone. It only ever grows: fitting a
    // country can bring a neighbour's animals into sight and shorten the note, and fitting it again for the shorter
    // note would take them out of sight and lengthen it, without end.
    const noticeRoom = () => { noticeRoomUsed = Math.max(56, noticeRoomUsed, el.notice.hidden ? 0 : el.notice.offsetTop + el.notice.offsetHeight + 2); return noticeRoomUsed; };
    // Browsers name countries (Intl.DisplayNames) but not all of them continents.
    const CONTINENTS = { '150': 'areaEurope', 142: 'areaAsia', '002': 'areaAfrica', '019': 'areaAmericas', '009': 'areaOceania' };
    // Whether the visitor has left home: it is off the screen, or it is one country (or continent) among all the others.
    const gone = () => home !== '001' && (!map.homeInView() || (map.worldInView() && (!Regions.isArea(home) || Boolean(away))));
    // "See the whole world", with how many animals are on it when that is known: the marked ones and the photo cards.
    function worldButton(marks) {
        const total = marks.world === null ? 0 : marks.world + filtered.length - map.unplacedCount();
        return total ? T.t('seeWorld', { count: number(total) }) : T.t('backWorld');
    }
    function renderNotice() {
        const known = map && mode === 'map' && lastUpdated && !unknownList();
        const empty = known && !items.some(card => Regions.split(Regions.key(card)).country === home);
        let line = '', button = '';
        if (empty && gone()) button = T.t('backHome', { country: Object.hasOwn(CONTINENTS, home) ? T.t(CONTINENTS[home]) : Regions.countryName(home, T.locale) });
        else if (empty) {
            const marks = window.StrayMapMarks?.inView() || { state: 'failed', count: 0, world: null };
            const waiting = marks.state === 'loading', somethingShown = marks.count > 0 || map.regionInView();
            // Moving about at home: leave the note as it is until the answer for the new view comes.
            if (waiting && !somethingShown && el.notice.dataset.at === 'home') return;
            if (somethingShown) { if (map.wholeHomeInView() && !map.worldInView()) button = worldButton(marks); }
            else if (!waiting) {
                if (filtering()) line = filtered.length ? T.t('emptyFiltered') : '';   // with none anywhere, the note under the map says it
                // The newest of a longer list has none here: older ones may still be, so the words are about new ones.
                else if (marks.state === 'ready' && !cursor) line = T.t(marks.partial || marks.older ? 'homeQuiet' : 'homeEmpty');
                if (!map.worldInView()) button = worldButton(marks);
            }
        }
        el.notice.hidden = !line && !button; el.notice.dataset.at = el.notice.hidden ? '' : gone() ? 'away' : 'home';
        el.noticeText.hidden = !line; el.noticeText.textContent = line;
        el.noticeGo.hidden = !button; el.noticeGo.textContent = button;
        const used = noticeRoomUsed;
        if (el.notice.dataset.at === 'home' && used && noticeRoom() > used) map.refit();
    }
    // The same button in the list, where nothing of the kind is in the area or county asked about: the list goes to the
    // whole world where it stands, and the map with it. One step for Back to undo.
    const WHOLE_WORLD = { south: -90, north: 90, west: -180, east: 180 };
    function listTheWorld() {
        if (mode !== 'list' || leaving || layers.length || Date.now() - noticeMovedAt < 700) return;
        noticeMovedAt = Date.now();
        rememberScroll(); save();
        const before = [filters.region, listWorld];
        filters.region = ''; listWorld = true;
        if (!save(true, !away)) { [filters.region, listWorld] = before; return; }
        if (map) map.visitWorld(); else view = null;
        listBox = WHOLE_WORLD; shown = GRID_BATCH; listY = 0; pendingScroll = null;
        render(); window.scrollTo(0, 0); save();
    }
    function pressNotice() {
        // The second tap of a double tap must not undo the first.
        if (!map || leaving || layers.length || Date.now() - noticeMovedAt < 700) return;
        noticeMovedAt = Date.now();
        if (!gone()) {
            save();
            if (away || save(true, true)) map.visitWorld();
        } else if (away === 'step') {
            // The step before this one is home, exactly as it was left.
            leaving = true; clearTimeout(leavingTimer);
            leavingTimer = setTimeout(() => { leaving = false; if (away === 'step') { away = ''; map.goHome(); save(); } }, 700);
            history.back();
        } else { away = ''; listWorld = false; map.goHome(); save(); }
    }

    // ---- sheets: opening a region or a photo adds a history entry, so Back closes one layer at a time ----
    function reveal(node) {
        node.dataset.closing = '';
        if (!node.hidden && node.classList.contains('open')) return;
        node.hidden = false; void node.offsetWidth; node.classList.add('open');
    }
    function conceal(node) {
        if (node.hidden) return;
        node.classList.remove('open');
        const token = String(Math.random()); node.dataset.closing = token;
        const finish = () => { if (node.dataset.closing === token) node.hidden = true; };
        if (reduceMotion.matches) finish(); else setTimeout(finish, 300);
    }
    function regionLayer() { return layers.find(layer => layer.t === 'region') || null; }
    function cardLayer() { return layers.find(layer => layer.t === 'card') || null; }
    // The photos of a thumbnail open in place over the map, the way the Wishlist.ai map opens a pile: they fly out of
    // the thumbnail into piles, one per kind of animal, split by region when the thumbnail stands for several.
    function renderSheet() {
        const layer = mode === 'map' && map ? regionLayer() : null;
        if (!layer) {
            if (!el.sheet.hidden && el.sheet.classList.contains('open')) {
                foldInto(map?.pinRect(sheetTrigger || []));
                map?.focusPin(sheetTrigger || []); sheetTrigger = null;
            }
            seen = null; point(null); conceal(el.sheet); map?.setOpen([]); return;
        }
        const inside = new Set(layer.keys), list = filtered.filter(card => inside.has(Regions.key(card)));
        const name = layer.keys.length === 1 ? groupLabel(layer.keys[0]) : T.t('regionsCount', { count: number(layer.keys.length) });
        el.sheetTitle.textContent = `${name} · ${countText(list.length)}`;
        if (list.length) renderPiles(list, layer.keys.length > 1);
        else el.sheetGrid.replaceChildren(paragraph(T.t('emptyFiltered')));
        el.sheet.dataset.total = String(list.length);
        const opening = el.sheet.hidden || !el.sheet.classList.contains('open');
        if (opening) {
            el.sheet.classList.remove('closing'); el.sheet.style.transformOrigin = '';
            if (sheetOrigin) bringMapIntoView();
            // The photos open on the side of the map away from their thumbnail, so the thumbnail stays in sight.
            const pin = sheetOrigin?.isConnected ? sheetOrigin.getBoundingClientRect() : map.pinRect(layer.keys), box = el.mapRoot.getBoundingClientRect();
            el.sheet.dataset.side = pin && pin.left + pin.width / 2 > box.left + box.width / 2 ? 'left' : 'right';
        }
        reveal(el.sheet); map.setOpen(layer.keys);
        if (opening) {
            // Keyboard and screen-reader users land in the photos they just opened; closing sends them back to the thumbnail.
            sheetTrigger = [...layer.keys];
            flyOut(sheetOrigin); sheetOrigin = null;
            keepPinInSight(layer.keys);
            if (!cardLayer()) el.sheetClose.focus({ preventScroll: true });
        }
        placeLine();
    }
    // A thumbnail near the middle of a narrow map would still end up under the photos: the map slides until it is
    // beside them. Measured without the open and close scaling, which only ever lasts a moment.
    function keepPinInSight(keys) {
        const pin = map.pinRect(keys);
        if (!pin) return;
        const frame = el.mapFrame.getBoundingClientRect(), box = el.mapRoot.getBoundingClientRect();
        const left = frame.left + el.sheet.offsetLeft, right = left + el.sheet.offsetWidth, bottom = frame.top + el.sheet.offsetTop + el.sheet.offsetHeight;
        const x = pin.left + pin.width / 2, y = pin.top + pin.height / 2, margin = pin.width / 2 + 8;
        if (x < left - margin || x > right + margin || y > bottom + margin) return;
        const [from, to] = el.sheet.dataset.side === 'left' ? [right, box.right] : [box.left, left];
        map.panBy([Math.round(x - (from + to) / 2), 0]);
    }
    // One pile per kind, most animals first and other animals last, and in a pile one block per region when the
    // thumbnail stands for several. The photos join 30 at a time in that order, so the ones that join later only ever
    // add to the end: nothing already on screen is moved, reloaded or loses the keyboard focus.
    const pileNodes = new Map();
    function pileNode(kind) {
        let node = pileNodes.get(kind);
        if (!node) {
            node = document.createElement('section'); node.className = 'pile'; node.dataset.id = `pile:${kind}`;
            const title = document.createElement('h3'); title.className = 'pile-title';
            const blocks = document.createElement('div'); blocks.className = 'pile-blocks';
            node.append(title, blocks); node.blockNodes = new Map();
            pileNodes.set(kind, node);
        }
        return node;
    }
    function blockNode(pile, key) {
        let node = pile.blockNodes.get(key);
        if (!node) {
            node = document.createElement('div'); node.className = 'pile-block'; node.dataset.id = `block:${key}`;
            const label = document.createElement('p'); label.className = 'pile-region';
            const thumbs = document.createElement('div'); thumbs.className = 'pile-thumbs';
            node.append(label, thumbs); pile.blockNodes.set(key, node);
        }
        return node;
    }
    function renderPiles(list, several) {
        const kinds = new Map();
        for (const card of list) {
            const kind = Object.hasOwn(KINDS, card.animalKind) ? card.animalKind : 'OTHER';
            if (!kinds.has(kind)) kinds.set(kind, { kind, lead: card, cards: [] });
            kinds.get(kind).cards.push(card);
        }
        const piles = [...kinds.values()].sort((a, b) => (a.kind === 'OTHER') - (b.kind === 'OTHER') || b.cards.length - a.cards.length);
        let room = sheetShown;
        const shown = [];
        for (const pile of piles) {
            if (room <= 0) break;
            const parts = new Map();
            for (const card of pile.cards) { const key = several ? Regions.key(card) : ''; if (!parts.has(key)) parts.set(key, []); parts.get(key).push(card); }
            const blocks = [];
            for (const [key, cards] of [...parts].sort((a, b) => b[1].length - a[1].length)) {
                if (room <= 0) break;
                blocks.push({ key, total: cards.length, cards: cards.slice(0, room) }); room -= Math.min(room, cards.length);
            }
            shown.push({ pile, blocks });
        }
        sync(el.sheetGrid, shown.map(({ pile }) => ({ id: `pile:${pile.kind}` })), ({ id }) => pileNode(id.slice(5)));
        for (const { pile, blocks } of shown) {
            const node = pileNode(pile.kind), [title, box] = node.children;
            // The words follow the language and the latest counts even while the photos stay where they are.
            title.textContent = `${pile.kind === 'OTHER' ? `${KINDS.OTHER[1]} ${T.t(KINDS.OTHER[0])}` : kindLine(pile.lead)} · ${countText(pile.cards.length)}`;
            sync(box, blocks.map(block => ({ id: `block:${block.key}` })), ({ id }) => blockNode(node, id.slice(6)));
            for (const block of blocks) {
                const [label, thumbs] = blockNode(node, block.key).children;
                label.hidden = !several; label.textContent = several ? `${groupLabel(block.key)} · ${countText(block.total)}` : '';
                sync(thumbs, block.cards, card => { const thumb = sheetThumb(card); thumb.dataset.region = Regions.key(card) || ''; return thumb; });
            }
        }
    }
    // A tapped thumbnail low on the screen would open its photos half out of sight: bring the map into view first.
    function bringMapIntoView() {
        const box = el.mapRoot.getBoundingClientRect(), top = (document.querySelector('.top')?.getBoundingClientRect().bottom || 0) + 8, bottom = window.innerHeight - 8;
        const by = box.top < top ? box.top - top : box.bottom > bottom ? Math.min(box.bottom - bottom, box.top - top) : 0;
        if (by) window.scrollBy({ top: by, behavior: 'instant' });
    }
    function flyOut(origin) {
        const box = el.mapRoot.getBoundingClientRect(), pin = origin?.isConnected ? origin.getBoundingClientRect() : null;
        // Only out of a thumbnail on the screen (a keyboard can reach one the map has scrolled out of sight).
        const from = pin && pin.width && pin.right > box.left && pin.left < box.right && pin.bottom > box.top && pin.top < box.bottom ? pin : null;
        const still = reduceMotion.matches || typeof el.sheet.animate !== 'function';
        // Opened without a tap (coming back from another page): the photos just rise into place.
        el.sheet.classList.toggle('rise', !from && !still);
        if (!from || still) return;
        const x = from.left + from.width / 2, y = from.top + from.height / 2, room = window.innerHeight;
        let index = 0;
        for (const photo of el.sheetGrid.querySelectorAll('.thumb .photo')) {
            const box = photo.getBoundingClientRect();
            if (!box.width || box.top > room || box.bottom < 0) continue;   // only what can be seen flies
            photo.animate([
                { transform: `translate(${x - box.left - box.width / 2}px, ${y - box.top - box.height / 2}px) scale(${Math.min(1, from.width / box.width)})`, opacity: 0.4 },
                { transform: 'none', opacity: 1 },
            ], { duration: 320, delay: Math.min(index++, 16) * 10, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
        }
        el.sheetGrid.querySelectorAll('.pile').forEach((pile, order) => pile.animate(
            [{ backgroundColor: 'rgba(255, 255, 255, 0)', boxShadow: '0 0 0 rgba(36, 51, 59, 0)' }, {}],
            { duration: 280, delay: order * 40, easing: 'ease-out', fill: 'backwards' }));
    }
    // Collapsing folds the photos back toward the thumbnail they came from.
    function foldInto(pin) {
        if (!pin || reduceMotion.matches) return;
        const box = el.sheet.getBoundingClientRect();
        el.sheet.style.transformOrigin = `${pin.left + pin.width / 2 - box.left}px ${pin.top + pin.height / 2 - box.top}px`;
        el.sheet.classList.add('closing');
    }
    function point(node) {
        if (pointed && pointed !== node) pointed.classList.remove('pointed');
        pointed = node; node?.classList.add('pointed');
        placeLine();
    }
    // The line runs from the photo to its region's centre, only while both ends can be seen and the map is not zooming.
    function placeLine(zooming = false) {
        if (!el.line) return;
        const node = pointed?.isConnected && el.sheet.classList.contains('open') ? pointed : null;
        const photo = node?.querySelector('.photo'), key = node?.dataset.region;
        const end = photo && key && !zooming && map ? map.regionPoint(key) : null;
        const frame = el.mapFrame.getBoundingClientRect(), box = photo?.getBoundingClientRect(), body = el.sheetBody.getBoundingClientRect();
        const x2 = end ? end.x - frame.left : -1, y2 = end ? end.y - frame.top : -1;
        const visible = end && box.bottom > body.top && box.top < body.bottom && x2 >= 0 && y2 >= 0 && x2 <= frame.width && y2 <= frame.height;
        el.line.classList.toggle('on', Boolean(visible));
        if (!visible) return;
        const [path, dot] = el.line.children;
        path.setAttribute('x1', String(box.left + box.width / 2 - frame.left)); path.setAttribute('y1', String(box.top + box.height / 2 - frame.top));
        path.setAttribute('x2', String(x2)); path.setAttribute('y2', String(y2));
        dot.setAttribute('cx', String(x2)); dot.setAttribute('cy', String(y2));
    }
    function fillDetail(card) {
        const language = sourceLanguage(card), key = Regions.key(card);
        el.detailTitle.textContent = [kindLine(card), typeName(card)].filter(Boolean).join(' · ');
        // Keep the photo element across refreshes of the same card.
        if (el.detailPhoto.dataset.id !== card.id) {
            el.detailPhoto.dataset.id = card.id; el.detailPhoto.classList.remove('missing');
            const missing = () => { el.detailPhoto.classList.add('missing'); el.detailPhoto.replaceChildren(document.createTextNode(T.t('photoUnavailable'))); };
            const url = photoUrl(card, true);
            // An earlier photo's request can fail after this one is on screen; only the image still in the frame may speak.
            if (url) { const img = document.createElement('img'); img.alt = photoAlt(card); el.detailPhoto.replaceChildren(img); loadPhoto(img, url, () => { if (img.isConnected) missing(); }, true); }
            else missing();
        } else if (el.detailPhoto.classList.contains('missing')) el.detailPhoto.textContent = T.t('photoUnavailable');
        else { const shownPhoto = el.detailPhoto.querySelector('img'); if (shownPhoto) shownPhoto.alt = photoAlt(card); }
        el.detailPlace.textContent = `📍 ${key ? T.t('regionApprox', { region: Regions.label(key, T.locale, { withCountry: true }) }) : T.t('regionUnknown')}`;
        const checked = Date.parse(card.caseStatus?.checkedAt), active = card.caseStatus?.status === 'ACTIVE' && Number.isFinite(checked);
        el.detailChecked.hidden = !active;
        if (active) el.detailChecked.textContent = T.t('checkedLine', { time: dayClock(new Date(checked)) });

        const actions = [], claim = safeLink(card.claim?.url), source = safeLink(card.source?.url), claimLabel = clean(card.claim?.label);
        if (claim) actions.push([claimLabel ? `${claimLabel} ↗` : T.t('claimLink'), claim, claimLabel ? language : '']);
        if (source) actions.push([T.t('sourceLink'), source, '']);
        el.detailActions.replaceChildren(...actions.map(([text, href, lang], index) => anchor(text, href, index === 0 ? 'primary' : 'secondary', lang)));

        const facts = [];
        if (clean(card.source?.label)) facts.push(paragraph(T.t('source', { value: clean(card.source.label) })));
        if (clean(card.source?.credit)) facts.push(paragraph(clean(card.source.credit)));
        if (clean(card.source?.reference)) facts.push(paragraph(T.t('reference', { value: clean(card.source.reference) })));
        const recorded = recordedDate(card.observation);
        if (recorded) facts.push(paragraph(T.t('recordedAt', { date: recorded })));
        if (clean(card.photo?.credit)) facts.push(paragraph(T.t('photoCredit', { value: clean(card.photo.credit) })));
        for (const [text, href] of [[T.t('photoCreditLink'), safeLink(card.photo?.creditUrl)], [T.t('photoLicenseLink'), safeLink(card.photo?.licenseUrl)]]) {
            if (href) { const p = document.createElement('p'); p.append(anchor(text, href)); facts.push(p); }
        }
        el.detailFacts.replaceChildren(...facts);

        // What the source itself wrote stays in its own language and apart from the interface text.
        const features = (Array.isArray(card.identifyingFeatures) ? card.identifyingFeatures.map(feature => clean(feature?.label)).filter(Boolean) : [])
            .join(/^(zh|ja)\b/i.test(language) ? '、' : ', ');
        const original = [clean(card.title), clean(card.description), features].filter(Boolean);
        el.detailSource.hidden = original.length === 0;
        el.detailSourceText.replaceChildren(...original.map(text => paragraph(text, language)));

        const verify = [paragraph(T.t('photoCardId', { value: card.id }))];
        if (Number.isFinite(checked)) verify.push(paragraph(T.t('checkedAtFull', { time: new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }).format(new Date(checked)) })));
        el.detailVerify.replaceChildren(...verify);
    }
    function renderDetail() {
        const layer = cardLayer();
        if (!layer) {
            if (!el.detail.hidden && el.detail.classList.contains('open')) {
                document.documentElement.classList.remove('locked');
                if (detailTrigger?.isConnected) detailTrigger.focus({ preventScroll: true });
                // Back among a region's photos: the one just looked at stays marked, with the line to where it is.
                if (detailTrigger?.isConnected && el.sheetGrid.contains(detailTrigger)) { seen = detailTrigger; point(seen); }
                detailTrigger = null;
            }
            conceal(el.detail); lastCard = null; detailState = null;
            return;
        }
        // Gone for certain only when a read of every page no longer lists it.
        const removed = Boolean(lastRead && lastRead.complete && !lastRead.ids.has(layer.id));
        let card = items.find(item => item.id === layer.id) || null;
        if (card) lastCard = card;
        // Not in the pages read this time, and not known to be gone: keep showing what was last read, within its own time limit.
        else if (!removed && lastCard && lastCard.id === layer.id && Date.parse(lastCard.visibleUntil) > now()) card = lastCard;
        detailState = card ? 'card' : removed ? 'removed' : 'waiting';
        el.detailNotice.hidden = Boolean(card); el.detailContent.hidden = !card;
        if (card) fillDetail(card);
        else {
            // The photo must not stay on screen past its time. Short of a read that says it is gone, the sheet says
            // what the page is waiting for, and the photo comes back by itself if the source still lists it.
            el.detailTitle.textContent = T.t('appName');
            el.detailNotice.textContent = removed ? T.t('removed') : failureAt ? connectionText() : T.t('loading');
            el.detailPhoto.dataset.id = ''; el.detailPhoto.replaceChildren();
        }
        if (!el.detail.classList.contains('open')) {
            el.detail.hidden = false;
            const panel = el.detailPanel.getBoundingClientRect(), from = detailOrigin?.isConnected ? detailOrigin.getBoundingClientRect() : null;
            el.detailPanel.style.setProperty('--origin-x', from ? `${Math.max(0, Math.min(panel.width, from.left + from.width / 2 - panel.left))}px` : '50%');
            el.detailPanel.style.setProperty('--origin-y', from ? `${Math.max(0, Math.min(panel.height, from.top + from.height / 2 - panel.top))}px` : '50%');
            reveal(el.detail);
            document.documentElement.classList.add('locked');
            // Also when it opens again while the last one is still fading: start at the top, with focus inside.
            el.detailPanel.querySelector('.sheet-body').scrollTop = 0; el.detailClose.focus({ preventScroll: true });
        }
    }
    function openCard(id, origin) {
        if (cardLayer() || leaving) return;
        if (origin?.closest('.region-sheet:not(.open)')) return;   // a tap that lands on a sheet already sliding away
        rememberScroll(); save();
        const before = layers;
        detailTrigger = origin || null; detailOrigin = origin || null;
        layers = [...layers.filter(layer => layer.t === 'region'), { t: 'card', id }];
        if (!save(true)) { layers = before; return; }
        renderDetail();
    }
    function openRegion(keys, origin) {
        if (leaving || cardLayer()) return;
        const current = regionLayer(), same = current && [...current.keys].sort().join('|') === [...keys].sort().join('|');
        // Tapping the open thumbnail closes its sheet; a second tap that is really the end of a double tap does not.
        if (same) { if (Date.now() - regionOpenedAt > 400) closeTop(); return; }
        rememberScroll(); save();
        const before = layers;
        sheetShown = GRID_BATCH; el.sheetBody.scrollTop = 0;
        layers = [{ t: 'region', keys: [...keys] }];
        // Going from one region to another swaps the sheet; only the first one is a new step for Back to undo.
        if (!save(!current)) { layers = before; return; }
        regionOpenedAt = Date.now();
        if (current) { el.sheet.classList.remove('open'); sheetTrigger = null; }   // replay the entrance for the new region
        sheetOrigin = origin || null; seen = null; point(null);
        renderSheet();
    }
    // Back, the close buttons, Escape and a tap outside all take this one step. While that step is under way a
    // second request is ignored, so a double tap cannot close two layers or leave the page.
    function closeTop() {
        if (!layers.length || leaving) return;
        const depth = layers.length;
        leaving = true; clearTimeout(leavingTimer);
        leavingTimer = setTimeout(() => {
            leaving = false;
            // A restored tab can start on a layer with no earlier entry behind it: close the layer where it stands.
            if (layers.length === depth) { layers = layers.slice(0, -1); save(); render(); }
        }, 700);
        history.back();
    }

    // ---- everything on screen comes from one pass ----
    function render() {
        const moment = now();
        items = items.filter(card => Number.isFinite(Date.parse(card.visibleUntil)) && Date.parse(card.visibleUntil) > moment);
        const live = new Set(items.map(card => card.id));
        for (const cache of [cardNodes, thumbNodes]) for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
        namedCountries = new Set(items.map(Regions.key).filter(key => Regions.split(key).sub).map(key => Regions.split(key).country));
        renderControls(); applyFilters(); renderGrid();
        // The animals marked by App users follow the same search and kind, on the same map.
        window.StrayMapMarks?.setFilters({ kind: filters.kind, search: filters.search, old, region: county() });
        el.cardsTitle.dataset.none = String(!filtered.length); showList();
        if (mode === 'list') { el.cardsTitle.dataset.elsewhere = String(!filtered.some(card => inListBox(card))); window.StrayMapList?.redraw(); }
        if (map && mode === 'map') map.setItems(filtered);
        renderEmpty(); renderStatus(); renderMapNotes(); renderNotice(); renderSheet(); renderDetail();
        if (!lastRead || failureAt || reading) return;
        // A search, a filter or an open photo should cover every card, not only the pages loaded so far.
        if (cursor && pagesLoaded < wantedPages()) void update();
        // An open photo whose time ran out before any read spoke about it: ask now instead of leaving it waiting.
        else if (detailState === 'waiting' && Date.now() - lastAttemptAt > STALE_MS) void update();
    }
    // The list shows the area the map shows; without a map, the visitor's own country. A county of Taiwan chosen from the
    // menu is all of that county. A region elsewhere is one of the photo cards': the marked animals do not say theirs.
    let listBox = null, watchEnd = null;
    const question = () => ({ box: listBox, kind: filters.kind, search: filters.search.trim().toLocaleLowerCase(), region: county() || filters.region, old, cards: anywhere });
    function showList() {
        if (mode !== 'list' || (filters.region && !county())) { window.StrayMapList?.show(null); if (mode === 'list') el.marksList.hidden = true; return; }
        if (map && !el.mapView.hidden) listBox = null;
        listBox ||= areaShown();
        window.StrayMapList?.show(question(), listStarted ? undefined : marksShown || undefined);
        listStarted = true;
    }
    let listStarted = false;
    // Whether a photo card is from the area the list is about, as far as its region says.
    function inListBox(card) {
        const centre = listBox && Regions.centre(Regions.key(card));
        return Boolean(centre) && centre[0] >= listBox.south && centre[0] <= listBox.north && (listBox.west <= listBox.east ? centre[1] >= listBox.west && centre[1] <= listBox.east : centre[1] >= listBox.west || centre[1] <= listBox.east);
    }
    function areaShown() {
        if (listWorld && (!map || map.worldInView())) return WHOLE_WORLD;
        const bounds = map && map.leaflet.getSize().x ? map.leaflet.getBounds() : null, [[south, west], [north, east]] = bounds
            ? [[bounds.getSouth(), bounds.getWest()], [bounds.getNorth(), bounds.getEast()]] : view ? around(view) : Regions.bounds(home);
        const wrap = lng => ((lng + 180) % 360 + 360) % 360 - 180, round = value => Math.round(value * 1000) / 1000;
        return { south: round(Math.max(-90, south)), north: round(Math.min(90, north)), ...(east - west >= 360 ? { west: -180, east: 180 } : { west: round(wrap(west)), east: round(wrap(east)) }) };
    }
    // The area a remembered view of the map stood for, when the map itself is not there yet.
    function around({ lat, lng, zoom }) { const width = Math.min(360, el.listView.clientWidth * 360 / (256 * 2 ** zoom)), height = Math.min(170, width); return [[lat - height / 2, lng - width / 2], [lat + height / 2, lng + width / 2]]; }
    function applyMode(next) {
        if (next === 'list' && mode === 'map') listBox = areaShown();
        mode = next === 'list' || mapState === 'failed' ? 'list' : 'map';
        el.mapView.hidden = mode !== 'map'; el.listView.hidden = mode !== 'list';
        el.showMap.setAttribute('aria-pressed', String(mode === 'map')); el.showList.setAttribute('aria-pressed', String(mode === 'list'));
        if (mode === 'map') void ensureMap();
    }
    function switchMode(next) {
        if (mode === next || leaving) return;
        rememberScroll(); save();
        const before = [layers, mode];
        layers = []; applyMode(next);
        if (!save(true)) { layers = before[0]; applyMode(before[1]); }
        render();
        placeScroll();
    }

    // ---- reading ----
    function storeCache() {
        try {
            const text = JSON.stringify({ at: Date.now(), skew: clockSkew, cursor, pagesLoaded, items });
            if (text.length <= CACHE_MAX_CHARS) sessionStorage.setItem(CACHE_KEY, text); else sessionStorage.removeItem(CACHE_KEY);
        } catch (_) { /* storage is optional */ }
    }
    // Lets a return from Settings show the photos at once; every card still obeys its own visibleUntil.
    function loadCache() {
        try {
            const raw = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
            if (!raw || !Array.isArray(raw.items) || !Number.isFinite(raw.at) || raw.at > Date.now() || Date.now() - raw.at > CACHE_MAX_AGE) return;
            clockSkew = Number.isFinite(raw.skew) ? raw.skew : 0;
            items = raw.items.filter(card => card && typeof card === 'object' && ID.test(card.id));
            cursor = typeof raw.cursor === 'string' && ID.test(raw.cursor) ? raw.cursor : null;
            pagesLoaded = Number.isInteger(raw.pagesLoaded) && raw.pagesLoaded > 0 && raw.pagesLoaded <= MAX_PAGES ? raw.pagesLoaded : 0;
            if (items.length) lastUpdated = new Date(raw.at);
        } catch (_) { /* start from the network */ }
    }
    // Each page gets its own time limit: a connection that hangs counts as a failed read, not an endless one.
    async function readPage(next, signal) {
        const limit = new AbortController(), cancel = () => limit.abort();
        signal.addEventListener('abort', cancel, { once: true });
        const timer = setTimeout(cancel, READ_TIMEOUT_MS);
        try {
            const url = new URL(API, location.origin); if (next) url.searchParams.set('cursor', next);
            const response = await fetch(url, { signal: limit.signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
            if (!response.ok) throw Error('unavailable');
            const served = Date.parse(response.headers.get('date') || '');
            const json = await response.json();
            if (json.success !== true || !Array.isArray(json.cards) || json.cards.length > PAGE_SIZE ||
                !(json.nextCursor === null || (typeof json.nextCursor === 'string' && ID.test(json.nextCursor)))) throw Error('invalid');
            return { cards: json.cards, nextCursor: json.nextCursor, served };
        } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
    }
    const listReady = () => Boolean(lastUpdated) && window.StrayMapList?.state().settled !== false;
    function restoreScroll() {
        if (pendingScroll === null) return;
        if (mode === 'list' && !listReady()) return;   // wait until there is something to scroll to
        const y = pendingScroll; pendingScroll = null;
        window.scrollTo(0, y);
    }
    function paint() {   // a mistake while drawing must not be mistaken for a lost connection, nor stop the next read
        try { render(); } catch (error) { console.error(error); }
    }
    async function update() {
        const own = ++generation, base = basePages(), sought = cardLayer()?.id || '';
        controller?.abort(); controller = new AbortController(); clearTimeout(refreshTimer);
        reading = true; lastAttemptAt = Date.now(); el.more.disabled = true;
        try { renderStatus(); } catch (error) { console.error(error); }
        let result = null;
        try {
            let next = null, loaded = 0, skew = clockSkew; const list = [], seen = new Set(), cursors = new Set();
            do {
                const body = await readPage(next, controller.signal); loaded++;
                // A phone clock that is far off must not hide every card: expiry follows the server's clock.
                if (Number.isFinite(body.served)) { const difference = body.served - Date.now(); skew = Math.abs(difference) > 30000 ? difference : 0; }
                for (const card of body.cards) if (card && ID.test(card.id) && !seen.has(card.id)) { seen.add(card.id); list.push(card); }
                if (body.nextCursor && cursors.has(body.nextCursor)) throw Error('cursor');
                next = body.nextCursor; if (next) cursors.add(next);
                // Past the usual amount only for an open photo that has not turned up yet, and only while it stays open.
            } while (next && (loaded < base || (sought && cardLayer()?.id === sought && !seen.has(sought) && loaded < MAX_PAGES)));
            result = { list, next, skew, loaded, ids: seen };
        } catch (_) { /* a failed or timed-out read; handled below unless a newer read has taken over */ }
        if (own !== generation) return;
        reading = false;
        if (result) {
            items = result.list; cursor = result.next; clockSkew = result.skew; pagesLoaded = result.loaded;
            lastRead = { ids: result.ids, complete: result.next === null };
            lastUpdated = new Date(); failureAt = null; retryDelay = RETRY_FIRST_MS; haystacks.clear();
            refreshTimer = setTimeout(tick, REFRESH_MS);
            paint(); save(); storeCache(); restoreScroll();
        } else {
            // Cards already on screen stay until their own visibleUntil; the page reads again by itself.
            failureAt = failureAt || new Date();
            refreshTimer = setTimeout(tick, retryDelay); retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
            paint();
        }
    }
    function tick() { if (!document.hidden) void update(); }
    // Coming back to the tab or the network reads again, but not more than once in a short while.
    function refreshIfStale() { if (!document.hidden && (failureAt || Date.now() - lastAttemptAt > STALE_MS)) void update(); }

    // ---- events ----
    el.showList.addEventListener('click', () => switchMode('list'));
    el.showMap.addEventListener('click', () => switchMode('map'));
    el.search.addEventListener('input', () => { filters.search = el.search.value; shown = GRID_BATCH; render(); saveSoon(); });
    el.region.addEventListener('change', () => {
        filters.region = el.region.value; shown = GRID_BATCH; render(); save();
        if (mode === 'map' && filters.region) map?.focus(filters.region);
    });
    el.more.addEventListener('click', loadMore);
    el.older.addEventListener('click', () => { old = !old; render(); save(); });
    document.addEventListener('straymap:list', () => { try { renderControls(); renderEmpty(); renderStatus(); restoreScroll(); } catch (error) { console.error(error); } saveSoon(); watchEnd?.(); });
    el.noticeGo.addEventListener('click', pressNotice);
    for (const button of [el.marksWorld, el.emptyWorld]) button.addEventListener('click', listTheWorld);
    document.addEventListener('straymap:marks', () => {
        try { renderControls(); renderStatus(); renderMapNotes(); renderNotice(); } catch (error) { console.error(error); }   // as in paint()
    });
    // Each close button closes its own layer and nothing else. A sheet that is already fading still takes the tap,
    // so the second tap of a double tap neither closes the layer underneath nor lands on whatever is behind it.
    el.sheetClose.addEventListener('click', () => { if (regionLayer() && !cardLayer()) closeTop(); });
    // The map shows between the piles: a tap there is a tap on the map's empty space and collapses the photos.
    el.sheetBody.addEventListener('click', event => { if (!event.target.closest('.pile, p') && regionLayer() && !cardLayer()) closeTop(); });
    // A pointer resting on a photo, or the keyboard on it, draws the line to its region; leaving goes back to the
    // photo just looked at, if any.
    el.sheetGrid.addEventListener('pointerover', event => { const thumb = event.pointerType === 'mouse' ? event.target.closest('.thumb') : null; if (thumb && thumb !== pointed) point(thumb); });
    el.sheetGrid.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') point(seen); });
    el.sheetGrid.addEventListener('focusin', event => { const thumb = event.target.closest('.thumb'); if (thumb?.matches(':focus-visible')) point(thumb); });
    el.sheetBody.addEventListener('scroll', () => placeLine(), { passive: true });
    window.addEventListener('resize', () => placeLine());
    el.detailClose.addEventListener('click', () => { if (cardLayer()) closeTop(); });
    // A tap outside the photo closes it, but selecting text and letting go outside does not.
    el.detail.addEventListener('pointerdown', event => { pressedOnBackdrop = event.target === el.detail; });
    el.detail.addEventListener('click', event => { if (event.target === el.detail && pressedOnBackdrop && cardLayer()) closeTop(); pressedOnBackdrop = false; });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && layers.length && !event.isComposing && !event.repeat) { event.preventDefault(); closeTop(); return; }
        // Keep keyboard focus inside the open photo sheet.
        if (event.key !== 'Tab' || el.detail.hidden) return;
        const focusable = [...el.detailPanel.querySelectorAll('button, a[href], summary')].filter(node => node.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (!el.detailPanel.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    document.getElementById('settings-link')?.addEventListener('click', () => { rememberScroll(); save(); });
    // "Show on the map" in a marked animal's sheet: the list view becomes the map view, as a step Back undoes.
    document.addEventListener('straymap:show-map', () => { if (mode !== 'map' && mapState !== 'failed') switchMode('map'); });
    window.addEventListener('pagehide', () => { rememberScroll(); save(); });
    // Returning to a page the browser kept in memory: nothing re-runs, so put the scroll back and read the cards again.
    window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        if (!cardLayer()) placeScroll();
        refreshIfStale();
    });
    window.addEventListener('scroll', () => { rememberScroll(); saveSoon(); }, { passive: true });
    // A visitor who starts scrolling by hand is not pulled back to where they were last time.
    for (const type of ['wheel', 'touchmove', 'keydown']) window.addEventListener(type, () => { pendingScroll = null; }, { passive: true });
    // Back and Forward move between layers and between map and list. Filters are not part of that: closing a sheet
    // keeps whatever the visitor has typed or chosen since they opened it.
    window.addEventListener('popstate', event => {
        clearTimeout(saveTimer); clearTimeout(leavingTimer); leaving = false;
        const next = readSaved(event.state), previousMode = mode;
        layers = next ? next.layers : [];
        const wasAway = Boolean(away), wasWorld = listWorld; away = next ? next.away : ''; listWorld = Boolean(next?.listWorld);
        if (next) applyMode(next.mode);
        if (wasAway !== Boolean(away) || wasWorld !== listWorld) {
            if (!map) view = next?.view || null;
            else if (away && (!wasAway || listWorld)) map.visitWorld();
            else map.goHome(next?.view);
            listBox = null;
        }
        // The county that made way for the whole world comes back with the step before it.
        if (wasWorld && !listWorld && !filters.region) filters.region = next?.filters.region || '';
        else if (listWorld && !wasWorld) filters.region = '';
        if (mode !== 'map') layers = layers.filter(layer => layer.t !== 'region');
        render();
        if (mode !== previousMode) placeScroll();
        save();
    });
    if ('IntersectionObserver' in window) {
        const end = new IntersectionObserver((entries, observer) => {
            if (!entries.some(entry => entry.isIntersecting) || mode !== 'list' || !lastUpdated) return;
            // Only a change is reported, and an end that is reached again before the next look is none: a scroll bar held
            // at the bottom would get no more rows. So the end is watched from anew each time it moves away.
            const watchAnew = () => { observer.unobserve(el.sentinel); observer.observe(el.sentinel); };
            // What was seen may be from before the photos were laid out: only an end that is near now asks for more.
            if (el.sentinel.getBoundingClientRect().top > window.innerHeight + 600) { watchAnew(); return; }
            // The marked animals of the area come first, all of them; when more have come the end is looked at again.
            if (window.StrayMapList?.more()) return;
            if (shown >= filtered.length) { loadMore(); return; }
            shown += GRID_BATCH;
            // Cards the visitor has scrolled to are cards they asked for: later reads keep bringing that many.
            if (!filtering()) manualPages = Math.min(MAX_PAGES, Math.max(manualPages, Math.ceil(Math.min(shown, filtered.length) / PAGE_SIZE)));
            renderGrid(); saveSoon(); watchAnew();
        }, { rootMargin: '600px 0px' });
        end.observe(el.sentinel);
        watchEnd = () => { end.unobserve(el.sentinel); end.observe(el.sentinel); };
        new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting) || el.sheet.hidden) return;
            if (sheetShown < Number(el.sheet.dataset.total || 0)) { sheetShown += GRID_BATCH; renderSheet(); }
        }, { root: el.sheetBody, rootMargin: '0px' }).observe(el.sheetSentinel);   // small photos: 300px ahead added the next 30 before any scrolling
    }
    T.subscribe(() => {
        haystacks.clear();
        for (const cache of [cardNodes, thumbNodes]) for (const node of cache.values()) node.relabel();
        render(); map?.relabel();
    });
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('online', () => { void update(); });
    setInterval(() => { if (lastUpdated && items.some(card => !(Date.parse(card.visibleUntil) > now()))) paint(); }, 10000);

    el.search.value = filters.search;
    loadCache();
    applyMode(mode);
    save();
    paint();
    restoreScroll();
    void update();
})();
