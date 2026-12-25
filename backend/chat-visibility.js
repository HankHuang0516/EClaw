'use strict';
// The owner may write to a contact without any entity in between. The owner's copy of such a message, and the
// answer to it, are kept under entity 0, because every chat row belongs to an entity. They are the owner's: an
// agent that reads the chat records does not get them. A message the owner sent to the agent's own code is not
// a copy, and stays. An answer looks the same whether it is for the owner or for the agent of entity 0, so it is
// marked when it is saved (to_owner). Answers from before the mark stay as they were.
// The command an agent gets to answer with says whom it answers (replyToOwner). An agent that polls, or that
// sends its own command, may leave that out: then its own records tell who wrote to it last from that device.

/**
 * SQL condition for the rows an agent may read, and its values.
 * @param {string} deviceId      the device whose rows are read
 * @param {string|null} code     the reading agent's public code
 * @param {number} next          number of the first free parameter
 * @param {string} [table]       the alias of chat_messages with a dot, e.g. m.
 */
function agentMayRead(deviceId, code, next, table = '') {
    const mark = `xdevice:${deviceId}:owner->`;
    return {
        sql: `(LEFT(COALESCE(${table}source, ''), ${mark.length}) <> $${next} OR ${table}source = $${next + 1}) AND ${table}to_owner IS NOT TRUE`,
        values: [mark, mark + (code || '')],
    };
}

/** Whether what entity `eId` of `deviceId` says now to the device `to` answers the owner there, not an agent. */
async function answersOwner(pool, said, deviceId, eId, to, toEntities) {
    if (typeof said === 'boolean') return said;
    const mark = `xdevice:${to}:owner->`;
    const codes = Object.values(toEntities || {}).map(e => e && e.publicCode).filter(Boolean);
    try {
        const { rows } = await pool.query(
            `SELECT source FROM chat_messages
             WHERE device_id = $1 AND entity_id = $2 AND (LEFT(source, ${mark.length}) = $3 OR (source LIKE 'xdevice:%' AND SPLIT_PART(source, ':', 2) = ANY($4)))
             ORDER BY created_at DESC LIMIT 1`,
            [deviceId, eId, mark, codes]
        );
        return rows.length > 0 && rows[0].source.startsWith(mark);
    } catch (err) {
        console.error('[ChatVisibility] Reader of an answer unknown, kept for the owner:', err.message);
        return true; // the owner sees it either way
    }
}

module.exports = { agentMayRead, answersOwner };
