/* Public photo cards for the web: a thumbnail map, a photo grid and one detail sheet.
   Read-only. Cards come from the same-origin bridge; photos load from the Stray Map API. */
(() => {
    'use strict';
    const API = '/api/aihankapps/stray-map/cards';
    const MEDIA = 'https://api-production-8bc1.up.railway.app';
    const ID = /^photo_[a-f0-9]{32}$/;
    const REGION_KEY = /^[A-Z]{2}\/[A-Z0-9]{0,3}$/;
    const SAFE_HOSTS = new Set(['data.kingcounty.gov', 'kingcounty.gov', 'www.pet.gov.tw',
        'data.gov.tw', 'data.montgomerycountymd.gov',
        'www3.montgomerycountymd.gov', 'www.nokillnetwork.org', 'missionmuseaux.fr',
        'creativecommons.org']);
    const PAGE_BATCH = 5, AUTO_PAGES = 20, MAX_PAGES = 50, GRID_BATCH = 60;
    const REFRESH_MS = 60000, RETRY_FIRST_MS = 5000, RETRY_MAX_MS = 30000;
    const CACHE_KEY = 'stray-map.cards.v1', CACHE_MAX_AGE = 10 * 60 * 1000, CACHE_MAX_CHARS = 2000000;
    const KINDS = { DOG: ['dog', '🐶'], CAT: ['cat', '🐱'], BIRD: ['bird', '🐦'], RABBIT: ['rabbit', '🐰'], OTHER: ['otherAnimal', '🐾'] };
    const TYPES = { FOUND: 'found', LOST: 'lost', SIGHTING: 'sighting' };

    const T = window.StrayMapLanguage, Regions = window.StrayMapRegions;
    const $ = id => document.getElementById(id);
    const el = {
        cards: $('cards'), status: $('status'), empty: $('empty'), search: $('search'), more: $('more'), region: $('region'), kinds: $('kinds'),
        mapView: $('map-view'), listView: $('list-view'), showMap: $('show-map'), showList: $('show-list'), mapRoot: $('region-map'),
        mapExtra: $('map-extra'), sentinel: $('sentinel'), announce: $('announce'),
        sheet: $('region-sheet'), sheetTitle: $('region-title'), sheetGrid: $('region-grid'), sheetBody: $('region-body'),
        sheetSentinel: $('region-sentinel'), sheetClose: $('region-close'),
        detail: $('detail'), detailPanel: document.querySelector('#detail .detail'), detailClose: $('detail-close'), detailTitle: $('detail-title'),
        detailRemoved: $('detail-removed'), detailContent: $('detail-content'), detailPhoto: $('detail-photo'), detailPlace: $('detail-place'),
        detailChecked: $('detail-checked'), detailActions: $('detail-actions'), detailFacts: $('detail-facts'), detailSource: $('detail-source'),
        detailSourceText: $('detail-source-text'), detailVerify: $('detail-verify'),
    };
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    // ---- state kept in the history entry, so Back and a return from Settings land where the visitor was ----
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
        const found = (Array.isArray(sm.layers) ? sm.layers : []).map(cleanLayer).filter(Boolean);
        return {
            mode: sm.mode === 'list' ? 'list' : 'map',
            filters: { search: text(sm.filters?.search), region: REGION_KEY.test(sm.filters?.region || '') ? sm.filters.region : '', kind: KINDS[sm.filters?.kind] ? sm.filters.kind : '' },
            pages: Number.isInteger(sm.pages) && sm.pages >= PAGE_BATCH && sm.pages <= MAX_PAGES ? sm.pages : PAGE_BATCH,
            shown: Number.isInteger(sm.shown) && sm.shown >= GRID_BATCH && sm.shown <= 20000 ? sm.shown : GRID_BATCH,
            listY: Number.isFinite(sm.listY) ? Math.max(0, sm.listY) : 0,
            view: sm.view && [sm.view.lat, sm.view.lng, sm.view.zoom].every(Number.isFinite) ? { lat: sm.view.lat, lng: sm.view.lng, zoom: sm.view.zoom } : null,
            // At most one region sheet with one photo on top of it.
            layers: [found.find(layer => layer.t === 'region'), found.find(layer => layer.t === 'card')].filter(Boolean),
        };
    }
    const saved = readSaved(history.state);
    const filters = saved ? saved.filters : { search: '', region: '', kind: '' };
    let mode = saved ? saved.mode : 'map', pages = saved ? saved.pages : PAGE_BATCH, shown = saved ? saved.shown : GRID_BATCH;
    let listY = saved ? saved.listY : 0, view = saved ? saved.view : null, layers = saved ? saved.layers : [];
    let pendingScroll = saved && mode === 'list' ? listY : null;

    let items = [], filtered = [], cursor = null, clockSkew = 0, lastUpdated = null, failureAt = null;
    let fresh = false;   // true once this page load has read the cards from the network, not only from its cache
    let generation = 0, controller = null, refreshTimer = null, retryDelay = RETRY_FIRST_MS, loadingMore = false;
    let map = null, mapTried = false, tilesFailed = false, sheetShown = GRID_BATCH, saveTimer = null, detailTrigger = null, detailOrigin = null;
    const cardNodes = new Map(), thumbNodes = new Map(), haystacks = new Map();
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    function snapshot() {
        return { mode, filters: { ...filters }, pages, shown, listY, view: map ? map.getView() : view,
            layers: layers.map(layer => layer.t === 'region' ? { t: 'region', keys: [...layer.keys] } : { t: 'card', id: layer.id }) };
    }
    function save(push = false) {
        clearTimeout(saveTimer);
        const base = history.state && typeof history.state === 'object' ? history.state : {};
        // Safari refuses more than 100 history writes in 30 seconds; losing one write must not break the page.
        try { if (push) history.pushState({ ...base, sm: snapshot() }, ''); else history.replaceState({ ...base, sm: snapshot() }, ''); } catch (_) { /* keep running */ }
    }
    function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 250); }

    // ---- text ----
    const now = () => Date.now() + clockSkew;
    const clean = value => typeof value === 'string' ? value.trim() : '';
    const number = value => new Intl.NumberFormat(T.locale).format(value);
    const countText = value => T.t(value === 1 ? 'countOne' : 'count', { count: number(value) });
    const clock = date => new Intl.DateTimeFormat(T.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    const dayClock = date => new Intl.DateTimeFormat(T.locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    const kindName = card => KINDS[card.animalKind] ? T.t(KINDS[card.animalKind][0]) : clean(card.animalKind);
    const kindEmoji = card => (KINDS[card.animalKind] || KINDS.OTHER)[1];
    const kindLine = card => `${kindEmoji(card)} ${kindName(card)}`.trim();
    const typeName = card => TYPES[card.type] ? T.t(TYPES[card.type]) : '';
    const regionLine = (card, withCountry) => { const key = Regions.key(card); return key ? Regions.label(key, T.locale, { withCountry }) : ''; };
    const sourceLanguage = card => clean(card.locale) && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(card.locale) ? card.locale : '';
    function photoUrl(card) {
        const expected = `/external-intake/v1/photo-media/${card.id}`;
        return ID.test(card.id) && card.photo?.url === expected ? MEDIA + expected : '';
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
    // The media endpoint allows each visitor 120 requests a minute and lets nothing be cached, so a page full of
    // photos can run into the limit. Photos therefore load only when they come into view, a few at a time and under
    // that limit, and one that fails is asked for again by itself before the page gives up on it.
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
                else if (job.tries < PHOTO_RETRIES.length && job.img.isConnected) setTimeout(() => queuePhoto(job), PHOTO_RETRIES[job.tries++]);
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
        const job = { img, url, onFail, tries: 0, queued: false, finished: false };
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
    function tile(card, className, captions) {
        const button = document.createElement('button'); button.type = 'button'; button.className = className; button.dataset.id = card.id;
        const frame = photoFrame(card); button.append(frame);
        const spans = captions().map(([name]) => { const span = document.createElement('span'); span.className = name; button.append(span); return span; });
        // Run again when the language changes: the words change, the photo is not requested a second time.
        button.relabel = () => {
            button.setAttribute('aria-label', T.t('viewAnimal', { name: [kindName(card), regionLine(card, true)].filter(Boolean).join(' · ') }));
            captions().forEach(([, text], index) => { spans[index].textContent = text; spans[index].hidden = !text; });
            if (frame.classList.contains('missing')) frame.textContent = T.t('photoUnavailable');
        };
        button.relabel();
        button.addEventListener('click', () => openCard(card.id, button));
        return button;
    }
    // One node per card for the grid and one for region sheets, kept while the card is live, so reopening a region
    // or returning to the list does not spend photo requests on pictures already loaded.
    function gridCard(card) {
        let node = cardNodes.get(card.id);
        if (!node) { node = tile(card, 'card', () => [['card-kind', kindLine(card)], ['card-region', regionLine(card, true)]]); cardNodes.set(card.id, node); }
        return node;
    }
    function sheetThumb(card) {
        let node = thumbNodes.get(card.id);
        if (!node) { node = tile(card, 'thumb', () => [['thumb-kind', kindLine(card)]]); thumbNodes.set(card.id, node); }
        return node;
    }
    // Replace children only when the sequence of ids changed, so photos already on screen never reload or flicker.
    function sync(container, list, make) {
        const have = Array.from(container.children, node => node.dataset.id || '');
        if (have.length === list.length && list.every((card, index) => card.id === have[index])) return;
        container.replaceChildren(...list.map((card, index) => make(card, index)));
    }

    // ---- filters ----
    function haystack(card) {
        let text = haystacks.get(card.id);
        if (text === undefined) {
            const key = Regions.key(card), kind = KINDS[card.animalKind]?.[0], type = TYPES[card.type];
            text = [card.id, card.source?.reference, card.title, card.description, card.type, card.animalKind, card.source?.label,
                ...(kind ? T.labels(kind) : []), ...(type ? T.labels(type) : []), ...(key ? Regions.searchTerms(key) : []),
                ...(Array.isArray(card.identifyingFeatures) ? card.identifyingFeatures.map(feature => feature?.label) : [])]
                .map(clean).filter(Boolean).join('\n').toLocaleLowerCase();
            haystacks.set(card.id, text);
        }
        return text;
    }
    const filtering = () => Boolean(filters.search.trim() || filters.region || filters.kind);
    function applyFilters() {
        const query = filters.search.trim().toLocaleLowerCase();
        filtered = items.filter(card => (!filters.region || Regions.key(card) === filters.region) &&
            (!filters.kind || card.animalKind === filters.kind) && (!query || haystack(card).includes(query)));
    }
    function chip(kind, text) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'chip'; button.dataset.kind = kind; button.textContent = text;
        button.addEventListener('click', () => { if (filters.kind === kind) return; filters.kind = kind; shown = GRID_BATCH; render(); save(); });
        return button;
    }
    function renderControls() {
        const keys = [...new Set(items.map(Regions.key).filter(Boolean))];
        if (filters.region && !keys.includes(filters.region)) keys.push(filters.region);
        const options = keys.map(key => [key, Regions.label(key, T.locale, { withCountry: true })]).sort((a, b) => a[1].localeCompare(b[1], T.locale));
        const regionSignature = `${T.locale}|${options.map(option => option[0]).join(',')}`;
        if (el.region.dataset.signature !== regionSignature) {
            el.region.replaceChildren(new Option(T.t('regionAll'), ''), ...options.map(([key, text]) => new Option(text, key)));
            el.region.dataset.signature = regionSignature;
        }
        el.region.value = filters.region;
        const kinds = Object.keys(KINDS).filter(kind => kind === filters.kind || items.some(card => card.animalKind === kind));
        const kindSignature = `${T.locale}|${kinds.join(',')}`;
        if (el.kinds.dataset.signature !== kindSignature) {
            el.kinds.replaceChildren(chip('', T.t('all')), ...kinds.map(kind => chip(kind, `${KINDS[kind][1]} ${T.t(KINDS[kind][0])}`)));
            el.kinds.dataset.signature = kindSignature;
        }
        for (const node of el.kinds.children) node.setAttribute('aria-pressed', String(node.dataset.kind === filters.kind));
    }

    // ---- status line: the count always equals what the grid, map and sheets show ----
    function renderStatus() {
        const parts = [];
        if (lastUpdated) parts.push(filtering() ? T.t('countFiltered', { count: number(filtered.length), total: number(items.length) }) : countText(items.length));
        if (failureAt) parts.push(navigator.onLine ? T.t('connectionLost', { time: clock(failureAt) }) : T.t('offline'));
        else if (lastUpdated) { parts.push(T.t('updated', { time: clock(lastUpdated) })); if (cursor) parts.push(T.t(loadingMore ? 'loadingMore' : 'moreHint')); }
        else parts.push(T.t('loading'));
        if (mapTried && !map) parts.push(T.t('mapNoMap'));
        el.status.textContent = parts.join(' · ');
        const spoken = parts.filter(part => !(lastUpdated && !failureAt && part === T.t('updated', { time: clock(lastUpdated) }))).join(' · ');
        if (el.announce.textContent !== spoken) el.announce.textContent = spoken;
    }

    // ---- list ----
    function renderGrid() {
        sync(el.cards, filtered.slice(0, shown), card => gridCard(card));
        el.empty.hidden = filtered.length > 0 || !lastUpdated;
        el.empty.textContent = T.t(filtering() ? 'emptyFiltered' : 'empty');
        el.more.hidden = !(lastUpdated && cursor && shown >= filtered.length && pages < MAX_PAGES);
        el.more.disabled = loadingMore;
    }
    function loadMore(target = pages + PAGE_BATCH) {
        if (loadingMore || !cursor || pages >= MAX_PAGES) return;
        loadingMore = true; renderStatus(); el.more.disabled = true;
        void update(Math.min(MAX_PAGES, target));
    }

    // ---- map ----
    function homeCountry() {
        try { return new Intl.Locale(navigator.language).maximize().region || ''; } catch (_) { return ''; }
    }
    function ensureMap() {
        if (map || mapTried) { map?.invalidate(); return; }
        mapTried = true;
        map = window.StrayRegionMap?.create({
            root: el.mapRoot, photoUrl, loadPhoto, fallbackText: kindEmoji, countText: number, initialView: view, homeCountry: homeCountry(),
            zoomText: () => [T.t('mapZoomIn'), T.t('mapZoomOut')],
            describe: ({ keys, count }) => keys.length === 1
                ? T.t('mapClusterOne', { region: Regions.label(keys[0], T.locale, { withCountry: true }), count: number(count) })
                : T.t('mapClusterMany', { count: number(count), regions: number(keys.length) }),
            onOpen: openRegion,
            onBlankClick: () => { if (layers.length === 1 && layers[0].t === 'region') closeTop(); },
            onViewChange: next => { view = next; saveSoon(); },
            onTiles: ok => { tilesFailed = !ok; renderMapNotes(); },
        }) || null;
    }
    function renderMapNotes() {
        const lines = [];
        if (tilesFailed) lines.push(T.t('mapTileFail'));
        const unknown = map ? map.unknownCount() : 0;
        if (unknown) lines.push(T.t('mapNoRegion', { count: number(unknown) }));
        if (lastUpdated && !filtered.length) lines.push(T.t(filtering() ? 'emptyFiltered' : 'empty'));
        el.mapExtra.hidden = lines.length === 0; el.mapExtra.textContent = lines.join(' ');
    }

    // ---- sheets: opening adds a history entry, so Back closes one layer at a time ----
    function reveal(node, target = node) {
        node.dataset.closing = '';
        if (!node.hidden && target.classList.contains('open')) return;
        node.hidden = false; void node.offsetWidth; target.classList.add('open');
    }
    function conceal(node, target = node) {
        if (node.hidden) return;
        target.classList.remove('open');
        const token = String(Math.random()); node.dataset.closing = token;
        const finish = () => { if (node.dataset.closing === token) node.hidden = true; };
        if (reduceMotion.matches) finish(); else setTimeout(finish, 300);
    }
    function regionLayer() { return layers.find(layer => layer.t === 'region') || null; }
    function cardLayer() { return layers.find(layer => layer.t === 'card') || null; }
    function renderSheet() {
        const layer = mode === 'map' ? regionLayer() : null;
        if (!layer) { conceal(el.sheet); map?.setOpen([]); return; }
        const inside = new Set(layer.keys), list = filtered.filter(card => inside.has(Regions.key(card)));
        const name = layer.keys.length === 1 ? Regions.label(layer.keys[0], T.locale, { withCountry: true }) : T.t('regionsCount', { count: number(layer.keys.length) });
        el.sheetTitle.textContent = `${name} · ${countText(list.length)}`;
        if (list.length) sync(el.sheetGrid, list.slice(0, sheetShown), (card, index) => {
            const node = sheetThumb(card);
            node.style.setProperty('--i', String(Math.min(index, 11))); return node;
        });
        else el.sheetGrid.replaceChildren(paragraph(T.t('emptyFiltered')));
        el.sheet.dataset.total = String(list.length);
        reveal(el.sheet); map?.setOpen(layer.keys);
    }
    function fillDetail(card) {
        const language = sourceLanguage(card), key = Regions.key(card);
        el.detailTitle.textContent = [kindLine(card), typeName(card)].filter(Boolean).join(' · ');
        // Keep the photo element across refreshes of the same card.
        if (el.detailPhoto.dataset.id !== card.id) {
            el.detailPhoto.dataset.id = card.id; el.detailPhoto.classList.remove('missing');
            const missing = () => { el.detailPhoto.classList.add('missing'); el.detailPhoto.replaceChildren(document.createTextNode(T.t('photoUnavailable'))); };
            const url = photoUrl(card);
            if (url) {
                const img = document.createElement('img');
                img.alt = [kindName(card), regionLine(card, true)].filter(Boolean).join(' · ') || T.t('animalPhoto');
                el.detailPhoto.replaceChildren(img); loadPhoto(img, url, missing, true);
            } else missing();
        } else if (el.detailPhoto.classList.contains('missing')) el.detailPhoto.textContent = T.t('photoUnavailable');
        else { const shownPhoto = el.detailPhoto.querySelector('img'); if (shownPhoto) shownPhoto.alt = [kindName(card), regionLine(card, true)].filter(Boolean).join(' · ') || T.t('animalPhoto'); }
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
        const features = Array.isArray(card.identifyingFeatures) ? card.identifyingFeatures.map(feature => clean(feature?.label)).filter(Boolean).join('、') : '';
        const original = [clean(card.title), clean(card.description), features].filter(Boolean);
        el.detailSource.hidden = original.length === 0;
        el.detailSourceText.replaceChildren(...original.map(text => paragraph(text, language)));

        const verify = [paragraph(T.t('photoCardId', { value: card.id }))];
        if (Number.isFinite(checked)) verify.push(paragraph(T.t('checkedAtFull', { time: new Intl.DateTimeFormat(T.locale, { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }).format(new Date(checked)) })));
        el.detailVerify.replaceChildren(...verify);
    }
    function renderDetail() {
        const layer = cardLayer();
        if (!layer) {
            if (!el.detail.hidden) {
                conceal(el.detail); document.documentElement.classList.remove('locked');
                if (detailTrigger?.isConnected) detailTrigger.focus({ preventScroll: true });
                detailTrigger = null;
            }
            return;
        }
        const card = items.find(item => item.id === layer.id);
        if (!card && !fresh && !failureAt) return;   // not read from the network yet: too early to call it removed
        el.detailRemoved.hidden = Boolean(card); el.detailContent.hidden = !card;
        if (card) fillDetail(card);
        else {   // withdrawn or expired: its photo must not stay on screen
            el.detailTitle.textContent = T.t('appName'); el.detailRemoved.textContent = T.t('removed');
            el.detailPhoto.dataset.id = ''; el.detailPhoto.replaceChildren();
        }
        if (el.detail.hidden || !el.detail.classList.contains('open')) {
            const wasHidden = el.detail.hidden;
            el.detail.hidden = false;
            const panel = el.detailPanel.getBoundingClientRect(), from = detailOrigin?.isConnected ? detailOrigin.getBoundingClientRect() : null;
            el.detailPanel.style.setProperty('--origin-x', from ? `${Math.max(0, Math.min(panel.width, from.left + from.width / 2 - panel.left))}px` : '50%');
            el.detailPanel.style.setProperty('--origin-y', from ? `${Math.max(0, Math.min(panel.height, from.top + from.height / 2 - panel.top))}px` : '50%');
            reveal(el.detail);
            document.documentElement.classList.add('locked');
            if (wasHidden) { el.detailPanel.querySelector('.sheet-body').scrollTop = 0; el.detailClose.focus({ preventScroll: true }); }
        }
    }
    function openCard(id, origin) {
        if (cardLayer()) return;
        save();
        detailTrigger = origin || null; detailOrigin = origin || null;
        layers = [...layers.filter(layer => layer.t === 'region'), { t: 'card', id }];
        save(true); renderDetail();
    }
    function openRegion(keys, origin) {
        const current = regionLayer();
        if (current && current.keys.join('|') === keys.join('|')) { closeTop(); return; }   // tapping the open thumbnail closes it
        save();
        if (origin) { origin.classList.add('pressed'); setTimeout(() => origin.classList.remove('pressed'), 160); }
        sheetShown = GRID_BATCH; el.sheetBody.scrollTop = 0; el.sheetGrid.replaceChildren();
        layers = [{ t: 'region', keys: [...keys] }];
        save(true); renderSheet();
    }
    function closeTop() { if (layers.length) history.back(); }

    // ---- everything on screen comes from one pass ----
    function render() {
        const moment = now();
        items = items.filter(card => Number.isFinite(Date.parse(card.visibleUntil)) && Date.parse(card.visibleUntil) > moment);
        const live = new Set(items.map(card => card.id));
        for (const cache of [cardNodes, thumbNodes]) for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
        renderControls(); applyFilters(); renderStatus(); renderGrid();
        if (map) map.setItems(filtered);
        renderMapNotes(); renderSheet(); renderDetail();
        // A search or filter should cover every card, not only the pages loaded so far.
        if (lastUpdated && !failureAt && cursor && filtering() && pages < AUTO_PAGES) loadMore(AUTO_PAGES);   // one pass, not page by page
    }
    function applyMode(next) {
        mode = next === 'list' ? 'list' : 'map';
        el.mapView.hidden = mode !== 'map'; el.listView.hidden = mode !== 'list';
        el.showMap.setAttribute('aria-pressed', String(mode === 'map')); el.showList.setAttribute('aria-pressed', String(mode === 'list'));
        if (mode === 'map') {
            ensureMap();
            // No map library (blocked or offline): show the photos as a list instead of an empty box.
            if (!map) { el.showMap.disabled = true; applyMode('list'); }
        }
    }
    function switchMode(next) {
        if (mode === next) return;
        if (mode === 'list') listY = window.scrollY;
        save();
        layers = []; applyMode(next); save(true); render();
        if (mode === 'list') requestAnimationFrame(() => window.scrollTo(0, listY));
    }

    // ---- reading ----
    function storeCache() {
        try {
            const text = JSON.stringify({ at: Date.now(), skew: clockSkew, cursor, items });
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
            if (items.length) lastUpdated = new Date(raw.at);
        } catch (_) { /* start from the network */ }
    }
    async function readPage(next, signal) {
        const url = new URL(API, location.origin); if (next) url.searchParams.set('cursor', next);
        const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw Error('unavailable');
        const served = Date.parse(response.headers.get('date') || '');
        const json = await response.json();
        if (json.success !== true || !Array.isArray(json.cards) || json.cards.length > 200 ||
            !(json.nextCursor === null || (typeof json.nextCursor === 'string' && ID.test(json.nextCursor)))) throw Error('invalid');
        return { cards: json.cards, nextCursor: json.nextCursor, served };
    }
    function restoreScroll() {
        if (pendingScroll === null || mode !== 'list' || !lastUpdated) return;   // wait until there are cards to scroll to
        const y = pendingScroll; pendingScroll = null;
        requestAnimationFrame(() => window.scrollTo(0, y));
    }
    async function update(wantedPages = pages) {
        const own = ++generation; controller?.abort(); controller = new AbortController(); clearTimeout(refreshTimer);
        try {
            let next = null, loaded = 0, skew = clockSkew; const list = [], seen = new Set(), cursors = new Set();
            do {
                const body = await readPage(next, controller.signal); loaded++;
                // A phone clock that is far off must not hide every card: expiry follows the server's clock.
                if (Number.isFinite(body.served)) { const difference = body.served - Date.now(); skew = Math.abs(difference) > 30000 ? difference : 0; }
                for (const card of body.cards) if (card && ID.test(card.id) && !seen.has(card.id)) { seen.add(card.id); list.push(card); }
                if (body.nextCursor && cursors.has(body.nextCursor)) throw Error('cursor');
                next = body.nextCursor; if (next) cursors.add(next);
            } while (next && loaded < wantedPages);
            if (own !== generation) return;
            items = list; cursor = next; clockSkew = skew; pages = Math.min(MAX_PAGES, Math.max(wantedPages, PAGE_BATCH));
            lastUpdated = new Date(); fresh = true; failureAt = null; retryDelay = RETRY_FIRST_MS; loadingMore = false; haystacks.clear();
            render(); save(); storeCache(); restoreScroll();
            refreshTimer = setTimeout(tick, REFRESH_MS);
        } catch (error) {
            if (own !== generation || error.name === 'AbortError') return;
            // Cards already on screen stay until their own visibleUntil; the page reads again by itself.
            failureAt = failureAt || new Date(); loadingMore = false; render();
            refreshTimer = setTimeout(tick, retryDelay); retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
        }
    }
    function tick() { if (!document.hidden) void update(pages); }

    // ---- events ----
    el.showList.addEventListener('click', () => switchMode('list'));
    el.showMap.addEventListener('click', () => switchMode('map'));
    el.search.addEventListener('input', () => { filters.search = el.search.value; shown = GRID_BATCH; render(); saveSoon(); });
    el.region.addEventListener('change', () => {
        filters.region = el.region.value; shown = GRID_BATCH; render(); save();
        if (mode === 'map' && filters.region) map?.focus(filters.region);
    });
    el.more.addEventListener('click', () => loadMore());
    el.sheetClose.addEventListener('click', closeTop);
    el.detailClose.addEventListener('click', closeTop);
    el.detail.addEventListener('click', event => { if (event.target === el.detail) closeTop(); });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && layers.length) { event.preventDefault(); closeTop(); return; }
        // Keep keyboard focus inside the open photo sheet.
        if (event.key !== 'Tab' || el.detail.hidden) return;
        const focusable = [...el.detailPanel.querySelectorAll('button, a[href], summary')].filter(node => node.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (!el.detailPanel.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    document.getElementById('settings-link')?.addEventListener('click', () => { if (mode === 'list') listY = window.scrollY; save(); });
    window.addEventListener('pagehide', () => { if (mode === 'list' && !cardLayer()) listY = window.scrollY; save(); });
    // Returning to a page the browser kept in memory: nothing re-runs, so put the list back and read fresh cards.
    window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        if (mode === 'list' && !cardLayer()) requestAnimationFrame(() => window.scrollTo(0, listY));
        void update(pages);
    });
    window.addEventListener('scroll', () => { if (mode === 'list' && !cardLayer()) { listY = window.scrollY; saveSoon(); } }, { passive: true });
    window.addEventListener('popstate', event => {
        clearTimeout(saveTimer);
        const next = readSaved(event.state), previousMode = mode;
        if (next) {
            Object.assign(filters, next.filters); el.search.value = filters.search;
            layers = next.layers; listY = next.listY; shown = Math.max(shown, next.shown);
            if (next.pages > pages) { pages = next.pages; void update(pages); }
            applyMode(next.mode);
        } else layers = [];
        render();
        if (mode === 'list' && previousMode !== 'list') requestAnimationFrame(() => window.scrollTo(0, listY));
    });
    if ('IntersectionObserver' in window) {
        new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting) || mode !== 'list' || !lastUpdated) return;
            if (shown < filtered.length) { shown += GRID_BATCH; renderGrid(); saveSoon(); } else loadMore();
        }, { rootMargin: '600px 0px' }).observe(el.sentinel);
        new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting) || el.sheet.hidden) return;
            if (sheetShown < Number(el.sheet.dataset.total || 0)) { sheetShown += GRID_BATCH; renderSheet(); }
        }, { root: el.sheetBody, rootMargin: '300px 0px' }).observe(el.sheetSentinel);
    }
    T.subscribe(() => {
        haystacks.clear();
        for (const cache of [cardNodes, thumbNodes]) for (const node of cache.values()) node.relabel();
        render(); map?.relabel();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void update(pages); });
    window.addEventListener('online', () => { void update(pages); });
    setInterval(() => { if (lastUpdated && items.some(card => !(Date.parse(card.visibleUntil) > now()))) render(); }, 10000);

    el.search.value = filters.search;
    loadCache();
    applyMode(mode);
    save();
    render();
    restoreScroll();
    void update(pages);
})();
