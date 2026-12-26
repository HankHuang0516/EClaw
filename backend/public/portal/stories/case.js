(function () {
    'use strict';

    const root = document.getElementById('sc-root');
    const params = new URLSearchParams(window.location.search);
    let slug = (params.get('slug') || '').trim();

    if (!slug) {
        const m = window.location.pathname.match(/\/portal\/stories\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\/?$/i);
        if (m) slug = m[1].toLowerCase();
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    // Every text is { key, text }: data-i18n keeps it in step with the language, text is the English fallback.
    const attr = t => `data-i18n="${esc(t.key)}">${esc(i18n.t(t.key, t.text))}`;
    const LOAD_FAILED = { key: 'stories_load_failed', text: 'This did not load. Reload the page.' };

    function renderError() {
        root.innerHTML = `<div class="sc-error" ${attr(LOAD_FAILED)}</div>`;
    }

    if (!slug) {
        renderError();
        return;
    }

    function section(s) {
        const list = tag => `<${tag}>${(s.steps || s.items).map(t => `<li ${attr(t)}</li>`).join('')}</${tag}>`;
        const body = s.cards
            ? `<div class="sc-stack">${s.cards.map(c => `
                <div class="sc-stack-item">
                    <div class="sc-stack-name" ${attr(c.name)}</div>
                    <div class="sc-stack-role" ${attr(c.role)}</div>
                </div>`).join('')}</div>`
            : list(s.steps ? 'ol' : 'ul');
        return `<section class="sc-section"><h2 ${attr(s.title)}</h2>${body}</section>`;
    }

    function render(c) {
        const showTitle = () => { document.title = `${i18n.t(c.title.key, c.title.text)} — EClawbot`; };
        showTitle();
        i18n.onLanguageChange(showTitle);
        root.innerHTML = `
            <h1 class="sc-title" ${attr(c.title)}</h1>
            <p class="sc-sub" ${attr(c.summary)}</p>
            <div class="sc-meta"><span>${esc(c.publishedAt)}</span></div>
            ${c.sections.map(section).join('')}
            <div class="sc-cta">${c.links.map((l, i) => `<a class="${i === 0 ? 'primary' : ''}" href="${esc(l.url)}" ${attr(l)}</a>`).join('')}</div>
        `;
    }

    (async () => {
        try {
            const r = await fetch(`/portal/stories/cases/${encodeURIComponent(slug)}.json`, { credentials: 'omit' });
            if (!r.ok) {
                renderError();
                return;
            }
            render(await r.json());
        } catch (e) {
            renderError();
        }
    })();
})();
