/**
 * Hermes in the new user guide (board #975, 2026-12-25).
 *
 * The guide said "Coming Soon" while the info page already had the full tutorial and the dashboard
 * showed Hermes as live. It works: the calls of the public hermes-eclaw-channel scripts (register,
 * bind, push, reply) go through. So both the guide and the quiz open that tutorial.
 */
'use strict';

require('./helpers/mock-setup');

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const loadI18n = require('./helpers/load-i18n');

const PORTAL = path.join(__dirname, '../../public/portal');
const read = p => fs.readFileSync(path.join(PORTAL, p), 'utf8');
const GUIDE = '/portal/info.html#channel-plugins/hermes-channel';

const app = require('../../index');
afterAll(async () => {
    await new Promise(resolve => app.httpServer.close(resolve));
    jest.resetModules();
});

test('the card and the quiz open the tutorial', () => {
    const page = read('onboarding.html');
    expect(page).toContain(`<a class="ob-card" href="${GUIDE}" data-track="5">`);
    expect(page).toContain(`'5': '${GUIDE}'`);
    expect(read('onboarding/wizard.html')).toContain(`hermes: '${GUIDE}'`);
    expect(read('info.html')).toMatch(/data-guide="hermes-channel"[\s\S]*id="guide-hermes-channel"/);
});

test('nothing says "coming soon" or asks to join a waitlist, in any language', () => {
    const { TRANSLATIONS } = loadI18n();
    const keys = ['onboarding_track5_title', 'onboarding_track5_desc', 'wizard_q2_opt_hermes_title', 'wizard_q2_opt_hermes_desc', 'wizard_target_hermes_title', 'wizard_target_hermes_desc'];
    const langs = Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW' && typeof TRANSLATIONS[l] === 'object');
    expect(langs).toHaveLength(15);
    for (const l of langs) {
        for (const k of keys) expect([l, k, TRANSLATIONS[l][k]]).toEqual([l, k, expect.stringMatching(/Hermes|Docker/)]);
        expect(TRANSLATIONS[l].onboarding_track5_desc).toMatch(/Docker[\s\S]*Cloudflare/); // what it takes, before the click
    }
    for (const page of ['onboarding.html', 'onboarding/wizard.html']) expect(read(page)).not.toMatch(/coming soon|waitlist|hermes-coming-soon/i);
});

test('a link to the old waiting page opens the tutorial', async () => {
    const res = await request(app).get('/portal/onboarding/hermes-coming-soon.html').set('Host', 'localhost');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe(GUIDE);
});
