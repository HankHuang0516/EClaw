/* The list view's animals from the map: the ones App users marked and the notices collected from other sites, a page at
   a time, those with a photo first and then newest first. Without a search it is the area the map shows, or the county
   chosen from the menu; a search looks through every animal the server knows, wherever it is. The photo cards below it are the page's own (app.js).
   Until a question has its answer the list says that it is reading, or that it cannot be read and is asked again: only
   an answer can say that there is nothing. It goes on until every animal has been shown, a page each time its end comes
   near; what comes from elsewhere waits until then, and a line says where that begins. */
(() => {
    'use strict';
    const M = window.StrayMapMarks, T = window.StrayMapLanguage;
    const $ = id => document.getElementById(id);
    const el = { section: $('marks-list'), heading: $('marks-list-title'), empty: $('marks-list-empty'), again: $('marks-list-again'), world: $('marks-list-world'), grid: $('marks-list-grid'), more: $('marks-list-more'), others: $('cards-part'), note: $('cards-note'), cardsHeading: $('cards-title') };
    const PAGE = 30, READ_MOST = 300, OVERLAP = 10, RETRY_MS = 5000, REFRESH_MS = 60000, PATIENCE_MS = 400;
    let asked = null, key = '', answeredKey = null, animals = [], answer = null, missing = false, turn = 0, timer = null, busy = false, wanted = PAGE;
    let ended = false, resting = false;   // every animal has been read; a read failed a moment ago
    let failed = false, late = false, lateTimer = null;   // of the question on screen: it could not be read; its answer takes a while
    const nodes = new Map();

    function tile(animal) {
        const kept = nodes.get(animal.id), words = JSON.stringify([T.locale, animal]);
        if (kept?.words === words) return kept.node;
        const photo = M.h('span', { class: 'photo' });
        const none = () => { photo.classList.add('missing'); photo.replaceChildren(M.h('span', { class: 'photo-kind', text: M.emojiOf(animal.type) })); };
        if (M.veiled(animal)) {
            photo.classList.add('veiled');
            photo.append(M.h('span', { class: 'photo-kind', 'aria-hidden': 'true', text: M.emojiOf(animal.type) }), M.h('span', { class: 'photo-veil', text: T.t('photoVeiled') }));
        } else if (animal.photoUrl) {
            const img = M.h('img', { alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'strict-origin-when-cross-origin' });
            const whole = window.StrayMapAnimals.wholePhoto(animal.photoUrl);
            img.addEventListener('error', () => { if (img.src === animal.photoUrl) none(); else img.src = animal.photoUrl; }); img.src = whole; photo.append(img);
        } else none();
        const place = M.placeText(animal), when = M.whenText(animal), kind = `${M.emojiOf(animal.type)} ${M.calledText(animal)}`;
        const node = M.h('button', { type: 'button', class: 'card mark-card', 'data-id': animal.id, 'aria-label': [M.calledText(animal), M.statusText(animal), place, when, M.veiled(animal) ? T.t('photoVeiled') : ''].filter(Boolean).join(' · '), onclick: () => M.openAnimal(animal.id) },
            photo, M.h('span', { class: 'card-kind', text: kind }), M.h('span', { class: 'card-when', text: when }), M.h('span', { class: 'card-region', text: place }));
        nodes.set(animal.id, { words, node });
        return node;
    }
    // None in the area or county asked about, but some elsewhere: how many the whole world has, asked for only then. The
    // photo cards of the same kind count too (question.cards), as on the map's button. null: nothing to add, or not known.
    const NAMES = { DOG: 'dog', CAT: 'cat', BIRD: 'bird', RABBIT: 'rabbit', OTHER: 'moreAnimals' };
    const world = { key: '', total: null, at: 0, counting: false };
    async function readWorld(question) {
        const own = world.key; let again = false;
        world.at = Date.now();
        try {
            const body = await M.call('POST', '/animals/list', { json: { kind: question.kind, old: question.old, words: M.wordsAsked(question.search), offset: 0, limit: 1 } });
            if (own !== world.key) return;
            world.counting = body.complete !== true;
            if (world.counting) again = true; else world.total = body.total + (question.old ? body.older : 0);
        } catch (_) { again = true; }
        if (own !== world.key) return;
        if (world.counting) tell();
        if (again) setTimeout(() => { if (own === world.key) { world.at = 0; tell(); } }, RETRY_MS); else tell();
    }
    function elsewhere(question) {
        // A search without a county already went through the whole world, and without a kind there is nothing to name.
        if (!question.region && (question.search || !question.kind)) return null;
        const next = JSON.stringify([question.kind, question.search, question.old]);
        if (next !== world.key) Object.assign(world, { key: next, total: null, at: 0, counting: false });
        if (Date.now() - world.at >= REFRESH_MS) void readWorld(question);
        // The server is still counting, minutes after it started: the way there without a number, as on the map.
        if (world.total === null && world.counting) return { line: T.t('emptyFiltered'), button: T.t('backWorld') };
        // Without a county the photo cards from everywhere are below already: they alone are nothing to go and see.
        const found = world.total === null ? 0 : world.total + question.cards;
        if (!found || (!world.total && !question.region)) return null;
        const count = M.countText(found), name = question.search ? '' : NAMES[question.kind];
        return { line: name ? T.t('emptyHere', { kind: T.t(name), count }) : T.t('emptyHereAny', { count }), button: T.t('seeWorld', { count: new Intl.NumberFormat(T.locale).format(found) }) };
    }
    const total = () => answer ? answer.total + (asked?.old ? answer.older : 0) : 0;
    const left = () => ended ? 0 : Math.max(0, total() - animals.length);
    const phase = () => !asked || missing ? null : answeredKey === key ? 'ready' : failed ? 'failed' : 'loading';
    function draw() {
        const now = phase(), unread = now === 'failed', chosen = asked && (asked.search || asked.region);
        // The photo cards, from anywhere, come after the last of these animals. For the moment an answer usually takes, as it was.
        if (now !== 'loading') el.others.hidden = now === 'ready' && !ended; else if (late || !answer) el.others.hidden = true;
        el.section.hidden = !now; el.cardsHeading.hidden = !now || el.cardsHeading.dataset.none === 'true';
        el.note.hidden = true; el.world.hidden = true;
        if (!now) return;
        const list = animals.filter(animal => !M.isHidden(animal.id));
        el.heading.textContent = T.t(chosen ? 'listFound' : 'listHere');
        el.again.hidden = !unread; el.again.textContent = T.t('readNow');
        // The last question's animals stay for the moment an answer usually takes, and no longer: they do not fit this one.
        if (unread || (now === 'loading' && (late || !list.length))) {
            el.empty.hidden = false; el.empty.textContent = T.t(unread ? 'listUnavailable' : 'loading');
            el.grid.replaceChildren(); el.more.hidden = true;
            return;
        }
        // None among those read so far is not none: the rest are still being read, and asked for again soon.
        const far = now === 'ready' && !answer.partial && !total() ? elsewhere(asked) : null;
        el.empty.hidden = list.length > 0; el.empty.textContent = answer.partial ? T.t('gathering') : far ? far.line : T.t(chosen || asked.kind ? 'emptyFiltered' : 'listQuiet');
        el.world.hidden = !far; if (far) el.world.textContent = far.button;
        const next = list.map(tile), have = [...el.grid.children];
        // Only more at the end, or a change somewhere: what is already on screen stays where it is.
        if (have.length !== next.length || have.some((node, index) => node !== next[index])) {
            if (have.length < next.length && have.every((node, index) => node === next[index])) el.grid.append(...next.slice(have.length)); else el.grid.replaceChildren(...next);
        }
        const rest = left();
        el.more.hidden = ended; el.more.disabled = busy;
        el.more.textContent = rest ? T.t('loadMoreLeft', { count: M.countText(rest) }) : T.t('loadMore');
        if (now !== 'ready' || !ended || chosen) return;
        const parts = [...(answer.partial || !total() ? [] : [T.t('listAllAbove', { count: M.countText(total()) })]), ...(el.cardsHeading.dataset.none !== 'true' && el.cardsHeading.dataset.elsewhere === 'true' ? [T.t('listElsewhere')] : [])];
        el.note.textContent = parts.join(/^(?:zh|ja)/.test(T.locale) ? '' : ' '); el.note.hidden = !parts.length;
    }
    const tell = () => { draw(); document.dispatchEvent(new CustomEvent('straymap:list')); };
    const added = (list, page) => { const seen = new Set(list.map(animal => animal.id)); return [...list, ...page.filter(animal => animal && !seen.has(animal.id) && seen.add(animal.id))]; };
    // What is on screen after its newest ones were read again: those in the answer, and the rest as they were. One that was
    // among the newest and is not any more has been taken down, unless new ones pushed it further down.
    function renewed(head) {
        if (animals.length <= head.length) return head;
        const known = new Set(animals.map(animal => animal.id)), now = new Set(head.map(animal => animal.id)), pushed = head.filter(animal => !known.has(animal.id)).length;
        return [...head, ...animals.filter((animal, index) => !now.has(animal.id) && index >= head.length - pushed)];
    }
    // more: the next page. Otherwise the newest ones on screen are read again; a question asked for the first time, or
    // come back to, is read until there are as many as there were.
    async function load(more = false) {
        clearTimeout(timer); resting = false;
        if (!asked || missing) return;
        const own = ++turn, question = asked, questionKey = key, again = answeredKey === questionKey, before = again ? total() : 0;
        const read = async (offset, limit) => {
            const body = await M.call('POST', '/animals/list', { json: { ...(question.search || question.region ? {} : question.box), kind: question.kind, region: question.region, old: question.old, words: M.wordsAsked(question.search), offset, limit } });
            return { body, page: Array.isArray(body?.animals) ? body.animals : [] };
        };
        busy = true; el.more.disabled = true;
        try {
            let found, list;
            if (more && again) {
                // A few of those already there are read again, so that one taken down meanwhile leaves no gap.
                const offset = Math.max(0, animals.length - OVERLAP);
                found = await read(offset, PAGE + animals.length - offset); list = added(animals, found.page);
            } else if (again) {
                found = await read(0, Math.min(READ_MOST, Math.max(PAGE, animals.length))); list = renewed(added([], found.page));
            } else {
                list = [];
                do {
                    found = await read(list.length, Math.min(READ_MOST, Math.max(PAGE, wanted) - list.length));
                    if (own !== turn) return;
                    const length = list.length; list = added(list, found.page);
                    if (list.length === length) break;
                } while (found.body.next !== null && list.length < wanted);
            }
            if (own !== turn) return;
            const { body } = found, last = body.next === null || body.next === undefined;
            animals = list; answer = body; answeredKey = questionKey; failed = false; wanted = Math.max(PAGE, animals.length);
            // The newest ones alone do not say whether the rest has all been read; that there are more than before does.
            ended = more || !again || last ? last : animals.length >= total() || (ended && total() <= before);
            timer = setTimeout(load, Math.max(3000, Math.min(REFRESH_MS, (Number(body.refreshSeconds) || 60) * 1000)));
        } catch (error) {
            if (own !== turn) return;
            if (error.status === 404) missing = true;   // a server from before this existed: the photo cards are the list, as before
            else { failed = answeredKey !== questionKey; resting = true; timer = setTimeout(load, RETRY_MS); }
        }
        busy = false; tell();
    }
    el.more.addEventListener('click', () => { if (!busy) void load(true); });
    el.again.addEventListener('click', () => { failed = false; late = true; tell(); void load(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && asked) void load(); });
    T.subscribe(() => { if (asked) draw(); });

    window.StrayMapList = Object.freeze({
        // question: { box, kind, search, region, old, cards }, or null while the list is not on screen.
        show(question, pages) {
            if (!question) { asked = null; clearTimeout(timer); clearTimeout(lateTimer); turn++; busy = false; el.others.hidden = false; el.note.hidden = true; return; }
            const next = JSON.stringify([question.search || question.region ? null : question.box, question.kind, question.search, question.region, question.old]);
            const back = !asked && next === key;
            asked = question;
            if (next === key && (back ? answeredKey === key : true)) { if (back) { draw(); timer = setTimeout(load, REFRESH_MS); } return; }
            if (Number.isInteger(pages)) wanted = pages; else if (key) wanted = PAGE;
            key = next; failed = false; late = false; clearTimeout(timer); clearTimeout(lateTimer);
            const pause = question.search && answer ? 250 : 0;   // while somebody is typing, once they pause
            timer = setTimeout(load, pause);
            lateTimer = setTimeout(() => { late = true; if (phase() === 'loading') tell(); }, pause + PATIENCE_MS);
            draw();
        },
        // known: the server has answered this very question. settled: there is nothing left to wait for.
        // phase: 'loading', 'failed' or 'ready', or null while this list is not the one on screen. While a new question
        // waits for its answer the numbers on screen are the last one's; late says that they no longer are.
        state: () => ({ phase: phase(), late, known: phase() === 'ready', settled: missing || answeredKey === key, total: total(), older: answer ? answer.older : null, partial: answer?.partial === true, reading: M.stillReading(answer), shown: animals.length, kinds: answer?.kinds || null }),
        redraw: draw, elsewhere,
        // The end of the page is near. True while there are more of these animals, which then are what comes next.
        more() {
            if (!asked || missing || phase() === 'failed' || (phase() === 'ready' && ended)) return false;
            if (phase() === 'ready' && !busy && !resting) void load(true);
            return true;
        },
    });
})();
