'use strict';
/** Back goes back one step: a page that sends a visitor to log in, and the login page itself, leave no step behind that would send them forward again. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '../../public');
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : /\.(js|html)$/.test(e.name) ? [path.join(dir, e.name)] : []);

test('nothing goes to the login page by itself with location.href', () => {
    const found = files(path.join(PUB, 'portal')).flatMap(f => fs.readFileSync(f, 'utf8').split('\n')
        .filter(line => /location(\.href)?\s*=\s*(loginPageUrl\(|['"](\/portal\/['"]|(\/portal\/)?index\.html\?))/.test(line))
        .map(line => path.basename(f) + ': ' + line.trim()));
    // 「租用」 on the marketplace is the visitor's own press, and the marketplace does not send them on.
    expect(found).toEqual(["marketplace.html: window.location.href = loginPageUrl('no_token');"]);
});

test('the login page leaves no step behind either', () => {
    const html = fs.readFileSync(path.join(PUB, 'portal/index.html'), 'utf8');
    const redirect = html.slice(html.indexOf('function redirectAfterAuth()'), html.indexOf('// "Log in first to open Chat"'));
    expect(redirect).not.toMatch(/location\.href\s*=/);
    expect(redirect.match(/location\.replace\(/g)).toHaveLength(3);
});

test('opening the guide, also with Back, leaves the page where the browser puts it', () => {
    const info = fs.readFileSync(path.join(PUB, 'portal/shared/info.js'), 'utf8');
    expect(info).not.toContain('.scrollIntoView(');
    expect(info).toMatch(/handleHash\(true\);/);
    expect(info).toMatch(/if \(!keepPlace\) window\.scrollTo\(/);
});

const i18nSource = fs.readFileSync(path.join(PUB, 'shared/i18n.js'), 'utf8');
const TRANSLATIONS = vm.runInNewContext(i18nSource.slice(0, i18nSource.indexOf('// TRANSLATIONS[\'zh-TW\']')) + '; TRANSLATIONS');

test('the terms call the service EClawbot in every language', () => {
    const old = Object.entries(TRANSLATIONS).flatMap(([lang, words]) => Object.keys(words).filter(k => k.startsWith('terms_') && /E-?Claw(?!bot)/i.test(words[k])).map(k => lang + ' ' + k));
    expect(old).toEqual([]);
});

test('the guide\'s part about finding and selling things uses Chinese punctuation', () => {
    const page = fs.readFileSync(path.join(PUB, 'portal/info.html'), 'utf8');
    const texts = [...page.matchAll(/data-i18n="info_wishlist_promo_[a-z0-9_]+">([^<]*)/g)].map(m => m[1]);
    expect(texts).toHaveLength(7);
    for (const lang of ['zh', 'zh-CN']) for (const [k, v] of Object.entries(TRANSLATIONS[lang])) if (k.startsWith('info_wishlist_promo_')) texts.push(v);
    expect(texts.filter(t => /[,:;?!]/.test(t))).toEqual([]);
});

test('Back to a taller guide panel restores the place the visitor left (#1192)', () => {
    // Panels swap the page height, so the browser's own restoration can
    // clamp to the shorter panel's maximum (1280 wide: 1315 came back 423).
    const info = fs.readFileSync(path.join(PUB, 'portal/shared/info.js'), 'utf8');
    expect(info).toMatch(/infoScrollPlaces\.set\(location\.hash, window\.scrollY\)/);
    expect(info).toMatch(/addEventListener\('popstate'/);
    expect(info).toMatch(/restoreInfoPlace\(\)/);
});

test('clicking the footer link returns to the top, it is not Back (#1192)', () => {
    // Chrome fires popstate for a fresh hash-link click too, so the click
    // is marked first and that popstate must not restore the old place.
    // The footer spells the link out in full (/portal/info.html#faq), so
    // any same-page link with a hash counts, not only href="#...".
    // With no restore, handleHash switches tabs with keepPlace false and
    // switchInfoTab scrolls to the top.
    const info = fs.readFileSync(path.join(PUB, 'portal/shared/info.js'), 'utf8');
    expect(info).toMatch(/infoLinkClick = \{ hash: target\.hash, at: Date\.now\(\) \}/);
    expect(info).toMatch(/target\.origin === location\.origin && target\.pathname === location\.pathname && target\.hash/);
    expect(info).toMatch(/if \(infoLinkClick && infoLinkClick\.hash === location\.hash/);
    expect(info).toMatch(/switchInfoTab\(hash, keepPlace \|\| infoRestoringPlace\)/);
    expect(info).toMatch(/if \(!keepPlace\) window\.scrollTo\(\{ top: 0/);
});
