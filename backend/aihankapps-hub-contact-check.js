'use strict';
// Card comments cannot be edited later, so a mailbox or a phone number is refused before it is written.
// Only the kind is returned, never the value. System senders and this portfolio's own addresses are fine:
// comments quote them when they say which mail arrived.
const EMAIL = /(?<![A-Za-z0-9._%+/-])([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,12})(?![A-Za-z0-9-])/g;
const SYSTEM_NAME = /^(?:no-?reply|do-?not-?reply|git|actions|support|security|notifications?|notify|registration|confirm(?:ation)?|verify|mailer-daemon|postmaster|billing|receipts?|alerts?)(?:[+._-].*)?$|[._+-](?:no-?reply|notifications?)$/i;
const SYSTEM_DOMAIN = /(?:^|\.)(?:eclawbot\.com|facebookmail\.com|mail\.instagram\.com|accounts\.google\.com|github\.com|example\.(?:com|org|net|tw)|test|invalid|localhost)$/i;
const EDGE = '(?<![A-Za-z0-9/=_.#-])', END = '(?![A-Za-z0-9])';
const MOBILE = new RegExp(`${EDGE}(?:(?:\\+|00)886[ -]?|0)9\\d{2}[ -]?\\d{3}[ -]?\\d{3}${END}`);
// 02-2345-6789、(04)2345-6789. Two dashes with a month and a day (01-0412-2026 style lists) are not numbers people call.
const LANDLINE = new RegExp(`${EDGE}(?:\\(0[2-8]\\d?\\)[ ]?|0[2-8]\\d?-)\\d{3,4}[ -]?\\d{4}${END}`);

function findContact(value) {
    const text = String(value ?? '');
    for (const [, name, domain] of text.matchAll(EMAIL)) {
        if (!SYSTEM_NAME.test(name) && !SYSTEM_DOMAIN.test(domain)) return 'email';
    }
    return MOBILE.test(text) || LANDLINE.test(text) ? 'phone' : null;
}

module.exports = { findContact };
