'use strict';
// #452: hub revenue counts formal payments only. Synthetic fixtures only.
const { tappayPayment, googlePlayPayment, applePayment, TAPPAY_FORMAL_SQL, TOPUP_FORMAL_SQL } = require('../../payment-formality');

describe('payment formality (#452)', () => {
    test('TapPay sandbox is not formal, production is', () => {
        expect(tappayPayment(true)).toMatchObject({ formal: false, test: true, environment: 'sandbox', currency: 'TWD' });
        expect(tappayPayment(false)).toMatchObject({ formal: true, test: false, environment: 'production' });
    });
    test('Google Play test/promo/rewarded/unverified are not formal; verified standard purchase is', () => {
        expect(googlePlayPayment({ verified: true, purchaseType: 0, amountUsd: 5 })).toMatchObject({ formal: false, test: true, currency: 'USD', amountUsd: 5 });
        expect(googlePlayPayment({ verified: true, fopType: 'TEST' }).formal).toBe(false);
        expect(googlePlayPayment({ verified: true, purchaseType: 1 }).formal).toBe(false);
        expect(googlePlayPayment({ verified: true, purchaseType: 2 }).formal).toBe(false);
        expect(googlePlayPayment({ verified: false, purchaseType: null }).formal).toBe(false);
        expect(googlePlayPayment({ verified: true, purchaseType: null, amountUsd: 10 })).toMatchObject({ formal: true, test: false, amountUsd: 10 });
    });
    test('Apple sandbox is not formal, Production is', () => {
        expect(applePayment({ environment: 'Sandbox' }).formal).toBe(false);
        expect(applePayment({ environment: 'Production' }).formal).toBe(true);
        expect(applePayment({}).formal).toBe(false);
    });
    test('same fixture as the pre-fix reproduction: only formal money counts, USD stays USD', () => {
        const rows = [
            { payment: tappayPayment(true), amount: 300 },
            { payment: tappayPayment(false), amount: 200 },
            { payment: googlePlayPayment({ verified: true, purchaseType: 0, amountUsd: 5 }), amount: 5 },
            { payment: null, amount: 3 }, // historical, unrecorded: never assumed formal
            { payment: googlePlayPayment({ verified: true, purchaseType: null, amountUsd: 10 }), amount: 10 },
        ];
        const formal = rows.filter(r => r.payment && r.payment.formal);
        expect(formal.filter(r => r.payment.currency === 'TWD').reduce((a, r) => a + r.amount, 0)).toBe(200);
        expect(formal.filter(r => r.payment.currency === 'USD').reduce((a, r) => a + r.amount, 0)).toBe(10);
        expect(formal).toHaveLength(2);
    });
    test('hub SQL predicates require an explicit formal record', () => {
        expect(TAPPAY_FORMAL_SQL).toContain("'formal' = 'true'");
        expect(TOPUP_FORMAL_SQL).toContain("'formal' = 'true'");
        expect(TOPUP_FORMAL_SQL).toContain("channel = 'apple_iap'");
    });
});
