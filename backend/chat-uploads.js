'use strict';
// Files kept in chat_uploads. A message holds only the link /api/chat/file/<id>, however many receivers it has.
// The file can be opened by the device that sent it and by the devices it was sent to.
const BASE = 'https://eclawbot.com/api/chat/file/';
const LINK = /^https:\/\/eclawbot\.com\/api\/chat\/file\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\?until=\d+&sig=[0-9a-f]+)?$/;
const idOf = url => (LINK.exec(typeof url === 'string' ? url : '') || [])[1] || null;
/** The link as it is kept in a message: without a signature. Anything else is returned as it is. */
const plain = url => (idOf(url) ? BASE + idOf(url) : url);

module.exports = function createChatUploads({ getPool }) {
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

    return { share };
};
module.exports.idOf = idOf;
module.exports.plain = plain;
