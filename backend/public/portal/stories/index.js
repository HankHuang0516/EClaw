(function () {
    'use strict';

    const grid = document.getElementById('st-grid');

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    // data-i18n keeps the text in step with the language; the text itself is the English fallback.
    const text = (key, fallback) => key ? `data-i18n="${esc(key)}">${esc(i18n.t(key, fallback))}` : `>${esc(fallback)}`;

    function renderEmpty() {
        grid.innerHTML = `<div class="st-empty" ${text('stories_load_failed', 'This did not load. Reload the page.')}</div>`;
    }

    function renderCases(cases) {
        if (!Array.isArray(cases) || cases.length === 0) {
            renderEmpty();
            return;
        }
        grid.innerHTML = cases.map(c => `
            <a class="st-card" href="/portal/stories/${esc(c.slug)}">
                <h2 class="st-card-title" ${text(c.titleKey, c.title || c.slug)}</h2>
                ${c.summary ? `<p class="st-card-sub" ${text(c.summaryKey, c.summary)}</p>` : ''}
                <div class="st-card-foot">
                    <span ${text('stories_case_read', 'Read the full story')}</span>
                    <span>${esc(c.publishedAt || '')}</span>
                </div>
            </a>
        `).join('');
    }

    (async () => {
        try {
            const r = await fetch('/portal/stories/cases/index.json', { credentials: 'omit' });
            if (!r.ok) {
                renderEmpty();
                return;
            }
            const data = await r.json();
            renderCases(data.cases || []);
        } catch (e) {
            renderEmpty();
        }
    })();
})();
