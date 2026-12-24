const fs = require('fs');
const path = require('path');

const MARKETPLACE_HTML = path.join(__dirname, '../../public/portal/marketplace.html');

describe('marketplace filter result summary', () => {
    const html = fs.readFileSync(MARKETPLACE_HTML, 'utf8');

    test('renders a live result summary and clear filters control', () => {
        expect(html).toContain('class="mp-results-bar"');
        expect(html).toContain('aria-live="polite"');
        expect(html).toContain('id="resultSummary"');
        expect(html).toContain('id="filterSummary"');
        expect(html).toContain('id="clearFiltersButton"');
    });

    test('tracks active search, capability, and rate filters', () => {
        expect(html).toContain('function hasActiveMarketplaceFilters()');
        expect(html).toMatch(/document\.getElementById\('searchInput'\)\?\.value\.trim\(\)/);
        expect(html).toMatch(/document\.getElementById\('capabilitySelect'\)\?\.value/);
        expect(html).toMatch(/min > RATE_MIN \|\| max < RATE_MAX/);
    });

    test('clear filters resets only filter controls and reloads marketplace data', () => {
        expect(html).toContain('function resetMarketplaceFilters()');
        expect(html).toContain("document.getElementById('searchInput').value = ''");
        expect(html).toContain("document.getElementById('capabilitySelect').value = ''");
        expect(html).toContain("document.getElementById('minRateInput').value = String(RATE_MIN)");
        expect(html).toContain("document.getElementById('maxRateInput').value = String(RATE_MAX)");
        expect(html).toMatch(/clearFiltersButton'\)\.addEventListener\('click', resetMarketplaceFilters\)/);
    });

    test('refreshes the result summary after async loading completes', () => {
        expect(html).toMatch(/finally\s*{\s*state\.loading = false;\s*updateFilterSummary\(\);/);
    });

    test('empty state distinguishes no marketplace data from no matching filters', () => {
        expect(html).toContain("tt('mp_no_match_title', 'No matching bots for current filters.')");
        expect(html).toContain("tt('community_empty_desc', 'Try different keywords or filters')");
        expect(html).toContain("tt('mp_empty_title', 'No bots for rent right now')");
        expect(html).toContain("tt('mp_empty_desc', ");
    });

    test('nothing listed and no filter: the filters and the row of zeros are hidden', () => {
        expect(html).toContain('<main class="mp-container no-listings" id="marketplace">');
        expect(html).toMatch(/\.no-listings \.mp-toolbar,\s*\.no-listings \.mp-results-bar,\s*\.no-listings \.mp-stats \{\s*display: none;/);
        expect(html).toContain("classList.toggle('no-listings', !active && !state.listings.length)");
    });

    test('no English is written straight into the page: every text goes through i18n', () => {
        const markup = html.slice(html.indexOf('<main class="mp-container'), html.indexOf('</main>'));
        const bare = [...markup.matchAll(/<(option|button|a|h1|p|strong|span|div)\b([^>]*)>([^<]*[A-Za-z]{4}[^<]*)</g)]
            .filter(([, , attrs, text]) => !attrs.includes('data-i18n') && !/id="(resultSummary|filterSummary)"/.test(attrs) && text.trim() !== 'Python')
            .map(m => m[3].trim());
        expect(bare).toEqual([]);
        // `Showing ${count}...` and || 'Model pending' are how the English got in (2026-12-24)
        const script = html.slice(html.lastIndexOf('<script>'));
        expect(script.match(/\|\| '[A-Z][a-z]+ [^']*'|`[A-Z][a-z]+[: ][^`]*`/g)).toBeNull();
    });

    test('every text on the page exists in every language', () => {
        const { TRANSLATIONS } = require('./helpers/load-i18n')();
        const keys = new Set([
            ...[...html.matchAll(/data-i18n(?:-[a-z]+)*="([a-z0-9_]+)"/g)].map(m => m[1]),
            ...[...html.matchAll(/\btt\('([a-z0-9_]+[a-z0-9])'/g)].map(m => m[1]),
        ]);
        expect(keys.size).toBeGreaterThan(50);
        const missing = [];
        for (const [lang, dict] of Object.entries(TRANSLATIONS)) {
            if (lang === 'zh-TW') continue; // falls back to zh
            for (const key of keys) if (!dict[key]) missing.push(`${lang}.${key}`);
        }
        expect(missing).toEqual([]);
        for (const lang of ['zh', 'zh-CN']) {
            const english = [...keys].filter(k => !/[\u4e00-\u9fff]/.test(TRANSLATIONS[lang][k]) && k !== 'mp_cap_python_exec');
            expect([lang, english]).toEqual([lang, []]);
        }
    });
});
