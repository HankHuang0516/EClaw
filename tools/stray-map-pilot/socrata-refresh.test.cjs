'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createKingRefresh } = require('./king-county-refresh.cjs');
const { createMontgomeryRefresh } = require('./montgomery-refresh.cjs');

for (const [name, create] of [['King County', createKingRefresh], ['Montgomery County', createMontgomeryRefresh]]) {
    test(`${name} rejects a potentially truncated official snapshot without changing visibility`, async () => {
        let updates = 0;
        const pool = { query: async sql => {
            if (/^SELECT/.test(sql.trim())) return { rows: [{ record_key: 'a'.repeat(64) }] };
            updates++; return { rowCount: 1 };
        } };
        const worker = create({ pool, ready: async () => {}, enabled: () => true,
            request: async () => Response.json(Array.from({ length: 2000 }, () => ({}))) });
        await assert.rejects(worker.refresh(), /SNAPSHOT_INCOMPLETE/);
        assert.equal(updates, 0);
    });
}
