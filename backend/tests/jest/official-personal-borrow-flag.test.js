/**
 * Monthly official personal bot (月租版) is closed by default (Hank, 2026-12-14: 「把月租bot這個功能關閉」).
 * Unit tests for the switch, plus source guards that every entry point checks it.
 */
const fs = require('fs');
const path = require('path');
const flag = require('../../official-personal-borrow-flag');

const read = rel => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

function routeBody(src, signature) {
    const start = src.indexOf(signature);
    expect(start).toBeGreaterThan(-1);
    const next = src.indexOf('\napp.', start + signature.length);
    return src.slice(start, next === -1 ? undefined : next);
}

describe('official personal borrow flag', () => {
    test('closed unless explicitly enabled', () => {
        expect(flag.isPersonalBorrowEnabled({})).toBe(false);
        expect(flag.isPersonalBorrowEnabled({ OFFICIAL_PERSONAL_BORROW_ENABLED: '' })).toBe(false);
        expect(flag.isPersonalBorrowEnabled({ OFFICIAL_PERSONAL_BORROW_ENABLED: 'false' })).toBe(false);
        expect(flag.isPersonalBorrowEnabled({ OFFICIAL_PERSONAL_BORROW_ENABLED: '1' })).toBe(false);
        expect(flag.isPersonalBorrowEnabled({ OFFICIAL_PERSONAL_BORROW_ENABLED: 'true' })).toBe(true);
        expect(flag.isPersonalBorrowEnabled({ OFFICIAL_PERSONAL_BORROW_ENABLED: ' TRUE ' })).toBe(true);
    });

    test('disabled payload shape', () => {
        expect(flag.disabledPayload()).toEqual({ success: false, error: 'personal_borrow_disabled', message: flag.DISABLED_MESSAGE });
        expect(flag.disabledPayload({ x: 1 }).x).toBe(1);
    });
});

describe('entry points check the switch', () => {
    const index = read('index.js');

    test('status reports the plan as closed', () => {
        const body = routeBody(index, "app.get('/api/official-borrow/status'");
        expect(body).toMatch(/personalBorrowFlag\.isPersonalBorrowEnabled\(\)/);
        expect(body).toMatch(/enabled: personalEnabled/);
    });

    test('bind-personal refuses before the override unbinds anything', () => {
        const body = routeBody(index, "app.post('/api/official-borrow/bind-personal'");
        const guard = body.indexOf('personalBorrowFlag.isPersonalBorrowEnabled()');
        const override = body.indexOf('await autoUnbindEntity(deviceId, eId, device)');
        expect(guard).toBeGreaterThan(-1);
        expect(override).toBeGreaterThan(guard);
        expect(body).toMatch(/status\(410\)\.json\(personalBorrowFlag\.disabledPayload\(\)\)/);
    });

    test('add-paid-slot refuses before adding a slot', () => {
        const body = routeBody(index, "app.post('/api/official-borrow/add-paid-slot'");
        expect(body.indexOf('personalBorrowFlag.isPersonalBorrowEnabled()')).toBeGreaterThan(-1);
        expect(body.indexOf('incrementPaidBorrowSlots')).toBeGreaterThan(body.indexOf('personalBorrowFlag.isPersonalBorrowEnabled()'));
    });

    test('rental demand feedback is refused', () => {
        const body = routeBody(index, "app.post('/api/feedback'");
        expect(body).toMatch(/category === 'rental_demand' && !personalBorrowFlag\.isPersonalBorrowEnabled\(\)/);
        expect(body.indexOf("rental_demand")).toBeLessThan(body.indexOf('saveFeedback('));
    });

    test('TapPay never charges for the closed plan', () => {
        const sub = read('subscription.js');
        const start = sub.indexOf("router.post('/tappay/pay'");
        const body = sub.slice(start, sub.indexOf('router.post(', start + 10));
        const guard = body.indexOf("isBorrow && !personalBorrowFlag.isPersonalBorrowEnabled()");
        expect(guard).toBeGreaterThan(-1);
        expect(body.indexOf('fetch(TAPPAY_API_URL')).toBeGreaterThan(guard);
    });

    test('web portal no longer offers the monthly plan (#1049)', () => {
        const html = read('public/portal/dashboard.html');
        expect(html).not.toMatch(/id="borrowPersonalOption"/);
        expect(html).not.toMatch(/id="tappayDialog"/);
        // Free borrow stays.
        expect(html).toMatch(/id="btnBindFree"/);
    });
});
