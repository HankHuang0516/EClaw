/**
 * The user guide and its picture pages are read by visitors, not by us (12/25 review):
 * no internal rules, deploy notes, code words or English-only records; readable colours;
 * thumbnails that match the page they open; and a hint that promises only what a tap shows.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

jest.mock('pg', () => ({ Pool: jest.fn().mockImplementation(() => ({ query: () => new Promise(() => {}) })) }));

const PUB = path.join(__dirname, '../../public');
const read = (p) => fs.readFileSync(path.join(PUB, p), 'utf8');
const T = (() => {
    const src = read('shared/i18n.js');
    return vm.runInNewContext(`${src.slice(0, src.indexOf('\n};') + 3)}\nTRANSLATIONS`, {});
})();
const LANGS = Object.keys(T).filter((l) => l !== 'zh-TW'); // zh-TW: a few overrides on top of zh
const info = read('portal/info.html');
const panel = (id) => info.slice(info.indexOf(`id="panel-${id}"`), info.indexOf(`<!-- /panel-${id} -->`));
const guide = (id) => { const from = info.indexOf(`id="guide-${id}"`); return info.slice(from, info.indexOf('class="guide-panel', from)); };
const keysIn = (html) => [...new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]))];
const text = (html) => html.slice(html.indexOf('<body')).replace(/<[^>]+>/g, ' ');
const SLIDES = fs.readdirSync(path.join(PUB, 'portal/assets/slides')).filter((f) => /^info-(guide-.+|performance|integration)\.html$/.test(f));

const INSIDE = /DEVICE_SECRET|GITHUBTOKEN|git push|git reset|--no-verify|\.claude|camelCase|requiresScreenshotReview|pre-commit|commander|bridge-auth|Railway|npm (install|run)|DATABASE_URL|TEST_DEVICE|vault|multi-?tenant|多租戶|多租户|fallback|\bTTL\b/i;
const inside = (text) => INSIDE.test(text) || /\bTODO\b/.test(text);

describe('guide topics written for visitors', () => {
    const topics = { boundaries: panel('boundaries'), 'channel-repair': panel('channel-repair').replace(/value="todo"|crl_kind_todo/g, ''), architecture: guide('architecture'), quickstart: guide('quickstart'), structure: guide('structure'), testing: guide('testing'), intent: guide('intent-api-injection'), publisher: guide('publisher') };

    test.each(Object.keys(topics))('%s: no inside words, in any language', (name) => {
        const html = topics[name];
        expect(html.length).toBeGreaterThan(400);
        expect(html.match(INSIDE)).toBeNull();
        expect(html).not.toMatch(/\bTODO\b/);
        const bad = [];
        for (const key of keysIn(html)) for (const lang of LANGS) {
            const text = T[lang][key];
            if (text === undefined) bad.push(`${lang}.${key} missing`);
            else if (inside(text || '')) bad.push(`${lang}.${key}: ${text}`);
        }
        expect(bad).toEqual([]);
    });

    test('the menu keeps every entry, in the same order', () => {
        const tabs = [...info.matchAll(/data-info-tab="([^"]+)"/g)].map((m) => m[1]);
        expect(tabs).toEqual(['quickstart', 'guide', 'advanced', 'channel-plugins', 'faq', 'release-notes', 'boundaries', 'channel-repair', 'point-edit-demo']);
        const side = info.slice(info.indexOf('id="guideSidebarAdv"'), info.indexOf('<div class="guide-content">', info.indexOf('id="guideSidebarAdv"')));
        const entries = [...side.matchAll(/data-guide="([^"]+)"/g)].map((m) => m[1]);
        expect(entries).toEqual(['architecture', 'quickstart', 'structure', 'mission-overview', 'mission-todo', 'mission-list', 'mission-done', 'mission-notes', 'mission-skills', 'mission-soul', 'mission-rules', 'mission-schedule', 'envvars', 'intent-api-injection', 'publisher', 'remotecontrol', 'testing']);
        for (const id of entries) expect(info).toContain(`id="guide-${id}"`);
        // "Learn more" links on the guide's feature cards lead to a topic that exists.
        const links = [...info.matchAll(/href="#(?:advanced|guide|channel-plugins)\/([^"]+)"/g)].map((m) => m[1]);
        expect(links.filter((id) => !info.includes(`data-guide="${id}"`))).toEqual([]);
    });
});

describe('examples and advice in the guide', () => {
    const every = (key) => LANGS.map((lang) => [lang, T[lang][key]]).filter(([, text]) => text);

    test('examples use words, never something that looks like a real ID or secret', () => {
        const looksReal = /[0-9a-f]{4,}-[0-9a-fxX*]{4}-[0-9a-fxX*]{4}|[0-9a-f]+[xX*]{3,}[0-9a-f]|[xX*]{3,}[0-9a-f]{2,}-/i;
        const bad = [];
        for (const lang of LANGS) for (const key of keysIn(info)) if (looksReal.test(T[lang][key] || '')) bad.push(`${lang}.${key}`);
        expect(bad).toEqual([]);
        expect(looksReal.test(info.replace(/<!--[\s\S]*?-->/g, ''))).toBe(false);
        for (const file of SLIDES) expect(`${file} ${looksReal.test(text(read(`portal/assets/slides/${file}`)))}`).toBe(`${file} false`);
        expect(T.zh.guide_usecase_code_example).toContain('Device Secret: 你的 Device Secret');
        // The Copy button fills these two in: a template without them copies nothing useful.
        for (const [lang, words] of every('guide_usecase_copy_template')) expect(`${lang} ${/\{\{DEVICE_ID\}\}[\s\S]*\{\{DEVICE_SECRET\}\}/.test(words)}`).toBe(`${lang} true`);
    });

    test('nobody is told to let a program press Allow', () => {
        const bridge = guide('usecase-bridge');
        // An "[html]" key is never looked up: visitors in other languages were shown the Chinese text.
        expect(bridge).not.toContain('data-i18n="[html]');
        expect(bridge.length).toBeGreaterThan(2000);
        const auto = /Allow all|allowAll|key ?codes?|124\/125|osascript 送|全程無人|無人介入|fully unattended|auto-approve →/i;
        expect(bridge.match(auto)).toBeNull();
        for (const key of keysIn(bridge)) for (const [lang, words] of every(key)) expect(`${lang}.${key} ${auto.test(words)}`).toBe(`${lang}.${key} false`);
        expect(info).not.toContain('--dangerously-skip-permissions');
        expect(T.en.guide_cc_channel_p_cmd_auto_approve).toMatch(/Keep it off/);
        expect(T.zh.guide_cc_channel_p_cmd_auto_approve).toContain('平常請關著');
    });

    test('remote control is described as reading text, the same way in both places', () => {
        expect(T.zh.guide_remote_p_1).toContain('不截圖');
        for (const [lang, words] of every('guide_remote_td_14')) expect(`${lang} ${words}`).not.toMatch(/截圖|截图|screenshot|スクリーンショット|스크린샷|captur|Bildschirmfoto|tangkap|ภาพหน้าจอ|स्क्रीनशॉट/i);
    });

    test('the number of posting platforms is the number the publisher supports', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../article-publisher.js'), 'utf8');
        const list = source.slice(source.indexOf('function getPlatformsStatus()')).split('\n}')[0];
        expect(list.match(/\bid: '/g)).toHaveLength(9);
        const old = /12 ?\+|(over|über|plus de|más de|mais de|أكثر من) 12|12 以上|12개 이상|WordPress|Mastodon/;
        for (const key of ['landing_feat6_desc', 'ent_uc_pub_desc', 'guide_features_card_10_desc', 'guide_features_tbl_10_desc', 'guide_kb_uc_marketing_desc']) for (const [lang, words] of every(key)) expect(`${lang}.${key} ${words}`).not.toMatch(old);
        for (const page of ['landing.html', 'enterprise.html', 'portal/info.html']) expect(`${page} ${/12\+ (platforms|平台)/.test(read(page))}`).toBe(`${page} false`);
    });

    test('the product is called EClawbot wherever a visitor reads it', () => {
        const variant = /(?<![A-Za-z0-9_\-/.@#])(E-Claw|EClaw|Eclaw)(?!bot)(?![A-Za-z0-9_\-/]|\.[a-z])/;
        const read1 = (html) => html.replace(/<(code|pre|script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<div class="(code-block|file-tree)">[\s\S]*?<\/div>|<[^>]+>/g, ' ');
        const bad = [];
        for (const lang of LANGS) for (const key of keysIn(info)) if (variant.test(read1(T[lang][key] || ''))) bad.push(`${lang}.${key}`);
        expect(bad).toEqual([]);
        expect(read1(info).match(variant)).toBeNull();
        for (const file of SLIDES) expect(`${file} ${variant.test(text(read(`portal/assets/slides/${file}`)))}`).toBe(`${file} false`);
    });

    test('no broken emoji codes in the dictionary', () => {
        expect(read('shared/i18n.js').match(/\\U[0-9A-Fa-f]{8}/)).toBeNull();
    });
});

describe('channel repair records', () => {
    const mod = require('../../channel-repair-log')({});
    const { SEED_RECORDS, CHANNELS } = mod._internal;

    test('no plans, and the English text matches the dictionary', () => {
        expect(SEED_RECORDS.map((r) => r.kind)).not.toContain('todo');
        for (const r of SEED_RECORDS) {
            expect(T.en[`crl_rec_${r.key}_title`]).toBe(r.title);
            expect(T.en[`crl_rec_${r.key}_detail`]).toBe(r.detail);
        }
        for (const c of CHANNELS) expect(T.en[`crl_sum_${c.text_key}`]).toBe(c.summary);
    });

    test('every record and channel is shown in the visitor\'s language', () => {
        const missing = [];
        for (const lang of LANGS) {
            for (const r of SEED_RECORDS) for (const part of ['title', 'detail']) if (!T[lang][`crl_rec_${r.key}_${part}`]) missing.push(`${lang} ${r.key} ${part}`);
            for (const c of CHANNELS) if (!T[lang][`crl_sum_${c.text_key}`]) missing.push(`${lang} ${c.text_key}`);
        }
        expect(missing).toEqual([]);
        const js = read('portal/shared/info.js');
        expect(js).toContain("'crl_rec_' + r.text_key + '_' + part");
        expect(js).not.toContain('crl-status');
    });

    test('the API names the text to show for our own records only', async () => {
        const express = require('express');
        const request = require('supertest');
        const pool = mod._internal.pool;
        const row = { id: 1, channel_type: 'codex-eclaw-bridge', kind: 'fix', title: 'Codex reconnects by itself', source: 'seed' };
        pool.query = jest.fn().mockResolvedValueOnce({ rows: [row, { ...row, id: 2, source: 'manual' }] }).mockResolvedValueOnce({ rows: [{ c: 2 }] });
        const app = express();
        app.use('/x', mod.router);
        const { body } = await request(app).get('/x');
        expect(body.records.map((r) => r.text_key)).toEqual(['codex', undefined]);
    });
});

describe('picture pages', () => {

    test('all thirteen are here', () => expect(SLIDES).toHaveLength(13));

    test.each(SLIDES)('%s: plain words', (file) => {
        const html = read(`portal/assets/slides/${file}`);
        const words = text(html);
        expect(words.match(/publicCode|public code|friends_only|vault|\bgate\b|gatekeeper|speakTo|broadcast|\bentity\b|token|Socket|FCM|endpoint|\benv\b|\bdevice\b|rate limit|尹代理|代理人格|Railway|LOBSTER|Mac_F|Demo log|示意事件|₩/i)).toBeNull();
        expect(words.match(/Guide \/|Setup path|Runtime path|Prompt|Evaluation order/i)).toBeNull();
    });

    test('the low-contrast colours are gone', () => {
        for (const file of SLIDES.filter((f) => f.includes('guide'))) {
            const html = read(`portal/assets/slides/${file}`);
            expect(`${file} ${html.match(/\.accent\{background[^}]*\}/)[0]}`).not.toMatch(/var\(--/); // the bright palette
            expect(html).not.toMatch(/font:900 11px Inter,sans-serif;color:#64748b/);
        }
        expect(read('portal/assets/slides/info-guide-mention.html')).toMatch(/\.prompt \.mention\{[^}]*background:#dbeafe;color:#1e3a8a/);
        expect(read('portal/assets/slides/info-performance.html')).not.toMatch(/#7F8C8D/);
        expect(read('portal/assets/slides/info-integration.html')).not.toMatch(/#7F8C8D|#3F51B5 15%/);
    });

    test('thumbnails were redone with the pages and the page asks for the new files', () => {
        const refs = [...info.matchAll(/slides\/(info-(?:guide-[a-z-]+|performance|integration))-thumb\.png\?v=(\d+)/g)];
        expect(refs.map((m) => `${m[1]}.html`).sort()).toEqual([...SLIDES].sort());
        expect(refs.filter((m) => !m[2].startsWith('20261225')).map((m) => m[1])).toEqual([]);
        expect(info).not.toMatch(/性能|Claude Design 簡報/);
    });
});

describe('public agents page', () => {
    const js = read('AiHankApps/shared/agents-constellation.js');
    const H = (() => { const window = {}; vm.runInNewContext(js, { window, Intl, Date, Math, JSON, Object, Array, Number, String, Set, isFinite }); return window.HubAgents; })();

    test('the hint does not promise usage details that the public page never shows', () => {
        expect(H.starHint('hub')).toContain('用量、重設時間、額外符元');
        expect(H.starHint('public')).not.toMatch(/重設時間|額外符元|用量明細/);
        expect(H.starHint('public')).toContain('平均每小時完成幾件');
        expect(H.starHint('public')).toContain('溝通');
    });

    test('the opened details stop below the bar that stays on top', () => {
        const css = read('AiHankApps/shared/agents-constellation.css');
        const bar = +read('AiHankApps/agents/agents.css').match(/\.pa-top\{[^}]*min-height:(\d+)px/)[1];
        expect(+css.match(/\.ag-detail\{[^}]*scroll-margin-top:(\d+)px/)[1]).toBeGreaterThan(bar);
    });
});
