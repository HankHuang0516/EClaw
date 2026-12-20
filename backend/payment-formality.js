'use strict';
/**
 * Whether a payment is real money the hub may count as revenue (#452).
 * Test/sandbox/promo/unverified payments still credit the user exactly as
 * before; they only stop counting as income. Historical rows carry no
 * `payment` record, so the hub predicates below exclude them (never assume
 * an unrecorded payment was formal), except legacy Apple rows whose stored
 * environment already proves Production.
 */
function tappayPayment(sandbox) {
    return { formal: !sandbox, test: !!sandbox, environment: sandbox ? 'sandbox' : 'production', currency: 'TWD' };
}
function googlePlayPayment({ verified, purchaseType, fopType, amountUsd } = {}) {
    // androidpublisher ProductPurchase.purchaseType is only set for
    // non-standard purchases: 0=test, 1=promo, 2=rewarded.
    const test = purchaseType === 0 || fopType === 'TEST';
    const formal = !!verified && purchaseType == null && fopType !== 'TEST';
    return { formal, test, verified: !!verified, purchaseType: purchaseType ?? null, fopType: fopType ?? null, currency: 'USD', amountUsd: amountUsd ?? null };
}
function applePayment({ environment, amountUsd } = {}) {
    const formal = environment === 'Production';
    return { formal, test: !formal, environment: environment || null, currency: 'USD', amountUsd: amountUsd ?? null };
}
const TAPPAY_FORMAL_SQL = "tappay_response -> 'payment' ->> 'formal' = 'true'";
const TOPUP_FORMAL_SQL = "(external_raw -> 'payment' ->> 'formal' = 'true' OR (channel = 'apple_iap' AND external_raw ->> 'environment' = 'Production'))";
module.exports = { tappayPayment, googlePlayPayment, applePayment, TAPPAY_FORMAL_SQL, TOPUP_FORMAL_SQL };
