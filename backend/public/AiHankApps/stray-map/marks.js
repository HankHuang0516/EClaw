/* Animals marked by Stray Map users, as the App shows them: a marker at each exact spot on the map, one record
   sheet with its photos, "I saw it too", reporting, and deleting one's own record. Marking a new animal is
   report.js, which uses the layers, requests and tables kept here. Everything goes through the same-origin bridge
   with this browser's own random device id; that id is how the App API knows which records are this browser's. */
(() => {
    'use strict';
    const API = '/api/aihankapps/stray-map/app';
    const POLICY_HOST = 'https://api-production-8bc1.up.railway.app';
    const DEVICE_KEY = 'stray-map.device-id', HIDDEN_KEY = 'stray-map.hidden', OPEN_KEY = 'stray-map.open-mark';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    // Flickr allows an application at most 30 of its users' photos on one page: the map shows up to 20 and an open
    // sheet up to 10. A sheet that covers another hides it, so two sheets never add up.
    const MAP_PHOTOS = 20, SHEET_PHOTOS = 10;
    const READ_PAD = 0.25, REFRESH_MS = 60000, RETRY_FIRST_MS = 2000, RETRY_MAX_MS = 30000, MERGE_PX = 52, STREET_ZOOM = 16, MAX_ZOOM = 18;
    const COOLDOWN_MS = 10 * 60000;

    const { ANIMALS, STATUSES, CONDITIONS, ANSWERS, RINGS, URGENT, KIND_OF } = window.StrayMapAnimals;
    const REASONS = { spam: 'reasonSpam', obscene: 'reasonObscene', abuse: 'reasonAbuse', threat: 'reasonThreat', hate: 'reasonHate',
        unsafe_location: 'reasonUnsafeLocation', incorrect: 'reasonIncorrect', privacy: 'reasonPrivacy', other: 'reasonOther' };

    const T = window.StrayMapLanguage;
    const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
    const animalOf = type => has(ANIMALS, type) ? ANIMALS[type] : ANIMALS.other;
    const typeName = type => T.t(animalOf(type)[0]);
    const emojiOf = type => animalOf(type)[1];
    const statusName = status => has(STATUSES, status) ? T.t(STATUSES[status]) : '';
    // A notice somebody put on another site is not an animal seen lately, whatever the record says: it is as old as the
    // day the animal was lost, when its words name one. What became of an animal since is said as it is.
    const OPEN = ['recently_seen', 'not_seen_recently', 'unknown'];
    const NOTICES = { undated: 'noticeUndated', old: 'noticeOld', recent: 'noticeRecent' };
    // A record copied from another site holds the moment it was copied where a sighting's time would be, and the server
    // says which those are. Only somebody's own sighting is written "last seen"; a server that does not say is read as before.
    const copied = animal => animal.collected === true && animal.sighted === false;
    const seenBySomebody = animal => typeof animal.sighted === 'boolean' ? animal.sighted : !((animal.notice || animal.spotted) && !(Number(animal.sightingsCount) > 1));
    const statusText = animal => {
        const open = OPEN.includes(animal.status);
        if (animal.notice && open) return T.t(NOTICES[animal.old ? 'old' : animal.lostDate || animal.lostDay ? 'recent' : 'undated']);
        if (copied(animal) && open && !animal.writtenDate && !animal.seenDate && !animal.seenDay) return statusName('unknown');   // nobody says when it was there
        return statusName(animal.old && animal.status === 'recently_seen' ? 'not_seen_recently' : animal.status);
    };
    const ringOf = animal => (animal.old && OPEN.includes(animal.status) ? null : RINGS[animal.status]) || RINGS.unknown;
    // "9月2日", for a day written without its year; "9月" when only the month is.
    function dayText(value) {
        const day = /^(\d\d)(?:-(\d\d))?$/.exec(value || '');
        return day ? new Intl.DateTimeFormat(T.locale, { month: 'long', ...(day[2] ? { day: 'numeric' } : {}), timeZone: 'UTC' }).format(Date.UTC(2000, day[1] - 1, day[2] || 1)) : '';
    }
    // Of a copied record whose words name no day at all: the month its original was posted in, or the day it was put here.
    function undatedText(animal) {
        const month = /^(\d{4})-(\d\d)$/.exec(animal.posted || ''), added = new Date(animal.lastSeenAt);
        if (month) return T.t('undatedPosted', { date: new Intl.DateTimeFormat(dateLocale(), { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(month[1], month[2] - 1, 1)) });
        if (!Number.isFinite(added.getTime())) return '';
        const year = added.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
        return T.t('undatedAdded', { date: new Intl.DateTimeFormat(dateLocale(), { ...year, month: 'long', day: 'numeric' }).format(added) });
    }
    // The day the words themselves name: when a pet was lost, or, of a copied report, the date in the original.
    function namedDay(animal) {
        if (copied(animal) && !['lostDate', 'lostDay', 'seenDate', 'seenDay', 'writtenDate', 'writtenDay'].some(key => animal[key])) return undatedText(animal);
        if (animal.notice) return animal.lostDate ? T.t('lostOn', { date: animal.lostDate }) : dayText(animal.lostDay) ? T.t('lostDayOnly', { date: dayText(animal.lostDay) }) : T.t('lostUnknown');
        // Somebody met it, and it may be lost: the day is when it was seen, which is not when an owner lost it.
        if (animal.spotted) return animal.seenDate ? T.t('seenOn', { date: animal.seenDate }) : dayText(animal.seenDay) ? T.t('seenDayOnly', { date: dayText(animal.seenDay) }) : T.t('seenUnknown');
        if (!copied(animal)) return '';
        return animal.writtenDate ? T.t('writtenOn', { date: animal.writtenDate }) : dayText(animal.writtenDay) ? T.t('writtenDayOnly', { date: dayText(animal.writtenDay) }) : '';
    }
    // A record copied from another site: its original, or, when nobody kept the address, whom to tell. Not under what
    // somebody saw themselves, nor when the animal has been found since.
    function originOf(animal) {
        if (animal.collected !== true) return null;
        const address = /^https?:\/\/[^\s]+$/i.test(animal.sourceUrl || '') ? animal.sourceUrl : null;
        if (address) return h('p', { class: 'mark-origin' }, h('a', { href: address, target: '_blank', rel: 'noopener noreferrer nofollow', text: `${T.t(animal.notice ? 'sourceNotice' : 'sourcePost')} ↗` }));
        if (!OPEN.includes(animal.status)) return null;
        return h('div', { class: 'mark-origin' }, h('p', { text: animal.notice ? T.t('copiedNotice') : animal.spotted ? T.t('copiedSeen') : T.t('copiedPost') }),
            animal.inTaiwan === true ? h('a', { href: 'tel:1959', text: `📞 ${T.t('hotlineTaiwan')}` }) : null);
    }
    // Whether that line already says when the record was put here.
    const saysAdded = animal => copied(animal) && !animal.posted && namedDay(animal) === undatedText(animal);
    // "貓 · 兩津": the kind, and the name where the words give one.
    const calledText = animal => [typeName(animal.type), clean(animal.name)].filter(Boolean).join(' · ');
    // The words without the day they begin with, where that very day is written above them already.
    const saidOf = animal => {
        const words = clean(animal.description), day = animal.lostDate || animal.seenDate, first = /^(?:走失日期|看到日期)\s*([\d-]+)\s*[。，,．.；;]?\s*/.exec(words);
        return first && day && first[1] === day && words.length > first[0].length ? words.slice(first[0].length) : words;
    };
    const sinceText = animal => `${T.t(seenBySomebody(animal) ? 'lastSeen' : 'addedHere')} · ${ago(animal.lastSeenAt)}`;
    // When: that day, or how long ago somebody saw the animal or it was put here.
    const whenText = animal => namedDay(animal) || sinceText(animal);
    // A photo that may show an injured animal is not sent with a list, only that there is one.
    const veiled = animal => !animal.photoUrl && animal.hasSensitivePhoto === true;
    const conditionName = condition => has(CONDITIONS, condition) ? T.t(CONDITIONS[condition]) : '';
    // A pet its owner put a notice out for, with the day it was lost, is lost, not "may be lost": that is for an animal
    // somebody only saw. What became of it since is said by its status, and then nobody is said to be looking any more.
    const conditionText = animal => animal.condition === 'possibly_lost_pet' && animal.notice === true && (animal.lostDate || animal.lostDay) &&
        OPEN.includes(animal.status) ? T.t('conditionLostOwnerLooking') : conditionName(animal.condition);
    const clean = value => typeof value === 'string' ? value.trim() : '';
    // The App API writes the English word for somebody who gave no name.
    const personName = value => /^(?:anonymous)?$/i.test(clean(value)) ? T.t('anonymous') : clean(value);
    const number = value => new Intl.NumberFormat(T.locale).format(value);
    const countText = value => T.t(value === 1 ? 'countOne' : 'count', { count: number(value) });
    const dateLocale = () => T.locale === 'th' ? 'th-u-ca-gregory' : T.locale;
    const clockText = date => new Intl.DateTimeFormat(dateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function ago(iso) {
        const time = Date.parse(iso);
        if (!Number.isFinite(time)) return '';
        const seconds = Math.round((time - Date.now()) / 1000);
        if (Math.abs(seconds) < 60) return T.t('justNow');
        const format = new Intl.RelativeTimeFormat(T.locale, { numeric: 'auto' });
        for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
            if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
        }
        return T.t('justNow');
    }
    // Minutes and seconds, as the App writes the time left before the next sighting.
    const minutesSeconds = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.max(0, seconds % 60)).padStart(2, '0')}`;
    const placeText = animal => [clean(animal.city), clean(animal.district)].filter(Boolean).join(' ') ||
        `${Number(animal.latitude).toFixed(3)}, ${Number(animal.longitude).toFixed(3)}`;
    const policyUrl = path => `${POLICY_HOST}/${path}?locale=${T.locale.startsWith('zh') ? 'zh-Hant' : 'en'}`;

    function h(tag, attrs = {}, ...children) {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(attrs)) {
            if (value === null || value === undefined || value === false) continue;
            if (name === 'class') node.className = value;
            else if (name === 'text') node.textContent = value;
            else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
            else node.setAttribute(name, value === true ? '' : String(value));
        }
        for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
        return node;
    }
    // replaceChildren writes a missing child as the text "null", so the missing ones are left out first.
    function fill(node, ...children) {
        node.replaceChildren(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    }

    // ---- this browser's id and what it chose to hide ----
    let memoryDevice = null;
    function deviceId(create) {
        let value = memoryDevice;
        try { value = localStorage.getItem(DEVICE_KEY) || value; } catch (_) { /* this page only */ }
        if (value && UUID.test(value)) return value.toLowerCase();
        if (!create) return null;
        value = crypto.randomUUID();
        memoryDevice = value;
        try { localStorage.setItem(DEVICE_KEY, value); } catch (_) { /* kept for this page only */ }
        return value;
    }
    function hiddenSet() {
        try { const list = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]'); return new Set(Array.isArray(list) ? list.filter(id => UUID.test(id)) : []); }
        catch (_) { return new Set(); }
    }
    let hidden = hiddenSet();
    function hide(id) {
        hidden.add(id);
        try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden].slice(-500))); } catch (_) { /* this page only */ }
    }

    // ---- requests ----
    const problem = (code, status = 0, body = null) => Object.assign(new Error(code), { code, status, body });
    async function call(method, path, { json, form, own = false, wait = 15000, signal } = {}) {
        const headers = { accept: 'application/json' };
        const device = deviceId(own);
        if (device) headers['x-device-id'] = device;
        if (json !== undefined) headers['content-type'] = 'application/json';
        const limit = new AbortController(), cancel = () => limit.abort();
        if (signal) { if (signal.aborted) throw problem('aborted'); signal.addEventListener('abort', cancel, { once: true }); }
        const timer = setTimeout(cancel, wait);
        try {
            let response;
            try {
                response = await fetch(API + path, { method, headers, body: json !== undefined ? JSON.stringify(json) : form,
                    credentials: 'omit', cache: 'no-store', redirect: 'error', signal: limit.signal });
            } catch (_) { throw problem(signal?.aborted ? 'aborted' : limit.signal.aborted ? 'timeout' : 'network'); }
            let body = null;
            if (response.status !== 204) { try { body = await response.json(); } catch (_) { body = null; } }
            if (!response.ok) throw problem(body && typeof body.error === 'string' ? body.error : `http_${response.status}`, response.status, body);
            return body;
        } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
    }
    // The answer of a write that never came back: it may or may not have happened, so it is checked, never sent again blindly.
    const unknownOutcome = error => !error.status || error.status === 502 || error.status === 504;
    const retryAfter = error => Number(error.body?.retryAfterSeconds) > 0 ? Number(error.body.retryAfterSeconds) : 60;
    // When marking or another write becomes possible again, as a clock time.
    // The time is worked out once, so saying it again in another language does not move it.
    const laterText = error => { error.until ??= new Date(Date.now() + retryAfter(error) * 1000); return T.t('limitUntil', { time: clockText(error.until) }); };
    // A lost connection or a busy service, as opposed to a refusal: such a step is asked again by itself after 2, 4, 8
    // and 16 seconds and then every 30 seconds, while `still` says it is wanted.
    const transient = error => (!error.status && error.code !== 'aborted') || [502, 503, 504].includes(error.status) || error.code === 'source_busy';
    const pauseFor = attempt => new Promise(resolve => setTimeout(resolve, Math.min(2000 * 2 ** attempt, 30000)));
    async function keepAsking(run, { waiting = null, still = () => true } = {}) {
        for (let attempt = 0; ; attempt++) {
            try { return await run(); }
            catch (error) {
                if (!transient(error) || !still()) throw error;
                waiting?.();
                await pauseFor(attempt);
                if (!still()) throw problem('aborted');
            }
        }
    }
    // What the App API said no to, in words; null when the caller explains the rest itself.
    function refusalText(error) {
        if (error.status === 429) return laterText(error);
        if (error.code === 'content_rejected') return T.t('textRejected');
        if (error.code === 'device_banned') return T.t('deviceBanned');
        return null;
    }

    // ---- status lines that follow the language ----
    // A status line remembers how to say itself (a key, or a function for a sentence built from an answer), so a change
    // of language rewrites it too.
    const sayings = new Map();
    function say(node, what, params) {
        if (!what) { sayings.delete(node); node.textContent = ''; return; }
        const line = typeof what === 'function' ? what : () => T.t(what, params);
        sayings.set(node, line); node.textContent = line();
    }
    const note = (key, params) => () => T.t(key, params);

    // ---- toast ----
    let toastNode = null, toastTimer = null;
    function toast(text) {
        if (!toastNode) { toastNode = h('p', { class: 'marks-toast', role: 'status', 'aria-live': 'polite' }); document.body.append(toastNode); }
        clearTimeout(toastTimer);
        toastNode.textContent = text; toastNode.classList.add('shown');
        toastTimer = setTimeout(() => toastNode.classList.remove('shown'), 4200);
    }

    // A sheet that closes fades out and then leaves the page. While it fades it takes no taps, so it never blocks
    // what is behind it; opening it again stops the fade.
    const concealTimers = new WeakMap();
    function conceal(node) {
        clearTimeout(concealTimers.get(node));
        node.classList.remove('open'); node.inert = true;
        // While it fades it sits just under a sheet that takes its place (the new record replacing the form).
        node.style.zIndex = String((Number(node.style.zIndex) || 2100) - 5);
        if (reduceMotion.matches) { node.hidden = true; return; }
        node.style.pointerEvents = 'none';
        concealTimers.set(node, setTimeout(() => { node.hidden = true; node.style.pointerEvents = ''; }, 320));
    }
    function reveal(node) {
        clearTimeout(concealTimers.get(node)); node.style.pointerEvents = '';
        node.classList.remove('open'); void node.offsetWidth; node.classList.add('open');
    }

    // ---- the address of one animal: this page's own with ?animal=<id>, so an open record can be shared or kept ----
    function addressOf(id) {
        const url = new URL(location.href);
        if (id) url.searchParams.set('animal', id); else url.searchParams.delete('animal');
        return url.pathname + url.search + url.hash;
    }
    const animalAsked = () => { const id = new URLSearchParams(location.search).get('animal'); return UUID.test(id || '') ? id.toLowerCase() : null; };

    // ---- layers: every sheet is a step that Back undoes, one at a time ----
    // Kept in history.state.mk next to the photo-card page's own history.state.sm. A layer that cannot come back
    // (a form whose content is gone after a reload) is dropped together with everything above it.
    const Layers = (() => {
        const kinds = new Map();
        let stack = [], leaving = false, leavingTimer = null, settledWaiters = [];
        // Steps the page takes by itself (closing a sheet after a write) wait for a step under way to finish.
        // Not within the popstate event itself: the page behind these sheets answers the same event after this script, and
        // whatever a waiter did before that (the map in place of the list) would be undone by it.
        function settle() { const list = settledWaiters; settledWaiters = []; if (list.length) setTimeout(() => { for (const resolve of list) resolve(); }, 0); }
        const triggers = new Map();
        const same = (a, b) => a.t === b.t && (a.id || '') === (b.id || '') && (a.k || '') === (b.k || '') && (a.target || '') === (b.target || '');
        function tidy(layer) {
            if (!layer || typeof layer !== 'object' || !kinds.has(layer.t)) return null;
            const out = { t: layer.t };
            if (typeof layer.id === 'string' && UUID.test(layer.id)) out.id = layer.id.toLowerCase();
            if (Array.isArray(layer.ids)) out.ids = layer.ids.filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 50);
            if (typeof layer.k === 'string' && /^[a-z]{1,16}$/.test(layer.k)) out.k = layer.k;
            if (typeof layer.target === 'string' && /^(animal|photo|comment)$/.test(layer.target)) out.target = layer.target;
            if (typeof layer.key === 'string' && UUID.test(layer.key)) out.key = layer.key;   // which report sheet this is
            const kind = kinds.get(layer.t);
            return !kind.valid || kind.valid(out) ? out : null;
        }
        function read(state) {
            const raw = state && typeof state === 'object' && state.mk && Array.isArray(state.mk.layers) ? state.mk.layers : [];
            const out = [];
            for (const layer of raw.slice(0, 8)) { const kept = tidy(layer); if (!kept || out.some(item => item.t === kept.t)) break; out.push(kept); }
            return { layers: out, complete: out.length === raw.length };
        }
        function write(layers, push) {
            const base = history.state && typeof history.state === 'object' ? history.state : {};
            try { history[push ? 'pushState' : 'replaceState']({ ...base, mk: { layers } }, '', addressOf(layers.find(layer => layer.t === 'animal')?.id)); return true; } catch (_) { return false; }
        }
        function apply(next) {
            const before = stack;
            stack = next;
            const gone = before.filter(layer => !next.some(item => same(item, layer)));
            for (const layer of gone) kinds.get(layer.t).hide(layer);
            next.forEach((layer, index) => {
                const kind = kinds.get(layer.t), top = index === next.length - 1;
                const above = next[index + 1];
                kind.node.style.zIndex = String(2100 + index * 10);
                // A dialog on top leaves the sheet under it in view; anything else covers it completely.
                kind.node.hidden = !(top || (above && kinds.get(above.t).dialog && index === next.length - 2));
                kind.node.inert = !top;
                if (top) kind.show(layer, !before.some(item => same(item, layer)));
            });
            const open = next.length > 0;
            document.documentElement.classList.toggle('marks-locked', open);
            for (const node of document.querySelectorAll('body > header, body > main, #detail')) node.inert = open;
            // Last, once the page under the sheets can take focus again: focus goes back to what opened a closed
            // sheet, if that is still on screen.
            const top = next[next.length - 1];
            for (const layer of gone) {
                if (!next.some(item => item.t === layer.t)) conceal(kinds.get(layer.t).node);
                const back = triggers.get(layer.t); triggers.delete(layer.t);
                if (back?.isConnected && (!top || kinds.get(top.t).node.contains(back))) back.focus({ preventScroll: true });
            }
        }
        function open(layer) {
            if (leaving || stack.some(item => item.t === layer.t)) return false;
            const next = [...stack, layer];
            if (document.activeElement instanceof HTMLElement) triggers.set(layer.t, document.activeElement);
            if (!write(next, true)) return false;
            apply(next); return true;
        }
        // The step in place of the top one (the terms becoming the form): what opened it is still where focus returns.
        function replaceTop(layer) {
            const old = stack[stack.length - 1];
            if (old && old.t !== layer.t && triggers.has(old.t)) { triggers.set(layer.t, triggers.get(old.t)); triggers.delete(old.t); }
            const next = [...stack.slice(0, -1), layer]; write(next, false); apply(next);
        }
        // Back, the close buttons, Escape and a tap outside all take this one step; a second request while it is
        // under way is ignored. A tab restored onto a layer with nothing behind it closes the layer where it stands.
        function back(steps = 1) {
            if (!stack.length || leaving) return;
            const depth = stack.length;
            leaving = true; clearTimeout(leavingTimer);
            leavingTimer = setTimeout(() => {
                leaving = false;
                if (stack.length === depth) { const next = stack.slice(0, Math.max(0, depth - steps)); write(next, false); apply(next); }
                settle();
            }, 700);
            history.go(-Math.min(steps, depth));
        }
        function requestClose() { if (stack.length) back(); }
        window.addEventListener('popstate', event => {
            clearTimeout(leavingTimer); leaving = false;
            const { layers: next, complete } = read(event.state);
            apply(next);
            if (!complete) write(next, false);
            settle();
        });
        window.addEventListener('keydown', event => {
            const top = stack[stack.length - 1];
            if (!top) return;
            if (event.key === 'Escape' && !event.isComposing && !event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); requestClose(); return; }
            if (event.key !== 'Tab') return;
            const panel = kinds.get(top.t).node;
            const focusable = [...panel.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select, textarea, summary, [tabindex="0"]')].filter(node => node.offsetParent !== null);
            event.stopImmediatePropagation();
            if (!focusable.length) { event.preventDefault(); return; }
            const first = focusable[0], last = focusable[focusable.length - 1];
            if (!panel.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
            else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }, true);
        return {
            define(t, kind) {
                kinds.set(t, kind);
                kind.node.hidden = true;
                // A tap outside a sheet closes it, but selecting text and letting go outside does not.
                let pressed = false;
                kind.node.addEventListener('pointerdown', event => { pressed = event.target === kind.node; });
                kind.node.addEventListener('click', event => { if (event.target === kind.node && pressed && stack[stack.length - 1]?.t === t) requestClose(); pressed = false; });
            },
            open, replaceTop, back, requestClose,
            whenSettled: () => leaving ? new Promise(resolve => settledWaiters.push(resolve)) : Promise.resolve(),
            top: () => stack[stack.length - 1] || null,
            has: t => stack.some(layer => layer.t === t),
            depth: () => stack.length,
            // The layers a reload brings back, once every kind is defined.
            restore() { const { layers, complete } = read(history.state); if (!complete) write(layers, false); if (layers.length) apply(layers); },
            // Opened from an address: the map comes first, so Back from the animal is the map and not the way out.
            startAt(layer) { write([], false); return open(layer); },
        };
    })();

    // One sheet: a backdrop with a panel, a title and a close button, like the photo sheet of the card page.
    function sheet(name, { dialog = false, wide = false } = {}) {
        const title = h('h2', { id: `${name}-title` });
        const close = h('button', { type: 'button', class: 'icon-button', 'aria-label': T.t('close'), 'data-stray-i18n-aria': 'close', onclick: () => Layers.requestClose() }, h('span', { 'aria-hidden': 'true', text: '✕' }));
        const body = h('div', { class: 'sheet-body' });
        const foot = h('div', { class: 'mark-foot', hidden: true });
        const panel = h('section', { class: `sheet detail mark-panel${dialog ? ' mark-dialog' : ''}${wide ? ' mark-wide' : ''}`, role: dialog ? 'alertdialog' : 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${name}-title`, tabindex: '-1' },
            h('header', {}, title, close), body, foot);
        const node = h('div', { class: `detail-layer mark-layer${dialog ? ' mark-dialog-layer' : ''}`, id: name }, panel);
        document.body.append(node);
        return { node, panel, title, close, body, foot };
    }
    function focusFirst(parts) { (parts.panel.querySelector('[data-autofocus]') || parts.close).focus({ preventScroll: true }); parts.body.scrollTop = 0; }

    // ---- terms: writing needs the current terms accepted once, as in the App ----
    let termsAccepted = false, consentWaiter = null;
    const consent = sheet('mark-consent');
    const consentAge = h('input', { type: 'checkbox', id: 'mark-consent-age' });
    const consentAgree = h('button', { type: 'button', class: 'primary', disabled: true });
    const consentDecline = h('button', { type: 'button', class: 'secondary' });
    const consentStatus = h('p', { class: 'mark-status', role: 'status' });
    let accepting = false;   // while the acceptance is on its way, ticking the box again does not offer the button again
    consentAge.addEventListener('change', () => { consentAgree.disabled = accepting || !consentAge.checked; });
    function renderConsent() {
        consent.title.textContent = T.t('termsTitle');
        const links = [[T.t('termsLink'), 'terms'], [T.t('guidelinesLink'), 'community-guidelines'], [T.t('privacyLink'), 'privacy']]
            .map(([text, path]) => h('li', {}, h('a', { href: policyUrl(path), target: '_blank', rel: 'noopener noreferrer', text: `${text} ↗` })));
        consentAgree.textContent = T.t('agreeAndContinue'); consentDecline.textContent = T.t('declineAndExit');
        consent.body.replaceChildren(
            h('p', { class: 'mark-lead', text: T.t('termsBody') }),
            h('ul', { class: 'mark-links' }, links),
            h('p', { class: 'mark-note', text: T.t('ageBody') }),
            h('label', { class: 'mark-check', for: 'mark-consent-age' }, consentAge, h('span', { text: T.t('ageConfirm') })),
            consentStatus);
        consent.foot.hidden = false;
        consent.foot.replaceChildren(consentDecline, consentAgree);
    }
    consentDecline.addEventListener('click', () => Layers.requestClose());
    consentAgree.addEventListener('click', async () => {
        if (!consentAge.checked || consentAgree.disabled || !consentWaiter || accepting) return;
        const waiter = consentWaiter, still = () => consentWaiter === waiter;
        accepting = true; consentAgree.disabled = true; say(consentStatus, 'sending');
        try {
            // Accepting twice changes nothing, so an answer that never came is simply asked for again. Terms that
            // changed a moment ago are read once more: the links above always open the current ones.
            await keepAsking(async () => {
                for (let again = false; ; again = true) {
                    const versions = await call('GET', '/terms');
                    try { await call('POST', '/terms/accept', { own: true, json: { termsVersion: String(versions.terms), guidelinesVersion: String(versions.guidelines), ageConfirmed: true } }); return; }
                    catch (error) { if (again || error.status !== 409 || error.code !== 'stale_terms_version') throw error; }
                }
            }, { still, waiting: () => { say(consentStatus, 'reconnecting'); } });
            if (!still()) return;
            termsAccepted = true; say(consentStatus, null);
            consentWaiter = null;
            waiter.resolve();
        } catch (error) {
            if (!still()) return;
            accepting = false;
            consentAgree.disabled = !consentAge.checked;
            say(consentStatus, () => refusalText(error) || T.t('termsUnreachable'));
        } finally { accepting = false; }
    });
    Layers.define('consent', {
        node: consent.node,
        valid: () => Boolean(consentWaiter),
        show(_layer, entering) { renderConsent(); if (entering) { consentAge.checked = false; consentAgree.disabled = true; say(consentStatus, null); reveal(consent.node); focusFirst(consent); } },
        hide() { const waiter = consentWaiter; consentWaiter = null; waiter?.reject(problem('declined')); },
    });
    // Resolves once the terms are accepted. `then` says what the accepted sheet becomes: the next step in its place
    // (the new record form), or nothing, so the step that asked continues where it was.
    // Writes that need the terms at the same moment (two photos at once) share one question and one answer.
    let termsAsked = null;
    function ensureTerms({ replaceWith = null } = {}) {
        if (termsAccepted) { if (replaceWith) Layers.open(replaceWith); return Promise.resolve(); }
        if (replaceWith) return askTerms(replaceWith);
        if (!termsAsked) {
            const asking = termsAsked = askTerms(null);
            asking.then(() => {}, () => {}).finally(() => { if (termsAsked === asking) termsAsked = null; });
        }
        return termsAsked;
    }
    async function askTerms(replaceWith) {
        let state = null;
        try { state = await call('GET', '/me/terms', { own: true }); } catch (_) { state = null; }
        if (state && state.accepted === true) { termsAccepted = true; if (replaceWith) Layers.open(replaceWith); return; }
        await new Promise((resolve, reject) => {
            if (consentWaiter) { reject(problem('busy')); return; }   // never takes over a question already on screen
            consentWaiter = { resolve, reject };
            if (!Layers.open({ t: 'consent' })) { consentWaiter = null; reject(problem('busy')); }
        });
        if (replaceWith) Layers.replaceTop(replaceWith);
        else { Layers.back(); await Layers.whenSettled(); }
    }
    // A write the App API refused because the terms changed since they were accepted: accept again, then send once more.
    async function writeWithTerms(send) {
        try { return await send(); }
        catch (error) {
            if (error.status !== 403 || error.code !== 'terms_acceptance_required') throw error;
            termsAccepted = false;
            await ensureTerms();
            return send();
        }
    }

    // ---- the map layer ----
    const marksMap = { api: null, map: null, group: null, items: [], partial: false, reading: false, world: null, state: 'idle', readAt: 0, readBox: null, readArea: null, readKey: '', every: REFRESH_MS, wholeMissing: false,
        timer: null, controller: null, retry: RETRY_FIRST_MS, markers: new Map(), filters: { kind: '', search: '', old: false, region: '' }, kinds: null, worldOlder: null, failedSince: null };
    const legend = { text: document.getElementById('marks-legend-text'), regions: document.getElementById('legend-regions'), regionsAside: document.getElementById('legend-regions-aside') };
    const haystacks = new Map();
    function haystack(animal) {
        let text = haystacks.get(animal);
        if (!text) {
            text = [...T.labels(animalOf(animal.type)[0]), clean(animal.description), clean(animal.city), clean(animal.district)].join(' ').toLocaleLowerCase().replace(/臺/g, '台');
            haystacks.set(animal, text);
        }
        return text;
    }
    // Where there are too many animals to send one by one, the answer holds a number for each place (a "cell") instead.
    const countOf = item => item.count || 1;
    // What an answer depends on besides the area: the kind, the county and the words, which the server looks for in every animal it
    // knows, and the zoom, which the places are cut to.
    const askKey = () => {
        const { kind, search, region } = marksMap.filters;
        return marksMap.wholeMissing ? 'here' : JSON.stringify([kind, clean(search).toLocaleLowerCase(), Math.max(0, Math.min(STREET_ZOOM, Math.floor(marksMap.map.getZoom()))), region]);
    };
    const answersNow = () => {
        const now = askKey();
        if (marksMap.readKey === now) return true;
        if (!marksMap.readKey || now === 'here' || marksMap.readKey === 'here' || marksMap.items.some(item => item.count)) return false;
        const [was, is] = [JSON.parse(marksMap.readKey), JSON.parse(now)];   // animals one by one answer for any zoom
        return was[0] === is[0] && was[1] === is[1] && was[3] === is[3];
    };
    const wordsOf = search => clean(search).toLocaleLowerCase().replace(/臺/g, '台').split(/\s+/).filter(Boolean);
    // The words as the server is asked for them, each with the types of animal it is a name for in any language. They
    // travel in the body of the request, never in its address.
    const wordsAsked = search => wordsOf(search).slice(0, 8).map(word => ({ text: word.slice(0, 60),
        types: Object.keys(ANIMALS).filter(type => T.labels(ANIMALS[type][0]).some(label => label.toLocaleLowerCase().includes(word))) }));
    // Old ones count only when the visitor asks for them.
    const fits = animal => {
        if (animal.count) return true;   // counted for the question it was asked for; a new answer is on its way when that changed
        if (hidden.has(animal.id)) return false;
        if (marksMap.filters.kind && (KIND_OF[animal.type] || 'OTHER') !== marksMap.filters.kind) return false;
        return (marksMap.readKey !== 'here' && answersNow()) || wordsOf(marksMap.filters.search).every(word => haystack(animal).includes(word));
    };
    const passes = animal => (marksMap.filters.old || !animal.old) && fits(animal);
    // The server has read only part of this area so far and goes on: it asks to be asked again within seconds. What it has
    // found by then is far fewer than there are, so no number is given. When it cannot go on, it says "or more" instead.
    const stillReading = body => body?.complete === false && Number(body.refreshSeconds) < 60;
    const wrap = lng => ((lng + 180) % 360 + 360) % 360 - 180;
    function readBox() {
        const bounds = marksMap.map.getBounds().pad(READ_PAD);
        const south = Math.max(-90, bounds.getSouth()), north = Math.min(90, bounds.getNorth());
        let west = bounds.getWest(), east = bounds.getEast();
        if (east - west >= 360) { west = -180; east = 180; }
        else { const w = wrap(west), e = wrap(east); west = w; east = e === -180 && east > west ? 180 : e; }
        const round = value => Math.round(value * 10000) / 10000;
        return { west: round(west), south: round(south), east: round(east), north: round(north) };
    }
    const covers = (outer, inner) => outer && inner.south >= outer.south && inner.north <= outer.north &&
        (outer.west <= outer.east ? inner.west >= outer.west && inner.east <= outer.east && inner.west <= inner.east : false);
    function mapShown() { const root = marksMap.map?.getContainer(); return Boolean(root && root.clientWidth && root.clientHeight && !document.hidden); }
    function scheduleRead(delay) { clearTimeout(marksMap.timer); marksMap.timer = setTimeout(readMarks, delay); }
    async function readMarks(force = false) {
        clearTimeout(marksMap.timer);
        if (!marksMap.map) return;
        if (!mapShown()) return;   // read when the map is on screen again (the size watcher below)
        const box = readBox(), area = marksMap.map.getBounds().pad(READ_PAD);
        // The area just read still covers the view and is recent: nothing to ask for yet.
        if (!force && marksMap.state === 'ready' && answersNow() && Date.now() - marksMap.readAt < marksMap.every && covers(marksMap.readBox, readBoxInner())) {
            marksMap.timer = setTimeout(readMarks, marksMap.every - (Date.now() - marksMap.readAt));
            return;
        }
        marksMap.controller?.abort();
        const controller = marksMap.controller = new AbortController();
        if (marksMap.state !== 'ready') { marksMap.state = 'loading'; renderLegend(); }
        try {
            const query = new URLSearchParams(Object.entries(box).map(([key, value]) => [key, String(value)]));
            const asked = askKey();
            let body = null;
            if (asked !== 'here') {
                const [kind, search, zoom, region] = JSON.parse(asked);
                try {
                    body = search ? await call('POST', '/animals/view', { json: { ...box, zoom, kind, words: wordsAsked(search), region }, signal: controller.signal })
                        : await call('GET', `/animals/view?${query}&zoom=${zoom}${kind ? `&kind=${kind}` : ''}${region ? `&region=${encodeURIComponent(region)}` : ''}`, { signal: controller.signal });
                } catch (error) { if (error.status !== 404) throw error; marksMap.wholeMissing = true; }   // a server from before this existed
            }
            if (!body) body = await call('GET', `/animals?${query}`, { signal: controller.signal });
            if (controller !== marksMap.controller) return;
            const cells = (Array.isArray(body?.cells) ? body.cells : []).filter(cell => cell && Number.isInteger(cell.count) && cell.count > 0 &&
                Number.isFinite(cell.latitude) && Number.isFinite(cell.longitude)).map(cell => ({ ...cell, id: `cell:${cell.id}` }));
            const list = Array.isArray(body?.animals) ? body.animals.filter(animal => animal && UUID.test(animal.id) &&
                Number.isFinite(animal.latitude) && Number.isFinite(animal.longitude)) : [];
            marksMap.items = [...list, ...cells]; marksMap.partial = body?.partial === true; marksMap.world = Number.isInteger(body?.world) ? body.world : null;
            marksMap.worldOlder = Number.isInteger(body?.worldOlder) ? body.worldOlder : null; if (Array.isArray(body?.kinds)) marksMap.kinds = body.kinds;
            marksMap.readKey = marksMap.wholeMissing ? 'here' : asked;
            marksMap.reading = stillReading(body);
            // Still counting: the server says how soon the real numbers may be there.
            marksMap.every = Number.isFinite(body?.refreshSeconds) ? Math.max(3000, Math.min(REFRESH_MS, body.refreshSeconds * 1000)) : REFRESH_MS;
            marksMap.readAt = Date.now(); marksMap.readBox = box; marksMap.readArea = area;
            marksMap.state = 'ready'; marksMap.retry = RETRY_FIRST_MS; marksMap.failedSince = null; haystacks.clear();
            drawMarks();
            if (Layers.has('spot')) renderSpot();
            marksMap.timer = setTimeout(readMarks, marksMap.every);
        } catch (error) {
            if (controller !== marksMap.controller || error.code === 'aborted') return;
            // What is on the map stays; the page asks again by itself, a little later each time.
            marksMap.state = marksMap.items.length ? 'ready' : 'failed';
            marksMap.failedSince = marksMap.failedSince || new Date();
            renderLegend();
            marksMap.timer = setTimeout(readMarks, error.status === 429 || error.code === 'source_busy' ? Math.max(marksMap.retry, retryAfter(error) * 1000) : marksMap.retry);
            marksMap.retry = Math.min(marksMap.retry * 2, RETRY_MAX_MS);
        }
    }
    function readBoxInner() {
        const bounds = marksMap.map.getBounds();
        let west = wrap(bounds.getWest()), east = wrap(bounds.getEast());
        if (bounds.getEast() - bounds.getWest() >= 360) { west = -180; east = 180; }
        return { west, east, south: Math.max(-90, bounds.getSouth()), north: Math.min(90, bounds.getNorth()) };
    }
    const spotKey = animal => `${Number(animal.latitude).toFixed(5)}:${Number(animal.longitude).toFixed(5)}`;
    const seenAt = animal => Date.parse(animal.lastSeenAt) || 0;
    // Groups the way the App does: at street level only records at the very same spot share a marker; further out,
    // markers that would overlap on screen become one, which shows the newest photo among them and how many there are.
    function groupMarks(list) {
        const map = marksMap.map, zoom = map.getZoom();
        const sorted = [...list].sort((a, b) => seenAt(b) - seenAt(a) || (a.id < b.id ? -1 : 1));
        const groups = [];
        if (zoom >= STREET_ZOOM && sorted.length <= 300 && !sorted.some(item => item.count)) {
            const bySpot = new Map();
            for (const animal of sorted) { const key = spotKey(animal); if (!bySpot.has(key)) groups.push(bySpot.set(key, { members: [] }).get(key)); bySpot.get(key).members.push(animal); }
        } else {
            for (const animal of sorted) {
                const point = map.latLngToLayerPoint([animal.latitude, animal.longitude]);
                const hit = groups.find(group => group.point.distanceTo(point) < MERGE_PX);
                if (hit) hit.members.push(animal); else groups.push({ point, members: [animal] });
            }
        }
        for (const group of groups) {
            group.total = group.members.reduce((sum, item) => sum + countOf(item), 0);
            group.latitude = group.members.reduce((sum, item) => sum + item.latitude * countOf(item), 0) / group.total;
            group.longitude = group.members.reduce((sum, item) => sum + item.longitude * countOf(item), 0) / group.total;
            group.single = group.members.length === 1 && !group.members[0].count;
            group.sameSpot = group.members.every(item => !item.count && spotKey(item) === spotKey(group.members[0]));
            group.cover = group.members.find(item => item.photoUrl) || null;
        }
        return groups;
    }
    function markPhoto(frame, url, fallback) {
        const img = h('img', { alt: '', decoding: 'async', referrerpolicy: 'strict-origin-when-cross-origin' });
        img.addEventListener('error', () => { frame.replaceChildren(document.createTextNode(fallback)); frame.parentElement?.classList.remove('has-photo'); }, { once: true });
        img.src = url;
        frame.append(img);
    }
    // A record's photo, or its animal, in a small round frame ringed in its status colour.
    function thumb(animal, withPhoto = true) {
        const frame = h('span', { class: 'mark-choice-photo', 'aria-hidden': 'true' });
        if (withPhoto && animal.photoUrl) markPhoto(frame, animal.photoUrl, emojiOf(animal.type)); else frame.textContent = emojiOf(animal.type);
        frame.style.setProperty('--ring', ringOf(animal));
        return frame;
    }
    function buildMark(group, photo) {
        const L = window.L, single = group.single, lead = group.members[0];
        const size = single ? 52 : (photo ? 52 : 46);
        const icon = L.divIcon({ className: 'mark-icon', html: '', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
        const marker = L.marker([group.latitude, group.longitude], { icon, keyboard: false, pane: 'marks' }).addTo(marksMap.group);
        const button = h('button', { type: 'button', class: `mark${single ? '' : ' mark-cluster'}${photo ? ' has-photo' : ''}${single && URGENT.has(lead.condition) ? ' urgent' : ''}` });
        if (single) button.style.setProperty('--ring', ringOf(lead));
        const frame = h('span', { class: 'mark-photo' });
        if (photo) markPhoto(frame, photo, single ? emojiOf(lead.type) : '🐾');
        else frame.textContent = single ? emojiOf(lead.type) : '';
        button.append(frame);
        if (single && photo) button.append(h('span', { class: 'mark-type', 'aria-hidden': 'true', text: emojiOf(lead.type) }));
        if (single && URGENT.has(lead.condition)) button.append(h('span', { class: 'mark-urgent', 'aria-hidden': 'true', text: '!' }));
        const count = single ? null : h('span', { class: 'mark-count' });
        if (count) button.append(count);
        const entry = { marker, button, count, frame, photo: Boolean(photo), group };
        window.L.DomEvent.disableClickPropagation(button);
        button.addEventListener('click', () => pressMark(entry));
        marker.getElement().append(button);
        return entry;
    }
    function labelMark(entry) {
        const { group } = entry, lead = group.members[0];
        if (group.single) entry.button.setAttribute('aria-label', `${calledText(lead)} · ${statusText(lead)}`);
        else {
            const total = group.total;
            // Still counting: what has been found so far is not how many there are, so the circle writes no
            // number at all rather than a handful that reads as "almost none here" (#1208).
            entry.count.hidden = marksMap.reading;
            if (!entry.photo) entry.frame.textContent = marksMap.reading ? '🐾' : '';
            entry.count.textContent = marksMap.reading ? '' : total > 9999 ? new Intl.NumberFormat(T.locale, { notation: 'compact' }).format(total) : number(total);
            entry.button.setAttribute('aria-label', marksMap.reading ? T.t('gathering') : T.t('clusterLabel', { count: number(total) }));
        }
        entry.marker.setLatLng([group.latitude, group.longitude]);
    }
    function pressMark(entry) {
        const { group } = entry, map = marksMap.map;
        if (group.single) { openAnimal(group.members[0].id); return; }
        // Records at one spot cannot be told apart by zooming: choose among them, as the App does.
        if (group.sameSpot || Math.round(map.getZoom()) >= MAX_ZOOM) { Layers.open({ t: 'spot', ids: group.members.slice(0, 50).map(item => item.id) }); return; }
        const zoom = Math.min(MAX_ZOOM, Math.round(map.getZoom()) + 2);
        map.flyTo([group.latitude, group.longitude], zoom, { animate: !reduceMotion.matches, duration: 0.45 });
    }
    function drawMarks() {
        if (!marksMap.map) return;
        const groups = groupMarks(marksMap.items.filter(passes));
        const view = marksMap.map.getBounds().pad(0.05);
        let budget = MAP_PHOTOS;
        const next = new Map();
        for (const group of groups) {
            // The photo allowance goes to markers on screen, newest first; the others show their animal.
            const photo = group.cover && budget > 0 && view.contains([group.latitude, group.longitude]) ? group.cover.photoUrl : null;
            if (photo) budget--;
            const lead = group.members[0];
            const key = `${group.members.map(item => item.id).join('|')}#${photo || ''}#${group.single ? `${lead.type}/${lead.status}/${lead.condition}/${lead.old}` : ''}`;
            const entry = marksMap.markers.get(key) || buildMark(group, photo);
            entry.group = group; labelMark(entry);
            next.set(key, entry);
        }
        for (const [key, entry] of marksMap.markers) if (!next.has(key)) marksMap.group.removeLayer(entry.marker);
        marksMap.markers = next;
        renderLegend();
    }
    // The animals marked by App users that are on screen: how many, and whether the page really knows for this view.
    // partial: the answer held only the newest of a longer list, so there may be more here than it says.
    function inView() {
        const map = marksMap.map;
        if (!map || marksMap.state === 'idle' || marksMap.state === 'loading') return { state: 'loading', count: 0, older: null, partial: false, reading: false, world: null };
        const bounds = map.getBounds();
        const here = marksMap.items.filter(fits).filter(animal => bounds.contains([animal.latitude, animal.longitude]) ||
            bounds.contains([animal.latitude, animal.longitude + 360]) || bounds.contains([animal.latitude, animal.longitude - 360]));
        const sum = list => list.reduce((total, item) => total + countOf(item), 0), older = sum(here.filter(item => item.old)), count = sum(here) - (marksMap.filters.old ? 0 : older);
        const world = marksMap.world === null ? null : marksMap.world + (marksMap.filters.old ? marksMap.worldOlder || 0 : 0);
        const answered = marksMap.readArea?.contains(bounds) && answersNow();
        return { state: marksMap.failedSince ? 'failed' : answered ? 'ready' : 'loading', count, older, partial: marksMap.partial, reading: marksMap.reading, world: answered ? world : null };
    }
    function renderLegend() {
        if (!legend.text) return;
        const map = marksMap.map;
        let line;
        if (marksMap.state === 'failed' || (marksMap.failedSince && marksMap.state === 'ready')) line = T.t('marksUnavailable', { time: clockText(marksMap.failedSince || new Date()) });
        else if (!map || marksMap.state !== 'ready') line = T.t('marksLegendPlain');
        else {
            // "0 animals in this view" tells a visitor nothing they cannot see, so the line then only says what the markers are.
            const { count } = inView();
            line = count && !marksMap.reading ? T.t(marksMap.partial ? 'marksLegendPartial' : 'marksLegend', { count: countText(count) }) : T.t('marksLegendPlain');
        }
        legend.text.textContent = line;
        const regionsShown = marksMap.api ? marksMap.api.regionsShown() : true;
        if (legend.regions) legend.regions.hidden = !regionsShown;
        if (legend.regionsAside) legend.regionsAside.hidden = regionsShown;
        document.dispatchEvent(new CustomEvent('straymap:marks'));   // the page's note over the map goes by the same view
    }
    function attach(api) {
        if (marksMap.map || !api?.leaflet || !window.L) return;
        const map = api.leaflet;
        marksMap.api = api; marksMap.map = map;
        map.createPane('marks').style.zIndex = '650';
        marksMap.group = window.L.layerGroup().addTo(map);
        map.on('moveend', () => { drawMarks(); scheduleRead(250); });
        if ('ResizeObserver' in window) new ResizeObserver(() => { if (mapShown() && marksMap.state !== 'loading' && Date.now() - marksMap.readAt > 2000) scheduleRead(200); }).observe(map.getContainer());
        document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRead(Date.now() - marksMap.readAt > REFRESH_MS ? 0 : 1000); });
        window.addEventListener('online', () => scheduleRead(0));
        scheduleRead(0);
        if (pendingSpot) { const { latitude, longitude } = pendingSpot; pendingSpot = null; showSpot(latitude, longitude); }
    }
    function refreshMarks() { marksMap.readAt = 0; scheduleRead(0); }

    // ---- one record ----
    const detail = sheet('mark-detail', { wide: true });
    let shown = null, detailId = null, detailState = 'idle', detailTimer = null, detailRetry = RETRY_FIRST_MS, detailController = null;
    let revealed = new Set(), cooldownTimer = null, sawBusy = false, sawNote = null, deleteBusy = false, copyByHand = false;
    const sawButton = h('button', { type: 'button', class: 'primary mark-saw' });
    const deleteButton = h('button', { type: 'button', class: 'secondary danger' });
    const shareButton = h('button', { type: 'button', class: 'secondary mark-share' });
    const showButton = h('button', { type: 'button', class: 'mark-place' });
    function openAnimal(id) {
        if (!UUID.test(id || '')) return false;
        const top = Layers.top();
        if (top?.t === 'animal' && top.id === id) return true;
        return Layers.open({ t: 'animal', id: id.toLowerCase() });
    }
    async function loadDetail(id, quiet = false) {
        clearTimeout(detailTimer);
        detailController?.abort();
        const controller = detailController = new AbortController();
        if (!quiet) { detailState = 'loading'; renderDetail(); }
        try {
            const body = await call('GET', `/animals/${id}`, { signal: controller.signal });
            if (controller !== detailController || detailId !== id) return null;
            // Two records of one animal are one now, and an old address leads to the one that was kept.
            if (body.id !== id && UUID.test(body.id || '') && Layers.top()?.id === id) { Layers.replaceTop({ t: 'animal', id: body.id.toLowerCase() }); return null; }
            shown = body; detailState = 'ready'; detailRetry = RETRY_FIRST_MS;
            renderDetail();
            return body;
        } catch (error) {
            if (controller !== detailController || detailId !== id || error.code === 'aborted') return null;
            if (error.status === 404) { shown = null; detailState = 'gone'; renderDetail(); return null; }
            detailState = shown ? 'ready' : 'failed';
            if (!shown) renderDetail();
            // The next read sets up the one after it when it fails too, so its failure needs nothing more here.
            detailTimer = setTimeout(() => { if (detailId === id) loadDetail(id, true).catch(() => {}); }, detailRetry);
            detailRetry = Math.min(detailRetry * 2, RETRY_MAX_MS);
            throw error;
        }
    }
    function cooldownLeft() {
        const mine = Date.parse(shown?.myLastSightedAt);
        return Number.isFinite(mine) ? Math.max(0, Math.ceil((mine + COOLDOWN_MS - Date.now()) / 1000)) : 0;
    }
    function renderSaw() {
        const left = cooldownLeft();
        sawButton.disabled = sawBusy || left > 0;
        sawButton.textContent = `👀 ${left > 0 ? T.t('sawCooldown', { time: minutesSeconds(left) }) : sawBusy ? T.t('sawSending') : T.t('sawToo')}`;
        clearTimeout(cooldownTimer);
        if (left > 0) cooldownTimer = setTimeout(renderSaw, 1000);
    }
    function photoReason(photo) {
        const reason = clean(photo.moderationReason).toLowerCase();
        if (reason.includes('processing_failed')) return T.t('photoReasonProcessingFailed');
        if (/adult|nudity|sexual|porn/.test(reason)) return T.t('photoReasonAdultContent');
        return T.t('photoReasonNotApproved');
    }
    function photoSlide(photo, index, total) {
        const sensitive = photo.sensitiveContent === true && !revealed.has(photo.id);
        const frame = h('figure', { class: `mark-photo-slide${sensitive ? ' sensitive' : ''}` });
        const img = h('img', { alt: `${typeName(shown?.type)} · ${T.t('photoCount', { current: index + 1, total })}`, loading: index ? 'lazy' : 'eager', decoding: 'async', referrerpolicy: 'strict-origin-when-cross-origin' });
        img.addEventListener('error', () => { img.replaceWith(h('span', { class: 'mark-photo-missing', text: T.t('photoUnavailable') })); }, { once: true });
        img.src = photo.url || photo.thumbnailUrl;
        frame.append(img);
        if (sensitive) {
            frame.append(h('button', { type: 'button', class: 'mark-reveal', onclick: () => { revealed.add(photo.id); renderDetail(); } },
                h('strong', { text: T.t('sensitivePhotoTitle') }), h('span', { text: T.t('sensitivePhotoBody') }), h('span', { class: 'mark-reveal-action', text: T.t('tapToReveal') })));
        }
        const notes = [];
        if (photo.isMine && photo.moderationStatus === 'pending') notes.push(h('p', { class: 'mark-badge pending', text: `⏳ ${T.t('photoPending')}` }));
        if (photo.isMine && photo.moderationStatus === 'rejected') notes.push(h('p', { class: 'mark-badge rejected' }, h('strong', { text: `⚠️ ${T.t('photoRejected')}` }), h('span', { text: photoReason(photo) })));
        const caption = h('figcaption', {}, h('span', { class: 'mark-photo-count', text: T.t('photoCount', { current: index + 1, total }) }), ...notes);
        if (!photo.isMine && UUID.test(photo.id || '')) caption.append(h('button', { type: 'button', class: 'mark-link', text: `🚩 ${T.t('reportPhoto')}`, onclick: () => openReport('photo', photo.id) }));
        frame.append(caption);
        return frame;
    }
    function renderDetail() {
        const animal = shown && shown.id === detailId ? shown : null;
        detail.foot.hidden = true;
        if (!animal) {
            detail.title.textContent = T.t('appName');
            const gone = detailState === 'gone', line = gone ? T.t('animalGone') : detailState === 'failed' ? T.t('animalReconnecting') : T.t('loading');
            fill(detail.body, h('p', { class: 'detail-removed', text: line }), gone ? h('button', { type: 'button', class: 'secondary', text: T.t('backToMap'), onclick: () => { void toMap(); } }) : null);
            return;
        }
        detail.title.textContent = `${emojiOf(animal.type)} ${calledText(animal)}`;
        const photos = (Array.isArray(animal.photos) ? animal.photos : []).filter(photo => photo && !hidden.has(photo.id) && (photo.url || photo.thumbnailUrl)).slice(0, SHEET_PHOTOS);
        const media = photos.length
            ? h('div', { class: 'mark-photos', role: 'group', 'aria-label': T.t('photosLabel') }, photos.map((photo, index) => photoSlide(photo, index, photos.length)))
            : h('div', { class: 'mark-photo-none', 'aria-hidden': 'true', text: emojiOf(animal.type) });
        showButton.replaceChildren(h('span', { text: `📍 ${placeText(animal)}` }), h('span', { class: 'mark-place-action', text: T.t(seenBySomebody(animal) && !animal.notice ? 'showOnMap' : 'showPlace') }));
        const meta = h('div', { class: 'mark-meta' },
            namedDay(animal) ? h('p', { class: 'mark-lost', text: `📅 ${namedDay(animal)}` }) : null,
            saysAdded(animal) ? null : h('p', { class: 'mark-seen', text: `◷ ${sinceText(animal)}` }), showButton,
            URGENT.has(animal.condition) ? h('p', { class: 'mark-alert', text: `🚨 ${conditionName(animal.condition)}` }) : null);
        const ear = animal.earTipped === true ? 'yes' : animal.earTipped === false ? 'no' : 'unknown';
        const sterile = has(ANSWERS, animal.sterilizationStatus) ? animal.sterilizationStatus : 'unknown';
        const facts = h('dl', { class: 'mark-facts' },
            ...[[T.t('statusLabel'), statusText(animal)], [T.t('conditionLabel'), conditionText(animal)],
                [T.t('earTippedLabel'), ear === 'unknown' ? '' : T.t(ANSWERS[ear])], [T.t('sterilizedLabel'), sterile === 'unknown' ? '' : T.t(ANSWERS[sterile])],   // nobody knows: nothing to say
                [T.t('sightingsLabel'), seenBySomebody(animal) ? number(Number(animal.sightingsCount) || 0) : ''], ...[animal.collected === true ? [T.t('sourceLabel'), T.t(animal.notice ? 'sourceWebNotice' : 'sourceWebPost')] : [T.t('reporterLabel'), personName(animal.reporterName)]]]
                .filter(([, value]) => value).map(([term, value]) => h('div', {}, h('dt', { text: term }), h('dd', { text: value }))));
        renderSaw();
        deleteButton.textContent = `🗑️ ${T.t('deleteMyAnimal')}`; deleteButton.disabled = deleteBusy;
        shareButton.textContent = `🔗 ${T.t('share')}`;
        const actions = h('div', { class: 'mark-actions' }, sawButton, shareButton, animal.isMine ? deleteButton : null,
            !animal.isMine ? h('button', { type: 'button', class: 'mark-link', text: `🚩 ${T.t('reportAnimal')}`, onclick: () => openReport('animal', animal.id) }) : null);
        const byHand = copyByHand ? h('p', { class: 'mark-note mark-address' }, h('span', { text: T.t('copyByHand') }), ' ', h('span', { class: 'mark-address-text', dir: 'ltr', text: addressToShare(animal.id) })) : null;
        const sawLine = sawNote ? h('p', { class: 'mark-status', role: 'status', text: sawNote() }) : null;
        const comments = (Array.isArray(animal.comments) ? animal.comments : []).filter(comment => comment && !hidden.has(comment.id));
        const commentList = comments.length
            ? h('ul', { class: 'mark-comments' }, comments.slice(0, 100).map(comment => h('li', {},
                h('p', { class: 'mark-comment-head' }, h('strong', { dir: 'auto', text: `${personName(comment.displayName)}${comment.isMine ? ` · ${T.t('you')}` : ''}` }),
                    h('span', { text: ago(comment.createdAt) })),
                h('p', { class: 'mark-comment-body', dir: 'auto', text: clean(comment.body) }),
                !comment.isMine && UUID.test(comment.id || '') ? h('button', { type: 'button', class: 'mark-link', text: `🚩 ${T.t('reportComment')}`, onclick: () => openReport('comment', comment.id) }) : null)))
            : h('p', { class: 'mark-note', text: T.t('commentsNone') });
        const strip = detail.body.querySelector('.mark-photos'), stripX = strip ? strip.scrollLeft : 0, bodyY = detail.body.scrollTop;
        fill(detail.body, media, meta,
            h('p', { class: 'mark-description', dir: 'auto', text: saidOf(animal) }), originOf(animal), facts, actions, byHand, sawLine,
            h('section', { class: 'mark-comments-section' }, h('h3', { text: `${T.t('commentsLabel')} · ${number(comments.length)}` }), commentList,
                h('p', { class: 'mark-note' }, h('span', { text: T.t('commentInApp') }), ' ', h('a', { href: '../guides/stray-map/', text: T.t('download') }))));
        const again = detail.body.querySelector('.mark-photos');
        if (again) again.scrollLeft = stripX;
        detail.body.scrollTop = bodyY;
    }
    // Everything that covers the map closes first, as in the App; the list view switches to the map.
    async function toMap() {
        Layers.back(Layers.depth());
        await Layers.whenSettled();
        document.dispatchEvent(new CustomEvent('straymap:show-map'));
    }
    showButton.addEventListener('click', async () => {
        const animal = shown;
        if (!animal) return;
        await toMap();
        showSpot(animal.latitude, animal.longitude);
    });
    // Sharing: a phone or a tablet offers its own list of apps; elsewhere the address is copied. Where a browser lets a
    // page do neither, the address is written out, to be selected.
    const addressToShare = id => new URL(addressOf(id), location.origin).href.replace(/#.*$/, '');
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* not allowed, or an older browser */ }
        const box = h('textarea', { readonly: true, 'aria-hidden': 'true', class: 'sr-only' }); box.value = text; detail.panel.append(box);
        try { box.select(); return document.execCommand('copy'); } catch (_) { return false; } finally { box.remove(); shareButton.focus({ preventScroll: true }); }
    }
    shareButton.addEventListener('click', async () => {
        const animal = shown;
        if (!animal) return;
        const url = addressToShare(animal.id), title = [calledText(animal), [clean(animal.city), clean(animal.district)].filter(Boolean).join(' ')].filter(Boolean).join('｜');
        if (typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches) {
            try { await navigator.share({ title, text: title, url }); return; }
            catch (error) { if (error?.name === 'AbortError') return; }   // closed without choosing; anything else: copy it
        }
        copyByHand = !(await copyText(url));
        if (detailId !== animal.id) return;
        if (copyByHand) renderDetail(); else toast(T.t('linkCopied'));
    });
    // The map behind the sheets goes to a spot, if it is on screen; the page itself does not scroll.
    function moveMap(latitude, longitude) {
        if (!marksMap.map || !mapShown()) return;
        marksMap.map.setView([latitude, longitude], Math.max(marksMap.map.getZoom(), STREET_ZOOM), { animate: false });
    }
    // A map that is still being set up goes to the spot as soon as it is there.
    let pendingSpot = null;
    function showSpot(latitude, longitude) {
        if (!marksMap.api) { pendingSpot = { latitude, longitude }; return; }
        marksMap.map.getContainer().scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
        // Only a map that is on screen has a size, and without one there is no way to work out the flight.
        const fly = tries => requestAnimationFrame(() => {
            marksMap.map.invalidateSize({ animate: false });
            const size = marksMap.map.getSize();
            if (size.x && size.y) marksMap.api.showSpot(latitude, longitude); else if (tries) setTimeout(() => fly(tries - 1), 100);
        });
        fly(20);
    }
    async function sawToo() {
        const animal = shown;
        if (!animal || sawBusy || cooldownLeft() > 0) return;
        sawBusy = true; sawNote = null; renderSaw();
        const id = animal.id, before = Date.parse(animal.myLastSightedAt) || 0, still = () => detailId === id;
        const waiting = () => { sawNote = note('reconnecting'); renderDetail(); };
        try {
            await ensureTerms();
            const position = await new Promise((resolve, reject) => {
                if (!navigator.geolocation) { reject(problem('location_unavailable')); return; }
                navigator.geolocation.getCurrentPosition(resolve, error => reject(problem(error.code === 1 ? 'location_denied' : 'location_unavailable')),
                    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
            });
            const location = { latitude: position.coords.latitude, longitude: position.coords.longitude };
            for (let attempt = 0; ; attempt++) {
                try { await writeWithTerms(() => call('POST', `/animals/${id}/sightings`, { own: true, json: { location } })); break; }
                catch (error) {
                    if (!transient(error) || !still()) throw error;
                    // No answer: the record is read back, and a sighting that is already there is not sent again.
                    sawNote = note('sawChecking'); renderDetail();
                    const fresh = await keepAsking(() => call('GET', `/animals/${id}`, { own: true }), { still, waiting });
                    if (Date.parse(fresh?.myLastSightedAt) > before) break;
                    waiting(); await pauseFor(attempt);
                    if (!still()) throw problem('aborted');
                }
            }
            sawNote = note('sightingSaved'); toast(T.t('sightingSaved'));
            // Read again only while that record is still open: a read for one that was closed would cut off the next.
            if (still()) await loadDetail(id, true).catch(() => null);
            refreshMarks();
        } catch (error) {
            if (error.code === 'declined' || error.code === 'busy' || error.code === 'aborted') sawNote = null;
            else if (error.code === 'sighting_cooldown') { await loadDetail(id, true).catch(() => null); sawNote = note('sawCooldown', { time: minutesSeconds(Number(error.body?.retryAfterSeconds) || 600) }); }
            else if (error.code === 'location_denied') sawNote = note('locationDenied');
            else if (error.code === 'location_unavailable') sawNote = note('locationUnavailable');
            else if (refusalText(error)) sawNote = () => refusalText(error);
            else if (error.status === 404) { detailState = 'gone'; shown = null; }
            else sawNote = note('sightingNotSaved');
        } finally {
            sawBusy = false;
            if (detailId === id) renderDetail();
        }
    }
    sawButton.addEventListener('click', () => { void sawToo(); });
    let confirmAction = null;
    deleteButton.addEventListener('click', () => {
        const animal = shown;
        if (!animal?.isMine || deleteBusy) return;
        confirmAction = { k: 'delete', run: () => { void deleteAnimal(animal.id); } };
        Layers.open({ t: 'confirm', k: 'delete' });
    });
    // Deleting twice changes nothing. Without an answer the record is read back: gone means deleted, and one that is
    // still there is asked to go again.
    async function deleteAnimal(id) {
        deleteBusy = true; renderDetail();
        const gone = () => call('GET', `/animals/${id}`, { own: true }).then(() => false, error => { if (error.status === 404) return true; throw error; });
        try {
            for (let attempt = 0; ; attempt++) {
                try { await writeWithTerms(() => call('DELETE', `/animals/${id}`, { own: true })); break; }
                catch (error) {
                    if (error.status === 404) break;
                    if (!transient(error)) throw error;
                    if (await keepAsking(gone)) break;
                    await pauseFor(attempt);
                }
            }
            marksMap.items = marksMap.items.filter(item => item.id !== id); drawMarks();
            toast(T.t('deleted'));
            await Layers.whenSettled();
            if (Layers.top()?.t === 'animal' && Layers.top().id === id) Layers.back();
            refreshMarks();
            document.dispatchEvent(new CustomEvent('straymap:marks-changed'));
        } catch (error) {
            toast(refusalText(error) || T.t('deleteNotDone'));
        } finally { deleteBusy = false; if (detailId === id) renderDetail(); }
    }
    Layers.define('animal', {
        node: detail.node,
        valid: layer => Boolean(layer.id),
        show(layer, entering) {
            if (detailId !== layer.id) { copyByHand = false; detailId = layer.id; shown = null; revealed = new Set(); sawNote = null; detailRetry = RETRY_FIRST_MS; }
            if (entering) { reveal(detail.node); void loadDetail(layer.id).catch(() => {}); }
            renderDetail();
            if (entering) focusFirst(detail);
        },
        hide() { clearTimeout(detailTimer); clearTimeout(cooldownTimer); detailController?.abort(); detailId = null; shown = null; },
    });

    // ---- records at one spot ----
    const spot = sheet('mark-spot');
    let spotIds = [];
    function renderSpot() {
        spot.title.textContent = T.t('overlapTitle');
        const members = spotIds.map(id => marksMap.items.find(item => item.id === id)).filter(item => item && passes(item));
        let budget = SHEET_PHOTOS;
        spot.body.replaceChildren(h('p', { class: 'mark-note', text: T.t('overlapBody') }), h('ul', { class: 'mark-choices' }, members.map(animal => {
            const photo = thumb(animal, Boolean(animal.photoUrl) && budget-- > 0);
            return h('li', {}, h('button', { type: 'button', class: 'mark-choice', onclick: () => openAnimal(animal.id) }, photo,
                h('span', { class: 'mark-choice-text' }, h('strong', { text: `${calledText(animal)} · ${statusText(animal)}` }),
                    h('span', { dir: 'auto', text: saidOf(animal) }), h('span', { class: 'mark-choice-seen', text: whenText(animal) }), veiled(animal) ? h('span', { text: T.t('photoVeiled') }) : null),
                h('span', { class: 'mark-chevron', 'aria-hidden': 'true', text: '›' })));
        })));
        if (!members.length) spot.body.append(h('p', { class: 'mark-note', text: marksMap.state === 'ready' ? T.t('emptyFiltered') : T.t('loading') }));
    }
    Layers.define('spot', {
        node: spot.node,
        valid: layer => Array.isArray(layer.ids) && layer.ids.length > 0,
        show(layer, entering) { spotIds = layer.ids; renderSpot(); if (entering) { reveal(spot.node); focusFirst(spot); } },
        hide() {},
    });

    // ---- a question before something that cannot be undone ----
    const ask = sheet('mark-confirm', { dialog: true });
    // Only deleting one's own record asks first; it is the one step here that cannot be undone.
    function renderAsk() {
        ask.title.textContent = T.t('deleteConfirmTitle');
        ask.body.replaceChildren(h('p', { class: 'mark-lead', text: T.t('deleteConfirmBody') }));
        ask.foot.hidden = false;
        ask.foot.replaceChildren(
            h('button', { type: 'button', class: 'secondary', 'data-autofocus': '', text: T.t('dismiss'), onclick: () => Layers.back() }),
            h('button', { type: 'button', class: 'primary danger', text: T.t('deleteNow'), onclick: () => {
                const action = confirmAction; confirmAction = null;
                // The question closes first; what it asked about then happens on the sheet underneath.
                Layers.back();
                action?.run();
            } }));
    }
    Layers.define('confirm', {
        node: ask.node, dialog: true,
        valid: layer => layer.k === 'delete' && confirmAction?.k === 'delete',
        show(_layer, entering) { renderAsk(); if (entering) { reveal(ask.node); focusFirst(ask); } },
        hide() {},
    });

    // ---- reporting ----
    const report = sheet('mark-report');
    let reportReason = '', reportBusy = false, reportStatus = null;
    const reportDetails = h('textarea', { id: 'mark-report-details', maxlength: '500', rows: '3' });
    const reportSend = h('button', { type: 'button', class: 'primary' });
    // Each report sheet has its own key, so an answer that comes late closes only the sheet it was sent from.
    function openReport(target, id) { reportReason = ''; reportStatus = null; reportDetails.value = ''; Layers.open({ t: 'report', target, id, key: crypto.randomUUID() }); }
    function renderReport() {
        report.title.textContent = T.t('reportTitle');
        const reasons = h('div', { class: 'mark-reasons', role: 'radiogroup', 'aria-label': T.t('reportReasonTitle') }, Object.entries(REASONS).map(([value, key]) =>
            h('label', { class: 'mark-reason' }, h('input', { type: 'radio', name: 'mark-report-reason', value, checked: reportReason === value, onchange: () => { reportReason = value; renderReportFoot(); } }),
                h('span', { text: T.t(key) }))));
        fill(report.body, h('p', { class: 'mark-lead', text: T.t('reportReasonTitle') }), reasons,
            h('label', { class: 'mark-field-label', for: 'mark-report-details', text: T.t('reportDetailsHint') }), reportDetails,
            reportStatus ? h('p', { class: 'mark-status', role: 'status', text: reportStatus() }) : null);
        renderReportFoot();
    }
    function renderReportFoot() {
        reportSend.textContent = reportBusy ? T.t('reportSending') : T.t('reportSubmit');
        reportSend.disabled = reportBusy || !reportReason;
        report.foot.hidden = false; report.foot.replaceChildren(reportSend);
    }
    reportSend.addEventListener('click', async () => {
        const layer = Layers.top();
        if (layer?.t !== 'report' || !reportReason || reportBusy) return;
        reportBusy = true; reportStatus = null; renderReport();
        // What is sent is what the sheet says when Send is pressed.
        const json = { targetType: layer.target, targetId: layer.id, reason: reportReason, details: reportDetails.value.trim() || undefined };
        try {
            await ensureTerms();
            // The App API keeps one report per item and reporter, so a report whose answer never came is sent again.
            await keepAsking(() => writeWithTerms(() => call('POST', '/reports', { own: true, json })),
                { still: () => Layers.has('report'), waiting: () => { reportStatus = note('reconnecting'); renderReport(); } });
            hide(layer.id);
            toast(T.t('reportSent'));
            await Layers.whenSettled();
            // Only the report sheet it was sent from is closed; a visitor who went back meanwhile keeps what is open now.
            const top = Layers.top();
            const open = top?.t === 'report' && top.key === layer.key;
            if (layer.target === 'animal') { drawMarks(); if (open) Layers.back(Layers.has('animal') ? 2 : 1); }
            else { if (open) Layers.back(); renderDetail(); }
        } catch (error) {
            if (error.code === 'declined' || error.code === 'busy' || error.code === 'aborted') reportStatus = null;
            else if (error.code === 'cannot_report_own_content') reportStatus = note('reportOwn');
            else if (error.code === 'target_not_found') reportStatus = note('animalGone');
            else reportStatus = () => refusalText(error) || T.t('reportNotSent');
        } finally { reportBusy = false; if (Layers.top()?.t === 'report') renderReport(); }
    });
    Layers.define('report', {
        node: report.node,
        valid: layer => Boolean(layer.id && layer.target),
        show(_layer, entering) { renderReport(); if (entering) { reveal(report.node); focusFirst(report); } },
        hide() {},
    });

    // ---- a record to open that another page asked for (Settings → "show on the map") ----
    function takeOpenRequest() {
        try { const id = sessionStorage.getItem(OPEN_KEY); sessionStorage.removeItem(OPEN_KEY); return UUID.test(id || '') ? id.toLowerCase() : null; } catch (_) { return null; }
    }
    window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        hidden = hiddenSet(); drawMarks();
        const pending = takeOpenRequest();
        if (pending) openAnimal(pending);   // as on a first visit: the record opens with or without the map
    });

    T.subscribe(() => {
        for (const [node, line] of sayings) node.textContent = line();
        haystacks.clear();
        for (const entry of marksMap.markers.values()) labelMark(entry);
        renderLegend();
        const top = Layers.top();
        if (Layers.has('animal')) renderDetail();
        if (Layers.has('spot')) renderSpot();
        if (Layers.has('consent')) renderConsent();
        if (Layers.has('report')) renderReport();
        if (top?.t === 'confirm') renderAsk();
    });

    window.StrayMapMarks = Object.freeze({
        // Used by the photo-card page.
        setFilters(next) {
            const kind = typeof next?.kind === 'string' ? next.kind : '', search = typeof next?.search === 'string' ? next.search : '', old = next?.old === true, region = typeof next?.region === 'string' ? next.region : '';
            if (kind === marksMap.filters.kind && search === marksMap.filters.search && old === marksMap.filters.old && region === marksMap.filters.region) return;
            marksMap.filters = { kind, search, old, region };
            if (marksMap.map) { drawMarks(); if (!answersNow()) scheduleRead(search ? 250 : 0); }   // while somebody is typing, once they pause
        },
        inView, stillReading, kinds: () => marksMap.kinds || (marksMap.wholeMissing ? [] : null),
        // Used by list.js.
        wordsAsked, statusText, whenText, veiled, isHidden: id => hidden.has(id),
        // Used by report.js.
        call, deviceId, ensureTerms, writeWithTerms, unknownOutcome, transient, laterText, refusalText, retryAfter, toast, say, h, Layers, sheet, reveal, focusFirst,
        openAnimal, refreshMarks, moveMap, thumb,
        map: () => marksMap.map,
        typeName, calledText, emojiOf, statusName, conditionName, ago, placeText, countText, number, clockText,
    });
    window.StrayRegionMap?.onCreate(attach);
    renderLegend();
    // After every script on the page has defined its sheets: bring back what a reload left open, then open a record
    // that the Settings page asked for.
    document.addEventListener('DOMContentLoaded', () => {
        Layers.restore();
        const pending = takeOpenRequest(), asked = animalAsked();
        if (pending) openAnimal(pending); else if (asked && !Layers.depth()) Layers.startAt({ t: 'animal', id: asked });
    }, { once: true });
})();
