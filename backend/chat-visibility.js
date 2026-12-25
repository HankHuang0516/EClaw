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

/**
 * The same for everything an agent finds in its chat history: what it was sent or sent itself. A source like
 * `entity:X:CHAR->1,2,4,5` names every recipient, so its number is looked for between "->" or "," and "," or the end.
 * @param {number} entityId      the reading agent, as its secret says, never as the request says
 */
function agentHistory(deviceId, entityId, code, next, table = '') {
    const rows = agentMayRead(deviceId, code, next + 2, table);
    return {
        sql: `(${table}entity_id = $${next} OR ${table}source ~ $${next + 1}) AND ${rows.sql}`,
        values: [entityId, `(->|,)${entityId}(,|$)`, ...rows.values],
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

/**
 * Adds the later columns of chat_messages at start and says in the log whether the newest one is there: without
 * to_owner an agent cannot read its records. On an empty database the table may come later, so it tries again.
 * The log names the step and the kind of failure, never a row.
 */
async function addMessageColumns(pool, sql, newest, { tries = 5, wait = 3000 } = {}) {
    const failed = (step, err) => { console.error(`[ChatRecords] ${step} failed: ${err.code || err.name}`); return null; };
    const attempt = async (step, run) => { try { return await run(); } catch (err) { return failed(step, err); } };
    for (let left = tries; left > 0; left--) {
        const added = await attempt('Adding columns to chat_messages', async () => { await pool.query(sql); return true; });
        // Asked even when adding failed: the column may be there already.
        const found = await attempt(`Looking for chat_messages.${newest}`, async () => (await pool.query("SELECT 1 FROM information_schema.columns WHERE table_schema = ANY(current_schemas(false)) AND table_name = 'chat_messages' AND column_name = $1", [newest])).rows.length > 0);
        if (found) {
            console.log(`[ChatRecords] chat_messages.${newest} is ready`);
            return true;
        }
        if (added && found === false) break;
        if (left > 1) await new Promise(resolve => setTimeout(resolve, wait).unref());
    }
    console.error(`[ChatRecords] chat_messages.${newest} is MISSING: agents cannot read their chat records`);
    return false;
}

module.exports = { addMessageColumns, agentHistory, agentMayRead, answersOwner };
