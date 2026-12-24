/**
 * Runs public/shared/i18n.js in a sandbox and returns { TRANSLATIONS, I18n, i18n, storage, document }.
 * `language` is the browser's, `saved` the stored choice, `search` the query string.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const script = new vm.Script(
    fs.readFileSync(path.join(__dirname, '../../../public/shared/i18n.js'), 'utf8')
    + '\n_result.TRANSLATIONS = TRANSLATIONS; _result.I18n = I18n; _result.i18n = i18n;'
);

module.exports = function loadI18n({ language = 'en', saved = null, search = '' } = {}) {
    const storage = new Map(saved ? [['eclaw-language', saved]] : []);
    const document = {
        addEventListener() {},
        querySelectorAll: () => [],
        documentElement: { lang: '' },
        createElement: () => ({}),
    };
    const _result = {};
    script.runInNewContext({
        _result, document, console, URLSearchParams,
        location: { search },
        navigator: { language },
        localStorage: { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, v) },
        fetch: () => Promise.resolve(),
    });
    return { ..._result, storage, document };
};
