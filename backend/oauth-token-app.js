'use strict';

// Google and Facebook access tokens carry no readable audience, so ask the provider
// which app one was issued to. The Android app's Google idToken is checked where it is verified.
const TIMEOUT_MS = 5000;

async function askGoogle(accessToken, { appId }) {
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo', {
        method: 'POST',
        body: new URLSearchParams({ access_token: accessToken }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const info = await res.json();
    if (!res.ok || !info.aud) return { result: 'unknown', reason: `http ${res.status}` };
    return info.aud === appId ? { result: 'ours' } : { result: 'other', app: info.aud };
}

async function askFacebook(accessToken, { appId, appSecret }) {
    const query = new URLSearchParams({ input_token: accessToken, access_token: `${appId}|${appSecret}` });
    const res = await fetch(`https://graph.facebook.com/debug_token?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const { data, error = data?.error } = await res.json();
    // Facebook only describes tokens of the app that asks. For any other it answers with this
    // error; the code alone is not enough, a wrong app secret has the same one.
    if (/did not match the Viewing App/i.test(error?.message)) return { result: 'other' };
    if (data?.is_valid && data.app_id) {
        return String(data.app_id) === appId ? { result: 'ours' } : { result: 'other', app: String(data.app_id) };
    }
    return { result: 'unknown', reason: `http ${res.status}, code ${Number(error?.code) || 'none'}` };
}

/** Resolves to { result: 'ours' | 'other' | 'unknown', app?, reason? }; never rejects. */
async function tokenApp(provider, accessToken, creds) {
    try {
        return await (provider === 'google' ? askGoogle : askFacebook)(accessToken, creds);
    } catch (err) {
        return { result: 'unknown', reason: err.name };
    }
}

// Only recorded until OAUTH_TOKEN_APP_CHECK=enforce is set.
const enforced = () => process.env.OAUTH_TOKEN_APP_CHECK === 'enforce';

module.exports = { tokenApp, enforced };
