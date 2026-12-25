'use strict';
// The owner may write to a contact without any entity in between. The owner's copy of such a message, and the
// answer to it, are kept under entity 0, because every chat row belongs to an entity. They are the owner's: an
// agent that reads the chat records does not get them. A message the owner sent to the agent's own code is not
// a copy, and stays. An answer looks the same whether it is for the owner or for the agent of entity 0, so it is
// marked when it is saved (to_owner). Answers from before the mark stay as they were.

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

/** Whether what an entity says now answers the owner of `deviceId`: the last one who wrote from there was the owner. */
function answersOwner(entity, deviceId) {
    const last = (entity.messageQueue || []).findLast(m => m.crossDevice && m.fromDeviceId === deviceId);
    return !!last && last.fromEntityId === -1;
}

module.exports = { agentMayRead, answersOwner };
