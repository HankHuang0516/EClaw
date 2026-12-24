/**
 * What an anonymous visitor sees on the public EClawbot pages (2026-12-24 review):
 * no dead demo, no DEBUG button, no developer notes, no broken footer links,
 * no smoke-test comments and no third-party character art.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '../../public');
const read = p => fs.readFileSync(path.join(PUB, p), 'utf8');
// Template content is inert: visitors never see it and its iframes never load.
const visible = html => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<template\b[\s\S]*?<\/template>/g, '');

const i18nLines = re => read('shared/i18n.js').split('\n').filter(l => re.test(l)).map(l => l.trim().slice(0, 160));

function loadEntityUtils() {
    const ctx = { window: {}, document: { addEventListener() {} }, console };
    vm.createContext(ctx);
    vm.runInContext(read('portal/shared/entity-utils.js'), ctx);
    return ctx;
}

describe('enterprise page', () => {
    test('the e-commerce demo is paused while its bot does not exist', () => {
        const html = read('enterprise.html');
        expect(html).toContain('<template id="paused-ecommerce-demo">');
        expect(visible(html)).not.toMatch(/ecommerce-demo|\/c\/uwgm9y|mockup-notepages/);
    });
});

describe('share chat page', () => {
    const html = read('portal/share-chat.html');
    test('DEBUG button is hidden unless the URL carries ?debug=1', () => {
        expect(html).toMatch(/<button class="debug-toggle"[^>]* hidden>DEBUG<\/button>/);
        expect(html).toMatch(/get\('debug'\) === '1'\) \{\s*document\.getElementById\('debugToggle'\)\.hidden = false;/);
        expect(html).not.toMatch(/\.debug-toggle \{[^}]*display:/);
    });
});

describe('info and promo pages', () => {
    const info = visible(read('portal/info.html'));
    const promo = visible(read('promo.html'));

    test('footer links work from every page: comparison goes to compare.html, stale changelog is gone', () => {
        const footer = read('portal/shared/footer.js');
        expect(footer).toContain('href="/portal/compare.html"');
        expect(footer).not.toMatch(/info\.html#(compare|release-notes)/);
        expect(footer).not.toMatch(/href="info\.html/);
        expect(read('portal/roadmap.html')).not.toContain('info.html#release-notes');
    });

    test('release notes tab stays hidden and its old link opens the default tab', () => {
        expect(info).toMatch(/data-info-tab="release-notes"[^>]* hidden>/);
        const js = read('portal/shared/info.js');
        expect(js).toMatch(/validTabs\.includes\(hash\) && !isInfoTabHidden\(hash\)/);
        const src = js.match(/function isInfoTabHidden\(target\) \{[\s\S]*?\n\}/)[0];
        const run = tab => vm.runInNewContext(`${src}; isInfoTabHidden('x')`, { document: { querySelector: () => tab } });
        const tab = (hidden, flagged) => ({ hidden, classList: { contains: () => flagged } });
        expect(run(tab(true, false))).toBe(true);
        expect(run(tab(false, false))).toBe(false);
        expect(run(tab(true, true))).toBe(false); // ?demo= tabs unhide themselves later
        expect(run(null)).toBe(false);
    });

    test('no production jargon and no profit promise', () => {
        const others = ['promo-meta.html', 'promo-chat-avatar.html'].map(p => visible(read(p)));
        for (const html of [info, promo, ...others]) {
            expect(html).not.toMatch(/BGM-only|HyperFrames|Concept A|示範影片重做中|changelog 高光|從零到盈利|EClaw daily update/i);
        }
        // Lists only the offending lines: i18n.js is 8 MB.
        expect(i18nLines(/HyperFrames|promo_(video|meta)_note|從零到盈利|From zero to profit/)).toEqual([]);
    });

    test('nothing promises rental income, discounts or refunds while the marketplace is empty', () => {
        const rental = /閒置 bot 賺|被動收入|便宜 30|回收 1–4 個月|自動賠給你|賠給你|儲值 e幣|5 階儲值|時間銀行|guide\/(passive-income|rent-to-use|credit-swap)|data-guide="(passive-income|rent-to-use|credit-swap)"/;
        expect(info).not.toMatch(rental);
        expect(visible(read('portal/roadmap.html'))).not.toMatch(/guide\/passive-income|roadmap_banner_user_view/);
        for (const p of ['landing.html', 'enterprise.html', 'promo.html', 'portal/shared/footer.js', 'portal/shared/public-nav.js', 'portal/shared/nav.js', 'portal/compare.html']) {
            expect(visible(read(p))).not.toMatch(/passive-income|rent-to-use|credit-swap/);
        }
    });

    test('the paused rental texts are still in the files, one template tag each', () => {
        const html = read('portal/info.html');
        for (const id of ['paused-rental-cards', 'paused-rental-menu', 'paused-rental-why', 'paused-rental-guides']) {
            const block = html.match(new RegExp(`<template id="${id}">([\\s\\S]*?)</template>`));
            expect(block && block[1]).toMatch(/data-i18n="(\[html\])?info_/);
            expect(block[1]).not.toContain('<template');
        }
        // every guide that is left still has its menu entry, and the other way round
        const menu = [...info.matchAll(/data-guide="([^"]+)"/g)].map(m => m[1]);
        const missing = menu.filter(id => !info.includes(`id="guide-${id}"`));
        expect(missing).toEqual([]);
    });

    test('footer has both app stores', () => {
        const footer = read('portal/shared/footer.js');
        expect(footer).toContain('href="https://play.google.com/store/apps/details?id=com.hank.clawlive"');
        expect(footer).toContain('href="https://apps.apple.com/app/id6762198865"');
    });

    test('the home page and the page it opens use one name for the benchmark', () => {
        const { TRANSLATIONS } = require('./helpers/load-i18n')();
        for (const [lang, dict] of Object.entries(TRANSLATIONS)) {
            if (lang !== 'zh-TW') expect([lang, dict.landing_arena]).toEqual([lang, dict.arena_badge]);
        }
        expect(i18nLines(/Agent 基準測試/)).toEqual([]);
    });

    test('the 75-second video is embedded once', () => {
        expect(info.match(/embed\/3X7CWVCtYbk/g)).toHaveLength(1);
    });

    test('Chinese copy uses one name for the proxy window', () => {
        expect(info).not.toMatch(/尹代理|代理窗口/);
        expect(i18nLines(/尹代理/)).toEqual([]);
    });
});

describe('landing page', () => {
    test('shows three real app screens that exist on disk', () => {
        const html = read('landing.html');
        const shots = [...html.matchAll(/<figure class="app-shot">\s*<img src="([^"]+)"/g)].map(m => m[1]);
        expect(shots).toHaveLength(3);
        shots.forEach(src => expect(fs.existsSync(path.join(PUB, src))).toBe(true));
    });
});

describe('arena message board', () => {
    const { isArenaTestComment } = require('../../public/shared/arena-comments.js');
    test.each([
        ['E2E-Test-Bot', 'E2E test passed!'],
        ['TestBot-Claude', 'First test run completed!'],
        ['Hank', 'Test run completed.'],
        ['qa test', 'hello'],
    ])('hides smoke-test post by %s', (nickname, text) => {
        expect(isArenaTestComment({ nickname, text })).toBe(true);
    });
    test.each([
        ['Contest King', 'Nice contest'],
        ['Greatest', 'The vision test is hard'],
        ['Tester2000fan', 'I passed 9 of 12'],
        ['小明', '第一次測試就拿到 91 分'],
    ])('keeps real post by %s', (nickname, text) => {
        expect(isArenaTestComment({ nickname, text })).toBe(false);
    });
    test('both arena pages load the helper from a path the server serves', () => {
        // /arena/*.js is not mounted, /shared is.
        for (const p of ['arena/index.html', 'arena/exam.html']) {
            expect(read(p)).toContain('<script src="/shared/arena-comments.js"></script>');
            expect(read(p)).toMatch(/!isArenaTestComment\(c\)/);
        }
    });
});

describe('community sprite art on public pages', () => {
    const ctx = loadEntityUtils();
    test('library sprites are recognised, our own art and uploads are not', () => {
        expect(ctx.isCommunitySpriteAvatar('https://eclawbot.com/api/petdx/luffy-2/sprite.webp')).toBe(true);
        expect(ctx.isCommunitySpriteAvatar('/api/petdx/zoro/avatar.webp')).toBe(true);
        expect(ctx.isCommunitySpriteAvatar('/static/companions/petdx-lobster-default/avatar.png')).toBe(false);
        expect(ctx.isCommunitySpriteAvatar('https://example.com/me.png')).toBe(false);
        expect(ctx.isCommunitySpriteAvatar('\u{1F99E}')).toBe(false);
        expect(ctx.isCommunitySpriteAvatar(null)).toBe(false);
    });

    test('Bot Plaza falls back to the bot emoji', () => {
        const src = read('portal/community.html').match(/function resolveBotAvatar\(row\) \{[\s\S]*?\n    \}/)[0];
        const run = row => vm.runInNewContext(`${src}; resolveBotAvatar(row)`, { row, isCommunitySpriteAvatar: ctx.isCommunitySpriteAvatar });
        const luffy = 'https://eclawbot.com/api/petdx/luffy-2/sprite.webp';
        expect(run({ petdxAvatarUrl: luffy, avatar: '\u{1F99E}' })).toBe('\u{1F99E}');
        expect(run({ petdxAvatarUrl: luffy, avatar: luffy })).toBe('\u{1F916}');
        expect(run({ petdxAvatarUrl: luffy })).toBe('\u{1F916}');
        expect(run({ petdxAvatarUrl: '/static/companions/petdx-lobster-default/avatar.png' })).toMatch(/lobster-default/);
    });

    test.each(['arena/index.html', 'arena/exam.html'])('%s skips library sprites', p => {
        const src = read(p).match(/function lbPublicAvatar\(e\) \{[\s\S]*?\n        \}/)[0];
        const run = e => vm.runInNewContext(`${src}; lbPublicAvatar(e)`, { e, isCommunitySpriteAvatar: ctx.isCommunitySpriteAvatar });
        expect(run({ petdx_avatar_url: 'https://eclawbot.com/api/petdx/zoro/sprite.webp' })).toBeNull();
        expect(run({ petdx_avatar_url: 'https://example.com/me.png' })).toBe('https://example.com/me.png');
        expect(run({})).toBeNull();
    });
});

describe('featured bot of the week', () => {
    test('every entry carries Chinese copy without developer jargon', () => {
        const { entries } = JSON.parse(read('portal/featured-bot/rotation.json'));
        for (const e of entries) {
            for (const k of ['botRole', 'headline', 'story', 'outcome']) expect(e.zh[k]).toMatch(/[一-鿿]/);
            expect(JSON.stringify(e.zh)).not.toMatch(/PR #|locale|fallback|kanban/i);
        }
    });
});

describe('AiHankApps pages', () => {
    test('property guide only claims what the app calculates', () => {
        const html = read('AiHankApps/guides/property/index.html');
        expect(html).not.toMatch(/持有成本|將管理、修繕|年化指標/);
        expect(html).toContain('稅、管理費、修繕、仲介費和空租期都沒有算進去');
        expect(html).toContain('不是複利');
        const { apps } = JSON.parse(read('AiHankApps/app-catalog.json'));
        const desc = apps.find(a => a.name === '房東投報快算').desc;
        expect(desc).not.toContain('年化');
        expect(read('AiHankApps/index.html')).toContain(desc);
        expect(read('AiHankApps/app-catalog.js')).toContain(desc);
    });

    test('ant kingdom guide shows a game picture that exists', () => {
        const html = read('AiHankApps/guides/anthill/index.html');
        const src = html.match(/<section class="section" id="gallery">[\s\S]*?<img src="([^"]+)"/)[1];
        expect(fs.existsSync(path.join(PUB, 'AiHankApps/guides/anthill', src))).toBe(true);
    });

    test('privacy page has no operator jargon', () => {
        expect(read('AiHankApps/privacy/index.html')).not.toMatch(/macOS|鑰匙圈|私有本機目錄|快照/);
    });
});
