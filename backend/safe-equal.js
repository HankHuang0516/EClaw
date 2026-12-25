'use strict';

const crypto = require('crypto');
const { inGrace } = require('./device-secret-rotation');

/**
 * Timing-safe string comparison to prevent timing side-channel attacks on secrets.
 * Returns false if either value is falsy or they differ in length.
 */
function safeEqual(a, b) {
    if (!a || !b) return false;
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Same comparison, and also true while the previous device secret is inside its
 * grace period (off by default, see device-secret-rotation.js). Only for reading
 * and sending chat messages. Everything else uses safeEqual, which knows the
 * current secret only. tests/jest/device-secret-grace-scope.test.js holds the list.
 */
safeEqual.orPrevious = (a, b) => safeEqual(a, b) || inGrace(a, b);

module.exports = safeEqual;
