/* Presentation only. The host must verify position, visibility and image access. */
(() => {
    'use strict';
    let instance = 0;

    function create(root, labels = {}) {
        if (!(root instanceof HTMLElement)) throw new TypeError('A map root is required');
        const panel = document.createElement('section');
        panel.className = 'sm-motion-panel'; panel.id = `sm-motion-panel-${++instance}`;
        panel.setAttribute('aria-hidden', 'true'); panel.setAttribute('aria-label', labels.panel || '照片詳情');
        const image = document.createElement('img'); image.className = 'sm-motion-full'; image.alt = '';
        const text = document.createElement('div'); text.className = 'sm-motion-copy';
        const title = document.createElement('h3'); const subtitle = document.createElement('p');
        const close = document.createElement('button'); close.type = 'button'; close.className = 'sm-motion-close';
        close.setAttribute('aria-label', labels.close || '收合照片詳情'); close.textContent = '×';
        text.append(title, subtitle); panel.append(image, text, close); root.append(panel);
        let selected = null, pointer = null;
        const entries = new Set();

        function collapse(restoreFocus = false) {
            const previous = selected; selected = null;
            if (previous) { previous.button.classList.remove('is-selected'); previous.button.setAttribute('aria-expanded', 'false'); }
            panel.classList.remove('is-open'); panel.setAttribute('aria-hidden', 'true');
            // Remove all user data and image immediately, even while the exit fades.
            title.textContent = ''; subtitle.textContent = ''; image.removeAttribute('src'); image.alt = '';
            close.tabIndex = -1;
            if ((restoreFocus || panel.contains(document.activeElement)) && previous && previous.button.isConnected) previous.button.focus();
        }
        function select(entry) {
            if (selected === entry) { collapse(); return; }
            if (selected) { selected.button.classList.remove('is-selected'); selected.button.setAttribute('aria-expanded', 'false'); }
            selected = entry; entry.button.classList.add('is-selected'); entry.button.setAttribute('aria-expanded', 'true');
            title.textContent = entry.title; subtitle.textContent = entry.subtitle;
            image.alt = entry.title; image.src = entry.photoUrl;
            panel.classList.add('is-open'); panel.setAttribute('aria-hidden', 'false'); close.tabIndex = 0;
        }
        function register({title: label, subtitle: summary = '', photoUrl}) {
            if (typeof label !== 'string' || !label.trim() || typeof photoUrl !== 'string' || !photoUrl) throw new TypeError('A title and verified photo URL are required');
            const button = document.createElement('button'); button.type = 'button'; button.className = 'sm-motion-marker';
            button.setAttribute('aria-label', typeof labels.view === 'function' ? labels.view(label) : `查看 ${label}`); button.setAttribute('aria-controls', panel.id); button.setAttribute('aria-expanded', 'false');
            const img = document.createElement('img'); img.alt = ''; img.src = photoUrl; img.draggable = false;
            button.append(img);
            const entry = {button, title: label, subtitle: typeof summary === 'string' ? summary : '', photoUrl};
            button.addEventListener('click', event => { event.stopPropagation(); select(entry); });
            entries.add(entry);
            return button;
        }
        function clear() { collapse(); for (const entry of entries) entry.button.remove(); entries.clear(); }
        function down(event) {
            if (event.target.closest('.sm-motion-marker, .sm-motion-panel, button, a, input, select, textarea')) { pointer = null; return; }
            pointer = {id: event.pointerId, x: event.clientX, y: event.clientY, moved: false};
        }
        function move(event) { if (pointer && pointer.id === event.pointerId && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 8) pointer.moved = true; }
        function up(event) { if (pointer && pointer.id === event.pointerId) { if (!pointer.moved) collapse(); pointer = null; } }
        function cancel() { pointer = null; }
        function key(event) { if (event.key === 'Escape' && selected) { event.preventDefault(); collapse(true); } }
        close.addEventListener('click', () => collapse(true));
        root.addEventListener('pointerdown', down); root.addEventListener('pointermove', move);
        root.addEventListener('pointerup', up); root.addEventListener('pointercancel', cancel);
        root.addEventListener('keydown', key); close.tabIndex = -1;
        function destroy() {
            clear(); panel.remove(); root.removeEventListener('pointerdown', down); root.removeEventListener('pointermove', move);
            root.removeEventListener('pointerup', up); root.removeEventListener('pointercancel', cancel); root.removeEventListener('keydown', key);
        }
        return {register, collapse, clear, destroy};
    }
    window.StrayMapMarkerMotion = Object.freeze({create});
})();
