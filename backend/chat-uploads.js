'use strict';
// Files kept in chat_uploads. A message holds only the link /api/chat/file/<id>, however many receivers it has.
// The file can be opened by the device that sent it, by the devices it was sent to, and with a signed link
// for readers that have no session: agents, and the player of the phone app.
const crypto = require('crypto');
const safeEqual = require('./safe-equal');

const BASE = 'https://eclawbot.com/api/chat/file/';
const LINK = /^https:\/\/eclawbot\.com\/api\/chat\/file\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\?until=\d+&sig=[0-9a-f]+)?$/;
const idOf = url => (LINK.exec(typeof url === 'string' ? url : '') || [])[1] || null;
/** The link as it is kept in a message: without a signature. Anything else is returned as it is. */
const plain = url => (idOf(url) ? BASE + idOf(url) : url);

// A recording ends by itself after 180 s. At 256 kbit/s, twice what the phone app records, that is 5.8 MB.
const VOICE_MAX_BYTES = 6 * 1024 * 1024;
const LINK_HOURS = 24;

module.exports = function createChatUploads({ getPool, secret }) {
    /** `from` sends the link to `to`. Only someone who can open the file can pass it on. */
    async function share(url, from, to) {
        const id = idOf(url);
        if (!id || from === to) return;
        try {
            await getPool().query(
                `UPDATE chat_uploads SET shared_with = array_append(shared_with, $3)
                 WHERE id = $1 AND (device_id = $2 OR $2 = ANY(shared_with)) AND device_id <> $3 AND NOT ($3 = ANY(shared_with))`,
                [id, from, to]
            );
        } catch (err) {
            console.error('[ChatUploads] Share failed:', err.message);
        }
    }

    const sign = (id, until) => crypto.createHmac('sha256', secret).update(`chat-file:${id}:${until}`).digest('hex').slice(0, 32);

    /** For the files that `deviceId` can open: url -> the same link, open for a day without a session. */
    async function openLinks(urls, deviceId) {
        const ids = [...new Set(urls.map(idOf).filter(Boolean))];
        if (!ids.length) return new Map();
        try {
            const { rows } = await getPool().query(
                'SELECT id FROM chat_uploads WHERE id = ANY($1::uuid[]) AND (device_id = $2 OR $2 = ANY(shared_with))',
                [ids, deviceId]
            );
            const allowed = new Set(rows.map(r => r.id));
            const until = Date.now() + LINK_HOURS * 3600 * 1000;
            return new Map(urls.filter(url => allowed.has(idOf(url))).map(url => [url, `${plain(url)}?until=${until}&sig=${sign(idOf(url), until)}`]));
        } catch (err) {
            console.error('[ChatUploads] Link failed:', err.message);
            return new Map();
        }
    }
    const openLink = async (url, deviceId) => (await openLinks([url], deviceId)).get(url) || url;

    function isSigned(id, { until, sig } = {}) {
        return typeof sig === 'string' && Number(until) > Date.now() && safeEqual(sign(id, until), sig);
    }

    return { share, openLinks, openLink, isSigned };
};
module.exports.idOf = idOf;
module.exports.plain = plain;
module.exports.VOICE_MAX_BYTES = VOICE_MAX_BYTES;
