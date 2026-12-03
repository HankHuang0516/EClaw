'use strict';
const { createHash } = require('crypto');

function validItem(item) {
    return typeof item === 'string' && /^(?:0[1-9]|[1-9][0-9]+)$/.test(item);
}

function itemId(ordinal) {
    return String(ordinal).padStart(2, '0');
}

function cardFingerprint(items) {
    const identities = items.map(({ id, revision, sha256, bytes }) => [id, revision, sha256, bytes]);
    return createHash('sha256').update(JSON.stringify(identities)).digest('hex');
}

module.exports = { validItem, itemId, cardFingerprint };
