'use strict';
const fs = require('fs');
const path = require('path');

test('Dream Buddy introduction distinguishes current MiniMax processing from future Muse rollout', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/guides/dreambuddy/index.html'), 'utf8');
    expect(html.includes('目前由 MiniMax')).toBe(true);
    expect(html.includes('Meta 的 Muse')).toBe(true);
    expect(html.includes('尚未對一般使用者啟用')).toBe(true);
    expect(html.includes('仍可能由 MiniMax')).toBe(true);
    expect(html.includes('https://hankhuang0516.github.io/dreambuddy-legal/privacy.html')).toBe(true);
    expect(/本機模型|夢境不會離開裝置/.test(html)).toBe(false);
});

test('all eight EClaw privacy languages name the service in use now and link the app policy', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/privacy-policy.html'), 'utf8');
    const sections = [...html.matchAll(/<h2>7\.[^<]*Dream Buddy[^<]*<\/h2>\s*<p>([^]*?)<\/p>/g)];
    expect(sections).toHaveLength(8);
    for (const [, body] of sections) {
        expect(body).toContain('MiniMax');
        expect(body).not.toContain('Muse');
        expect(body).toContain('https://hankhuang0516.github.io/dreambuddy-legal/privacy.html');
    }
    // Muse answers listed test devices only, until DREAM_BUDDY_MUSE_AUDIENCE is set to "all".
    // Setting it means publishing the new section 7 (#6575) first.
    const code = fs.readFileSync(path.join(__dirname, '../../dream-buddy-inference.js'), 'utf8');
    expect(code).toContain("const forGuests = () => String(museAudience() || '').trim().toLowerCase() === 'all';");
    expect(code).toContain('(museForAll() && version === CONSENT_VERSION)');
});
