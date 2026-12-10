/* Settings for the Stray Map web page: language, the animals this browser marked, feedback to the admin hub, and
   the sponsorship note. */
(() => {
    'use strict';
    const ENDPOINT = '/api/aihankapps/stray-map/feedback';
    const LANGUAGES = [['zh-Hant', '繁體中文'], ['zh-Hans', '简体中文'], ['en', 'English'], ['ja', '日本語'], ['ko', '한국어'], ['th', 'ไทย'], ['vi', 'Tiếng Việt'], ['id', 'Bahasa Indonesia']];
    const FALLBACK_STATE = '__strayMapSettingsFallback';
    // Shared with the map page (marks.js): this browser's random device id, and a record the map page should open.
    const APP_API = '/api/aihankapps/stray-map/app', DEVICE_KEY = 'stray-map.device-id', OPEN_KEY = 'stray-map.open-mark', MINE_PHOTOS = 20;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    function mount(root, opts = {}) {
        if (!root) throw new TypeError('root required');
        const L = window.StrayMapLanguage;
        if (opts.language) L.setLocale(window.StrayMapI18n.localeOf(opts.language));
        const t = (key, params) => L.t(key, params);
        // Every text node remembers its key, so a language change repaints without rebuilding the form.
        const node = (tag, key, parent, attrs = {}) => {
            const element = document.createElement(tag);
            if (key) { element.textContent = t(key); element.dataset.strayI18n = key; }
            Object.entries(attrs).forEach(([name, value]) => element.setAttribute(name, value));
            parent.append(element); return element;
        };
        const box = node('div', null, root, { class: 'sm-settings' });
        const back = node('a', 'back', box, { class: 'sm-back', href: opts.backHref || '../stray-map/' });
        node('h1', 'settings', box);

        // Back returns to the map page the visitor came from. A direct link has no such page, so give it one.
        let fromMap = false;
        try {
            const referrer = new URL(document.referrer), target = new URL(back.href);
            fromMap = referrer.origin === location.origin && referrer.pathname === target.pathname && history.length > 1;
        } catch (_) { /* Direct entry has no same-site referrer. */ }
        if (!fromMap && !(history.state && Object.prototype.hasOwnProperty.call(history.state, FALLBACK_STATE))) {
            const current = location.href;
            history.replaceState({ [FALLBACK_STATE]: true }, '', back.href);
            history.pushState({ [FALLBACK_STATE]: false }, '', current);
        }
        back.addEventListener('click', event => { event.preventDefault(); history.back(); });

        const languageSection = node('section', null, box);
        node('label', 'languageLabel', languageSection, { for: 'sm-language', class: 'sm-heading' });
        const language = node('select', null, languageSection, { id: 'sm-language', 'data-language-select': '' });
        for (const [value, name] of LANGUAGES) { const option = document.createElement('option'); option.value = value; option.textContent = name; language.append(option); }
        language.value = L.locale; language.addEventListener('change', () => L.setLocale(language.value));

        // ---- the animals this browser marked: only its own device id knows them ----
        const mine = node('section', null, box, { class: 'sm-mine' });
        node('h2', 'myAnimals', mine); node('p', 'myAnimalsNote', mine, { class: 'note' });
        const mineList = node('ul', null, mine, { class: 'sm-mine-list' });
        const mineStatus = node('p', null, mine, { role: 'status', 'aria-live': 'polite' });
        const kinds = window.StrayMapAnimals;
        let device = null;
        try { device = localStorage.getItem(DEVICE_KEY); } catch (_) { device = null; }
        if (!UUID.test(device || '')) device = null;
        let animals = null, mineNote = device ? () => t('loading') : null, mineTimer = null, mineDelay = 2000, mineAlive = true;
        const deleting = new Set();
        // A lost connection or a busy service, as opposed to a refusal: asked again by itself, at most every 30 seconds.
        const transient = error => !error.status || [502, 503, 504].includes(error.status);
        async function request(method, path) {
            let response;
            try { response = await fetch(APP_API + path, { method, headers: { accept: 'application/json', 'x-device-id': device }, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) }); }
            catch (_) { throw Object.assign(new Error('network'), { status: 0 }); }
            let body = null;
            if (response.status !== 204) { try { body = await response.json(); } catch (_) { body = null; } }
            if (!response.ok) throw Object.assign(new Error('refused'), { status: response.status, code: body?.error, body });
            return body;
        }
        const clock = seconds => new Intl.DateTimeFormat(L.locale === 'th' ? 'th-u-ca-gregory' : L.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            .format(new Date(Date.now() + seconds * 1000));
        // Worded each time it is shown, so it follows the language; the time is worked out once, so it does not move.
        const refusal = error => {
            if (error.status !== 429) return error.code === 'terms_acceptance_required' ? t('termsUpdatedOnMap') : t('deleteNotDone');
            error.until ??= Date.now() + (Number(error.body?.retryAfterSeconds) > 0 ? Number(error.body.retryAfterSeconds) : 60) * 1000;
            return t('limitUntil', { time: clock((error.until - Date.now()) / 1000) });
        };
        async function loadMine() {
            clearTimeout(mineTimer);
            if (!device || !mineAlive) { animals = []; renderMine(); return; }
            try {
                const list = await request('GET', '/me/animals');
                animals = Array.isArray(list) ? list.filter(item => item && UUID.test(item.id || '')) : [];
                mineNote = null; mineDelay = 2000;
            } catch (error) {
                if (!transient(error)) mineNote = () => t('myAnimalsUnavailable');
                else { mineNote = () => t('reconnecting'); mineTimer = setTimeout(loadMine, mineDelay); mineDelay = Math.min(mineDelay * 2, 30000); }
            }
            renderMine();
        }
        function renderMine() {
            mineList.replaceChildren();
            if (animals && !animals.length && !mineNote) { mineStatus.textContent = t('myAnimalsNone'); return; }
            mineStatus.textContent = mineNote ? mineNote() : '';
            (animals || []).forEach((animal, index) => {
                const item = node('li', null, mineList, { class: 'sm-mine-item' });
                const [nameKey, emoji] = kinds && Object.hasOwn(kinds.ANIMALS, animal.type) ? kinds.ANIMALS[animal.type] : ['otherAnimal', '🐾'];
                const photo = node('span', null, item, { class: 'sm-mine-photo', 'aria-hidden': 'true' });
                photo.style.setProperty('--ring', kinds?.RINGS[animal.status] || '#87949a');
                if (animal.photoUrl && index < MINE_PHOTOS) {
                    const img = node('img', null, photo, { alt: '', decoding: 'async', referrerpolicy: 'strict-origin-when-cross-origin' });
                    img.addEventListener('error', () => { photo.textContent = emoji; }, { once: true });
                    img.src = animal.photoUrl;
                } else photo.textContent = emoji;
                const text = node('div', null, item, { class: 'sm-mine-text' });
                const status = kinds && Object.hasOwn(kinds.STATUSES, animal.status) ? t(kinds.STATUSES[animal.status]) : '';
                node('strong', null, text).textContent = [t(nameKey), status].filter(Boolean).join(' · ');
                const description = node('span', null, text, { dir: 'auto' }); description.textContent = String(animal.description || '').trim();
                const place = [animal.city, animal.district].filter(value => typeof value === 'string' && value.trim()).join(' ');
                if (place) node('span', null, text).textContent = place;
                const actions = node('div', null, item, { class: 'sm-mine-actions' });
                const show = node('button', 'showOnMap', actions, { type: 'button', class: 'sm-secondary' });
                show.addEventListener('click', () => {
                    try { sessionStorage.setItem(OPEN_KEY, animal.id); } catch (_) { /* the map page opens without it */ }
                    back.click();
                });
                const remove = node('button', 'deleteMyAnimal', actions, { type: 'button', class: 'sm-danger' });
                if (deleting.has(animal.id)) { remove.textContent = t('deleting'); remove.dataset.strayI18n = 'deleting'; remove.disabled = true; }
                remove.addEventListener('click', () => { void removeAnimal(animal); });
            });
        }
        // Deleting twice changes nothing. Without an answer the record is read back: gone means deleted, and one that
        // is still there is asked to go again.
        async function removeAnimal(animal) {
            if (deleting.has(animal.id) || !window.confirm(`${t('deleteConfirmTitle')}\n\n${t('deleteConfirmBody')}`)) return;
            deleting.add(animal.id); mineNote = null; renderMine();
            const gone = async () => {
                for (let attempt = 0; ; attempt++) {
                    try { await request('GET', `/animals/${animal.id}`); return false; }
                    catch (error) { if (error.status === 404) return true; if (!transient(error)) throw error; mineNote = () => t('reconnecting'); renderMine(); await wait(Math.min(2000 * 2 ** attempt, 30000)); }
                }
            };
            try {
                for (let attempt = 0; ; attempt++) {
                    try { await request('DELETE', `/animals/${animal.id}`); break; }
                    catch (error) {
                        if (error.status === 404) break;
                        if (!transient(error)) throw error;
                        if (await gone()) break;
                        mineNote = () => t('reconnecting'); renderMine();
                        await wait(Math.min(2000 * 2 ** attempt, 30000));
                    }
                }
                animals = (animals || []).filter(item => item.id !== animal.id);
                mineNote = () => t('deleted');
            } catch (error) {
                mineNote = () => refusal(error);
            } finally { deleting.delete(animal.id); renderMine(); }
        }
        void loadMine();

        const section = node('section', null, box); node('h2', 'feedback', section); node('p', 'intro', section, { class: 'note' });
        const form = node('form', null, section); node('label', 'category', form, { for: 'sm-feedback-category' });
        const category = node('select', null, form, { id: 'sm-feedback-category', name: 'category' });
        ['bug', 'feature', 'other'].forEach(key => node('option', key, category, { value: key }));
        node('label', 'message', form, { for: 'sm-feedback-message' });
        const message = node('textarea', null, form, { id: 'sm-feedback-message', name: 'message', required: '', maxlength: '1200', 'aria-describedby': 'sm-feedback-hint' });
        node('p', 'hint', form, { id: 'sm-feedback-hint', class: 'note' });
        const button = node('button', 'submit', form, { type: 'submit' });
        const status = node('p', null, form, { role: 'status', 'aria-live': 'polite' });

        const support = node('section', null, box, { class: 'sm-support' }); node('h2', 'support', support);
        ['promise', 'funds'].forEach(key => node('p', key, support, { class: 'note' }));

        let pending = null, delay = 1000, timer = null, guarding = false, skipGuard = false, statusKey = null, conflicts = 0;
        const setStatus = key => { statusKey = key; status.textContent = key ? t(key) : ''; };
        const unsubscribe = L.subscribe(() => { language.value = L.locale; if (statusKey) status.textContent = t(statusKey); renderMine(); });
        const dirty = () => Boolean(pending || message.value.trim() || category.value !== 'bug');
        const beforeLeave = event => { if (!skipGuard) { event.preventDefault(); event.returnValue = ''; } };
        // Leaving would throw away what was typed, so ask first.
        const updateLeaveGuard = () => {
            const needed = dirty();
            if (needed && !guarding) window.addEventListener('beforeunload', beforeLeave);
            if (!needed && guarding) window.removeEventListener('beforeunload', beforeLeave);
            guarding = needed;
        };
        const onPop = event => {
            if (!event.state?.[FALLBACK_STATE]) return;
            if (dirty() && !window.confirm(t('leavePrompt'))) { history.forward(); return; }
            skipGuard = true; location.replace(back.href);
        };
        window.addEventListener('popstate', onPop);
        const onPageShow = () => { skipGuard = false; };
        window.addEventListener('pageshow', onPageShow);
        message.addEventListener('input', updateLeaveGuard); category.addEventListener('change', updateLeaveGuard);
        const setBusy = value => { button.disabled = value; category.disabled = value; message.readOnly = value; updateLeaveGuard(); };

        async function send() {
            if (!pending) return;
            setStatus('sending');
            try {
                const response = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', cache: 'no-store', redirect: 'error', body: JSON.stringify(pending) });
                const data = await response.json();
                if ((response.status === 200 || response.status === 201) && data.success === true && data.saved === true && data.id === pending.id) {
                    pending = null; message.value = ''; category.value = 'bug'; delay = 1000; conflicts = 0; setBusy(false); setStatus('saved'); return;
                }
                if (response.status === 400) { setStatus('invalid'); pending = null; setBusy(false); return; }
                // The random id is already used by different text: take a new id and send again, nothing for the visitor to do.
                if (response.status === 409 && conflicts < 3) { conflicts++; pending = { ...pending, id: window.crypto.randomUUID() }; return void send(); }
                throw new Error('unavailable');
            } catch (_) { setStatus('waiting'); timer = setTimeout(send, delay); delay = Math.min(delay * 2, 30000); }
        }
        form.addEventListener('submit', event => {
            event.preventDefault(); if (pending) return;
            const value = message.value.trim();
            if ([...value].length < 5 || [...value].length > 1200) { setStatus('invalid'); return; }
            if (!window.crypto?.randomUUID) { setStatus('unavailable'); return; }
            pending = { id: window.crypto.randomUUID(), category: category.value, message: value }; conflicts = 0; setBusy(true); void send();
        });
        return { destroy() { unsubscribe(); if (timer) clearTimeout(timer); mineAlive = false; clearTimeout(mineTimer); pending = null; window.removeEventListener('beforeunload', beforeLeave); window.removeEventListener('popstate', onPop); window.removeEventListener('pageshow', onPageShow); box.remove(); } };
    }
    window.StrayMapSettings = { mount };
})();
