/**
 * The board speaks the reader's language: every word it shows comes from i18n.js, in all 15 languages.
 */
const fs = require('fs');
const path = require('path');
const espree = require('espree');
const { TRANSLATIONS } = require('./helpers/load-i18n')();

const page = fs.readFileSync(path.join(__dirname, '../../public/portal/kanban.html'), 'utf8');
const LANGUAGES = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'pt', 'ms', 'hi', 'ar'];
const WORD = /\p{Script=Han}|[A-Za-z]{2,}/u;
const SHOWN_ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'alt'];
const lineOf = (index) => page.slice(0, index).split('\n').length;

/** Words between tags and in shown attributes that nothing translates. */
function untranslated(html) {
    const found = [];
    for (const [, tag, attributes, text] of html.matchAll(/<(\w+)((?:"[^"]*"|'[^']*'|[^>"'])*)>([^<]*)/g)) {
        if (['script', 'style', 'code'].includes(tag)) continue;
        if (WORD.test(text.replace(/&\w+;/g, '')) && !/data-i18n=/.test(attributes)) found.push(text.trim());
        for (const name of SHOWN_ATTRIBUTES) {
            const value = attributes.match(new RegExp(`(?<![\\w-])${name}="([^"]*)"`));
            if (value && WORD.test(value[1]) && !new RegExp(`data-i18n-${name === 'aria-label' ? '(aria-label|title)' : name}=`).test(attributes)) found.push(`${name}: ${value[1]}`);
        }
    }
    return found;
}
const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];

test('the fixed part of the page has a translation for every word', () => {
    const fixed = page.slice(page.indexOf('<body'), page.indexOf('<script src="shared/api.js">')).replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
    expect(untranslated(fixed)).toEqual([]);
});

test('what the page draws and announces later is translated too', () => {
    const found = [];
    const announced = ['showToast', 'showUndoToast', 'alert', 'confirm', 'prompt', 'eclawShowFloatToast'];
    const texts = (node) => !node ? [] : node.type === 'Literal' ? [String(node.value)]
        : node.type === 'BinaryExpression' ? [...texts(node.left), ...texts(node.right)]
            : node.type === 'TemplateLiteral' ? node.quasis.map(q => q.value.cooked)
                : node.type === 'LogicalExpression' ? texts(node.right)
                    : node.type === 'ConditionalExpression' ? [...texts(node.consequent), ...texts(node.alternate)] : [];
    const visit = (node, line) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(child => visit(child, line));
        const add = (words) => words.forEach(w => found.push(`${line + node.loc.start.line - 1}: ${w}`));
        if (node.type === 'CallExpression' && announced.includes(node.callee.name)) add(texts(node.arguments[0]).filter(text => WORD.test(text)));
        if (node.type === 'AssignmentExpression' && ['textContent', 'innerText', 'title', 'placeholder'].includes(node.left.property?.name)) {
            add(texts(node.right).filter(text => WORD.test(text)));
        }
        if (node.type === 'Literal' && typeof node.value === 'string' && /<\w/.test(node.value)) add(untranslated(node.value));
        // ${…} may hold quotes and tags of its own, which are visited by themselves
        if (node.type === 'TemplateLiteral') add(untranslated(node.quasis.map(q => q.value.cooked).join('§')));
        for (const key of Object.keys(node)) if (!['type', 'loc'].includes(key)) visit(node[key], line);
    };
    for (const script of scripts) visit(espree.parse(script[1], { ecmaVersion: 'latest', loc: true }).body, lineOf(script.index));
    // Marked for translation in the row itself, and "cron" is the name of the thing.
    expect(found.filter(text => !/§ &nbsp;|cron: $/.test(text))).toEqual([]);
});

test('every entry the page asks for exists in all 15 languages', () => {
    const code = page.replace(/\/\*[\s\S]*?\*\//g, '');
    const keys = new Set([
        ...[...code.matchAll(/(?<![\w.])(?:i18n\.)?t\(\s*'([\w.-]+)'\s*[,)]/g)].map(m => m[1]),
        ...[...code.matchAll(/data-i18n(?:-[a-z-]+)?="([\w.-]+)"/g)].map(m => m[1]),
        ...Object.values(require('../../public/shared/kanban-status').STATUS_I18N_KEYS),
        ...['related', 'references', 'duplicates', 'causes', 'supports', 'contradicts'].map(type => 'kb_rel_' + type),
    ]);
    expect(keys.size).toBeGreaterThan(200);
    expect([...keys].flatMap(key => LANGUAGES.filter(lang => !TRANSLATIONS[lang][key]).map(lang => `${lang} ${key}`))).toEqual([]);
});

test('the page asks the dictionary, and only falls back to its own words', () => {
    const start = page.indexOf('function t(key, fallback)');
    const t = new Function('i18n', `${page.slice(start, page.indexOf('\n        }', start) + 10)}; return t;`)({ t: (key, fallback) => ({ known: '已知' })[key] ?? fallback });
    expect(t('known', 'Known')).toBe('已知');
    expect(t('unknown', 'Unknown')).toBe('Unknown');
});

test('on a phone the last buttons of a card end beside the helper button, and a long form scrolls', () => {
    const phone = page.slice(page.indexOf('@media (max-width: 768px) {\n            .kb-board'));
    expect(phone).toMatch(/body:has\(\.ai-chat-fab\) \.kb-move-bar \{ padding-inline-end:88px; \}/);
    expect(page).toMatch(/body\.app-helper-button \.kb-move-bar \{ padding-inline-end:88px; \}/);
    expect(page).toMatch(/\.kb-new-overlay \{[^}]*overflow-y:auto/);
});

test('the helper window beside the board has no English of its own', () => {
    const widget = fs.readFileSync(path.join(__dirname, '../../public/portal/shared/ai-chat.js'), 'utf8');
    expect(widget.match(/(?:title|aria-label|placeholder)="[A-Za-z][^"]*"/g)).toBeNull();
    expect(widget.match(/\.title = '|setAttribute\('aria-label', (?:'|enabled)/g)).toBeNull();
    const used = [...widget.matchAll(/word\('([a-z_]+)'\)/g)].map(m => m[1]);
    expect(used.length).toBeGreaterThan(6);
    for (const key of [...used, 'ai_chat_title', 'ai_chat_resize_on']) expect(LANGUAGES.filter(l => !TRANSLATIONS[l][key])).toEqual([]);
});

test('no words of the machinery in what the board says', () => {
    for (const l of LANGUAGES) expect(Object.entries(TRANSLATIONS[l]).filter(([key, text]) => /^kb_(label|gate|shots|screenshot)/.test(key) && /L1\/L2|launch-gate|\/api\/|review\/done/i.test(text)).map(([key]) => `${l} ${key}`)).toEqual([]);
});

test('a text keeps its blanks in every language', () => {
    const blanks = text => (text.match(/\{\w+\}/g) || []).sort().join(' ');
    for (const [key, text] of Object.entries(TRANSLATIONS.en).filter(([k]) => /^(kb_|cron_|ai_chat_)/.test(k))) for (const l of LANGUAGES) {
        if (TRANSLATIONS[l][key]) expect(`${l} ${key}: ${blanks(TRANSLATIONS[l][key])}`).toBe(`${l} ${key}: ${blanks(text)}`);
    }
});

test('what the page draws later is translated when it is drawn', () => {
    // data-i18n is only read when the page opens
    const code = page.slice(page.indexOf('<script>\n', page.indexOf('</main>')));
    expect(code.split('\n').filter(line => /<[^>]*data-i18n/.test(line)).map(line => line.trim())).toEqual([]);
});

test('the list of automations reads the fields of a schedule that the server sends', () => {
    const server = fs.readFileSync(path.join(__dirname, '../../kanban.js'), 'utf8');
    const start = server.indexOf('card.schedule = hasSchedule ? {');
    const sent = [...server.slice(start, server.indexOf('} : null;', start)).matchAll(/^\s+(\w+):/gm)].map(m => m[1]);
    expect(sent).toContain('cronExpression');
    const list = page.slice(page.indexOf('grid.innerHTML = filtered.map('), page.indexOf('function switchAutoView('));
    const words = page.slice(page.indexOf('function cronText('), page.indexOf('const TIMEZONES'));
    const read = [...(list + words).matchAll(/schedule\??\.(\w+)/g)].map(m => m[1]);
    expect(read).toEqual(expect.arrayContaining(['nextRunAt', 'enabled', 'timezone']));
    expect(read.filter(name => !sent.includes(name))).toEqual([]);
});

describe('the time of a schedule', () => {
    const code = page.slice(page.indexOf('const CRON_PRESETS'), page.indexOf('const TIMEZONES'));
    const cronText = new Function('t', 'escapeHtml', 'i18n', `${code}; return cronText;`)(key => TRANSLATIONS.zh[key], text => text.replace(/</g, '&lt;'), { lang: 'zh' });
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone, at = Date.UTC(2026, 0, 5, 1);

    test('is in words, anything else as it is, never as HTML', () => {
        const shown = ['0 9 * * *', '0 */4 * * *', '5 8 * * 2', '<b>', null].map(cronExpression => cronText({ cronExpression, timezone: here, nextRunAt: at }));
        expect(shown).toEqual([TRANSLATIONS.zh.kb_cron_daily, TRANSLATIONS.zh.kb_cron_4h, '5 8 * * 2', '&lt;b>', '—']);
        expect(cronText(null)).toBe('—');
        expect((page.match(/\$\{[^}]*cronExpression[^}]*\}/g) || [])).toEqual([]);
    });

    test('names the time zone when the reader has another clock', () => {
        const far = ['Asia/Taipei', 'America/New_York'].find(zone => new Date(at).toLocaleString('en-US', { timeZone: zone }) !== new Date(at).toLocaleString('en-US'));
        const name = { 'Asia/Taipei': '台北標準時間', 'America/New_York': '東部標準時間' }[far];
        expect(cronText({ cronExpression: '0 9 * * *', timezone: far, nextRunAt: at })).toBe(`${TRANSLATIONS.zh.kb_cron_daily} (${name})`);
        expect(cronText({ cronExpression: '0 9 * * *', timezone: 'No/Where<', nextRunAt: at })).toBe(`${TRANSLATIONS.zh.kb_cron_daily} (No/Where&lt;)`);
    });

    test('the open card writes the next run by the clock of the reader, like the list', () => {
        const meta = page.slice(page.indexOf('// Build schedule info for automation cards'), page.indexOf('const reviewerName = '));
        expect(meta).toContain('new Date(sc.nextRunAt).toLocaleString(');
        expect(meta).not.toContain('timeZone');
    });
});

describe('the time zone of a schedule', () => {
    const code = page.slice(page.indexOf('const TIMEZONES'), page.indexOf('let allCards'));
    const make = (zone) => new Function('escapeHtml', 'Intl', `${code}; return { readerZone, zoneOptions };`)(text => text.replace(/</g, '&lt;'), { DateTimeFormat: function (locale, options) {
        if (options) return new Intl.DateTimeFormat(locale, options);
        return { resolvedOptions: () => ({ timeZone: zone }) };
    } });
    const chosen = (html) => html.match(/value="([^"]*)" selected/g);

    test('a new one gets the zone of the reader, or none when the browser does not know it', () => {
        expect(page).toContain("body.schedule = { type: 'recurring', cron, timezone: readerZone() };");
        expect(make('Europe/Berlin').readerZone()).toBe('Europe/Berlin');
        expect(make('Etc/Unknown').readerZone()).toBeUndefined();
        expect(make(undefined).readerZone()).toBeUndefined();
    });

    test('both edit forms offer the zone the schedule has, also one that is not in the list', () => {
        const { zoneOptions } = make('Europe/Berlin');
        expect(chosen(zoneOptions({ timezone: 'Asia/Taipei' }))).toEqual(['value="Asia/Taipei" selected']);
        expect(chosen(zoneOptions({ timezone: 'Asia/Kolkata' }))).toEqual(['value="Asia/Kolkata" selected']);
        expect(zoneOptions({ timezone: 'Asia/Kolkata' })).toContain('value="Europe/Berlin">');
        expect(chosen(zoneOptions(null))).toEqual(['value="Europe/Berlin" selected']);
        expect(chosen(make('Etc/Unknown').zoneOptions(null))).toEqual(['value="Asia/Taipei" selected']);
        expect(page.match(/zoneOptions\(card\.schedule\)/g)).toHaveLength(2);
    });
});
