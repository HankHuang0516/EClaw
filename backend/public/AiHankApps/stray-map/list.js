/* The list view's animals from the map: the ones App users marked and the notices collected from other sites, a page at
   a time, those with a photo first and then newest first. Without a search it is the area the map shows, or the county
   chosen from the menu; a search looks through every animal the server knows, wherever it is. The photo cards below it are the page's own (app.js).
   Until a question has its answer the list says that it is reading, or that it cannot be read and is asked again: only
   an answer can say that there is nothing. */
(() => {
    'use strict';
    const M = window.StrayMapMarks, T = window.StrayMapLanguage;
    const $ = id => document.getElementById(id);
    const el = { section: $('marks-list'), heading: $('marks-list-title'), empty: $('marks-list-empty'), again: $('marks-list-again'), grid: $('marks-list-grid'), more: $('marks-list-more'), cardsHeading: $('cards-title') };
    const PAGE = 30, MOST = 300, RETRY_MS = 5000, REFRESH_MS = 60000, PATIENCE_MS = 400;
    let asked = null, key = '', answeredKey = null, animals = [], answer = null, missing = false, turn = 0, timer = null, busy = false, wanted = PAGE;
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
            img.addEventListener('error', none, { once: true }); img.src = animal.photoUrl; photo.append(img);
        } else none();
        const place = M.placeText(animal), when = M.whenText(animal), kind = `${M.emojiOf(animal.type)} ${M.typeName(animal.type)}`;
        const node = M.h('button', { type: 'button', class: 'card mark-card', 'data-id': animal.id, 'aria-label': [M.typeName(animal.type), M.statusText(animal), place, when, M.veiled(animal) ? T.t('photoVeiled') : ''].filter(Boolean).join(' · '), onclick: () => M.openAnimal(animal.id) },
            photo, M.h('span', { class: 'card-kind', text: kind }), M.h('span', { class: 'card-when', text: when }), M.h('span', { class: 'card-region', text: place }));
        nodes.set(animal.id, { words, node });
        return node;
    }
    const total = () => answer ? answer.total + (asked?.old ? answer.older : 0) : 0;
    const phase = () => !asked || missing ? null : answeredKey === key ? 'ready' : failed ? 'failed' : 'loading';
    function draw() {
        const now = phase(), unread = now === 'failed', chosen = asked && (asked.search || asked.region);
        el.section.hidden = !now; el.cardsHeading.hidden = !now || el.cardsHeading.dataset.none === 'true';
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
        el.empty.hidden = list.length > 0; el.empty.textContent = answer.partial ? T.t('loading') : T.t(chosen || asked.kind ? 'emptyFiltered' : 'listQuiet');
        const next = list.map(tile), have = [...el.grid.children];
        // Only more at the end, or a change somewhere: what is already on screen stays where it is.
        if (have.length !== next.length || have.some((node, index) => node !== next[index])) {
            if (have.length < next.length && have.every((node, index) => node === next[index])) el.grid.append(...next.slice(have.length)); else el.grid.replaceChildren(...next);
        }
        el.more.hidden = answer.next === null || animals.length >= MOST; el.more.disabled = busy;
    }
    const tell = () => { draw(); document.dispatchEvent(new CustomEvent('straymap:list')); };
    // more: the next page. Otherwise the pages already on screen are read again, as one.
    async function load(more = false) {
        clearTimeout(timer);
        if (!asked || missing) return;
        const own = ++turn, question = asked, questionKey = key, offset = more ? animals.length : 0;
        busy = true; el.more.disabled = true;
        try {
            const body = await M.call('POST', '/animals/list', { json: { ...(question.search || question.region ? {} : question.box), kind: question.kind, region: question.region, old: question.old, words: M.wordsAsked(question.search),
                offset, limit: more ? PAGE : Math.min(MOST, Math.max(PAGE, wanted)) } });
            if (own !== turn) return;
            const page = Array.isArray(body?.animals) ? body.animals : [], seen = new Set(more ? animals.map(animal => animal.id) : []);
            animals = [...(more ? animals : []), ...page.filter(animal => animal && !seen.has(animal.id))]; answer = body; answeredKey = questionKey; failed = false; wanted = Math.max(PAGE, animals.length);
            timer = setTimeout(load, Math.max(3000, Math.min(REFRESH_MS, (Number(body.refreshSeconds) || 60) * 1000)));
        } catch (error) {
            if (own !== turn) return;
            if (error.status === 404) missing = true;   // a server from before this existed: the photo cards are the list, as before
            else { failed = answeredKey !== questionKey; timer = setTimeout(load, RETRY_MS); }
        }
        busy = false; tell();
    }
    el.more.addEventListener('click', () => { if (!busy) void load(true); });
    el.again.addEventListener('click', () => { failed = false; late = true; tell(); void load(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && asked) void load(); });
    T.subscribe(() => { if (asked) draw(); });

    window.StrayMapList = Object.freeze({
        // question: { box, kind, search, region, old }, or null while the list is not on screen.
        show(question, pages) {
            if (!question) { asked = null; clearTimeout(timer); clearTimeout(lateTimer); turn++; busy = false; return; }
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
        state: () => ({ phase: phase(), late, known: phase() === 'ready', settled: missing || answeredKey === key, total: total(), older: answer ? answer.older : null, partial: answer?.partial === true, shown: animals.length, kinds: answer?.kinds || null }),
        redraw: draw,
    });
})();
