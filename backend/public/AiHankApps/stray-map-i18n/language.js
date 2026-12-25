/* Shared preference for the photo and settings pages; source text stays untouched. */
(() => {
    'use strict';
    const key = 'stray-map.language';
    const catalog = window.StrayMapCatalog;
    const api = window.StrayMapI18n;
    let stored = null;
    try { stored = localStorage.getItem(key); } catch (_) { /* system language works without storage */ }
    let current = api.create(catalog, stored || navigator.language);
    const listeners = new Set();
    function translateStatic() {
        document.documentElement.lang = current.locale;
        document.querySelectorAll('[data-stray-i18n]').forEach(el => { el.textContent = current.t(el.dataset.strayI18n); });
        document.querySelectorAll('[data-stray-i18n-placeholder]').forEach(el => { el.setAttribute('placeholder', current.t(el.dataset.strayI18nPlaceholder)); });
        document.querySelectorAll('[data-stray-i18n-aria]').forEach(el => { el.setAttribute('aria-label', current.t(el.dataset.strayI18nAria)); });
        document.querySelectorAll('[data-language-select]').forEach(el => { el.value = current.locale; });
    }
    function setLocale(value) {
        if (!api.supported.includes(value)) return;
        current = api.create(catalog, value);
        try { localStorage.setItem(key, value); } catch (_) { /* remain usable for this page */ }
        translateStatic();
        listeners.forEach(fn => fn());
    }
    function init() {
        document.querySelectorAll('[data-language-select]').forEach(el => el.addEventListener('change', () => setLocale(el.value)));
        translateStatic();
    }
    window.StrayMapLanguage = Object.freeze({
        t: (name, params) => current.t(name, params),
        get locale() { return current.locale; },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        setLocale,
        labels(name) { return api.supported.map(lang => catalog[lang][name]); },
    });
    window.addEventListener('pageshow', () => {
        try { const value = localStorage.getItem(key); if (api.supported.includes(value) && value !== current.locale) setLocale(value); } catch (_) { /* storage is optional */ }
    });
    window.addEventListener('storage', event => { if (event.key === key && api.supported.includes(event.newValue)) setLocale(event.newValue); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true});
    else init();
})();
