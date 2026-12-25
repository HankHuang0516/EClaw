'use strict';
// What of a device goes along with a question to the AI assistant: its state, not its credentials.

const CONTEXT_MARK = '[Auto-injected device context]';
const CREDENTIAL_LINE = /^\s*(?:Device|Bot) Secret\s*:/i;

/** The credentials the server holds for one device. */
function credentialsOf(device) {
    const entities = Object.values((device && device.entities) || {});
    return [device && device.deviceSecret,
        ...entities.flatMap(e => [e && e.botSecret, e && e.webhook && e.webhook.token, e && e.webhook && e.webhook.setupPassword])]
        .filter(value => typeof value === 'string' && value.length >= 6);
}

// The clients put a few lines about the device in front of the first message; the credential line is left out.
function trimContextBlock(text) {
    if (!text.startsWith(CONTEXT_MARK)) return text;
    const lines = text.split('\n');
    const end = lines.findIndex(line => !line.trim());
    return lines.filter((line, i) => !((end < 0 || i < end) && CREDENTIAL_LINE.test(line))).join('\n');
}

/** The same value without the given credentials, whether it is a text, a list or an object. */
function withoutCredentials(value, credentials = []) {
    if (typeof value === 'string') return credentials.reduce((text, secret) => text.split(secret).join('[hidden]'), trimContextBlock(value));
    if (Array.isArray(value)) return value.map(item => withoutCredentials(item, credentials));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutCredentials(item, credentials)]));
    }
    return value;
}

module.exports = { credentialsOf, withoutCredentials };
