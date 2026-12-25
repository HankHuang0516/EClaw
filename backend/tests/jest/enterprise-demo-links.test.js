'use strict';

const fs = require('fs');
const path = require('path');

const publicDir = path.join(__dirname, '../../public');
const enterpriseHtml = fs.readFileSync(path.join(publicDir, 'enterprise.html'), 'utf8');

function getProductCatalogUrls() {
    const sectionMatch = enterpriseHtml.match(/data-i18n="ent_ec_product_title"[\s\S]*?<iframe\s+src="([^"]+)"[\s\S]*?<p[^>]*id="ecProductNote"[\s\S]*?<a\s+href="([^"]+)"/);
    if (!sectionMatch) return null;
    return { iframeSrc: sectionMatch[1], openHref: sectionMatch[2] };
}

describe('enterprise product catalog demo links', () => {
    test('uses a repo-owned mock page instead of a stale public note URL', () => {
        const urls = getProductCatalogUrls();
        expect(urls).toEqual({
            iframeSrc: '/assets/mockup-notepages.html',
            openHref: '/assets/mockup-notepages.html',
        });
        expect(urls.iframeSrc).not.toMatch(/^\/p\//);
        expect(fs.existsSync(path.join(publicDir, urls.iframeSrc))).toBe(true);
    });
});

describe('a demo that is put away', () => {
    const shown = file => fs.readFileSync(path.join(publicDir, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<template[\s>][\s\S]*?<\/template>/g, '');
    const page = shown('enterprise.html');

    test('leaves no field or button on the business page', () => {
        for (const id of ['demoUrl', 'demoLoadBtn', 'demoFile', 'demoInput', 'demoSendBtn', 'ecommerce-demo']) expect(page).not.toContain(`id="${id}"`);
        expect(page).not.toMatch(/data-i18n="ent_(demo|ec)_/);
        expect(page).not.toMatch(/ent-divider">\s*<hr/);
        expect(page).toContain('data-i18n="ent_cta_start"');
        expect(enterpriseHtml).toMatch(/<template id="paused-try-it-now">[\s\S]*id="demoSendBtn"[\s\S]*?<\/template>/);
    });
    test('its script stops before it looks for them, and the switch puts them back first', () => {
        const script = enterpriseHtml.slice(enterpriseHtml.search(/const TRY_IT_NOW = (?:true|false);/));
        expect(script.indexOf('if (!TRY_IT_NOW) return;')).toBeLessThan(script.indexOf('replaceWith(demo.content)'));
        expect(script.indexOf('replaceWith(demo.content)')).toBeLessThan(script.indexOf("getElementById('demoMessages')"));
    });
    test('no other page still sends people to it', () => {
        for (const file of ['portal/info.html', 'landing.html', 'portal/shared/public-nav.js']) expect(shown(file)).not.toMatch(/enterprise(\.html)?#/);
        // Texts of the two lines put away in the guide are kept for the day the demo is back; no page shows them.
        expect(shown('portal/info.html')).not.toMatch(/guide_ec_(note|cta)_demo/);
    });
});
