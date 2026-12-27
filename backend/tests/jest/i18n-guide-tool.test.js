/**
 * scripts/i18n-guide.js writes translated guide pages into i18n.js. A mistake there reaches every reader of
 * that language, so it must refuse broken texts and touch nothing but the texts it was given.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { pagesOf, untranslated, parseLines, checkText, writeTexts } = require('../../scripts/i18n-guide');

describe('which texts are left', () => {
    const html = `
        <button class="info-tab" data-info-tab="faq">FAQ</button>
        <button class="info-tab" data-info-tab="old" data-i18n="tab_old" hidden>Old</button>
        <div class="info-panel" id="panel-guide"><i data-i18n="a"></i>
          <!-- <div class="guide-panel" id="guide-closed"><i data-i18n="closed"></i></div> -->
          <div class="guide-panel" id="guide-one"><i data-i18n="b" data-i18n-title="c"></i></div></div>
        <div class="info-panel" id="panel-old"><div class="guide-panel" id="guide-under-old"><i data-i18n="d"></i></div></div>`;

    test('pages nobody can open are left out', () => {
        expect(pagesOf(html).map(p => [p.id, p.keys])).toEqual([['panel-guide', ['a']], ['guide-one', ['b', 'c']]]);
    });

    test('the real guide has its pages', () => {
        const pages = pagesOf(fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8'));
        expect(pages.map(p => p.id)).toEqual(expect.arrayContaining(['panel-quickstart', 'guide-features', 'panel-faq', 'guide-mission-overview']));
        expect(pages.map(p => p.id)).not.toContain('panel-release-notes');
    });

    test('a short word counts when the other languages translate it', () => {
        const T = { en: { all: 'All', api: 'API', code: '<code>GET /users</code>', page: 'Open the page' }, pt: { all: 'All', api: 'API', code: '<code>GET /users</code>' } };
        for (const l of ['zh', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es']) T[l] = { all: `${l}!`, api: 'API' };
        expect(['all', 'api', 'code', 'page'].filter(k => untranslated(T, 'pt', k))).toEqual(['all', 'page']);
    });
});

describe('what may be written', () => {
    const en = 'Open <a href="settings.html">Settings</a>, run <code>npm start</code> and wait {n} of 1,000 seconds';
    test.each([
        ['a good text', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 1.000 segundos', 0, 0],
        ['a changed link', 'Abra <a href="config.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 1.000 segundos', 1, 0],
        ['translated code', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm iniciar</code> e espere {n} de 1.000 segundos', 1, 0],
        ['a lost placeholder', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere 1.000 segundos', 1, 0],
        ['another number', 'Abra <a href="settings.html">Configurações</a>, rode <code>npm start</code> e espere {n} de 100 segundos', 0, 1],
    ])('%s', (_, text, errors, warnings) => {
        const result = checkText(en, text);
        expect([result.errors.length, result.warnings.length]).toEqual([errors, warnings]);
    });
    test('an unknown key and an empty text are refused', () => {
        expect(checkText(undefined, 'x').errors).toHaveLength(1);
        expect(checkText('Hello', ' ').errors).toHaveLength(1);
    });
});

describe('writing', () => {
    const source = 'const TRANSLATIONS = {\n    en: {\n        "a": "One {n}",\n        "b": "Two",\n    },\n    "pt-BR": {\n        "a": "One {n}",\n        "a": "One {n}",\n    },\n};\nconst I18n = 1;\n';
    const read = (s) => new Function(`${s}; return TRANSLATIONS;`)();

    test('changes one language, every copy of a key, and adds missing ones', () => {
        const T = read(writeTexts(source, 'pt-BR', { a: 'Um "{n}" }', b: 'Dois' }));
        expect(T['pt-BR']).toEqual({ a: 'Um "{n}" }', b: 'Dois' });
        expect(T.en).toEqual({ a: 'One {n}', b: 'Two' });
    });
    test('an unknown language is refused', () => expect(() => writeTexts(source, 'xx', { a: 'b' })).toThrow('no such language'));
});

test('"key = text" lines keep an = in the text and skip headings', () => {
    expect(parseLines('## page\r\na = x = y\r\n\r\nb = <a href="z">z</a>')).toEqual({ a: 'x = y', b: '<a href="z">z</a>' });
});

// ── No hardcoded Chinese on the Codex Channel guide page (board #1175) ────────
// The page's Chinese must live in i18n.js behind a data-i18n key (or data-i18n-alt
// for an image alt), so switching language never shows Chinese. Code blocks and
// <code>/<pre> are never translated (see docs/i18n-guide.md) and are excluded.
describe('Codex Channel guide page has no hardcoded Chinese', () => {
    const loadI18n = require('./helpers/load-i18n');
    const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'pt', 'ms', 'hi', 'ar'];
    const HAN = /[\u3400-\u9fff]/;
    const html = fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8');
    const { TRANSLATIONS } = loadI18n();

    // Chinese text is covered when it sits inside an element carrying data-i18n*.
    // Code blocks and <code>/<pre> hold code and are excluded, not translated.
    function uncoveredChinese(panelHtml) {
        const clean = panelHtml
            .replace(/<div class="code-block">[\s\S]*?<\/div>/g, m => ' '.repeat(m.length))
            .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, m => ' '.repeat(m.length))
            .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, m => ' '.repeat(m.length));
        const tokens = clean.split(/(<[^>]+>)/);
        const stack = [];
        const uncovered = [];
        for (const tok of tokens) {
            if (!tok) continue;
            if (tok.startsWith('<')) {
                if (tok.startsWith('</')) { stack.pop(); continue; }
                if (tok.startsWith('<!--') || tok.endsWith('/>')) continue;
                stack.push({ covered: /data-i18n/.test(tok) });
            } else if (HAN.test(tok) && !stack.some(el => el.covered)) {
                uncovered.push(tok.trim());
            }
        }
        return uncovered;
    }

    function panelHtml(id) {
        const start = html.indexOf(`id="${id}"`);
        const open = html.lastIndexOf('<div', start);
        let depth = 0;
        const re = /<(\/?)div\b[^>]*>/g;
        re.lastIndex = open;
        let m;
        while ((m = re.exec(html))) {
            depth += m[1] ? -1 : 1;
            if (depth === 0) return html.slice(open, re.lastIndex);
        }
        throw new Error(`panel ${id} not closed`);
    }

    test('Codex Channel page: no Chinese outside data-i18n elements and code blocks', () => {
        expect(uncoveredChinese(panelHtml('guide-codex-channel'))).toEqual([]);
    });

    // Commands are shown as they are in every language, so they must not carry Chinese either.
    test('Codex Channel page: no Chinese inside code blocks', () => {
        const blocks = panelHtml('guide-codex-channel').match(/<div class="code-block">[\s\S]*?<\/div>/g) || [];
        expect(blocks.length).toBeGreaterThan(0);
        expect(blocks.filter(b => HAN.test(b))).toEqual([]);
    });

    // Arabic reads right to left, commands do not: "-H" and "\\" would jump to the wrong side.
    test('code blocks stay left to right on Arabic pages', () => {
        const css = fs.readFileSync(path.join(__dirname, '../../public/portal/shared/style.css'), 'utf8');
        const rule = css.match(/\[dir="rtl"\] :is\(pre, \.code-block, code[^{]*\{([^}]*)\}/);
        expect(rule).not.toBeNull();
        expect(rule[1]).toMatch(/direction:\s*ltr/);
    });

    test('Codex Channel page: every key exists in all 15 languages', () => {
        const pages = pagesOf(html);
        const codex = pages.find(p => p.id === 'guide-codex-channel');
        expect(codex).toBeDefined();
        expect(codex.keys.length).toBeGreaterThan(0);
        for (const key of codex.keys) {
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeDefined();
            }
        }
    });

    test('quickstart slide alt texts are wired for translation', () => {
        for (const key of ['qs_slide_quickstart_alt', 'qs_slide_performance_alt', 'qs_slide_integration_alt']) {
            expect(html).toContain(`data-i18n-alt="${key}"`);
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeDefined();
            }
        }
    });
});

// ── No hardcoded Chinese anywhere in the guide (board #1186) ─────────────────
// Every Chinese string in info.html — prose, code blocks, flowcharts and
// alt/title/placeholder attributes — must sit behind a data-i18n* key so
// switching language never leaves Chinese behind. Script/style/comments are
// not shown to readers and are excluded. An <input data-i18n> has its
// placeholder translated by the i18n apply() handler.
describe('whole guide has no hardcoded Chinese', () => {
    const loadI18n = require('./helpers/load-i18n');
    const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'pt', 'ms', 'hi', 'ar'];
    const HAN = /[㐀-鿿]/;
    const html = fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8');
    const { TRANSLATIONS } = loadI18n();

    function uncoveredChinese(source) {
        const blank = m => m.replace(/[^\n]/g, ' ');
        const clean = source
            .replace(/<script\b[\s\S]*?<\/script>/g, blank)
            .replace(/<style\b[\s\S]*?<\/style>/g, blank)
            .replace(/<!--[\s\S]*?-->/g, blank);
        const lineAt = pos => clean.slice(0, pos).split('\n').length;
        const stack = [];
        const uncovered = [];
        let pos = 0;
        for (const tok of clean.split(/(<[^>]+>)/)) {
            const start = pos;
            pos += tok.length;
            if (!tok) continue;
            if (tok.startsWith('<')) {
                if (tok.startsWith('</')) {
                    const name = tok.slice(2).split(/[\s>]/)[0].toLowerCase();
                    for (let i = stack.length - 1; i >= 0; i--) {
                        if (stack[i].name === name) { stack.length = i; break; }
                    }
                    continue;
                }
                if (tok.startsWith('<!')) continue;
                const name = (tok.match(/^<([a-zA-Z0-9-]+)/) || [])[1];
                if (!name) continue;
                for (const m of tok.matchAll(/\b(alt|title|placeholder|aria-label)="([^"]*)"/g)) {
                    if (!HAN.test(m[2])) continue;
                    const covered = new RegExp(`data-i18n-${m[1]}=`).test(tok)
                        || (m[1] === 'placeholder' && /data-i18n=/.test(tok));
                    if (!covered) uncovered.push(`${lineAt(start)} ${m[1]}="${m[2]}"`);
                }
                if (!/^(img|br|hr|input|meta|link|source)$/.test(name) && !tok.endsWith('/>')) {
                    stack.push({ name, covered: /data-(mermaid-)?i18n/.test(tok) });
                }
            } else if (HAN.test(tok) && !stack.some(el => el.covered)) {
                uncovered.push(`${lineAt(start)} ${tok.trim().replace(/\s+/g, ' ').slice(0, 80)}`);
            }
        }
        return uncovered;
    }

    test('no Chinese outside data-i18n elements in the whole guide', () => {
        expect(uncoveredChinese(html)).toEqual([]);
    });

    test('the check itself can fail on uncovered Chinese', () => {
        expect(uncoveredChinese('<div><p>中文</p><span data-i18n="x">中文</span></div>')).toHaveLength(1);
        expect(uncoveredChinese('<img alt="截圖">')).toHaveLength(1);
        expect(uncoveredChinese('<img alt="截圖" data-i18n-alt="x">')).toEqual([]);
    });

    test('keys added for board #1186 exist in all 15 languages', () => {
        const keys = ["guide_agentcard_example_cap_logistics", "guide_agentcard_example_cap_orders", "guide_agentcard_example_cap_recommend", "guide_agentcard_example_desc", "guide_agentcard_example_tag_ecommerce", "guide_agentcard_example_tag_support", "guide_bridge_terminal_name", "guide_cc_health_comment_expected", "guide_cc_health_comment_fakechat", "guide_cc_tmux_comment_consent", "guide_cc_tmux_comment_session1", "guide_cc_tmux_comment_sleep", "guide_channel_api_comment_bind", "guide_channel_api_comment_message", "guide_channel_api_comment_register", "guide_channel_api_comment_unregister", "guide_channel_config_entity_comment", "guide_channel_config_name_comment", "guide_channel_config_name_example", "guide_channel_config_url_example", "guide_comment_response", "guide_comment_response_slashes", "guide_crossdevice_example_preinject", "guide_crossdevice_example_reject", "guide_ec_catalog_example", "guide_ec_conv_customer", "guide_envvars_flow", "guide_gk_example_forbidden_ads", "guide_gk_example_forbidden_free", "guide_gk_example_forbidden_scam", "guide_hermes_bind_steps", "guide_hermes_comment_deliver", "guide_hermes_comment_env", "guide_hermes_comment_keychain_after", "guide_hermes_comment_or", "guide_hermes_comment_tunnel_names", "guide_hermes_comment_tunnel_output", "guide_hermes_key_placeholder", "guide_hermes_start_steps", "guide_hermes_teardown_steps", "guide_hermes_token_placeholder", "guide_identity_example_boundaries", "guide_identity_example_instructions", "guide_identity_example_role", "guide_identity_example_tone", "guide_kanban_example_comment", "guide_kanban_example_title", "guide_mdone_td_completed_at", "guide_mention_example_ask_bob", "guide_mention_name_designer", "guide_mention_name_engineer", "guide_mention_name_stock", "guide_mg_agent_artist", "guide_mg_agent_commander", "guide_mg_agent_designer", "guide_mg_agent_qa", "guide_mg_sched_daily", "guide_mg_sched_every_10h", "guide_mg_sched_every_19h", "guide_mg_sched_every_2h", "guide_mg_sched_pipeline_check", "guide_mg_sched_qa_playtest", "guide_mg_sched_self_improve", "guide_mg_sched_self_improve_art", "guide_mission_overview_alt", "guide_notes_td_categories", "guide_remote_example_flow", "guide_remote_td_per_binding", "guide_rules_td_enabled", "guide_schedule_alt", "guide_skills_td_url", "guide_soul_td_active", "guide_soul_td_templates", "guide_usecase_rotate_comment_api", "guide_voice_code_comment_reply", "guide_voice_code_comment_send", "guide_voice_code_comment_tts", "guide_voice_example_text", "guide_voice_flow_steps", "guide_channel_config_key_example", "guide_hermes_comment_bearer", "guide_cc_arch_flow", "guide_cc_approval_flow", "guide_hermes_flow", "guide_mg_mermaid_flow", "guide_bridge_mermaid_flow"];
        expect(keys.length).toBeGreaterThan(0);
        for (const key of keys) {
            expect(html).toContain(`"${key}"`);
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeDefined();
            }
        }
    });

    // apply() puts translations in with innerHTML, so a translation like
    // "<your CF TOKEN>" is parsed as a tag and the whole placeholder
    // vanishes from the page (board #1186, Mac review). The text a reader
    // sees must match the translation, allowing only intended markup.
    test('applied translations lose no visible text in any language', () => {
        // The keys this board added (same list as the 15-language test above).
        const listed = ["guide_agentcard_example_cap_logistics", "guide_agentcard_example_cap_orders", "guide_agentcard_example_cap_recommend", "guide_agentcard_example_desc", "guide_agentcard_example_tag_ecommerce", "guide_agentcard_example_tag_support", "guide_bridge_terminal_name", "guide_cc_health_comment_expected", "guide_cc_health_comment_fakechat", "guide_cc_tmux_comment_consent", "guide_cc_tmux_comment_session1", "guide_cc_tmux_comment_sleep", "guide_channel_api_comment_bind", "guide_channel_api_comment_message", "guide_channel_api_comment_register", "guide_channel_api_comment_unregister", "guide_channel_config_entity_comment", "guide_channel_config_name_comment", "guide_channel_config_name_example", "guide_channel_config_url_example", "guide_comment_response", "guide_comment_response_slashes", "guide_crossdevice_example_preinject", "guide_crossdevice_example_reject", "guide_ec_catalog_example", "guide_ec_conv_customer", "guide_envvars_flow", "guide_gk_example_forbidden_ads", "guide_gk_example_forbidden_free", "guide_gk_example_forbidden_scam", "guide_hermes_bind_steps", "guide_hermes_comment_deliver", "guide_hermes_comment_env", "guide_hermes_comment_keychain_after", "guide_hermes_comment_or", "guide_hermes_comment_tunnel_names", "guide_hermes_comment_tunnel_output", "guide_hermes_key_placeholder", "guide_hermes_start_steps", "guide_hermes_teardown_steps", "guide_hermes_token_placeholder", "guide_identity_example_boundaries", "guide_identity_example_instructions", "guide_identity_example_role", "guide_identity_example_tone", "guide_kanban_example_comment", "guide_kanban_example_title", "guide_mdone_td_completed_at", "guide_mention_example_ask_bob", "guide_mention_name_designer", "guide_mention_name_engineer", "guide_mention_name_stock", "guide_mg_agent_artist", "guide_mg_agent_commander", "guide_mg_agent_designer", "guide_mg_agent_qa", "guide_mg_sched_daily", "guide_mg_sched_every_10h", "guide_mg_sched_every_19h", "guide_mg_sched_every_2h", "guide_mg_sched_pipeline_check", "guide_mg_sched_qa_playtest", "guide_mg_sched_self_improve", "guide_mg_sched_self_improve_art", "guide_mission_overview_alt", "guide_notes_td_categories", "guide_remote_example_flow", "guide_remote_td_per_binding", "guide_rules_td_enabled", "guide_schedule_alt", "guide_skills_td_url", "guide_soul_td_active", "guide_soul_td_templates", "guide_usecase_rotate_comment_api", "guide_voice_code_comment_reply", "guide_voice_code_comment_send", "guide_voice_code_comment_tts", "guide_voice_example_text", "guide_voice_flow_steps", "guide_channel_config_key_example", "guide_hermes_comment_bearer", "guide_cc_arch_flow", "guide_cc_approval_flow", "guide_hermes_flow", "guide_mg_mermaid_flow", "guide_bridge_mermaid_flow"];
        const decode = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
        const visible = t => decode(t.replace(/<[^>]+>/g, ''));
        const expected = t => decode(t.replace(/<\/?(strong|code|em|br|a|span|b|i)(\s[^>]*)?>/g, ''));
        const losses = [];
        for (const key of listed) {
            for (const lang of LANGS) {
                const v = TRANSLATIONS[lang][key];
                if (v === undefined) { losses.push(`${lang} ${key} missing`); continue; }
                if (visible(v) !== expected(v)) losses.push(`${lang} ${key}: ${JSON.stringify(v.slice(0, 60))}`);
            }
        }
        expect(losses).toEqual([]);
        // The check itself can fail: an unescaped placeholder loses its text.
        expect(visible('<your CF TOKEN>')).not.toBe(expected('<your CF TOKEN>'));
        expect(visible('&lt;your CF TOKEN&gt;')).toBe(expected('&lt;your CF TOKEN&gt;'));
    });
});

// ── Nearby recommendations are gone (board #1201) ────────────────────────────
// The GPS guide page promised instant nearby recommendations, but the API only
// ever returned mock data with made-up shop names, addresses and distances.
// Per Hank's rule misleading information is removed, not rewritten: the whole
// GPS panel, its demo card and nav button are gone, the 60 language keys are
// gone, and the endpoint answers that there are currently no recommendations.
// These tests fail on the old version (which still carries the wording and
// the keys) and pass once the removal is complete.
describe('nearby recommendations are gone', () => {
    const loadI18n = require('./helpers/load-i18n');
    const LANGS = ['en', 'zh', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'pt', 'ms', 'hi', 'ar'];
    const html = fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8');
    const { TRANSLATIONS } = loadI18n();

    // The 60 keys removed with the GPS page, demo card and nav button.
    const REMOVED_KEYS = [
        'demo_gps_desc', 'demo_gps_title',
        'guide_gps_api', 'guide_gps_api_get_title', 'guide_gps_api_msg_example',
        'guide_gps_api_request_title', 'guide_gps_api_response_title',
        'guide_gps_cta_api', 'guide_gps_cta_ecommerce', 'guide_gps_cta_proxy', 'guide_gps_cta_title',
        'guide_gps_example_restaurant',
        'guide_gps_flow_ask', 'guide_gps_flow_ask_sub', 'guide_gps_flow_rec', 'guide_gps_flow_rec_sub',
        'guide_gps_flow_report', 'guide_gps_flow_report_sub', 'guide_gps_flow_request', 'guide_gps_flow_request_sub',
        'guide_gps_gif_label', 'guide_gps_how',
        'guide_gps_scenario1_desc', 'guide_gps_scenario1_title',
        'guide_gps_scenario2_desc', 'guide_gps_scenario2_title',
        'guide_gps_scenario3_desc', 'guide_gps_scenario3_title', 'guide_gps_scenarios',
        'guide_gps_setup', 'guide_gps_setup_step1', 'guide_gps_setup_step2', 'guide_gps_setup_step3',
        'guide_gps_setup_step4', 'guide_gps_setup_step5', 'guide_gps_subtitle',
        'guide_gps_tip1', 'guide_gps_tip1_strong', 'guide_gps_tip2', 'guide_gps_tip2_strong',
        'guide_gps_tip3', 'guide_gps_tip3_strong', 'guide_gps_tip4', 'guide_gps_tip4_strong',
        'guide_gps_tip5', 'guide_gps_tip5_strong', 'guide_gps_tips',
        'guide_gps_title', 'guide_gps_what', 'guide_gps_what_desc',
        'guide_kanban_demo_card_gps_demo', 'guide_nav_usecase_gps',
        'guide_features_gps_desc', 'guide_features_gps_list', 'guide_features_gps_scenarios', 'guide_features_gps_title',
        'demo_tag_food', 'demo_tag_location', 'demo_tag_navigation', 'demo_tag_parking',
    ];

    test('the guide page has no nearby-recommendation wording', () => {
        expect(REMOVED_KEYS.length).toBe(60);
        expect(html).not.toMatch(/附近/);
        expect(html).not.toMatch(/nearby/i);
        expect(html).not.toContain('guide-usecase-gps');
        expect(html).not.toContain('usecase-gps');
    });

    test('the language file has no nearby-recommendation wording', () => {
        for (const lang of LANGS) {
            for (const [key, value] of Object.entries(TRANSLATIONS[lang])) {
                expect(String(value)).not.toMatch(/附近/);
                expect(String(value)).not.toMatch(/nearby/i);
            }
        }
    });

    test('the removed GPS keys are gone from every language and the page', () => {
        for (const key of REMOVED_KEYS) {
            expect(html).not.toContain(`"${key}"`);
            for (const lang of LANGS) {
                expect(TRANSLATIONS[lang][key]).toBeUndefined();
            }
        }
    });

    test('the check itself can fail on the old wording', () => {
        expect('請分享你的位置以獲取附近推薦').toMatch(/附近/);
        expect('Instant nearby recommendations').toMatch(/nearby/i);
        expect('附近美食推薦').toMatch(/附近/);
    });
});

// Board #1193: the Mission Control overview reads like plain language, not an
// engineering document. No tree diagram, none of the old jargon, in the page
// markup or in the Chinese/English texts readers see.
describe('mission overview guide page is plain language (board #1193)', () => {
    const loadI18n = require('./helpers/load-i18n');
    const html = fs.readFileSync(path.join(__dirname, '../../public/portal/info.html'), 'utf8');
    const { TRANSLATIONS } = loadI18n();
    const start = html.indexOf('id="guide-mission-overview"');
    const section = html.slice(html.lastIndexOf('<div', start), html.indexOf('id="guide-mission-todo"'));
    const keys = [...new Set([...section.matchAll(/data-i18n(?:-alt)?="(guide_mission_overview_[a-z0-9_]+)"/g)].map(m => m[1]))];

    test('no tree diagram and no jargon in the section markup', () => {
        expect(section).not.toContain('file-tree');
        expect(section).not.toContain('├──');
        for (const word of ['Entity', 'Dashboard', 'AES', 'JIT']) {
            expect(section).not.toContain(word);
        }
    });

    test('all 15 languages exist and carry no jargon', () => {
        expect(keys.length).toBeGreaterThanOrEqual(15);
        for (const key of keys) {
            for (const lang of ['en','zh','zh-CN','ja','ko','th','vi','id','fr','es','de','pt','ms','hi','ar']) {
                const text = TRANSLATIONS[lang][key];
                expect(text).toBeDefined();
                for (const word of ['Entity', 'Dashboard', 'AES', 'JIT', '├──']) {
                    expect(text).not.toContain(word);
                }
            }
        }
    });
});
