'use strict';
// The owner may write to a contact without any entity in between. The owner's copy of such a message is
// kept under entity 0, because every chat row belongs to an entity. It is the owner's: an agent that reads
// the chat records does not get it. A message the owner sent to the agent's own code is not a copy, and stays.

/**
 * SQL condition for the rows an agent may read, and its values.
 * @param {string} deviceId      the device whose rows are read
 * @param {string|null} code     the reading agent's public code
 * @param {number} next          number of the first free parameter
 * @param {string} [column]      the source column, e.g. m.source
 */
function agentMayRead(deviceId, code, next, column = 'source') {
    const mark = `xdevice:${deviceId}:owner->`;
    return {
        sql: `(LEFT(COALESCE(${column}, ''), ${mark.length}) <> $${next} OR ${column} = $${next + 1})`,
        values: [mark, mark + (code || '')],
    };
}

module.exports = { agentMayRead };
