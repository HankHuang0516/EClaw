'use strict';
/** /arena in the visitor's own language, also while an exam is being created, when it fails, and after the wait; the description of a test under its title. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '../../public');
const html = fs.readFileSync(path.join(PUB, 'arena/index.html'), 'utf8');
const script = html.slice(html.indexOf('async function createExam()'), html.indexOf('// Check cooldown on page load'));
const i18nSource = fs.readFileSync(path.join(PUB, 'shared/i18n.js'), 'utf8');
const TRANSLATIONS = vm.runInNewContext(i18nSource.slice(0, i18nSource.indexOf('// TRANSLATIONS[\'zh-TW\']')) + '; TRANSLATIONS');

function page(answer) {
    const els = {};
    const seen = [], toasts = [], ticks = [];
    const el = id => els[id] || (els[id] = { style: {}, disabled: false, set textContent(v) { this.text = v; if (id === 'btnGenerate') seen.push(v); }, get textContent() { return this.text; } });
    const box = {
        API: '', document: { getElementById: el }, window: { location: {} }, i18n: { t: key => TRANSLATIONS.zh[key] },
        fetch: async () => ({ json: async () => answer() }), showToast: (...a) => toasts.push(a),
        setInterval: fn => ticks.push(fn), clearInterval: () => {},
    };
    vm.runInNewContext(script + '; this.create = createExam;', box);
    return { box, btn: el('btnGenerate'), bar: el('cooldownBar'), seen, toasts, ticks };
}

test('a failed exam says so in plain words and gives the same button back', async () => {
    for (const answer of [() => ({ success: false, error: 'db_down' }), () => { throw new Error('Failed to fetch'); }]) {
        const p = page(answer);
        await p.box.create();
        expect(p.seen).toEqual(['正在產生考試…', '🎯 產生模擬考試']);
        expect(p.toasts).toEqual([['考試沒有產生成功，請再按一次。', 'error']]);
        expect(p.btn.disabled).toBe(false);
    }
});

test('while there is a wait the button stays off; it comes back in the same words when the time is up', async () => {
    const p = page(() => ({ success: false, error: 'cooldown', remainingSec: 1 }));
    await p.box.create();
    expect([p.btn.disabled, p.bar.style.display, p.toasts]).toEqual([true, 'block', []]);
    p.ticks[0]();
    expect([p.btn.disabled, p.bar.style.display, p.btn.textContent]).toEqual([false, 'none', '🎯 產生模擬考試']);
});

test('no English is written into the page by script, and every language has the words', () => {
    expect(html).not.toMatch(/Creating\.\.\.|'Error: |No entries yet|Failed to load|textContent = 'Start Evaluation'/);
    const languages = Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW');
    expect(languages).toHaveLength(15);
    for (const key of ['arena_generate', 'arena_generating', 'arena_generate_failed', 'arena_load_failed', 'arena_lb_empty']) {
        const words = languages.map(l => TRANSLATIONS[l][key]);
        expect(words.filter(Boolean)).toHaveLength(15);
        if (key !== 'arena_generate') expect(new Set(words).size).toBe(15);
    }
});

test('the description of a test gets a full row under the title', () => {
    expect(html).toMatch(/\.test-item \{\s*display: flex; flex-wrap: wrap;/);
    expect(html).toMatch(/\.test-detail \{ display: none; width: 100%; \}/);
});
