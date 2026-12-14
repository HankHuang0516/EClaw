/**
 * Official "monthly version" (月租版) personal bot — on/off switch.
 *
 * Hank, 2026-12-14: 「把月租bot這個功能關閉」. The monthly personal bot (NT$288/mo, Google Play
 * e_claw_borrow_personal, TapPay type "borrow") is closed to new customers. Nothing is deleted:
 *   - existing personal bindings, paid slots and their subscription checks keep working;
 *   - a device that still has an unused paid slot can bind with it (no new payment);
 *   - no new payment, new paid slot, new personal binding or "rental demand" request is accepted.
 * Set OFFICIAL_PERSONAL_BORROW_ENABLED=true to turn the feature back on.
 */
'use strict';

const DISABLED_CODE = 'personal_borrow_disabled';
const DISABLED_MESSAGE = 'The monthly official bot plan is no longer offered.';

function isPersonalBorrowEnabled(env = process.env) {
    return String(env.OFFICIAL_PERSONAL_BORROW_ENABLED || '').trim().toLowerCase() === 'true';
}

function disabledPayload(extra = {}) {
    return { success: false, error: DISABLED_CODE, message: DISABLED_MESSAGE, ...extra };
}

module.exports = { isPersonalBorrowEnabled, disabledPayload, DISABLED_CODE, DISABLED_MESSAGE };
