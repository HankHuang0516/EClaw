/**
 * The shared free bot has been retired and GET /api/official-borrow/free-bots is empty, but the
 * home page, the guide, the comparison and the onboarding still promised one, or "your first AI
 * conversation in 3 minutes" (2026-12-25). Signing up is free; to chat you connect your own bot.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '../../public');
const read = p => fs.readFileSync(path.join(PUB, p), 'utf8');
const { TRANSLATIONS } = require('./helpers/load-i18n')();
const LANGS = Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW');

// "a free / shared / official bot is there for you", or "start chatting in 3 minutes"
const CLAIM = {
    en: /\bfree (official |shared )?bots?\b|shared bots?\b(?! channels)|free (and|or) official|paid and free|default "official bot"|using the official bot|bot rental.{0,20}\bfree\b|\b(create|make) (one|your own)[^.!?]{0,12}\bfree\b|in 3 min/i,
    zh: /免費(版)?的?(官方)?(共[享用])?(版)?\s?(機器人|bot)|免費(與|或)官方|共[享用]機器人|官方 ?bot 租用.{0,10}免費|官方 ?bot」(是|快速)|繼續使用官方|免費建立|自己的 — 免費|3 ?分鐘內/i,
    'zh-CN': /免费(版)?的?(官方)?(共[享用])?(版)?\s?(机器人|bot)|免费(与|或)官方|共[享用]机器人|官方 ?bot 租用.{0,10}免费|官方 ?bot”是|继续使用官方|免费创建|自己的 — 免费|3 ?分钟内/i,
    ja: /無料の?(公式)? ?(ボット|bot)|共有ボット|「公式 ?bot」は|公式 ?bot ?をそのまま|公式 ?bot ?レンタル.{0,6}無料|無料で(作成|作り)|3 ?分で最初/i,
    ko: /무료 (공식 )?(봇|bot)|공유 봇|공식 ?bot'은|공식 ?bot을 그대로|공식 ?bot 렌탈.{0,6}무료|무료로 만들|3분 안에/i,
    th: /(บอท|bot)\s?(ทางการ)?(แบบ)?ฟรี|bot ทางการฟรี|บอทแบบแชร์|บอทแบบชำระเงินและฟรี|สร้าง(หนึ่งรายการฟรี| bot ของคุณเอง — ฟรี)|ภายใน 3 นาที/i,
    vi: /bot (chính thức )?miễn phí|bot trả phí và miễn phí|bot dùng chung|tạo miễn phí|của riêng bạn — miễn phí|trong 3 phút/i,
    id: /\bbot (resmi )?gratis|bot berbayar dan gratis|(?<!\+ )bot bersama|"bot resmi" bawaan|menggunakan bot resmi|buat gratis|sendiri — gratis|dalam 3 menit/i,
    fr: /(bots?|robots) (officiel )?gratuits?|payants et gratuits|robots gratuits|bots partagés|bot officiel" par défaut|utiliser le bot officiel|créez-en un gratuitement|le vôtre — c'est gratuit|bot officiel \(essai gratuit|en 3 minutes/i,
    es: /bots? (oficial )?(gratuitos?|gratis)|de pago y gratis|bots compartidos|"bot oficial" de|usando el bot oficial|crea uno gratis|el tuyo — ¡es gratis|bot oficial \(prueba gratis|en 3 minutos/i,
    de: /kostenlose[rns]* (offizielle[rn]? )?bots?|kostenlose und offizielle|geteilten bots|"offizielle bot"|den offiziellen bot weiter|erstellen sie kostenlos|eigenen — kostenlos|in 3 minuten/i,
    pt: /bots? (oficial )?gr[áa]tis|bots compartilhados|crie de graça|crie o seu, é grátis|em 3 minutos/i,
    ms: /bot (rasmi )?percuma|bot berbayar dan percuma|(?<!\+ )bot dikongsi|"bot rasmi" lalai|menggunakan bot rasmi|cipta satu secara percuma|sendiri — percuma|bot rasmi \(percubaan percuma|masa 3 minit/i,
    hi: /(मुफ़्त|मुफ्त) (आधिकारिक )?(बॉट|bot)|मुफ्त और आधिकारिक|साझा बॉट|paid और free bot|अपना बनाएं — मुफ्त|3 मिनट में/i,
    ar: /البوت الرسمي المجاني|بوت مجاني|البوتات المجانية|المدفوعة والمجانية|روبوتات مشتركة|واحداً مجاناً|بوتك الخاص — مجان|في 3 دقائق/i,
};

// Texts that may name one, and why.
const ALLOWED = [
    [/^chat_free_bot_retired$/, 'tells the people who still have it that it no longer answers'],
    [/^(onboarding_track1_|wizard_q1_opt_free_|wizard_target_track1_|dash_empty_free_btn$)/, 'on the page only while the server lists a free bot'],
    [/^borrow_/, 'the official bot card of the dashboard, which says that none is available'],
    [/^settings_cancel_desc$/, 'wording of the paid plan, the owner decides'],
    [/^admin_/, 'counters for administrators'],
    [/^rn_/, 'release notes: what was true at the time'],
];
const allowed = key => ALLOWED.some(([re]) => re.test(key));

// "EClawbot gratis" is about us and "Free Bot API" about Telegram; neither is a free bot.
const words = text => text.replace(/<[^>]+>/g, ' ').replace(/EClawbot/g, 'EClaw').replace(/bot api|api bot/gi, 'API');
const claims = (lang, text) => CLAIM[lang].test(words(text)) || CLAIM.en.test(words(text)); // some texts are still in English

test('no language offers a free or shared bot, or a chat within 3 minutes', () => {
    const bad = LANGS.flatMap(lang => Object.entries(TRANSLATIONS[lang])
        .filter(([key, text]) => !allowed(key) && claims(lang, text))
        .map(([key, text]) => `${lang}.${key}: ${text.slice(0, 120)}`));
    expect(bad).toEqual([]);
});

test('every language says it the same way: signing up is free, connect your own bot', () => {
    const KEYS = ['landing_faq_a6', 'qs_cta_text', 'faq_a_free', 'cmp_eclaw_cost_desc', 'sc_cta_create_bot'];
    for (const lang of LANGS) {
        for (const key of KEYS) expect([lang, key, lang !== 'en' && TRANSLATIONS[lang][key] === TRANSLATIONS.en[key]]).toEqual([lang, key, false]);
    }
    for (const key of KEYS) {
        expect(TRANSLATIONS.zh[key]).toMatch(/註冊免費，接上你自己的機器人/);
        expect(TRANSLATIONS['zh-CN'][key]).toMatch(/注册免费，接上你自己的机器人/);
    }
});

test('no public page or script says it either', () => {
    const files = dir => fs.readdirSync(path.join(PUB, dir), { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'admin' || e.name === 'AiHankApps' ? [] : files(p);
        return /\.(html|js|json|txt)$/.test(e.name) && !/^(admin\.html|i18n\.js)$/.test(e.name) ? [p] : [];
    });
    const list = files('.');
    expect(list.length).toBeGreaterThan(60);
    const bad = [];
    for (const p of list) {
        // Comments are not shown, templates are put away, and texts with a key were checked above.
        const text = read(p).replace(/<!--[\s\S]*?-->/g, '').replace(/<template\b[\s\S]*?<\/template>/g, '')
            .replace(/^\s*(\/\/|\*|\/\*).*$|console\.\w+\(.*$/gm, '')
            .replace(/<(\w+)\b[^>]*data-i18n="([^"]+)"[^>]*>[\s\S]*?<\/\1>/g, (all, _tag, key) => (allowed(key) ? '' : all));
        text.split('\n').forEach(line => {
            const inScript = (line.match(/'([a-z0-9_]+)'/g) || []).some(key => allowed(key.slice(1, -1)));
            if (!inScript && claims('zh', line)) bad.push(`${p}: ${line.trim().slice(0, 160)}`);
        });
    }
    expect(bad).toEqual([]);
});

test('the support assistant is told that there is no free bot', () => {
    const prompt = fs.readFileSync(path.join(PUB, '../anthropic-client.js'), 'utf8');
    expect(prompt).not.toMatch(/including the free official bot/);
    expect(prompt).toContain('no shared free bot is available any more');
});

describe('onboarding page', () => {
    const html = read('portal/onboarding.html');
    const guide = id => {
        const info = read('portal/info.html');
        const from = info.indexOf(`id="guide-${id}"`);
        const to = info.indexOf('class="guide-panel"', from);
        return info.slice(from, to < 0 ? undefined : to);
    };

    test('one promise about time: the preview takes 30 seconds', () => {
        expect(html).not.toMatch(/5[- ]min/i);
        for (const lang of LANGS) {
            const texts = Object.entries(TRANSLATIONS[lang]).filter(([key]) => /^onboarding_(quickwin|demo|progress|track[345])_/.test(key));
            for (const [key, text] of texts) expect([lang, key, /\d+ ?(min|分|분|นาที|phút|menit|मिनट|دقائق|دقيقة)/i.test(text)]).toEqual([lang, key, false]);
            for (const key of ['onboarding_quickwin_badge', 'onboarding_quickwin_eta_sub', 'onboarding_quickwin_run']) expect(TRANSLATIONS[lang][key]).toContain('30');
        }
    });

    test('the three ways to connect a bot say who they are for, what to have ready and how many steps', () => {
        for (const [track, id] of [[3, 'openclaw-channel'], [4, 'claude-code-channel'], [5, 'hermes-channel']]) {
            const steps = guide(id).match(/<h3 class="step-heading"/g).length;
            const key = `onboarding_track${track}_fit`;
            expect(html).toContain(`data-i18n="${key}">${TRANSLATIONS.en[key]}<`);
            for (const lang of LANGS) {
                const text = TRANSLATIONS[lang][key];
                expect([lang, key, typeof text, lang !== 'en' && text === TRANSLATIONS.en[key]]).toEqual([lang, key, 'string', false]);
                expect([lang, key, (text.match(/\d+/g) || []).map(Number)]).toEqual([lang, key, [steps]]); // the guide changes, this changes
            }
        }
    });

    test('the example answer is a post, not an outline that offers a free bot', () => {
        for (const lang of LANGS) expect(TRANSLATIONS[lang].onboarding_demo_result_content).not.toMatch(/CTA|→/);
        expect(html).toContain(TRANSLATIONS.en.onboarding_demo_result_content);
    });
});
