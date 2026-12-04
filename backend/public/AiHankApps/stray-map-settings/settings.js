(() => {
    'use strict';
    function mount(root, opts = {}) {
        if (!root) throw new TypeError('root required');
        const L = window.StrayMapLanguage;
        if (opts.language) L.setLocale(window.StrayMapI18n.localeOf(opts.language));
        const t = (key, params) => L.t(key, params);
        const node = (tag, key, parent, attrs = {}) => { const e = document.createElement(tag); if (key) { e.textContent = t(key); e.dataset.strayI18n = key; } Object.entries(attrs).forEach(([k,v]) => e.setAttribute(k,v)); parent.append(e); return e; };
        const box = node('div', null, root, { class:'sm-settings' });
        const back = node('a', 'back', box, { href: opts.backHref || '../stray-map/' });
        let fromMap = false;
        try {
            const ref = new URL(document.referrer), target = new URL(back.href);
            fromMap = ref.origin === location.origin && ref.pathname === target.pathname && history.length > 1;
        } catch (_) { /* Direct entry has no same-site referrer. */ }
        const fallbackState = '__strayMapSettingsFallback';
        if (!fromMap && !(history.state && Object.prototype.hasOwnProperty.call(history.state, fallbackState))) {
            const current = location.href;
            history.replaceState({ [fallbackState]:true }, '', back.href);
            history.pushState({ [fallbackState]:false }, '', current);
        }
        back.addEventListener('click', event => { event.preventDefault(); history.back(); });
        node('label', 'languageLabel', box, {for:'sm-language'});
        const language = node('select', null, box, {id:'sm-language', 'data-language-select':''});
        for (const [value, name] of [['zh-Hant','繁體中文'],['zh-Hans','简体中文'],['en','English'],['ja','日本語'],['ko','한국어'],['th','ไทย'],['vi','Tiếng Việt'],['id','Bahasa Indonesia']]) {
            const option = document.createElement('option'); option.value = value; option.textContent = name; language.append(option);
        }
        language.value = L.locale; language.addEventListener('change', () => L.setLocale(language.value));
        node('h1', 'settings', box);
        const section = node('section', null, box); node('h2', 'feedback', section); node('p', 'intro', section, { class:'note' });
        const form = node('form', null, section); node('label', 'category', form, { for:'sm-feedback-category' });
        const category = node('select', null, form, { id:'sm-feedback-category', name:'category' });
        ['bug','feature','other'].forEach(key => node('option', key, category, { value:key }));
        node('label', 'message', form, { for:'sm-feedback-message' });
        const message = node('textarea', null, form, { id:'sm-feedback-message', name:'message', required:'', maxlength:'1200', 'aria-describedby':'sm-feedback-hint' });
        node('p', 'hint', form, { id:'sm-feedback-hint', class:'note' });
        const button = node('button', 'submit', form, { type:'submit' });
        const status = node('p', null, form, { role:'status', 'aria-live':'polite' });
        const support = node('section', null, box); node('h2', 'support', support);
        ['promise','funds','records','payment'].forEach(k => node('p', k, support, { class:'note' }));
        let pending = null, delay = 1000, timer = null, guarding = false, skipGuard = false, statusKey = null;
        const setStatus = key => { statusKey = key; status.textContent = t(key); };
        const unsubscribe = L.subscribe(() => { language.value = L.locale; if (statusKey) status.textContent = t(statusKey); });
        const dirty = () => Boolean(pending || message.value.trim() || category.value !== 'bug');
        const beforeLeave = event => { if (!skipGuard) { event.preventDefault(); event.returnValue = ''; } };
        const updateLeaveGuard = () => {
            const needed = dirty();
            if (needed && !guarding) window.addEventListener('beforeunload', beforeLeave);
            if (!needed && guarding) window.removeEventListener('beforeunload', beforeLeave);
            guarding = needed;
        };
        const onPop = event => {
            if (!event.state?.[fallbackState]) return;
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
                const response = await fetch('/api/aihankapps/stray-map/feedback', { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'omit', cache:'no-store', redirect:'error', body:JSON.stringify(pending) });
                const data = await response.json();
                if ((response.status === 200 || response.status === 201) && data.success === true && data.saved === true && data.id === pending.id) {
                    pending = null; message.value = ''; category.value = 'bug'; delay = 1000; setBusy(false); setStatus('saved'); return;
                }
                if (response.status === 400 || response.status === 409) { setStatus(response.status === 400 ? 'invalid' : 'conflict'); pending = null; setBusy(false); return; }
                throw new Error('unavailable');
            } catch (_) { setStatus('waiting'); timer = setTimeout(send, delay); delay = Math.min(delay * 2, 30000); }
        }
        form.addEventListener('submit', e => {
            e.preventDefault(); if (pending) return;
            const value = message.value.trim();
            if ([...value].length < 5 || [...value].length > 1200) { setStatus('invalid'); return; }
            if (!window.crypto?.randomUUID) { setStatus('unavailable'); return; }
            pending = { id:window.crypto.randomUUID(), category:category.value, message:value }; setBusy(true); void send();
        });
        return { destroy() { unsubscribe(); if (timer) clearTimeout(timer); pending = null; window.removeEventListener('beforeunload', beforeLeave); window.removeEventListener('popstate', onPop); window.removeEventListener('pageshow', onPageShow); box.remove(); } };
    }
    window.StrayMapSettings = { mount };
})();
