/**
 * Server log lines as their own device reads them. A line can still mention someone
 * else: the device on the other end of a message, or a person renting the entity.
 */
const OTHER_DEVICE = '(other device)';
const RENTAL_REPLY = '(rental reply)';
const OPEN_CONTRACT = new Set(['reserved', 'active', 'suspended_insufficient_funds']);
// Where a line of each kind holds the text of a reply, and what is left of it.
const REPLY_TEXT = {
    transform: [/: [\s\S]*$/, `: ${RENTAL_REPLY}`], // IDLE: the reply
    speakto_push: [/: [\s\S]*$/, `: ${RENTAL_REPLY}`], // [A2A_BOT_REPLY] Entity 2 responded …: "the reply" | mqLen=1
    chat_save: [/ preview="[\s\S]*$/, ` preview="${RENTAL_REPLY}"`],
    org_forward: [/: "[\s\S]*$/, `: "${RENTAL_REPLY}"`],
    org_forward_skip: [/: "[\s\S]*$/, `: "${RENTAL_REPLY}"`],
    org_forward_fallback: [/: "[\s\S]*$/, `: "${RENTAL_REPLY}"`],
};
const MARGIN_MS = 60 * 1000;

// server_logs.created_at has no time zone: read the contract times the same way.
const RENTALS_SQL = `SELECT l.owner_entity_id AS entity_id, c.status, c.created_at::timestamp, c.ends_at::timestamp, c.actual_ended_at::timestamp
    FROM rental_contracts c JOIN bot_listings l ON l.id = c.listing_id
    WHERE l.owner_device_id = $1`;

const at = (value, otherwise) => (value ? new Date(value).getTime() : otherwise);

function withoutOtherDevices(message, deviceId, devices) {
    return message
        .replace(/(routed reply to(?: sender)?|targetDeviceId) [^\s:]+/g, `$1 ${OTHER_DEVICE}`)
        .replace(/(xdevice:)([^\s:"]+)(?=:owner->)/g, (all, start, id) => (id === deviceId ? all : start + OTHER_DEVICE))
        .replace(/[\w-]{8,}/g, word => (word !== deviceId && Object.hasOwn(devices, word) ? OTHER_DEVICE : word));
}

/** Text anywhere in the details of a line; ids of other devices also by the name of their field. */
function ownDetails(value, own) {
    if (typeof value === 'string') return withoutOtherDevices(value, own.deviceId, own.devices);
    if (Array.isArray(value)) return value.map(item => ownDetails(item, own));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
        .filter(([key, item]) => !/deviceId$/i.test(key) || item === own.deviceId)
        .map(([key, item]) => [key, ownDetails(item, own)]));
}

function duringRental(row, rentals) {
    const time = at(row.created_at ?? row.createdAt, 0);
    const entityId = Number(row.entity_id ?? row.entityId);
    return rentals.some(rental => {
        const end = at(rental.actual_ended_at, OPEN_CONTRACT.has(rental.status) ? Infinity : at(rental.ends_at, Infinity));
        return Number(rental.entity_id) === entityId
            && time >= at(rental.created_at, 0) - MARGIN_MS && time <= end + MARGIN_MS;
    });
}

/**
 * @param {object[]} rows server_logs rows of one device, or the copies of them in a feedback report
 * @param {object} options
 * @param {string} options.deviceId
 * @param {object} options.devices all known devices by id
 * @param {object[]|null} options.rentals rows of RENTALS_SQL; null when they could not be read,
 *   and then every reply is treated as one for a renter
 */
function ownLogLines(rows, { deviceId, devices = {}, rentals }) {
    return rows.map(row => {
        let message = String(row.message || '');
        const reply = Object.hasOwn(REPLY_TEXT, String(row.category)) && REPLY_TEXT[row.category];
        if (reply && (!rentals || duringRental(row, rentals))) message = message.replace(...reply);
        if (row.category === 'cross_speak_push') message = message.replace(/ FAILED: [\s\S]*$/, ' FAILED');
        const line = { ...row, message: withoutOtherDevices(message, deviceId, devices) };
        if (row.metadata) line.metadata = ownDetails(row.metadata, { deviceId, devices });
        return line;
    });
}

/** The same, with the contracts read from the database. */
async function readOwnLogLines(pool, rows, { deviceId, devices }) {
    const rentals = rows.some(row => Object.hasOwn(REPLY_TEXT, String(row.category)))
        ? await pool.query(RENTALS_SQL, [deviceId]).then(result => result.rows, () => null)
        : [];
    return ownLogLines(rows, { deviceId, devices, rentals });
}

module.exports = { ownLogLines, readOwnLogLines, RENTAL_REPLY };
