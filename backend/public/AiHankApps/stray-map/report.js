/* Marking an animal from the web, step for step as the App does: the terms once, the form, the exact spot on a
   map, a check for the same animal nearby, the photos, then the record. Photos come from the album, the camera or
   a photo address that the server downloads. Like the App, closing the form keeps what was filled in; only leaving
   the page loses it, and the browser asks first. Requests, sheets and Back are marks.js. */
(() => {
    'use strict';
    const M = window.StrayMapMarks, A = window.StrayMapAnimals, T = window.StrayMapLanguage;
    // The form's own status is kept as a way to say it, so a change of language rewrites it too.
    const note = (key, params) => Object.assign(() => T.t(key, params), { key });
    if (!M || !A || !T) return;
    const { h, Layers } = M;
    const LEAFLET_CSS = ['https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css', 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='];
    const LEAFLET_JS = ['https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='];
    const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
    const GEOCODER = 'https://nominatim.openstreetmap.org';
    const MAX_PHOTOS = 10, MAX_DESCRIPTION = 200, MAX_NAME = 60, PLACE_MIN_ZOOM = 15, PHOTO_EDGE = 2048, PHOTO_QUALITY = 0.85;
    const RETRY_STEPS = [2000, 4000, 8000, 16000];   // about 30 seconds of asking again by itself
    const HEIF = /\.(heic|heif)$/i;
    const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
    const URL_ERRORS = { url_invalid: 'photoUrlInvalid', url_not_allowed: 'photoUrlNotAllowed', url_timeout: 'photoUrlTimeout', url_too_large: 'photoTooLarge',
        url_not_image: 'photoUrlNotImage', image_too_small: 'photoTooSmall', url_unreachable: 'photoUrlUnreachable' };
    const coarse = window.matchMedia('(pointer: coarse)');
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    // ---- what is being filled in ----
    const draft = { type: 'cat', condition: 'normal', status: 'recently_seen', description: '', name: '', earTipped: null, sterilized: 'unknown',
        photos: [], location: null, current: null, nearby: [], confirmedNew: false, othersOpen: false };
    let busy = null, progress = { completed: 0, total: 0 }, statusText = null, reconnecting = false, formAlive = false, photoSeq = 0, urlBusy = false, draftRound = 0;
    const dirty = () => Boolean(draft.description.trim() || draft.name.trim() || draft.photos.length || draft.location || urlBusy || urlInput.value.trim());
    const leaveGuard = event => { event.preventDefault(); event.returnValue = ''; };
    let guarding = false;
    function guard() {
        const need = dirty() || Boolean(busy);
        if (need === guarding) return;
        guarding = need;
        if (need) window.addEventListener('beforeunload', leaveGuard); else window.removeEventListener('beforeunload', leaveGuard);
    }

    // ---- the form ----
    const form = M.sheet('report-form', { wide: true });
    const nearbyBox = h('section', { class: 'report-nearby', hidden: true });
    const typeGroup = h('div', { class: 'report-choices', role: 'radiogroup' });
    const othersButton = h('button', { type: 'button', class: 'report-choice report-more', 'aria-expanded': 'false' });
    const othersPanel = h('div', { class: 'report-others', hidden: true });
    const photoList = h('ul', { class: 'report-photos' });
    const albumInput = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'sr-only', tabindex: '-1' });
    const cameraInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'sr-only', tabindex: '-1' });
    const albumButton = h('button', { type: 'button', class: 'report-add-photo' });
    const cameraButton = h('button', { type: 'button', class: 'report-add-photo' });
    const urlButton = h('button', { type: 'button', class: 'report-add-photo', 'aria-expanded': 'false' });
    const urlRow = h('div', { class: 'report-url', hidden: true });
    const urlInput = h('input', { type: 'url', id: 'report-photo-url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://…' });
    const urlAdd = h('button', { type: 'button', class: 'secondary' });
    const urlStatus = h('p', { class: 'report-help', role: 'status' });
    const description = h('textarea', { id: 'report-description', maxlength: String(MAX_DESCRIPTION), rows: '4', required: true, dir: 'auto' });
    const descriptionLabel = h('label', { class: 'report-label', for: 'report-description' });
    const conditionGroup = h('div', { class: 'report-choices report-scroll', role: 'radiogroup' });
    const statusGroup = h('div', { class: 'report-choices report-scroll', role: 'radiogroup' });
    const earGroup = h('div', { class: 'report-choices', role: 'radiogroup' });
    const sterileGroup = h('div', { class: 'report-choices', role: 'radiogroup' });
    const nameInput = h('input', { type: 'text', id: 'report-name', maxlength: String(MAX_NAME), autocomplete: 'nickname', dir: 'auto' });
    const placeLine = h('p', { class: 'report-place-line' });
    const nextButton = h('button', { type: 'button', class: 'primary report-next' });
    const formStatus = h('p', { class: 'mark-status', role: 'status', 'aria-live': 'polite' });
    const photoNote = h('p', { class: 'mark-status report-photo-note', role: 'status', hidden: true });
    form.panel.classList.add('report-panel');

    // One radio choice drawn as a chip. Real radio buttons, so arrow keys and screen readers work as usual.
    function choice(name, value, text, checked, onPick, extra = '') {
        const input = h('input', { type: 'radio', name, value, checked });
        input.addEventListener('change', () => { if (input.checked) onPick(value); });
        return h('label', { class: `report-choice${extra}` }, input, h('span', { text }));
    }
    // The radio groups are built when the form opens and again for another language; picking only changes the draft,
    // so keyboard focus stays on the chosen chip.
    const typeChoice = type => choice('report-type', type, `${M.emojiOf(type)} ${M.typeName(type)}`, draft.type === type, pickType);
    function buildTypes() {
        typeGroup.setAttribute('aria-label', T.t('animalTypeLabel'));
        typeGroup.replaceChildren(...A.COMMON.map(typeChoice), othersButton);
        buildOthers(); renderOthersButton();
    }
    function buildOthers() {
        othersPanel.hidden = !draft.othersOpen;
        if (!draft.othersOpen) { othersPanel.replaceChildren(); return; }
        const group = (label, list) => [h('p', { class: 'report-group-label', text: label }), h('div', { class: 'report-choices', role: 'radiogroup', 'aria-label': label }, list.map(typeChoice))];
        othersPanel.replaceChildren(h('p', { class: 'report-help', text: T.t('chooseSpecificAnimal') }), ...group(T.t('landAnimals'), A.LAND), ...group(T.t('aquaticAnimals'), A.WATER));
    }
    function renderOthersButton() {
        const picked = A.LAND.includes(draft.type) || A.WATER.includes(draft.type) ? draft.type : null;
        othersButton.textContent = `${picked ? `${M.emojiOf(picked)} ${M.typeName(picked)}` : `🐾 ${T.t('moreAnimals')}`} ${draft.othersOpen ? '⌃' : '⌄'}`;
        othersButton.classList.toggle('picked', Boolean(picked));
        othersButton.setAttribute('aria-expanded', String(draft.othersOpen));
    }
    function pickType(type) {
        draft.type = type;
        // The nearby check is for one type; a new type is checked again, as in the App.
        draft.nearby = []; draft.confirmedNew = false;
        renderOthersButton(); renderNearby();
    }
    othersButton.addEventListener('click', () => { draft.othersOpen = !draft.othersOpen; buildOthers(); renderOthersButton(); });
    function buildChoices() {
        conditionGroup.setAttribute('aria-label', T.t('conditionLabel'));
        conditionGroup.replaceChildren(...Object.entries(A.CONDITIONS).map(([value, key]) => choice('report-condition', value, T.t(key), draft.condition === value,
            picked => { draft.condition = picked; }, A.URGENT.has(value) ? ' urgent' : '')));
        statusGroup.setAttribute('aria-label', T.t('statusLabel'));
        statusGroup.replaceChildren(...Object.entries(A.STATUSES).map(([value, key]) => choice('report-status', value, T.t(key), draft.status === value, picked => { draft.status = picked; })));
        const ear = draft.earTipped === true ? 'yes' : draft.earTipped === false ? 'no' : 'unknown';
        earGroup.setAttribute('aria-label', T.t('earTippedLabel'));
        earGroup.replaceChildren(...Object.entries(A.ANSWERS).map(([value, key]) => choice('report-ear', value, T.t(key), ear === value,
            picked => { draft.earTipped = picked === 'yes' ? true : picked === 'no' ? false : null; })));
        sterileGroup.setAttribute('aria-label', T.t('sterilizedLabel'));
        sterileGroup.replaceChildren(...Object.entries(A.ANSWERS).map(([value, key]) => choice('report-sterile', value, T.t(key), draft.sterilized === value, picked => { draft.sterilized = picked; })));
    }
    function renderNearby() {
        const list = draft.confirmedNew ? [] : draft.nearby;
        nearbyBox.hidden = list.length === 0;
        if (!list.length) { nearbyBox.replaceChildren(); return; }
        nearbyBox.replaceChildren(
            h('h3', { text: `📍 ${T.t('nearbyTitle')}` }), h('p', { class: 'report-help', text: T.t('nearbyBody') }),
            h('ul', { class: 'mark-choices' }, list.slice(0, 3).map(animal => h('li', {}, h('button', { type: 'button', class: 'mark-choice', onclick: () => M.openAnimal(animal.id) },
                M.thumb(animal),
                h('span', { class: 'mark-choice-text' }, h('strong', { dir: 'auto', text: String(animal.description || '').trim() || M.typeName(animal.type) }),
                    h('span', { text: T.t('nearbyDistance', { count: M.number(Math.round(Number(animal.distanceMeters) || 0)) }) })),
                h('span', { class: 'mark-chevron', 'aria-hidden': 'true', text: '›' }))))),
            // Like the next step, it waits for a photo address still on its way.
            h('button', { type: 'button', class: 'secondary', text: T.t('createAnyway'), disabled: Boolean(busy) || urlBusy, onclick: () => {
                if (busy || urlBusy) return;
                draft.confirmedNew = true; draft.nearby = []; renderNearby();
                if (draft.location) void publish(draft.location);
            } }));
    }

    // ---- photos ----
    function photoLabel(index) { return T.t('photoCount', { current: index + 1, total: draft.photos.length }); }
    function renderPhotos() {
        photoList.replaceChildren(...draft.photos.map((photo, index) => {
            const frame = h('span', { class: 'report-photo-frame' });
            const src = photo.preview || photo.thumbnailUrl || photo.url;
            if (src) {
                const img = h('img', { alt: photoLabel(index), decoding: 'async', referrerpolicy: 'strict-origin-when-cross-origin' });
                img.addEventListener('error', () => { img.replaceWith(h('span', { class: 'report-photo-none', 'aria-hidden': 'true', text: '🖼️' })); }, { once: true });
                img.src = src; frame.append(img);
            } else frame.append(h('span', { class: 'report-photo-none', 'aria-hidden': 'true', text: '🖼️' }));
            if (photo.state === 'uploading') frame.append(h('span', { class: 'report-photo-state', text: '…' }));
            if (photo.problem) frame.append(h('span', { class: 'report-photo-problem', text: '!' }));
            const remove = h('button', { type: 'button', class: 'report-photo-remove', 'aria-label': `${T.t('removePhoto')} · ${photoLabel(index)}`, disabled: Boolean(busy), onclick: () => removePhoto(photo.key) }, h('span', { 'aria-hidden': 'true', text: '×' }));
            return h('li', { class: photo.problem ? 'problem' : '' }, frame, remove, photo.problem ? h('span', { class: 'sr-only', text: T.t(photo.problem) }) : null);
        }));
        const full = draft.photos.length >= MAX_PHOTOS;
        for (const button of [albumButton, cameraButton, urlButton]) button.disabled = full || Boolean(busy);
        cameraButton.hidden = !coarse.matches;
        albumButton.replaceChildren(h('span', { class: 'report-add-icon', 'aria-hidden': 'true', text: '▧' }), h('span', { text: T.t('choosePhotos') }));
        cameraButton.replaceChildren(h('span', { class: 'report-add-icon', 'aria-hidden': 'true', text: '◉' }), h('span', { text: T.t('takePhoto') }));
        urlButton.replaceChildren(h('span', { class: 'report-add-icon', 'aria-hidden': 'true', text: '🔗' }), h('span', { text: T.t('photoUrl') }));
        // A photo's problem is kept as a key, so a change of language rewrites it too.
        const problems = draft.photos.filter(photo => photo.problem).map(photo => T.t(photo.problem));
        photoNote.textContent = problems.length ? problems[0] : '';
        photoNote.hidden = !problems.length;
        guard();
    }
    function removePhoto(key) {
        const photo = draft.photos.find(item => item.key === key);
        if (!photo || busy) return;
        if (photo.preview) URL.revokeObjectURL(photo.preview);
        draft.photos = draft.photos.filter(item => item.key !== key);
        renderPhotos();
        (photoList.querySelector('.report-photo-remove') || albumButton).focus({ preventScroll: true });
    }
    function addFiles(files) {
        for (const file of [...files]) {
            if (draft.photos.length >= MAX_PHOTOS) break;
            const usable = file.type.startsWith('image/') || HEIF.test(file.name || '');
            // sendKey: a photo sent again after a lost answer carries the same key, so the server stores it once.
            draft.photos.push({ key: ++photoSeq, kind: 'file', file, preview: usable ? URL.createObjectURL(file) : null, uploadId: null, state: 'ready',
                problem: usable ? '' : 'photoNotUsable', sendKey: crypto.randomUUID() });
        }
        renderPhotos();
    }
    albumButton.addEventListener('click', () => albumInput.click());
    cameraButton.addEventListener('click', () => cameraInput.click());
    for (const input of [albumInput, cameraInput]) input.addEventListener('change', () => { addFiles(input.files || []); input.value = ''; });
    urlButton.addEventListener('click', () => {
        urlRow.hidden = !urlRow.hidden;
        urlButton.setAttribute('aria-expanded', String(!urlRow.hidden));
        if (!urlRow.hidden) urlInput.focus();
    });
    urlInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void addUrl(); } });
    urlAdd.addEventListener('click', () => { void addUrl(); });
    urlInput.addEventListener('input', guard);
    // A photo address is downloaded and stored by the server at once, so the form shows the photo it really got.
    async function addUrl() {
        const address = urlInput.value.trim();
        if (urlBusy || busy || !address) return;
        if (!/^https?:\/\/\S+$/i.test(address) || address.length > 2048) { M.say(urlStatus, 'photoUrlInvalid'); return; }
        if (draft.photos.length >= MAX_PHOTOS) return;
        // Until the photo is in, the next step waits: a record is never sent without a photo still on its way.
        urlBusy = true; renderForm(); M.say(urlStatus, 'photoUrlFetching');
        const sendKey = crypto.randomUUID(), round = draftRound;
        try {
            let result = null;
            for (let attempt = 0; ; attempt++) {
                try { result = await M.writeWithTerms(() => M.call('POST', `/uploads/from-url?key=${sendKey}`, { own: true, json: { url: address }, wait: 60000 })); break; }
                catch (error) {
                    // Busy, or no answer: it asks again by itself for a while, with the same key, so a photo the server
                    // did store is not stored twice.
                    const again = !Object.hasOwn(URL_ERRORS, error.code) && (error.code === 'source_busy' || M.unknownOutcome(error));
                    if (!again || attempt >= RETRY_STEPS.length) throw error;
                    M.say(urlStatus, error.code === 'source_busy' ? 'photoUrlQueued' : 'photoUrlFetchingAgain');
                    await wait(error.code === 'source_busy' ? Math.max(RETRY_STEPS[attempt], M.retryAfter(error) * 1000) : RETRY_STEPS[attempt]);
                }
            }
            if (!result || typeof result.id !== 'string') throw Object.assign(new Error('invalid'), { code: 'invalid' });
            // A photo that comes back after its record was finished never lands in the next one.
            if (round !== draftRound || draft.photos.length >= MAX_PHOTOS) { M.say(urlStatus, null); return; }
            draft.photos.push({ key: ++photoSeq, kind: 'url', uploadId: result.id, thumbnailUrl: result.thumbnailUrl || null, url: result.url || null, state: 'ready', problem: '' });
            urlInput.value = ''; M.say(urlStatus, 'photoUrlAdded');
            renderPhotos();
        } catch (error) {
            if (error.code === 'declined' || error.code === 'busy') M.say(urlStatus, null);
            else M.say(urlStatus, Object.hasOwn(URL_ERRORS, error.code) ? URL_ERRORS[error.code] : () => M.refusalText(error) || T.t('photoUrlNotAdded'));
        } finally { urlBusy = false; renderForm(); guard(); }
    }
    // A chosen photo is redrawn as a JPEG no larger than the App sends, which also leaves its location data behind.
    async function prepare(file) {
        try {
            const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
            const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close?.();
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', PHOTO_QUALITY));
            if (blob) return { blob, name: 'photo.jpg' };
        } catch (_) { /* a format this browser cannot draw (HEIC outside Safari): sent as it is, the App API reads it */ }
        if (UPLOAD_TYPES.has(file.type)) return { blob: file, name: file.type.startsWith('image/hei') ? 'photo.heic' : 'photo' };
        if (HEIF.test(file.name || '')) return { blob: new Blob([file], { type: 'image/heic' }), name: 'photo.heic' };
        throw Object.assign(new Error('photo_not_usable'), { code: 'photo_not_usable' });
    }
    // A photo whose answer was lost is sent again by itself with the same key: the server answers with the photo it
    // already stored instead of storing it twice.
    async function uploadOne(photo) {
        const { blob, name } = await prepare(photo.file);
        return patiently(() => {
            const body = new FormData();
            body.append('file', blob, name);
            return M.writeWithTerms(() => M.call('POST', `/uploads?key=${photo.sendKey}`, { own: true, form: body, wait: 90000 }));
        });
    }

    // ---- the form, drawn ----
    function renderForm() {
        form.title.textContent = T.t('addAnimal');
        descriptionLabel.textContent = `${T.t('descriptionLabel')} · ${description.value.length}/${MAX_DESCRIPTION}`;
        description.placeholder = T.t('descriptionHint');
        nameInput.placeholder = T.t('anonymous');
        urlInput.setAttribute('aria-label', T.t('photoUrl'));
        urlAdd.textContent = T.t('photoUrlAdd');
        placeLine.textContent = `● ${T.t('markedPlace', { value: draft.location ? `${draft.location.latitude.toFixed(5)}, ${draft.location.longitude.toFixed(5)}` : T.t('placeNotChosen') })}`;
        nextButton.disabled = Boolean(busy) || urlBusy;
        urlAdd.disabled = Boolean(busy) || urlBusy;
        nextButton.textContent = busy === 'checking' ? T.t('checkingNearby') : busy === 'uploading' ? T.t('uploadingPhotos', { completed: M.number(progress.completed), total: M.number(progress.total) })
            : busy === 'publishing' ? T.t('publishingAnimal') : busy === 'confirming' ? T.t('confirmingRecord') : T.t('reviewLocation');
        formStatus.textContent = reconnecting ? T.t('reconnecting') : statusText ? statusText() : '';
        for (const field of [description, nameInput, urlInput]) field.disabled = Boolean(busy);
        for (const input of form.body.querySelectorAll('input[type="radio"]')) input.disabled = Boolean(busy);
        othersButton.disabled = Boolean(busy);
        renderNearby(); renderPhotos();
    }
    form.body.append(nearbyBox,
        h('p', { class: 'report-label', 'data-stray-i18n': 'animalTypeLabel', text: T.t('animalTypeLabel') }), typeGroup, othersPanel,
        h('p', { class: 'report-label', 'data-stray-i18n': 'photosLabelMax', text: T.t('photosLabelMax') }),
        photoList, h('div', { class: 'report-photo-add' }, albumButton, cameraButton, urlButton), albumInput, cameraInput,
        urlRow, photoNote,
        h('p', { class: 'report-help', 'data-stray-i18n': 'photoReviewNote', text: T.t('photoReviewNote') }),
        descriptionLabel, description,
        h('p', { class: 'report-label', 'data-stray-i18n': 'conditionLabel', text: T.t('conditionLabel') }), conditionGroup,
        h('p', { class: 'report-label', 'data-stray-i18n': 'statusLabel', text: T.t('statusLabel') }), statusGroup,
        h('div', { class: 'report-two' },
            h('div', {}, h('p', { class: 'report-label', 'data-stray-i18n': 'earTippedLabel', text: T.t('earTippedLabel') }), earGroup),
            h('div', {}, h('p', { class: 'report-label', 'data-stray-i18n': 'sterilizedLabel', text: T.t('sterilizedLabel') }), sterileGroup)),
        h('label', { class: 'report-label', for: 'report-name', 'data-stray-i18n': 'yourName', text: T.t('yourName') }), nameInput,
        placeLine, h('p', { class: 'report-help', 'data-stray-i18n': 'placePublicNote', text: T.t('placePublicNote') }));
    urlRow.append(h('label', { class: 'sr-only', for: 'report-photo-url', 'data-stray-i18n': 'photoUrl', text: T.t('photoUrl') }), urlInput, urlAdd, urlStatus);
    form.foot.hidden = false;
    form.foot.append(formStatus, nextButton);
    description.addEventListener('input', () => {
        draft.description = description.value;
        descriptionLabel.textContent = `${T.t('descriptionLabel')} · ${description.value.length}/${MAX_DESCRIPTION}`;
        if (statusText?.key === 'descriptionNeeded' && description.value.trim()) { statusText = null; formStatus.textContent = ''; }
        guard();
    });
    nameInput.addEventListener('input', () => { draft.name = nameInput.value; guard(); });
    nextButton.addEventListener('click', () => { void reviewLocation(); });
    Layers.define('form', {
        node: form.node,
        valid: () => formAlive,
        show(_layer, entering) {
            if (entering) {
                // Opening the form again checks for nearby records again, as in the App.
                if (!busy) { draft.nearby = []; draft.confirmedNew = false; }
                description.value = draft.description; nameInput.value = draft.name;
                buildTypes(); buildChoices();
                M.reveal(form.node);
            }
            renderForm();
            if (entering) { form.body.scrollTop = 0; form.close.focus({ preventScroll: true }); }
        },
        hide() {},
    });
    async function start() {
        formAlive = true;
        try { await M.ensureTerms({ replaceWith: { t: 'form' } }); } catch (_) { /* declined: nothing opens */ }
    }
    for (const id of ['report-open-map', 'report-open-list']) document.getElementById(id)?.addEventListener('click', () => { void start(); });

    // ---- the exact spot ----
    const place = M.sheet('report-place', { wide: true });
    place.panel.classList.add('report-place-panel');
    const placeMapNode = h('div', { class: 'report-place-map', role: 'application' });
    const placeCoords = h('p', { class: 'report-coords', 'aria-live': 'polite' });
    const placeHint = h('p', { class: 'report-help' });
    const placeStatus = h('p', { class: 'mark-status', role: 'status' });
    const hereButton = h('button', { type: 'button', class: 'secondary' });
    const searchInput = h('input', { type: 'search', id: 'report-place-search', enterkeyhint: 'search', autocomplete: 'off' });
    const searchButton = h('button', { type: 'button', class: 'secondary' });
    const searchResults = h('ul', { class: 'report-search-results' });
    const confirmButton = h('button', { type: 'button', class: 'primary' });
    let placeMap = null, placePin = null, placeAlive = false, pinPoint = null, searching = false;
    place.body.append(h('p', { class: 'mark-lead', 'data-stray-i18n': 'exactLocation', text: T.t('exactLocation') }), placeHint,
        h('div', { class: 'report-search' }, h('label', { class: 'sr-only', for: 'report-place-search', 'data-stray-i18n': 'placeSearchLabel', text: T.t('placeSearchLabel') }), searchInput, searchButton),
        searchResults, placeMapNode, placeCoords, h('div', { class: 'report-place-actions' }, hereButton), placeStatus,
        h('p', { class: 'report-help', 'data-stray-i18n': 'placePublicNote', text: T.t('placePublicNote') }));
    place.foot.hidden = false;
    place.foot.append(confirmButton);
    function renderPlace() {
        place.title.textContent = T.t('confirmLocation');
        searchInput.placeholder = T.t('placeSearchPlaceholder');
        searchButton.textContent = searching ? T.t('placeSearching') : T.t('placeSearch');
        searchButton.disabled = searching;
        hereButton.textContent = `◎ ${T.t('resetToCurrent')}`;
        hereButton.hidden = !('geolocation' in navigator);
        const zoomed = placeMap ? placeMap.getZoom() >= PLACE_MIN_ZOOM : false;
        placeHint.textContent = zoomed ? T.t('locationPinHint') : T.t('placeZoomIn');
        placeCoords.textContent = pinPoint ? `📍 ${pinPoint.latitude.toFixed(5)}, ${pinPoint.longitude.toFixed(5)}` : '';
        confirmButton.textContent = T.t('confirmLocationAndPublish');
        confirmButton.disabled = !pinPoint || !zoomed || Boolean(busy);
    }
    function movePin(latlng, { pan = false, zoom = null } = {}) {
        pinPoint = { latitude: Math.round(latlng.lat * 1e6) / 1e6, longitude: Math.round((((latlng.lng + 180) % 360 + 360) % 360 - 180) * 1e6) / 1e6 };
        if (!placePin) {
            placePin = window.L.marker(latlng, { draggable: true, autoPan: true, keyboard: true, title: T.t('placePinLabel'),
                icon: window.L.divIcon({ className: 'report-pin-icon', html: '<span class="report-pin" aria-hidden="true"></span>', iconSize: [40, 48], iconAnchor: [20, 46] }) }).addTo(placeMap);
            placePin.on('dragend', () => movePin(placePin.getLatLng()));
            // The arrow keys move a focused pin a little, for those who place it without a pointer.
            placePin.getElement()?.addEventListener('keydown', event => {
                const step = { ArrowUp: [0, -12], ArrowDown: [0, 12], ArrowLeft: [-12, 0], ArrowRight: [12, 0] }[event.key];
                if (!step) return;
                event.preventDefault(); event.stopPropagation();
                movePin(placeMap.containerPointToLatLng(placeMap.latLngToContainerPoint(placePin.getLatLng()).add(step)));
            });
        } else placePin.setLatLng(latlng);
        if (pan) placeMap.setView(latlng, zoom ?? Math.max(placeMap.getZoom(), 17), { animate: false });
        renderPlace();
    }
    // The map library is the one the photo-card page uses; asked for here only if that page has not loaded it.
    function leaflet() {
        if (window.L) return Promise.resolve(true);
        const load = ([url, integrity], kind) => new Promise(resolve => {
            const existing = document.querySelector(kind === 'css' ? `link[href="${url}"]` : `script[src="${url}"]`);
            if (existing && (kind === 'css' || window.L)) { resolve(true); return; }
            const node = existing || document.createElement(kind === 'css' ? 'link' : 'script');
            const timer = setTimeout(() => resolve(false), 30000);
            node.addEventListener('load', () => { clearTimeout(timer); resolve(true); }, { once: true });
            node.addEventListener('error', () => { clearTimeout(timer); resolve(false); }, { once: true });
            if (existing) return;
            if (kind === 'css') { node.rel = 'stylesheet'; node.href = url; } else node.src = url;
            node.integrity = integrity; node.crossOrigin = 'anonymous';
            const own = kind === 'css' ? document.querySelector('link[rel="stylesheet"]') : null;
            if (own) own.before(node); else document.head.append(node);
        });
        return Promise.all([load(LEAFLET_CSS, 'css'), load(LEAFLET_JS, 'js')]).then(([css, js]) => css && js && Boolean(window.L));
    }
    async function openPlace(start) {
        placeAlive = true;
        if (!Layers.open({ t: 'place' })) return;
        M.say(placeStatus, window.L ? null : 'loading');
        if (!(await leaflet())) { M.say(placeStatus, 'placeMapUnavailable'); return; }
        M.say(placeStatus, null);
        if (!placeMap) {
            placeMap = window.L.map(placeMapNode, { minZoom: 3, maxZoom: 19, worldCopyJump: true, zoomAnimation: !matchMedia('(prefers-reduced-motion: reduce)').matches });
            window.L.tileLayer(TILES, { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: ATTRIBUTION }).addTo(placeMap);
            placeMap.on('click', event => movePin(event.latlng));
            placeMap.on('zoomend', renderPlace);
            const [zoomIn, zoomOut] = [T.t('mapZoomIn'), T.t('mapZoomOut')];
            for (const [selector, text] of [['.leaflet-control-zoom-in', zoomIn], ['.leaflet-control-zoom-out', zoomOut]]) {
                const control = placeMapNode.querySelector(selector); if (control) { control.title = text; control.setAttribute('aria-label', text); }
            }
        }
        requestAnimationFrame(() => {
            placeMap.invalidateSize({ animate: false });
            if (start.exact) { placeMap.setView([start.latitude, start.longitude], 18, { animate: false }); movePin(window.L.latLng(start.latitude, start.longitude)); }
            else {
                // Without a position from the browser, the map starts where the page's own map was, and the pin waits for a tap.
                placeMap.setView([start.latitude, start.longitude], start.zoom, { animate: false });
                if (placePin) { placePin.remove(); placePin = null; }
                pinPoint = null; renderPlace();
            }
        });
        renderPlace();
    }
    Layers.define('place', {
        node: place.node,
        valid: () => placeAlive && formAlive,
        show(_layer, entering) {
            if (entering) { M.reveal(place.node); searchResults.replaceChildren(); M.say(placeStatus, null); }
            renderPlace();
            if (entering) place.close.focus({ preventScroll: true });
            if (placeMap) requestAnimationFrame(() => placeMap.invalidateSize({ animate: false }));
        },
        hide() {},
    });
    function locate() {
        return new Promise(resolve => {
            if (!navigator.geolocation) { resolve(null); return; }
            navigator.geolocation.getCurrentPosition(position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
                error => resolve(error.code === 1 ? 'denied' : null), { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
        });
    }
    hereButton.addEventListener('click', async () => {
        hereButton.disabled = true; M.say(placeStatus, 'locating');
        const found = await locate();
        hereButton.disabled = false;
        if (found && typeof found === 'object') { draft.current = found; M.say(placeStatus, null); movePin(window.L.latLng(found.latitude, found.longitude), { pan: true, zoom: 18 }); }
        else M.say(placeStatus, found === 'denied' ? 'locationDeniedPlace' : 'locationUnavailablePlace');
    });
    async function search() {
        const query = searchInput.value.trim();
        if (!query || searching || !placeMap) return;
        searching = true; renderPlace(); searchResults.replaceChildren(); M.say(placeStatus, null);
        try {
            const bounds = placeMap.getBounds();
            const params = new URLSearchParams({ format: 'jsonv2', q: query, limit: '5', 'accept-language': T.locale,
                viewbox: [bounds.getWest(), bounds.getNorth(), bounds.getEast(), bounds.getSouth()].map(value => value.toFixed(4)).join(',') });
            const response = await fetch(`${GEOCODER}/search?${params}`, { credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin', signal: AbortSignal.timeout(10000) });
            const found = response.ok ? await response.json() : null;
            const list = Array.isArray(found) ? found.filter(item => Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lon))).slice(0, 5) : [];
            if (!list.length) M.say(placeStatus, response.ok ? 'placeSearchNone' : 'placeSearchUnavailable');
            searchResults.replaceChildren(...list.map(item => h('li', {}, h('button', { type: 'button', class: 'report-search-result', dir: 'auto', text: String(item.display_name || ''), onclick: () => {
                searchResults.replaceChildren();
                movePin(window.L.latLng(Number(item.lat), Number(item.lon)), { pan: true, zoom: 17 });
            } }))));
        } catch (_) { M.say(placeStatus, 'placeSearchUnavailable'); }
        finally { searching = false; renderPlace(); }
    }
    searchButton.addEventListener('click', () => { void search(); });
    searchInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void search(); } });
    confirmButton.addEventListener('click', async () => {
        if (!pinPoint || confirmButton.disabled) return;
        // Another spot is checked for nearby records again: "still create a new one" was said about the spot before.
        if (!draft.location || draft.location.latitude !== pinPoint.latitude || draft.location.longitude !== pinPoint.longitude) {
            draft.nearby = []; draft.confirmedNew = false;
        }
        draft.location = { ...pinPoint };
        // Back to the form, which shows the steps that follow, as the App does.
        Layers.back(); await Layers.whenSettled();
        renderForm();
        void submit(draft.location);
    });

    // ---- sending ----
    async function reviewLocation() {
        if (busy) return;
        statusText = null;
        if (!description.value.trim()) { statusText = note('descriptionNeeded'); renderForm(); description.focus(); return; }
        if (draft.photos.some(photo => photo.problem)) { statusText = note('photoFixFirst'); renderForm(); return; }
        if (draft.location) { await openPlace({ ...draft.location, exact: true }); return; }
        nextButton.disabled = true; nextButton.textContent = T.t('locating');
        const found = await locate();
        renderForm();
        if (found && typeof found === 'object') { draft.current = found; await openPlace({ ...found, exact: true }); return; }
        const view = M.map()?.getCenter(), zoom = M.map()?.getZoom();
        statusText = null;
        await openPlace({ latitude: view ? view.lat : 23.7, longitude: view ? view.lng : 121, zoom: Math.max(zoom || 7, 7), exact: false });
        M.say(placeStatus, found === 'denied' ? 'locationDeniedPlace' : 'locationUnavailablePlace');
    }
    function setBusy(next) { busy = next; renderForm(); guard(); }
    // A lost connection or a busy service is waited out: the page asks again by itself after 2, 4, 8 and 16 seconds
    // and then every 30 seconds, and says so meanwhile. What the visitor filled in stays as it is.
    const transient = M.transient;
    async function pause(attempt) {
        reconnecting = true; renderForm();
        await wait(Math.min(RETRY_STEPS[0] * 2 ** attempt, 30000));
    }
    // A list that cannot be read is asked for again, never taken as an empty one: an empty list lets a record go out.
    const readable = body => {
        if (Array.isArray(body) && body.every(item => item && typeof item === 'object' && typeof item.id === 'string')) return body;
        throw Object.assign(new Error('unreadable'), { status: 502, code: 'upstream_unavailable' });
    };
    async function patiently(run) {
        for (let attempt = 0; ; attempt++) {
            try { const result = await run(); if (reconnecting) { reconnecting = false; renderForm(); } return result; }
            catch (error) { if (!transient(error)) throw error; await pause(attempt); }
        }
    }
    async function submit(location) {
        if (busy || urlBusy) return;
        if (draft.confirmedNew) { await publish(location); return; }
        setBusy('checking'); statusText = null;
        let list;
        try {
            const query = new URLSearchParams({ latitude: String(location.latitude), longitude: String(location.longitude), type: draft.type });
            const matches = await patiently(() => M.call('GET', `/animals/nearby?${query}`, { own: true }).then(readable));
            list = matches.filter(animal => animal && typeof animal.id === 'string');
        } catch (error) {
            // The check only reads. When the App API refuses it, the record is not sent unchecked; the form says so.
            statusText = () => M.refusalText(error) || T.t('nearbyUnavailable'); setBusy(null);
            return;
        }
        if (list.length) {
            draft.nearby = list; setBusy(null);
            form.body.scrollTop = 0;
            const heading = nearbyBox.querySelector('h3');
            heading?.setAttribute('tabindex', '-1');
            heading?.focus({ preventScroll: true });
            return;
        }
        busy = null;
        await publish(location);
    }
    // City and district for the record, as the App fills them from the device. A slow or missing answer leaves them empty.
    async function placeNames(location) {
        try {
            // Zoom 10 answers at the level of a city and its districts; closer in, some places come back with only a
            // neighbourhood (a 里 in Taiwan) and no district.
            const params = new URLSearchParams({ format: 'jsonv2', lat: String(location.latitude), lon: String(location.longitude), zoom: '10', 'accept-language': T.locale });
            const response = await fetch(`${GEOCODER}/reverse?${params}`, { credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin', signal: AbortSignal.timeout(8000) });
            const address = response.ok ? (await response.json())?.address : null;
            if (!address || typeof address !== 'object') return { city: null, district: null };
            const pick = (...keys) => { for (const key of keys) if (typeof address[key] === 'string' && address[key].trim()) return { key, value: address[key].trim().slice(0, 100) }; return null; };
            const city = pick('city', 'town', 'county', 'state');
            // The district as the App records it (信義區, 중구, Camden), before a smaller area inside it.
            const district = pick('city_district', 'district', 'borough', 'suburb', ...(city && city.key === 'town' ? [] : ['town']), 'village');
            return { city: city ? city.value : null, district: district ? district.value : null };
        } catch (_) { return { city: null, district: null }; }
    }
    // The App API keeps a description with each run of spaces and line breaks made one space.
    const sameText = value => String(value || '').replace(/\s+/g, ' ').trim();
    // This browser's records with the same type, text and spot as the record being sent.
    const myRecords = async () => readable(await M.call('GET', '/me/animals', { own: true }));
    // A record of this browser's that matches what was sent: type, condition, words and spot. Not its state, which
    // anyone's "I saw it too" sets back to recently seen.
    function sameRecords(list, payload) {
        const close = (a, b) => Math.abs(a - b) < 0.00002;
        return list.filter(animal => animal.type === payload.type && animal.condition === payload.condition &&
            sameText(animal.description) === sameText(payload.description) &&
            close(Number(animal.latitude), payload.location.latitude) && close(Number(animal.longitude), payload.location.longitude));
    }
    // Sends the record once. Without an answer it is never sent again blindly: this browser's records are read back
    // first, and only a record that is not there is sent once more. Records that were there before it was sent (the
    // same animal marked earlier with the same words, at the same spot) are never taken for the new one.
    async function create(payload) {
        // Every record of this browser's from before, not only those that match now: one that someone's sighting moves
        // to this spot meanwhile is still not taken for the new one.
        const before = new Set((await patiently(myRecords)).map(animal => animal.id));
        const fresh = async () => sameRecords(await patiently(myRecords), payload).find(animal => !before.has(animal.id));
        for (let attempt = 0; ; attempt++) {
            try {
                const created = await M.writeWithTerms(() => M.call('POST', '/animals', { own: true, json: payload }));
                if (created && typeof created.id === 'string') return created.id;
                throw Object.assign(new Error('invalid'), { code: 'invalid', status: 502 });
            } catch (error) {
                if (!transient(error)) throw error;
                setBusy('confirming');
                const found = await fresh();
                if (found) return found.id;
                await pause(attempt);
                // Looked up once more just before sending again: a request that was still on its way may be in by now.
                const late = await fresh();
                if (late) return late.id;
                setBusy('publishing');
            }
        }
    }
    async function publish(location) {
        if (busy || urlBusy) return;
        statusText = null;
        try {
            const pending = draft.photos.filter(photo => photo.kind === 'file' && !photo.uploadId);
            progress = { completed: draft.photos.length - pending.length, total: draft.photos.length };
            if (pending.length) {
                setBusy('uploading');
                // Two at a time, as the App does. The first photo the App API refuses stops the rest.
                let cursor = 0, refused = null;
                const worker = async () => {
                    while (cursor < pending.length && !refused) {
                        const photo = pending[cursor++];
                        photo.state = 'uploading'; renderPhotos();
                        try { photo.uploadId = (await uploadOne(photo)).id; progress.completed += 1; }
                        catch (error) { refused = refused || Object.assign(error, { photo }); }
                        finally { photo.state = 'ready'; renderForm(); }
                    }
                };
                await Promise.all(Array.from({ length: Math.min(2, pending.length) }, worker));
                if (refused) throw refused;
            }
            setBusy('publishing');
            const names = await placeNames(location);
            const payload = { type: draft.type, condition: draft.condition, description: draft.description.trim(), reporterName: draft.name.trim() || T.t('anonymous'),
                status: draft.status, earTipped: draft.earTipped, sterilizationStatus: draft.sterilized, location: { latitude: location.latitude, longitude: location.longitude },
                city: names.city, district: names.district, photoUploadIds: draft.photos.map(photo => photo.uploadId).filter(Boolean) };
            const id = await create(payload);
            finish(id, payload.photoUploadIds.length > 0, location);
        } catch (error) {
            busy = null; reconnecting = false;
            if (error.code === 'declined' || error.code === 'busy') statusText = null;
            else if (error.photo && (error.status === 413 || error.status === 415 || error.code === 'unsupported_image' || error.code === 'photo_not_usable' || error.code === 'content_rejected')) {
                error.photo.problem = error.status === 413 ? 'photoTooLarge' : 'photoNotUsable';
                statusText = note('photoFixFirst');
            }
            else statusText = () => M.refusalText(error) || T.t('submitRefused');
            renderForm(); guard();
        }
    }
    // Done: the form starts empty next time, and the new record opens in place of the form, as in the App. The map
    // behind it moves to the new marker, which is there once the record sheet closes.
    function finish(id, withPhotos, location) {
        for (const photo of draft.photos) if (photo.preview) URL.revokeObjectURL(photo.preview);
        Object.assign(draft, { description: '', name: '', photos: [], location: null, nearby: [], confirmedNew: false, othersOpen: false });
        draftRound += 1;
        description.value = ''; nameInput.value = ''; urlInput.value = ''; M.say(urlStatus, null);
        busy = null; statusText = null; reconnecting = false; placeAlive = false; guard();
        M.toast(withPhotos ? T.t('createdWithPhotos') : T.t('created'));
        M.moveMap(location.latitude, location.longitude);
        M.refreshMarks();
        document.dispatchEvent(new CustomEvent('straymap:marks-changed'));
        if (Layers.top()?.t === 'form') Layers.replaceTop({ t: 'animal', id });
        else if (!Layers.depth()) M.openAnimal(id);
    }

    T.subscribe(() => { if (Layers.has('form')) { buildTypes(); buildChoices(); renderForm(); } if (Layers.has('place')) renderPlace(); });
    coarse.addEventListener?.('change', renderPhotos);
})();
