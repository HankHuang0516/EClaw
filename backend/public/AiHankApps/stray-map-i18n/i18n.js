/* Standalone text-only translation helper. Callers must use textContent or safe DOM attributes. */
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StrayMapI18n = factory();
})(typeof globalThis === 'object' ? globalThis : this, function () {
    'use strict';
    const supported = Object.freeze(['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'th', 'vi', 'id']);
    function localeOf(input) {
        const tag = typeof input === 'string' ? input.trim().replace(/_/g, '-').toLowerCase() : '';
        if (/^zh(?:-|$)/.test(tag)) return /(?:^|-)hans(?:-|$)|^zh-(?:cn|sg)(?:-|$)/.test(tag) ? 'zh-Hans' : 'zh-Hant';
        const base = tag.split('-')[0];
        return supported.includes(base) ? base : 'zh-Hant';
    }
    function create(catalog, locale) {
        const selected = localeOf(locale);
        if (!catalog || !Object.prototype.hasOwnProperty.call(catalog, selected)) throw new Error('I18N_LOCALE_MISSING');
        const entries = catalog[selected];
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('I18N_CATALOG_INVALID');
        function t(key, params = {}) {
            if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(entries, key) || typeof entries[key] !== 'string') throw new Error('I18N_KEY_MISSING');
            if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('I18N_PARAMS_INVALID');
            // One pass only: text supplied by a source is never interpreted as a template or HTML.
            return entries[key].replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_token, name) => {
                if (!Object.prototype.hasOwnProperty.call(params, name)) throw new Error('I18N_PARAM_MISSING');
                const value = params[name];
                if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) throw new Error('I18N_PARAM_INVALID');
                return String(value);
            });
        }
        return Object.freeze({ locale: selected, t });
    }
    return Object.freeze({ supported, localeOf, create });
});
