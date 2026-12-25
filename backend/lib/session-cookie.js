'use strict';

const { isProductionRuntime } = require('./runtime-env');

// The one place that sets and clears the login cookie. Setting and clearing
// share the same attributes, so a browser always treats them as one cookie.
const SESSION_COOKIE = 'eclaw_session';
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Deployed servers are https only; local development runs on plain http.
function sessionCookieAttributes() {
    return { httpOnly: true, secure: isProductionRuntime(), sameSite: 'lax', path: '/' };
}

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE, token, { ...sessionCookieAttributes(), maxAge: SESSION_MAX_AGE_MS });
}

// No maxAge here: Express 4 would turn it into a future expiry and keep the cookie.
function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE, sessionCookieAttributes());
}

module.exports = { sessionCookieAttributes, setSessionCookie, clearSessionCookie };
