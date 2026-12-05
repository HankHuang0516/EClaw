(() => {
    'use strict';
    const API = '/api/aihankapps/stray-map/cards';
    const MEDIA = 'https://api-production-8bc1.up.railway.app';
    const ID = /^photo_[a-f0-9]{32}$/;
    const SAFE_HOSTS = new Set(['data.kingcounty.gov', 'kingcounty.gov', 'www.pet.gov.tw',
        'data.gov.tw', 'data.montgomerycountymd.gov',
        'www3.montgomerycountymd.gov', 'www.nokillnetwork.org', 'missionmuseaux.fr',
        'creativecommons.org']);
    const cards = document.querySelector('#cards');
    const status = document.querySelector('#status');
    const empty = document.querySelector('#empty');
    const search = document.querySelector('#search');
    const more = document.querySelector('#more');
    const region = document.querySelector('#region');
    const kind = document.querySelector('#kind');
    const L = window.StrayMapLanguage;
    const kindKeys = { DOG:'dog', CAT:'cat', BIRD:'bird', RABBIT:'rabbit', OTHER:'otherAnimal' };
    const typeKeys = { FOUND:'found', LOST:'lost', SIGHTING:'sighting' };
    const label = (keys, value) => keys[value] ? L.t(keys[value]) : clean(value);
    const labels = (keys, value) => keys[value] ? L.labels(keys[value]) : [];
    const PAGE_BATCH = 5;
    let items = [], cursor = null, pages = PAGE_BATCH, generation = 0, controller, lastUpdated = null, lastSuccess = null, failureAt = null;
    // Preserve the current history entry across the settings page, including loaded pages and scroll.
    const savedList = history.state?.strayMapList;
    const filters = {search:'', region:'', kind:''};
    if (savedList && typeof savedList === 'object') {
        for (const key of Object.keys(filters)) if (typeof savedList[key] === 'string' && savedList[key].length <= 500) filters[key] = savedList[key];
        if (Number.isInteger(savedList.pages) && savedList.pages >= PAGE_BATCH && savedList.pages <= 1000) pages = savedList.pages;
    }
    search.value = filters.search;
    let mode = history.state?.strayMapMode === 'map' ? 'map' : 'list';
    let listY = Number.isFinite(savedList?.y) ? Math.max(0,savedList.y) : 0;
    let mapY = Number.isFinite(savedList?.mapY) ? Math.max(0,savedList.mapY) : 0;
    let restoreScroll = savedList ? (mode === 'map' ? mapY : listY) : null;
    let facilityMap = null, facilityHistory = null, scrollTimer = null;
    const mapView=document.querySelector('#map-view'), listView=document.querySelector('#list-view');
    const toolbar=document.querySelector('.toolbar'), listButton=document.querySelector('#show-list'), mapButton=document.querySelector('#show-map');
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    function persist(captureScroll=true) {
        if(captureScroll!==false){if(mode==='list')listY=window.scrollY;else mapY=window.scrollY;}
        const state = history.state && typeof history.state === 'object' ? history.state : {};
        history.replaceState({ ...state, strayMapMode:mode, strayMapList: { ...filters, pages, y:listY, mapY },
            ...(facilityMap?.getState ? {strayMapFacility:facilityMap.getState()} : {}) }, '');
        facilityHistory?.remember();
    }
    function displayMode(next, fromHistory=false) {
        if(!fromHistory)persist();mode=next==='map'?'map':'list';
        mapView.hidden=mode!=='map';listView.hidden=mode!=='list';toolbar.hidden=mode!=='list';
        mapButton.setAttribute('aria-pressed',String(mode==='map'));listButton.setAttribute('aria-pressed',String(mode==='list'));
        if(mode==='map'){
            if(!facilityMap){
                facilityHistory=window.StrayFacilityHistory?.create({getMap:()=>facilityMap,isActive:()=>history.state?.strayMapMode==='map'});
                facilityMap=window.StrayFacilityMap?.create({root:document.querySelector('#facility-map'),status:document.querySelector('#map-status'),initialState:facilityHistory?.initialState,onStateChange:facilityHistory?.change});
                if(!facilityMap)document.querySelector('#map-status').textContent=L.t('mapNoMap');
            } else {facilityMap.setActive?.(true);if(fromHistory)facilityMap.restoreState?.(history.state?.strayMapFacility);facilityMap.invalidateSize?.();}
        } else facilityMap?.setActive?.(false);
        if(!fromHistory)persist(false);
        requestAnimationFrame(()=>window.scrollTo(0,mode==='map'?mapY:listY));
    }
    function switchMode(next) {
        if(mode===next)return;
        persist();
        const current=history.state, nav=current?.strayMapFacilityNav;
        history.pushState({...current,strayMapMode:next,
            ...(nav ? {strayMapFacilityNav:{...nav,depth:0}} : {})},'');
        displayMode(next,true);
    }
    listButton.addEventListener('click',()=>switchMode('list'));
    mapButton.addEventListener('click',()=>switchMode('map'));
    document.querySelector('#settings-link')?.addEventListener('click', persist);
    window.addEventListener('scroll',()=>{clearTimeout(scrollTimer);scrollTimer=setTimeout(persist,100);},{passive:true});
    window.addEventListener('popstate',event=>{
        clearTimeout(scrollTimer);const saved=event.state?.strayMapList;
        if(saved&&typeof saved==='object'){
            for(const key of Object.keys(filters))if(typeof saved[key]==='string'&&saved[key].length<=500)filters[key]=saved[key];
            if(Number.isFinite(saved.y))listY=Math.max(0,saved.y);if(Number.isFinite(saved.mapY))mapY=Math.max(0,saved.mapY);
            if(Number.isInteger(saved.pages)&&saved.pages>=PAGE_BATCH&&saved.pages<=1000&&saved.pages!==pages){pages=saved.pages;void update(pages);}
            search.value=filters.search;render();
        }
        displayMode(event.state?.strayMapMode==='map'?'map':'list',true);
    });
    function saveFilters() {
        filters.search = search.value; filters.region = region.value; filters.kind = kind.value;
        render();persist();
    }

    function clean(value) { return typeof value === 'string' ? value.trim() : ''; }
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
    function line(parent, value, className, language) {
        if (!clean(value)) return;
        const el = document.createElement('p');
        if (className) el.className = className;
        if (language) el.lang = language;
        el.textContent = value; parent.append(el);
    }
    function link(parent, text, url, language) {
        const href = safeLink(url);
        if (!href || !clean(text)) return;
        const el = document.createElement('a'); el.href = href; el.target = '_blank';
        el.rel = 'noopener noreferrer'; if (language) el.lang = language; el.textContent = text;
        const row = document.createElement('p'); row.append(el); parent.append(row);
    }
    function textDate(observation) {
        if (!observation || !['DATE', 'INSTANT'].includes(observation.precision)) return '';
        const value = clean(observation.value);
        if (observation.precision === 'DATE') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
        if (!Number.isFinite(Date.parse(value))) return '';
        return value; // Preserve the supplied instant; never invent local date/time.
    }
    function buildCard(card) {
        const article = document.createElement('article'); article.className = 'card';
        const sourceLang = clean(card.locale) && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(card.locale) ? card.locale : '';
        const img = document.createElement('img'); img.className = 'image'; img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer'; img.alt = clean(card.title) || L.t('animalPhoto');
        if (clean(card.title) && sourceLang) img.lang = sourceLang;
        const expected = `/external-intake/v1/photo-media/${card.id}`;
        if (ID.test(card.id) && card.photo?.url === expected) img.src = MEDIA + expected;
        const noImage = () => { const placeholder = document.createElement('div'); placeholder.className = 'image placeholder'; placeholder.textContent = L.t('photoUnavailable'); img.replaceWith(placeholder); };
        img.addEventListener('error', noImage, { once: true }); article.append(img);
        if (!img.hasAttribute('src')) noImage();
        const title = document.createElement('h3'); title.textContent = clean(card.title) || L.t('animalClue'); if (clean(card.title) && sourceLang) title.lang = sourceLang; article.append(title);
        line(article, [label(typeKeys, card.type), label(kindKeys, card.animalKind)].filter(Boolean).join(' · '));
        const region = [clean(card.location?.countryCode), clean(card.location?.regionCode)].filter(Boolean).join(' · ');
        line(article, region ? L.t('regionValue', {region}) : L.t('regionUnknown'), 'region');
        const date = textDate(card.observation); if (date) line(article, L.t('recordedAt', {date}));
        line(article, clean(card.description), '', sourceLang);
        if (Array.isArray(card.identifyingFeatures)) line(article, card.identifyingFeatures.map(x => clean(x?.label)).filter(Boolean).join('、'), '', sourceLang);
        if (card.caseStatus?.status === 'ACTIVE') {
            line(article, L.t('active'));
            if (Number.isFinite(Date.parse(card.caseStatus.checkedAt))) line(article, L.t('checkedAt', {date: card.caseStatus.checkedAt}), 'source');
        }
        line(article, clean(card.source?.label) ? L.t('source', {value: clean(card.source.label)}) : '', 'source');
        line(article, clean(card.source?.credit), 'source');
        line(article, clean(card.source?.reference) ? L.t('reference', {value: clean(card.source.reference)}) : '', 'source');
        line(article, L.t('photoCardId', {value: card.id}), 'source');
        line(article, clean(card.photo?.credit) ? L.t('photoCredit', {value: clean(card.photo.credit)}) : '', 'source');
        link(article, L.t('sourceLink'), card.source?.url);
        link(article, clean(card.claim?.label) || L.t('claimLink'), card.claim?.url, clean(card.claim?.label) ? sourceLang : '');
        link(article, L.t('photoCreditLink'), card.photo?.creditUrl);
        link(article, L.t('photoLicenseLink'), card.photo?.licenseUrl);
        return article;
    }
    function options(select, values, allLabel, labels = {}, selected = '') {
        const unique = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
        if (selected && !unique.includes(selected)) unique.push(selected);
        select.replaceChildren(new Option(allLabel, ''));
        for (const value of unique) select.add(new Option(labels[value] || value, value));
        select.value = selected;
    }
    function regionKey(card) { return [clean(card.location?.countryCode), clean(card.location?.regionCode)].filter(Boolean).join(' · '); }
    function render() {
        const now = Date.now();
        items = items.filter(c => Number.isFinite(Date.parse(c.visibleUntil)) && Date.parse(c.visibleUntil) > now);
        cards.replaceChildren();
        options(region, items.map(regionKey), L.t('regionAll'), {}, filters.region);
        options(kind, items.map(c => clean(c.animalKind)), L.t('animalAll'), Object.fromEntries(Object.keys(kindKeys).map(k => [k, label(kindKeys, k)])), filters.kind);
        const query = search.value.trim().toLocaleLowerCase();
        const filtered = items.filter(c => (!region.value || regionKey(c) === region.value) &&
            (!kind.value || c.animalKind === kind.value) && [c.id, c.source?.reference, c.title, c.description, c.type, ...labels(typeKeys, c.type), c.animalKind, ...labels(kindKeys, c.animalKind),
                c.location?.countryCode, c.location?.regionCode, c.source?.label,
                ...(Array.isArray(c.identifyingFeatures) ? c.identifyingFeatures.map(x => x?.label) : [])]
                .some(x => clean(x).toLocaleLowerCase().includes(query)));
        for (const card of filtered) cards.append(buildCard(card));
        empty.hidden = filtered.length > 0 || !lastUpdated;
        empty.textContent = L.t(query || region.value || kind.value ? (cursor ? 'emptyFilteredMore' : 'emptyFiltered') : (cursor ? 'emptyMore' : 'empty'));
        more.hidden = !cursor || !lastUpdated; more.disabled = false;
        if (lastUpdated) status.textContent = [L.t('loaded', {count: new Intl.NumberFormat(L.locale).format(items.length)}) + (cursor ? L.t('moreHint') : ''), L.t('updated', {time: lastUpdated.toLocaleTimeString(L.locale)}), L.t('autoRefresh')].join(' · ');
        else if (failureAt) {
            const previous = lastSuccess ? L.t('previousSuccess', {time: lastSuccess.toLocaleTimeString(L.locale)}) : L.t('noPreviousSuccess');
            status.textContent = navigator.onLine ? `${L.t('connectionLost', {time:failureAt.toLocaleTimeString(L.locale)})} ${previous} ${L.t('autoRefresh')}` : `${L.t('offline')} ${previous} ${L.t('onlineResume')}`;
        } else status.textContent = L.t('loading');
    }
    async function readPage(next, signal) {
        const url = new URL(API, location.origin); if (next) url.searchParams.set('cursor', next);
        const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw Error('unavailable');
        const json = await response.json();
        if (json.success !== true || !Array.isArray(json.cards) || json.cards.length > 200 ||
            !(json.nextCursor === null || (typeof json.nextCursor === 'string' && ID.test(json.nextCursor)))) throw Error('invalid');
        return json;
    }
    async function update(wantedPages = PAGE_BATCH) {
        const own = ++generation; controller?.abort(); controller = new AbortController();
        try {
            let next = null; const list = [], seen = new Set(), cursors = new Set(); let loaded = 0;
            do {
                const body = await readPage(next, controller.signal); loaded++;
                for (const c of body.cards) if (c && ID.test(c.id) && !seen.has(c.id)) { seen.add(c.id); list.push(c); }
                if (body.nextCursor && cursors.has(body.nextCursor)) throw Error('cursor');
                next = body.nextCursor; if (next) cursors.add(next);
            } while (next && loaded < wantedPages);
            if (own !== generation) return;
            items = list; cursor = next; pages = Math.max(wantedPages, PAGE_BATCH); lastUpdated = new Date(); lastSuccess = lastUpdated; failureAt = null; render();
            persist(false);
            if (restoreScroll !== null) { const y = restoreScroll; restoreScroll = null; requestAnimationFrame(() => window.scrollTo(0, y)); }
        } catch (error) {
            if (own !== generation || error.name === 'AbortError') return;
            items = []; cursor = null; lastUpdated = null; failureAt ||= new Date(); cards.replaceChildren();
            empty.hidden = true; more.hidden = true;
            render();
        }
    }
    L.subscribe(()=>{render();facilityMap?.setLanguage?.();if(mode==='map'&&!facilityMap)document.querySelector('#map-status').textContent=L.t('mapNoMap');});
    search.addEventListener('input', saveFilters);
    region.addEventListener('change', saveFilters); kind.addEventListener('change', saveFilters);
    more.addEventListener('click', () => { more.disabled = true; void update(pages + PAGE_BATCH); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void update(pages); });
    window.addEventListener('online', () => { void update(pages); });
    setInterval(() => { if (!document.hidden) void update(pages); }, 60000);
    setInterval(() => { if (lastUpdated && items.some(c => Date.parse(c.visibleUntil) <= Date.now())) render(); }, 10000);
    displayMode(mode,true);
    {const state=history.state&&typeof history.state==='object'?history.state:{};history.replaceState({...state,strayMapMode:mode},'');}
    render();
    void update(pages);
})();
