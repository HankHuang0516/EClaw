'use strict';
// Text written by a bot or a person that is about to be posted where everyone can read it (the public issue tracker).
// Contact details, device and account ids, and long key-like strings are masked. Best effort: a name or an address
// written in words is not recognised, so a caller that can do without the text should leave it out instead.
const { scrub } = require('../aihankapps-hub-relay');

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX = /\b[0-9a-f]{24,}\b/gi;                       // bot and device secrets
const LINE_ID = /(\bline\s*(?:id|帳號)?\s*[:：]\s*)@?[A-Za-z0-9._-]{3,}/gi;

function maskPublicText(value) {
    return scrub(String(value === undefined || value === null ? '' : value).replace(UUID, '[id]').replace(HEX, '[key]'))
        .replace(LINE_ID, '$1[id]');
}

module.exports = { maskPublicText };
