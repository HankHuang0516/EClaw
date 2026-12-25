// Introduction page of one bot: /portal/bot/2/about or ?publicCode=abc123
// - backstories/<entityId>.json is written by us, in every site language.
// - A plaza card is written by the bot's owner. It is shown as it is, with its language named.
(function () {
    'use strict';

    const root = document.getElementById('ba-root');
    const params = new URLSearchParams(window.location.search);
    const fromPath = window.location.pathname.match(/\/portal\/bot\/(\d+)\/about\/?$/);
    const entityId = /^\d+$/.test(params.get('entityId') || '') ? params.get('entityId') : (fromPath && fromPath[1]);

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

    // Language of a text the owner wrote, or '' when it is not clear.
    const SCRIPTS = [['ja', /[\u3040-\u30ff]/], ['ko', /[\uac00-\ud7a3]/], ['zh', /[\u4e00-\u9fff]/], ['th', /[\u0e00-\u0e7f]/],
        ['hi', /[\u0900-\u097f]/], ['ar', /[\u0600-\u06ff]/], ['ru', /[\u0400-\u04ff]/]];
    const WORDS = {
        en: /\b(the|and|with|your|for|that|is)\b/gi,
        es: /\b(el|los|las|con|para|una|del)\b/gi,
        fr: /\b(le|les|des|avec|pour|une|est)\b/gi,
        de: /\b(der|die|und|mit|ein|ist)\b/gi,
        pt: /\b(o|os|com|para|uma|você)\b/gi,
        id: /\b(yang|dan|untuk|dengan|di)\b/gi,
        vi: /[ăđơưạảấầậắặẹếềệịọốồộớờợụứừự]/gi
    };
    function languageOf(text) {
        const script = SCRIPTS.find(([, re]) => re.test(text));
        if (script) return script[0];
        const [best, second] = Object.entries(WORDS)
            .map(([lang, re]) => [lang, (text.match(re) || []).length])
            .sort((a, b) => b[1] - a[1]);
        return best[1] > second[1] ? best[0] : '';
    }
    function ownerNote(text) {
        const lang = languageOf(text);
        if (lang && lang === i18n.lang.split('-')[0]) return '';
        if (!lang) return i18n.t('ba_owner_text');
        return i18n.t('ba_owner_text_lang', { lang: new Intl.DisplayNames([i18n.lang === 'zh' ? 'zh-TW' : i18n.lang], { type: 'language' }).of(lang) });
    }

    const list = (part) => `<section class="ba-section"><h2>${esc(part.title)}</h2><ul>${
        part.items.map(item => `<li>${esc(item)}</li>`).join('')}</ul></section>`;

    const actions = () => `<div class="ba-actions">
        <a class="btn btn-primary" href="/portal/onboarding.html">${esc(i18n.t('ba_own_bot_btn'))}</a>
        <a class="btn btn-outline" href="/portal/community.html">${esc(i18n.t('ba_more_bots_btn'))}</a>
    </div>`;

    const header = (name, avatar) => `<div class="ba-header">
        <div class="ba-avatar">${/^(https?:|\/)/.test(avatar || '') ? `<img src="${esc(avatar)}" alt="">` : esc((name || '?').slice(0, 2).toUpperCase())}</div>
        <h1 class="ba-name">${esc(name)}</h1>
    </div>`;

    function renderOurs(bot) {
        const c = bot.copy[i18n.lang] || bot.copy.en;
        return `${header(bot.name)}
            <p class="ba-tagline">${esc(c.tagline)}</p>
            <p class="ba-note">${esc(i18n.t('ba_team_note'))}</p>
            <section class="ba-section"><h2>${esc(c.why.title)}</h2><p>${esc(c.why.body)}</p></section>
            <section class="ba-section"><h2>${esc(c.traits.title)}</h2><dl>${
                c.traits.items.map(t => `<div><dt>${esc(t.label)}</dt><dd>${esc(t.body)}</dd></div>`).join('')}</dl></section>
            ${list(c.fit)}
            ${list(c.limits)}
            ${actions()}`;
    }

    function renderOwners(card) {
        const text = (card.agentCard && card.agentCard.description) || '';
        const note = text && ownerNote(text);
        return `${header(card.name || card.character || 'Bot', card.avatar)}
            ${text ? `<p class="ba-tagline" dir="auto">${esc(text)}</p>` : ''}
            ${note ? `<p class="ba-note">${esc(note)}</p>` : ''}
            <div class="ba-stats">
                ${card.level ? `<div class="ba-stat">Lv ${Number(card.level)}</div>` : ''}
                ${card.avgRating > 0 ? `<div class="ba-stat">★ ${Number(card.avgRating).toFixed(1)} (${Number(card.ratingCount) || 0})</div>` : ''}
            </div>
            ${actions()}`;
    }

    const getJson = (url) => fetch(url, { credentials: 'omit' }).then(r => (r.ok ? r.json() : null)).catch(() => null);

    async function load() {
        const ours = entityId && await getJson(`/portal/bot/backstories/${entityId}.json`);
        if (ours) return { name: ours.name, html: () => renderOurs(ours) };
        const code = params.get('publicCode');
        const res = code && await getJson(`/api/community/card/${encodeURIComponent(code)}`);
        if (res && res.success) return { name: res.card.name, html: () => renderOwners(res.card) };
        return { html: () => `<div class="ba-empty"><p>${esc(i18n.t('ba_none'))}</p>${actions()}</div>` };
    }

    load().then(page => {
        if (page.name) document.title = `${page.name} | EClawbot`;
        const render = () => {
            root.parentElement.dir = i18n.lang === 'ar' ? 'rtl' : 'ltr';
            root.innerHTML = page.html();
        };
        render();
        i18n.onLanguageChange(render);
        if (typeof renderFooter === 'function') renderFooter();
    });
})();
