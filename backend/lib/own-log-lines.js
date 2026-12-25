/**
 * Server log lines as their own device reads them. A line can still mention someone
 * else: the device on the other end of a message, or a person renting the entity.
 */
const OTHER_DEVICE = '(other device)';
const RENTAL_REPLY = '(rental reply)';
const OPEN_CONTRACT = new Set(['reserved', 'active', 'suspended_insufficient_funds']);
const REPLY_CATEGORIES = new Set(['transform', 'speakto_push']);
const MARGIN_MS = 60 * 1000;

const RENTALS_SQL = `SELECT l.owner_entity_id AS entity_id, c.status, c.created_at, c.ends_at, c.actual_ended_at
    FROM rental_contracts c JOIN bot_listings l ON l.id = c.listing_id
    WHERE l.owner_device_id = $1`;

const at = (value, otherwise) => (value ? new Date(value).getTime() : otherwise);

function withoutOtherDevices(message, deviceId, devices) {
    return message
        .replace(/(routed reply to(?: sender)?|targetDeviceId) [^\s:]+/g, `$1 ${OTHER_DEVICE}`)
        .replace(/[\w-]{8,}/g, word => (word !== deviceId && Object.hasOwn(devices, word) ? OTHER_DEVICE : word));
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
        if (REPLY_CATEGORIES.has(row.category) && (!rentals || duringRental(row, rentals))) {
            // "IDLE: the reply" and "[A2A_BOT_REPLY] Entity 2 responded …: "the reply" | mqLen=1"
            message = message.replace(/: [\s\S]*$/, `: ${RENTAL_REPLY}`);
        }
        if (row.category === 'cross_speak_push') message = message.replace(/ FAILED: [\s\S]*$/, ' FAILED');
        const line = { ...row, message: withoutOtherDevices(message, deviceId, devices) };
        if (row.metadata && typeof row.metadata === 'object') {
            line.metadata = Object.fromEntries(Object.entries(row.metadata).filter(([key, value]) => !/deviceId$/i.test(key) || value === deviceId));
        }
        return line;
    });
}

/** The same, with the contracts read from the database. */
async function readOwnLogLines(pool, rows, { deviceId, devices }) {
    const rentals = rows.some(row => REPLY_CATEGORIES.has(row.category))
        ? await pool.query(RENTALS_SQL, [deviceId]).then(result => result.rows, () => null)
        : [];
    return ownLogLines(rows, { deviceId, devices, rentals });
}

module.exports = { ownLogLines, readOwnLogLines, RENTAL_REPLY };
