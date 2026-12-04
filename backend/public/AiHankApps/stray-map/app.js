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
    const kindNames = { DOG: '狗', CAT: '貓', BIRD: '鳥', RABBIT: '兔子', OTHER: '其他' };
    const typeNames = { FOUND: '拾獲', LOST: '走失', SIGHTING: '目擊' };
    const PAGE_BATCH = 5;
    let items = [], cursor = null, pages = PAGE_BATCH, generation = 0, controller, lastUpdated = null, lastSuccess = null, failureAt = null;
    // Keep only local display state in this history entry, never feedback text.
    const savedList = history.state?.strayMapList;
    if (savedList && typeof savedList === 'object') {
        search.value = typeof savedList.search === 'string' ? savedList.search : '';
        for (const [select, value] of [[region, savedList.region], [kind, savedList.kind]]) {
            if (typeof value === 'string' && value) { select.add(new Option(value, value)); select.value = value; }
        }
        if (Number.isInteger(savedList.pages) && savedList.pages >= PAGE_BATCH && savedList.pages <= 1000) pages = savedList.pages;
    }
    let restoreScroll = savedList && Number.isFinite(savedList.y) ? Math.max(0, savedList.y) : null;
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    document.querySelector('#settings-link')?.addEventListener('click', () => {
        const state = history.state && typeof history.state === 'object' ? history.state : {};
        history.replaceState({ ...state, strayMapList: { search:search.value, region:region.value, kind:kind.value, pages, y:window.scrollY } }, '');
    });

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
    function line(parent, value, className) {
        if (!clean(value)) return;
        const el = document.createElement('p');
        if (className) el.className = className;
        el.textContent = value; parent.append(el);
    }
    function link(parent, text, url) {
        const href = safeLink(url);
        if (!href || !clean(text)) return;
        const el = document.createElement('a'); el.href = href; el.target = '_blank';
        el.rel = 'noopener noreferrer'; el.textContent = text;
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
        if (clean(card.locale) && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(card.locale)) article.lang = card.locale;
        const img = document.createElement('img'); img.className = 'image'; img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer'; img.alt = clean(card.title) || '動物照片';
        const expected = `/external-intake/v1/photo-media/${card.id}`;
        if (ID.test(card.id) && card.photo?.url === expected) img.src = MEDIA + expected;
        const noImage = () => { const placeholder = document.createElement('div'); placeholder.className = 'image placeholder'; placeholder.textContent = '照片目前無法顯示'; img.replaceWith(placeholder); };
        img.addEventListener('error', noImage, { once: true }); article.append(img);
        if (!img.hasAttribute('src')) noImage();
        const title = document.createElement('h3'); title.textContent = clean(card.title) || '動物線索'; article.append(title);
        line(article, [typeNames[card.type], kindNames[card.animalKind] || clean(card.animalKind)].filter(Boolean).join(' · '));
        const region = [clean(card.location?.countryCode), clean(card.location?.regionCode)].filter(Boolean).join(' · ');
        line(article, region ? `概略區域：${region}` : '概略區域未提供', 'region');
        const date = textDate(card.observation); if (date) line(article, `來源記錄時間：${date}`);
        line(article, clean(card.description));
        if (Array.isArray(card.identifyingFeatures)) line(article, card.identifyingFeatures.map(x => clean(x?.label)).filter(Boolean).join('、'));
        if (card.caseStatus?.status === 'ACTIVE') {
            line(article, '來源資料顯示仍在案');
            if (Number.isFinite(Date.parse(card.caseStatus.checkedAt))) line(article, `來源查核：${card.caseStatus.checkedAt}`, 'source');
        }
        line(article, clean(card.source?.label) ? `來源：${clean(card.source.label)}` : '', 'source');
        line(article, clean(card.source?.credit), 'source');
        line(article, clean(card.source?.reference) ? `來源公開編號：${clean(card.source.reference)}` : '', 'source');
        line(article, `公開照片卡編號：${card.id}`, 'source');
        line(article, clean(card.photo?.credit) ? `照片：${clean(card.photo.credit)}` : '', 'source');
        link(article, '查看來源公告 ↗', card.source?.url);
        link(article, clean(card.claim?.label) || '查看認領方式 ↗', card.claim?.url);
        link(article, '照片署名 ↗', card.photo?.creditUrl);
        link(article, '照片授權 ↗', card.photo?.licenseUrl);
        return article;
    }
    function options(select, values, allLabel, labels = {}) {
        const selected = select.value;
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
        options(region, items.map(regionKey), '所有區域');
        options(kind, items.map(c => clean(c.animalKind)), '所有種類', kindNames);
        const query = search.value.trim().toLocaleLowerCase();
        const filtered = items.filter(c => (!region.value || regionKey(c) === region.value) &&
            (!kind.value || c.animalKind === kind.value) && [c.id, c.source?.reference, c.title, c.description, c.type, typeNames[c.type], c.animalKind, kindNames[c.animalKind],
                c.location?.countryCode, c.location?.regionCode, c.source?.label,
                ...(Array.isArray(c.identifyingFeatures) ? c.identifyingFeatures.map(x => x?.label) : [])]
                .some(x => clean(x).toLocaleLowerCase().includes(query)));
        for (const card of filtered) cards.append(buildCard(card));
        empty.hidden = filtered.length > 0 || !lastUpdated;
        empty.textContent = query || region.value || kind.value ? (cursor ? '已載入的線索中沒有符合的結果，還有更多線索可載入。' : '已載入的線索中沒有符合的結果。') : (cursor ? '已載入的線索中目前沒有可顯示的資料，還有更多線索可載入。' : '目前沒有公開照片線索。');
        more.hidden = !cursor || !lastUpdated; more.disabled = false;
        if (lastUpdated) status.textContent = `已載入 ${items.length} 則${cursor ? '，尚有更多；搜尋與篩選只涵蓋已載入的線索，可載入更多繼續查找' : ''} · ${lastUpdated.toLocaleTimeString('zh-TW')} 更新 · 此頁每 60 秒自動讀取`;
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
            if (restoreScroll !== null) { const y = restoreScroll; restoreScroll = null; requestAnimationFrame(() => window.scrollTo(0, y)); }
        } catch (error) {
            if (own !== generation || error.name === 'AbortError') return;
            items = []; cursor = null; lastUpdated = null; failureAt ||= new Date(); cards.replaceChildren();
            empty.hidden = true; more.hidden = true;
            const previous = lastSuccess ? `上次成功：${lastSuccess.toLocaleTimeString('zh-TW')}。` : '尚未成功讀取。';
            status.textContent = navigator.onLine ? `${failureAt.toLocaleTimeString('zh-TW')} 起連不上。${previous}此頁每 60 秒自動讀取。` : `目前沒有網路連線。${previous}連上網路後會自動讀取。`;
        }
    }
    search.addEventListener('input', render);
    region.addEventListener('change', render); kind.addEventListener('change', render);
    more.addEventListener('click', () => { more.disabled = true; void update(pages + PAGE_BATCH); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void update(pages); });
    window.addEventListener('online', () => { void update(pages); });
    setInterval(() => { if (!document.hidden) void update(pages); }, 60000);
    setInterval(() => { if (lastUpdated && items.some(c => Date.parse(c.visibleUntil) <= Date.now())) render(); }, 10000);
    void update(pages);
})();
