/**
 * The pages a first-time visitor opens (home, comparison, AI test, guide, enterprise cards,
 * Simulator Manager) say what the product does in everyday words, in every language, and
 * describe OpenClaw the same way everywhere: a separate project that can be connected.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '../../public');
const read = (p) => fs.readFileSync(path.join(PUB, p), 'utf8');
const { TRANSLATIONS: T } = require('./helpers/load-i18n')();
const LANGS = Object.keys(T).filter((l) => l !== 'zh-TW'); // zh-TW: a few overrides on top of zh
const keysIn = (html) => [...new Set([...html.matchAll(/data-i18n(?:-[a-z]+)?="(?:\[html\])?(\w+)"/g)].map((m) => m[1]))];

const landing = read('landing.html');
const compare = read('portal/compare.html');
const arena = read('arena/index.html');
const info = read('portal/info.html');
const features = (() => {
    const from = info.indexOf('id="guide-features"');
    return info.slice(from, info.indexOf('<template id="paused-rental-guides">', from)).replace(/<template[\s\S]*?<\/template>/g, '');
})();
const pages = { landing, compare, arena, features };

const JARGON = /\bRBAC\b|\bOIDC\b|\bOAuth\b|\bE2EE\b|Socket\.IO|AES-256|\bJIT\b|\bWebhook\b|Web Portal|Speak-to|\bBroadcast\b|Transform API|Benchmark|infrastructure platform|基礎設施|基础设施/;

test.each(Object.keys(pages))('%s: no developer terms, in any language', (name) => {
    const keys = keysIn(pages[name]);
    expect(keys.length).toBeGreaterThan(15);
    const bad = [];
    for (const k of keys) for (const l of LANGS) {
        const v = T[l][k];
        if (!v) bad.push(`${l}.${k} missing`);
        else if (JARGON.test(v)) bad.push(`${l}.${k}: ${v}`);
    }
    expect(bad).toEqual([]);
});

test('these pages are translated, not left in English', () => {
    const longEnough = (s) => (s.match(/[A-Za-z]{2,}/g) || []).length >= 4;
    const bad = [];
    for (const html of Object.values(pages)) for (const k of keysIn(html)) {
        if (!longEnough(T.en[k])) continue;
        for (const l of LANGS) if (l !== 'en' && T[l][k] === T.en[k]) bad.push(`${l}.${k}`);
    }
    expect(bad).toEqual([]);
});

describe('OpenClaw is described the same way everywhere', () => {
    const WRONG = /powered by (the )?OpenClaw|powers the OpenClaw|powered by EClawbot\. Bot|OpenClaw (bot )?platform|驅動 ?OpenClaw|驱动 ?OpenClaw|OpenClaw 機器人平台|OpenClaw 机器人平台|以 EClawbot 為基礎/i;

    test('page source', () => {
        for (const f of ['landing.html', 'portal/index.html', 'portal/compare.html', 'portal/shared/footer.js', 'llms.txt']) expect([f, read(f).match(WRONG)]).toEqual([f, null]);
        expect(info.slice(info.indexOf('id="panel-faq"')).match(WRONG)).toBeNull();
    });

    test.each(LANGS)('%s: both answers say it can be connected and agree with each other', (l) => {
        expect(T[l].faq_a_openclaw).toBe(T[l].landing_faq_a3);
        for (const k of ['landing_faq_a3', 'faq_hero_subtitle', 'landing_page_title', 'footer_desc']) expect([k, T[l][k].match(WRONG)]).toEqual([k, null]);
    });
});

test('the home page title follows the chosen language', () => {
    expect(landing).toMatch(/<title data-i18n="landing_page_title">/);
    for (const l of LANGS) expect(T[l].landing_page_title).toMatch(/^EClawbot/);
    expect(T.zh.landing_page_title).toMatch(/[\u4e00-\u9fff]{4}/);
    expect(new Set(LANGS.map((l) => T[l].landing_page_title)).size).toBe(LANGS.length);
});

test('the AI test page links back to the home page, above the heading', () => {
    const link = arena.indexOf('<a href="/" ');
    expect(link).toBeGreaterThan(arena.indexOf('class="arena-container"'));
    expect(link).toBeLessThan(arena.indexOf('<h1'));
    expect(arena.slice(link, link + 400)).toContain('data-i18n="promo_video_secondary_cta"');
});

test('the guide lists all three platforms and a way to get each', () => {
    const row = features.slice(features.indexOf('class="badge-row"'), features.indexOf('guide_features_intro'));
    expect(row).toMatch(/>Android<[\s\S]*>iOS<[\s\S]*guide_features_badge_web/);
    for (const l of LANGS) {
        expect(T[l].guide_features_cta_web).toContain('href="dashboard.html"');
        expect(T[l].guide_features_cta_android).toContain('play.google.com');
        expect(T[l].guide_features_cta_ios).toContain('apps.apple.com');
    }
});

test('the links of the guide follow the chosen language and keep their address', () => {
    // A key that starts with "[html]" is never looked up, so everybody was shown the Chinese line.
    const html = read('portal/info.html');
    expect(html).not.toContain('data-i18n="[html]');
    const href = (s) => (String(s).match(/<a href="([^"]+)"/) || [])[1];
    const lines = [...html.matchAll(/<p class="cta-item" data-i18n="(\w+)"[^>]*>([\s\S]*?)<\/p>/g)];
    expect(lines.length).toBeGreaterThan(20);
    for (const [, k, built] of lines) for (const l of LANGS) expect([l, k, href(T[l][k])]).toEqual([l, k, href(built)]);
});

test('no page says that an official bot can be bought: no plan is sold any more', () => {
    const cost = ['landing_faq_a6', 'faq_a_free', 'cmp_eclaw_cost_desc'];
    const officialBot = /official bot|官方 ?(機器人|机器人|bot)|公式ボット|공식 봇|บอททางการ|bot chính thức|bot (resmi|rasmi)|bot oficial|bot officiel|offizieller Bot|आधिकारिक बॉट|البوت الرسمي|بوتًا رسمي/i;
    for (const l of LANGS) for (const k of cost) expect([l, k, officialBot.test(T[l][k])]).toEqual([l, k, false]);
    for (const p of ['landing.html', 'portal/info.html', 'portal/compare.html']) expect(read(p)).not.toMatch(/dedicated official bot/i);
});

test('the roadmap lines follow the chosen language and keep their links', () => {
    const html = read('portal/roadmap.html');
    expect(html).not.toContain('data-i18n="[html]');
    for (const l of LANGS) {
        expect([l, T[l].roadmap_banner_user_view]).toEqual([l, expect.stringMatching(/<a href="info\.html#guide\/passive-income">[^<]+<\/a>/)]);
        expect(T[l].rm_hermes_done_daemon).toMatch(/SPEC-bridge-refactor\.md<\/a>.*API-bridge-http-daemon\.md<\/a>/);
        expect(T[l].rm_hermes_done_selfcheck).toContain('<code>stuck_prompt</code>');
    }
});

test('the guide page title uses the menu name in the chosen language', () => {
    const js = read('portal/shared/info.js');
    expect(js).toContain('seoTitle(key, meta.title)');
    expect(js).toMatch(/onLanguageChange\(\(\) => \{ if \(seoKey\) updateSeoMeta\(seoKey\); \}\)/);
    for (const k of ['info_tab_quickstart', 'info_tab_guide']) for (const l of LANGS) if (l !== 'en') expect([l, T[l][k]]).not.toEqual([l, T.en[k]]);
});

describe('Simulator Manager page', () => {
    const dir = 'AiHankApps/tools/simulator-manager/';
    const js = read(dir + 'site.js');
    const html = read(dir + 'index.html');
    const copy = vm.runInNewContext(`${js.slice(0, js.indexOf('\n};') + 3)}\ncopy`, {});
    const used = [...new Set([...html.matchAll(/data-sm-i18n="(\w+)"/g)].map((m) => m[1]))];

    test('both languages have every text, and the page starts with the English one', () => {
        for (const k of [...used, 'pageTitle']) for (const l of ['en', 'zh-Hant']) expect([k, l, typeof copy[l][k]]).toEqual([k, l, 'string']);
        for (const k of used) expect(html).toContain(`data-sm-i18n="${k}">${copy.en[k]}<`);
    });

    test('Chinese says 任務, and neither language uses developer terms', () => {
        for (const [k, v] of Object.entries(copy['zh-Hant'])) expect([k, v.match(/\btasks?\b|runtime|marketplace|Quick Start|\bCLI\b|\bPlugin\b|FIFO|暖機|租約|繞道/i)]).toEqual([k, null]);
        for (const [k, v] of Object.entries(copy.en)) expect([k, v.match(/\bFIFO\b|control plane|atomic|telemetry|marketplace|\bCLI\b|\blease\b/i)]).toEqual([k, null]);
    });
});
