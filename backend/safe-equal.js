'use strict';

const crypto = require('crypto');
const { inGrace } = require('./device-secret-rotation');

/**
 * Timing-safe string comparison to prevent timing side-channel attacks on secrets.
 * Returns false if either value is falsy or they differ in length.
 */
function strictEqual(a, b) {
    if (!a || !b) return false;
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Same comparison, and also true while a rotated device secret is inside its
 * grace period (off by default, see device-secret-rotation.js). Use
 * safeEqual.strict where the previous secret must never be enough: sign-in,
 * account linking, issuing tokens, the wallet and rotation itself.
 */
function safeEqual(a, b) {
    return strictEqual(a, b) || inGrace(a, b) || inGrace(b, a);
}

module.exports = safeEqual;
module.exports.strict = strictEqual;
