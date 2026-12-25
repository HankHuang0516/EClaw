'use strict';
// The OpenClaw tour (settings.html?tour=track3) explains the Channel API card: it must describe the card that is there.
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
const texts = key => [...read('shared/i18n.js').matchAll(new RegExp('"' + key + '": ("(?:[^"\\\\]|\\\\.)*")', 'g'))].map(m => JSON.parse(m[1]));

test('step 2 names the button as each language shows it, and one key, not a key and a secret', () => {
    const steps = texts('onboarding_tour_track3_step2'), buttons = texts('common_new_key');
    expect(steps).toHaveLength(15);
    expect(buttons).toHaveLength(15);
    steps.forEach((step, i) => {
        expect(step).toContain(buttons[i]);
        expect(step).not.toMatch(/secret|one-time|一次性/i);
    });
});
test('step 3 says in every language that there is no separate Secret', () => {
    const steps = texts('onboarding_tour_track3_step3');
    expect(steps).toHaveLength(15);
    for (const step of steps) {
        expect(step).toContain('openclaw.config.yaml');
        expect(step).toMatch(/secret/i);
        expect(step).not.toMatch(/only once|只顯示一次|只显示一次|T\.$/);
    }
});
test('the fallback text in the page is the English text', () => {
    const page = read('portal/settings.html');
    for (const key of ['onboarding_tour_track3_step2', 'onboarding_tour_track3_step3']) expect(page).toContain("fallback: '" + texts(key)[0] + "'");
});
