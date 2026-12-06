/* Settings for the Stray Map web page: language, feedback to the admin hub, and the sponsorship note. */
(() => {
    'use strict';
    const ENDPOINT = '/api/aihankapps/stray-map/feedback';
    const LANGUAGES = [['zh-Hant', '繁體中文'], ['zh-Hans', '简体中文'], ['en', 'English'], ['ja', '日本語'], ['ko', '한국어'], ['th', 'ไทย'], ['vi', 'Tiếng Việt'], ['id', 'Bahasa Indonesia']];
    const FALLBACK_STATE = '__strayMapSettingsFallback';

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
        const unsubscribe = L.subscribe(() => { language.value = L.locale; if (statusKey) status.textContent = t(statusKey); });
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
        return { destroy() { unsubscribe(); if (timer) clearTimeout(timer); pending = null; window.removeEventListener('beforeunload', beforeLeave); window.removeEventListener('popstate', onPop); window.removeEventListener('pageshow', onPageShow); box.remove(); } };
    }
    window.StrayMapSettings = { mount };
})();
