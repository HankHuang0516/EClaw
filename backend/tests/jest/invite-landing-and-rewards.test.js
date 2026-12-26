/**
 * What a person sees who follows a friend's link (2026-12-26): the reward texts match what the code pays,
 * an invited visitor lands on "Register", a chat link that points to nobody says so.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const loadI18n = require('./helpers/load-i18n');

const BACKEND = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(BACKEND, p), 'utf8');
const server = read('index.js');
const { TRANSLATIONS } = loadI18n();
const LANGS = Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW');
const between = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));

describe('invite rewards', () => {
    const paid = name => Number(server.match(new RegExp(`const ${name} = (\\d+) \\* 1000;`))[1]);
    const inviter = paid('INVITER_REWARD_MLI');
    const friend = paid('INVITEE_REWARD_MLI');
    const amounts = s => (s.match(/\d+/g) || []).map(Number);

    test.each(LANGS)('%s promises what is paid', lang => {
        const t = TRANSLATIONS[lang];
        for (const key of ['invite_banner_desc_suffix', 'invite_toast_welcome']) expect([key, amounts(t[key])]).toEqual([key, [inviter, friend]]);
        // The public bot page and the login page talk to the friend.
        expect(amounts(t.pubpage_invite_cta_desc)).toEqual([friend, inviter]);
        expect(amounts(t.pubpage_invite_cta_button)).toEqual([friend]);
        expect(amounts(t.login_reason_invite)).toEqual([friend]);
        expect(amounts(t.pubpage_invite_cta_desc_plain + t.pubpage_invite_cta_button_plain)).toEqual([]);
    });
    test('the public bot page promises e-coin only with an invite code', () => {
        const cta = vm.runInNewContext('(' + between(server, 'function buildPublicPageInviteCta(', '\n}\n') + '\n})');
        expect(cta('ABC234')).toMatch(/href="\/invite\/ABC234\?source=profile"[^>]*data-i18n="pubpage_invite_cta_button">/);
        expect(cta('ABC234')).toContain('data-i18n="pubpage_invite_cta_desc">');
        expect(cta(null)).toMatch(/href="\/portal\/invite\.html\?source=profile"[^>]*data-i18n="pubpage_invite_cta_button_plain">Get started</);
        expect(cta(null)).not.toMatch(/e-coin|\b(100|500)\b/);
    });
    test('the texts in the pages say the same', () => {
        expect(server + read('public/portal/dashboard.html')).not.toMatch(/both (sides |of you )?earn 500|both of you 500|claim 500/);
    });
});

describe('invited visitor on the login page', () => {
    const html = read('public/portal/index.html');
    const landing = (address, reason = 'no_token') => {
        const search = `?authReason=${reason}&return_to=${encodeURIComponent(address)}`;
        return vm.runInNewContext(between(html, 'let termsAccepted = false;', '// Portal pages login may go back to') + '; invited', { window: { location: { search } }, URLSearchParams });
    };
    test('only a friend\'s code counts as an invitation', () => {
        expect(landing('/portal/invite.html?redeem=ABCD23')).toBe(true);
        expect(landing('/portal/invite.html?source=profile&redeem=ABCD23')).toBe(true);
        expect(landing('/portal/invite.html')).toBe(false);
        expect(landing('/portal/invite.html?redeem=')).toBe(false);
        expect(landing('/portal/chat.html?redeem=ABCD23')).toBe(false);
        expect(landing('/portal/invite.html?redeem=ABCD23', 'token_expired')).toBe(false); // a member whose session ran out
    });
    test('no account without accepting the terms', () => {
        const form = between(html, 'id="registerForm"', '</form>');
        expect(form).not.toMatch(/onclick="do(Google|Facebook)Login\(\)"/);
        expect(form.match(/onclick="withTerms\(do(Google|Facebook)Login\)"/g)).toHaveLength(2);
        const submit = between(html, 'async function doRegister()', 'async function doForgot()');
        expect(submit.indexOf('if (!termsAccepted) return withTerms(doRegister);')).toBeGreaterThan(0);
        expect(submit.indexOf('if (!termsAccepted)')).toBeLessThan(submit.indexOf('/api/auth/register'));
    });
    test('the code is forgotten once it is redeemed or refused, not before', () => {
        const page = read('public/portal/invite.html');
        const src = between(page, 'function translateRedeemError(', 'function ecoinFromMli(') + between(page, 'async function redeemCode()', '// ── ');
        const run = async apiCall => {
            const removed = [], said = [];
            const ctx = {
                apiCall, tt: (key, fallback) => fallback, showToast: msg => said.push(msg), loadStats() {}, formatEcoin: String, ecoinFromMli: () => 100,
                document: { getElementById: () => ({ value: 'ABCD23' }) }, localStorage: { setItem() {}, removeItem: key => removed.push(key) },
            };
            vm.createContext(ctx);
            vm.runInContext(between(src, 'function translateRedeemError(', 'async function redeemCode()') + between(page, 'async function redeemCode()', 'function forgetInviteCode()') + between(page, 'function forgetInviteCode()', '\n        }\n') + '\n}', ctx);
            await vm.runInContext('redeemCode()', ctx);
            return [removed, said];
        };
        const refuse = message => async () => { throw new Error(message); };
        return Promise.all([
            expect(run(async () => ({ success: true, wallet_rewards: { status: 'credited' } })).then(r => r[0])).resolves.toEqual(['pendingInviteCode']),
            expect(run(refuse('Invite code already used'))).resolves.toEqual([['pendingInviteCode'], ['This code has already been used.']]),
            expect(run(refuse('Failed to fetch'))).resolves.toEqual([[], ['Failed to fetch']]),
        ]);
    });
    test('every refusal of the server has a translated text', () => {
        const route = between(server, "app.post('/api/invite/redeem'", '// Step 2:');
        const map = between(read('public/portal/invite.html'), 'function translateRedeemError(', 'return map[code]');
        const refusals = [...route.matchAll(/return \{ error: '([^']+)'/g)].map(m => m[1]);
        expect(refusals).toHaveLength(3);
        for (const message of refusals) expect(map).toContain(`'${message}':`);
    });
});

describe('a chat link that points to nobody', () => {
    const html = read('public/portal/share-chat.html');
    test('one sentence instead of an empty chat', () => {
        expect(html).toMatch(/if \(resp\.status === 404\) \{[\s\S]{0,120}showDeadLink\(\);/);
        expect(html).toMatch(/targetCode\.length < 4\) \{\s*dbg\([^\n]*\n\s*showDeadLink\(\);/);
        const hidden = html.match(/([^\n]*)\{ display: none !important; \}/)[1];
        for (const part of ['.entity-header', '.share-meta', '.input-bar']) expect(hidden).toContain('.link-dead ' + part);
        expect(TRANSLATIONS.zh.sc_entity_not_found).toBe('這個聊天連結已經失效，請跟給你連結的人再要一次');
        for (const lang of LANGS.filter(l => l !== 'en')) expect([lang, TRANSLATIONS[lang].sc_entity_not_found === TRANSLATIONS.en.sc_entity_not_found]).toEqual([lang, false]);
    });
});

describe('the case study and "How EClawbot is used"', () => {
    const story = JSON.parse(read('public/portal/stories/cases/hank-multi-bot-stack.json'));
    const about = read('public/portal/about-founder.html');
    const pairs = node => (node && typeof node === 'object' ? [...(node.key ? [node] : []), ...Object.values(node).flatMap(pairs)] : []);

    test('every text of these pages exists in every language, and the fallback is the English text', () => {
        const index = JSON.parse(read('public/portal/stories/cases/index.json'));
        const inHtml = [about, read('public/portal/stories/index.html'), read('public/portal/stories/case.html')]
            .flatMap(html => [...html.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]));
        const keys = [...inHtml, 'info_tab_about_founder', 'about_use_copied', 'about_use_copy_failed', 'stories_case_read', 'stories_load_failed',
            ...pairs(story).map(t => t.key), ...index.cases.flatMap(c => [c.titleKey, c.summaryKey])];
        for (const lang of LANGS) for (const key of keys) expect([lang, key, typeof TRANSLATIONS[lang][key]]).toEqual([lang, key, 'string']);
        for (const { key, text } of pairs(story)) expect([key, text]).toEqual([key, TRANSLATIONS.en[key]]);
        for (const page of ['index', 'case']) expect(read(`public/portal/stories/${page}.html`)).toContain('href="/" data-i18n="stories_back_home"');
    });
    test('six assistants are announced and six are listed', () => {
        expect(story.sections[0].cards).toHaveLength(6);
    });
    test('nobody writes words, beliefs or a life story for Hank', () => {
        const seen = html => html.replace(/<(script|style)[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]+>/g, ' ');
        const texts = [seen(about), ...LANGS.flatMap(lang => Object.entries(TRANSLATIONS[lang]).filter(([key]) => /^(about_|info_tab_about|stories_)/.test(key)).map(([, text]) => text)),
            ...pairs(story).map(t => t.text)];
        for (const text of texts) {
            expect(text).not.toMatch(/\bHank\b|founder|創辦人|创办人|\bdraft\b/i);
            expect(text).not.toMatch(/(?<!\p{L})I(['’](m|ve|d))?\s/u);
        }
        expect(Object.keys(story)).toEqual(['slug', 'title', 'summary', 'publishedAt', 'sections', 'links']); // no quote, no metrics
    });
});

describe('pages that need a login or name a destination', () => {
    test('the companion browser sends signed-out visitors to log in and names itself there', async () => {
        const html = read('public/portal/petdx-browser.html');
        expect(html).not.toMatch(/憑證|<code>\?deviceId|開發模式/);
        expect(html).toMatch(/if \(loginReason\) \{[\s\S]{0,120}location\.replace\(loginPageUrl\(loginReason\)\);\s*return;/);
        expect(html.indexOf('/portal/shared/api.js')).toBeGreaterThan(0);
        expect(read('public/portal/index.html')).toContain("'petdx-browser': 'nav_companion'");
        const src = between(html, 'async function bootstrapCookieSession()', '(async function init()');
        const boot = (status, body = {}, stored = {}) => vm.runInNewContext(src + '; bootstrapCookieSession()', {
            URLSearchParams, location: { search: '' }, localStorage: { getItem: k => stored[k] || null, setItem() {} },
            fetch: async () => ({ ok: status === 200, status, json: async () => body }),
        });
        expect(await boot(401, { reason: 'token_expired' })).toBe('token_expired');
        expect(await boot(401)).toBe('no_token');
        expect(await boot(503)).toBeNull(); // the server is restarting: that is not a sign-out
        expect(await boot(200, { success: true, user: { deviceId: 'd', deviceSecret: 's' } })).toBeNull();
        expect(await boot(401, {}, { eclaw_device_id: 'd', eclaw_device_secret: 's' })).toBeNull();
    });
    test('a guide calls a link "website" only when it opens one', () => {
        const guides = path.join(BACKEND, 'public/AiHankApps/guides');
        for (const name of fs.readdirSync(guides).filter(n => fs.existsSync(path.join(guides, n, 'index.html')))) {
            for (const [, href, label] of fs.readFileSync(path.join(guides, name, 'index.html'), 'utf8').matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)) {
                if (/網站/.test(label)) expect([name, href]).toEqual([name, expect.not.stringMatching(/support/)]);
            }
        }
        const dir = path.join(guides, 'anthill/i18n');
        for (const f of fs.readdirSync(dir)) expect([f, /"遊戲支援 ↗":"[^"]+"/.test(fs.readFileSync(path.join(dir, f), 'utf8'))]).toEqual([f, true]);
    });
});
