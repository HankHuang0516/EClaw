// 客服信箱 (Cloudflare Email Worker). One message to the public support address does two things, in this order:
//   1. it is forwarded, whole, to the owner's mailbox (FORWARD_TO, an address verified in Cloudflare). If that fails the
//      error is left to Cloudflare, which asks the sending server to try again later, so the message is not lost;
//   2. its first 256 KB go to the hub, signed. The hub keeps a masked text only (backend/aihankapps-hub-support-mail.js).
// If the hub cannot take it, the sender is not bothered (the owner already has the message): the time is noted for a week
// and the hourly heartbeat tells the hub how many it missed.
//
// A forwarded message carries a mark. If the owner's mailbox sends it back to the support address (a forwarding rule there),
// it stops here: forwarding it again would go round for ever. A letter from the owner's mailbox itself goes to the hub only.
//
// Settings: HUB_URL (plain), FORWARD_TO and HUB_SUPPORT_MAIL_SECRET (secrets), MISSED (a KV namespace: times only, no mail).
// Nothing about a message is logged, and there is no fetch handler, so this program has no public address.

const BODY_MAX = 256 * 1024;
const TRIES = 2, TRY_MS = 8000;
const MARK = 'X-Eclaw-Support-Mailbox';
const KEEP_MISSED_S = 7 * 86400;

const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');

async function start(stream) {
    const reader = stream.getReader(), out = new Uint8Array(BODY_MAX);
    let length = 0;
    while (length < BODY_MAX) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.subarray(0, BODY_MAX - length);
        out.set(part, length);
        length += part.length;
    }
    return out.slice(0, length);
}

async function send(env, kind, body, size) {
    const bytes = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', bytes.encode(env.HUB_SUPPORT_MAIL_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = hex(await crypto.subtle.digest('SHA-256', body));
    for (let n = 1; n <= TRIES; n++) {
        const time = String(Date.now());
        const signature = hex(await crypto.subtle.sign('HMAC', key, bytes.encode(['support-mail', 'v1', kind, time, String(size), digest].join('\n'))));
        try {
            const res = await fetch(env.HUB_URL, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TRY_MS), body, headers: {
                'content-type': 'application/octet-stream', 'user-agent': 'eclaw-support-mailbox/1.0',
                'x-support-mail-kind': kind, 'x-support-mail-time': time, 'x-support-mail-size': String(size), 'x-support-mail-signature': signature } });
            if (res.status === 200) return true;
            if (res.status < 500) return false;           // refused: asking again changes nothing
        } catch (_) { /* no answer: once more */ }
    }
    return false;
}

export default {
    async email(message, env) {
        if (message.headers.has(MARK)) return;
        // The owner's own letter is in the owner's mailbox already.
        if (String(message.from).toLowerCase() !== env.FORWARD_TO.toLowerCase()) await message.forward(env.FORWARD_TO, new Headers({ [MARK]: '1' }));
        let taken = false;
        try {
            const body = await start(message.raw);
            taken = await send(env, 'message', body, Math.max(message.rawSize || 0, body.length));
        } catch (_) { /* noted below */ }
        if (taken) return;
        const at = Date.now();
        try { await env.MISSED.put('missed/' + at + '-' + crypto.randomUUID().slice(0, 8), '', { expirationTtl: KEEP_MISSED_S }); } catch (_) { console.error('support mailbox: a missed message could not be noted'); }
    },
    async scheduled(_event, env) {
        const { keys } = await env.MISSED.list({ prefix: 'missed/' });
        const times = keys.map(k => Number(k.name.slice(7, 20))).filter(Number.isSafeInteger);
        const body = new TextEncoder().encode(JSON.stringify({ missed: keys.length, missedAt: times.length ? Math.max(...times) : null }));
        if (!await send(env, 'heartbeat', body, body.length)) throw new Error('support mailbox: the hub did not take the heartbeat');
    },
};
