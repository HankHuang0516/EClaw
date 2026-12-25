'use strict';
// The clients name the fields of a feedback report differently. Every way that is in use is read here.
const crypto = require('crypto');

const PHOTO_WINDOW_MS = 3_600_000;
const text = value => (typeof value === 'string' ? value.trim() : '');

/**
 * Android and the web pages send { message, category, appVersion, source }. The iPhone app up to 1.0.1 sends
 * { type, content } and nothing about its version or itself.
 */
function readSubmission(body = {}) {
    const olderIphone = body.message === undefined && typeof body.content === 'string';
    return {
        message: text(olderIphone ? body.content : body.message),
        category: (text(body.category) || (olderIphone ? text(body.type) : '')).slice(0, 32),
        appVersion: text(body.appVersion),
        source: (text(body.source) || (olderIphone ? 'ios' : '')).slice(0, 16),
        olderIphone,
    };
}

/** Stands in the place of the device id. A new one every time, so nobody can sign in as it and read other reports. */
const unconfirmedDevice = () => 'unconfirmed-' + crypto.randomBytes(16).toString('hex');

// That app sends the pictures afterwards with only the number of the report in the address, nothing about who it is.
// It takes the number from our answer as it stands, so there the number carries proof that we gave it out.
const hmac = (what, secret) => crypto.createHmac('sha256', String(secret)).update(what).digest('hex').slice(0, 32);
const proof = (id, secret) => hmac('feedback-photos/' + id, secret);
const photoReference = (id, secret) => `${id}.${proof(id, secret)}`;
/** Whether the address part is a reference we gave out, for a report of the last hour. */
function mayAddPhotos(reference, report, secret, now = Date.now()) {
    const [, id, given] = /^(\d{1,15})\.([0-9a-f]{32})$/.exec(String(reference)) || [];
    if (!id || !report || Number(id) !== Number(report.id) || !(now - Number(report.created_at) < PHOTO_WINDOW_MS)) return false;
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(proof(id, secret)));
}

// Pictures are numbered one after the other and an <img> cannot send who is asking, so the address
// carries proof that we gave it out: to the person who sent the report, or in the prompt they asked for.
const pictureProof = (id, secret) => hmac('feedback-picture/' + Number(id), secret);
const picturePath = (id, secret) => `/api/feedback/photo/${Number(id)}?sig=${pictureProof(id, secret)}`;
function maySeePicture(id, given, secret) {
    if (!/^\d{1,15}$/.test(String(id)) || typeof given !== 'string' || !/^[0-9a-f]{32}$/.test(given)) return false;
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pictureProof(id, secret)));
}

module.exports = { picturePath, maySeePicture, readSubmission, unconfirmedDevice, photoReference, mayAddPhotos, PHOTO_WINDOW_MS };
