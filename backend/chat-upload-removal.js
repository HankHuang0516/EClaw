'use strict';
const { idOf, plain } = require('./chat-uploads');

/**
 * After `deviceId` removed messages: a file it sent or received goes when no message, sent or still waiting,
 * has it any more.
 */
module.exports = async function removeUnusedUploads(pool, urls, deviceId) {
    for (const url of new Set(urls.filter(idOf).map(plain))) {
        try {
            await pool.query(
                `DELETE FROM chat_uploads u
                 WHERE u.id = $1 AND (u.device_id = $3 OR $3 = ANY(u.shared_with))
                   AND NOT EXISTS (SELECT 1 FROM chat_messages m
                       WHERE (m.device_id = u.device_id OR m.device_id = ANY(u.shared_with)) AND m.media_url = $2)
                   AND NOT EXISTS (SELECT 1 FROM pending_cross_messages p WHERE p.sender_device_id = u.device_id AND p.media_url = $2)`,
                [idOf(url), url, deviceId]
            );
        } catch (err) {
            console.error('[ChatUploads] Removal failed:', err.message);
        }
    }
};
