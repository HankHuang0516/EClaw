'use strict';

// The last complete Stray Map index (aihankapps-stray-map-index.js), kept in the main site's Postgres so a
// restart or deploy serves the numbers it had instead of starting from an empty memory and showing the few
// animals of one world read for the minutes the whole world takes to read again. One row, replaced whole;
// the index decides when a snapshot is worth writing and what is in it. What is stored is the record as the
// page may show it (already masked by aihankapps-stray-map-text.js), never the App API's raw record.

const TABLE = 'aihankapps_stray_map_snapshot';
const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        snapshot JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
];

function createSnapshotStore({ getPool, isReady = () => true } = {}) {
    let prepared = null;
    function prepare(pool) {
        if (!prepared) {
            prepared = (async () => { for (const sql of SCHEMA) await pool.query(sql); })()
                .catch(error => { prepared = null; throw error; });
        }
        return prepared;
    }
    function pool() {
        if (!isReady()) throw new Error('stray map snapshot store is not ready');
        const value = getPool();
        if (!value) throw new Error('stray map snapshot store has no pool');
        return value;
    }
    return {
        async load() {
            const db = pool();
            await prepare(db);
            const { rows } = await db.query(`SELECT snapshot FROM ${TABLE} WHERE id = 1`);
            return rows.length ? rows[0].snapshot : null;
        },
        async save(snapshot) {
            const db = pool();
            await prepare(db);
            await db.query(
                `INSERT INTO ${TABLE} (id, snapshot, updated_at) VALUES (1, $1::jsonb, NOW())
                 ON CONFLICT (id) DO UPDATE SET snapshot = EXCLUDED.snapshot, updated_at = NOW()`,
                [JSON.stringify(snapshot)]);
        },
    };
}

module.exports = { createSnapshotStore, TABLE, SCHEMA };
