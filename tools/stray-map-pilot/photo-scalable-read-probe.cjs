'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { install } = require('./photo-intake.cjs');

const DSN = 'postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_photo_read_fixture';
const BASE = '/external-intake/v1';
async function main() {
    assert.equal(process.env.DATABASE_URL, DSN);
    assert.equal(process.platform, 'linux'); assert.equal(process.arch, 'x64');
    const deps = createRequire('/app/package.json');
    const { Pool } = deps('pg');
    const pool = new Pool({ connectionString: DSN, max: 4, connectionTimeoutMillis: 2000, query_timeout: 5000 });
    const app = deps('fastify')();
    let clock = Date.parse('2026-12-04T00:00:00Z');
    const now = () => new Date(clock).toISOString();
    const hit = path => app.inject({ method: 'GET', url: BASE + path });
    try {
        await install(app, { pool, verifyRead: async () => ({}), verifyWrite: async () => ({}), enabled: () => true,
            nokillRefresh: false, museauxRefresh: false, now });
        await app.ready();
        assert.equal((await hit('/photo-cards')).statusCode, 200);
        const payload = { source: { publisherId: 'king-county-ras', datasetId: 'found-animals-azpa-gwmk', recordKey: 'PRIVATE_SOURCE_KEY' },
            report: { type: 'FOUND', custody: { status: 'UNKNOWN' } }, animal: { kind: 'DOG' },
            display: { title: 'Synthetic animal', description: 'Synthetic only', locale: 'en-US' },
            observation: { precision: 'UNKNOWN' }, location: { countryCode: 'US', regionCode: 'US-WA', sensitivity: 'NONE' } };
        await pool.query(`INSERT INTO stray_dot_photo_v1.tips
            (id,publisher,dataset,record_key,fingerprint,payload,evidence,image,image_hash,submitted_at,visible_until,withdrawn_at)
            SELECT 'photo_' || lpad(to_hex(n),32,'0'), 'fixture','fixture',n::text,'fixture',
                CASE WHEN n % 2 = 0 THEN jsonb_set(jsonb_set($1::jsonb,'{animal,kind}','"CAT"'),'{location,regionCode}','"US-MD"') ELSE $1::jsonb END,
                '{"sourceEvidence":{"status":"ACTIVE","checkedAt":"2026-12-04T00:00:00Z"}}'::jsonb,
                'synthetic'::bytea, 'test', $2::timestamptz - ((n / 2)::text || ' milliseconds')::interval,
                $2::timestamptz + interval '1 hour', CASE WHEN n=10022 THEN $2::timestamptz ELSE NULL END
            FROM generate_series(1,10022) n`, [JSON.stringify(payload), now()]);
        await pool.query("UPDATE stray_dot_photo_v1.tips SET visible_until=$1::timestamptz - interval '1 second' WHERE record_key='10021'", [now()]);
        await pool.query('CREATE INDEX stray_photo_cards_order_idx ON stray_dot_photo_v1.tips(submitted_at DESC,id DESC) WHERE withdrawn_at IS NULL');
        await pool.query('ANALYZE stray_dot_photo_v1.tips');
        const plan = (await pool.query(`EXPLAIN SELECT id FROM stray_dot_photo_v1.tips
            WHERE withdrawn_at IS NULL AND visible_until>$1 ORDER BY submitted_at DESC,id DESC LIMIT 201`, [now()])).rows;
        assert.match(plan.map(x => x['QUERY PLAN']).join('\n'), /stray_photo_cards_order_idx/);
        const first = (await hit('/photo-cards')).json();
        assert.equal(first.cards.length, 10); assert.ok(first.nextCursor);
        const oldNext = (await hit('/photo-cards?cursor=' + first.nextCursor)).json();
        assert.equal(oldNext.cards.length, 10);
        assert.equal(new Set([...first.cards, ...oldNext.cards].map(x => x.id)).size, 20);
        let cursor = null, pages = 0, seen = new Set();
        do {
            const response = await hit('/photo-cards?limit=200' + (cursor ? '&cursor=' + cursor : ''));
            assert.equal(response.statusCode, 200, response.body);
            const body = response.json();
            assert.ok(body.cards.length <= 200);
            for (const c of body.cards) {
                assert.ok(!seen.has(c.id)); seen.add(c.id);
                assert.equal(c.mapMarkerEligible, false); assert.equal(c.location.coordinates, null);
                assert.match(c.photo.url, /^\/external-intake\/v1\/photo-media\/photo_[a-f0-9]{32}$/);
                assert.ok(!JSON.stringify(c).includes('PRIVATE_SOURCE_KEY'));
            }
            cursor = body.nextCursor; pages++;
            assert.ok(pages <= 51);
        } while (cursor);
        assert.equal(seen.size, 10020); assert.equal(pages, 51);
        assert.ok(!seen.has('photo_' + (10021).toString(16).padStart(32, '0')));
        assert.ok(!seen.has('photo_' + (10022).toString(16).padStart(32, '0')));
        for (const [query, predicate] of [
            ['country=US&region=US-MD&kind=CAT&type=FOUND', c => c.location.regionCode === 'US-MD' && c.animalKind === 'CAT'],
            ['country=US&region=US-WA&kind=DOG', c => c.location.regionCode === 'US-WA' && c.animalKind === 'DOG'],
        ]) {
            const body = (await hit('/photo-cards?limit=200&' + query)).json();
            assert.equal(body.cards.length, 200); assert.ok(body.cards.every(predicate));
            const following = (await hit('/photo-cards?limit=200&' + query + '&cursor=' + body.nextCursor)).json();
            assert.equal(following.cards.length, 200); assert.ok(following.cards.every(predicate));
            assert.equal(new Set([...body.cards, ...following.cards].map(c => c.id)).size, 400);
        }
        const invalid = ['limit=0', 'limit=201', 'limit=01', 'limit=-1', 'limit=1.0', 'limit=999999', 'limit=1&limit=2',
            'cursor=bad', 'country=us', 'country=US&region=FR-NOR', 'region=US-WA%27', 'kind=cat', 'type=FOUND%27%20OR%201%3D1--',
            'q=cat', 'source=anything', 'offset=10', '__proto__=x'];
        for (const q of invalid) {
            const response = await hit('/photo-cards?' + q);
            assert.equal(response.statusCode, 400, q + ' ' + response.body);
            assert.equal(response.json().error, 'INVALID_QUERY');
        }
        assert.equal((await hit('/photo-media/photo_' + '0'.repeat(32) + '?limit=2')).statusCode, 400);
        const staleCursor = first.nextCursor;
        await pool.query('UPDATE stray_dot_photo_v1.tips SET withdrawn_at=$1 WHERE id=$2', [now(), staleCursor]);
        const nextAfterWithdrawal = (await hit('/photo-cards?cursor=' + staleCursor)).json();
        assert.deepEqual(nextAfterWithdrawal.cards.map(x => x.id), oldNext.cards.map(x => x.id));
        assert.ok(!(await hit('/photo-cards?limit=200')).json().cards.some(c => c.id === staleCursor));
        clock += 3600001;
        assert.deepEqual((await hit('/photo-cards?limit=200')).json().cards, []);
        console.log(JSON.stringify({ synthetic: true, database: 'isolated PostgreSQL', seeded: 10022, visibleAtStart: 10020,
            pages, legacyDefaultAndCursor: true, uniqueKeyset: true, filters: true, invalidQueries: invalid.length,
            withdrawAndExpiryHidden: true, withdrawnCursorAnchor: true, coordinatesNotInvented: true,
            privateSourceKeyHidden: true, indexedOrderPlan: true, scanSnapshot: false }));
    } finally { await app.close(); await pool.end(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
