/**
 * Chat semantic embedding infrastructure for pgvector-backed search.
 *
 * Safe to load even when pgvector is unavailable: `initSchema()` silently
 * degrades by flipping the module's `vectorEnabled` flag to false, and all
 * downstream calls route through keyword fallback instead.
 */

const { generateEmbedding, toPgVectorLiteral, pickProvider, DEFAULT_DIM } = require('./embedding-client');
const { agentMayRead } = require('./chat-visibility');

let vectorEnabled = false;  // set true after successful schema init
let poolRef = null;
const EXPECTED_VECTOR_TYPE = `vector(${DEFAULT_DIM})`;

// With the local model, a new message is only marked as waiting (embedded_at = 'epoch') until there is enough for one
// round: starting the model for every message would keep it in memory all day. A search first embeds the waiting
// messages of its own device; those it has no time for it looks through by keyword. Rows without the mark (written by
// other code, or from before the feature) are left alone, as they always were.
const CHECK_EVERY_MS = 5 * 60 * 1000;
const ROUND_AT_COUNT = 100, ROUND_AT_AGE_MS = 60 * 60 * 1000;
const ROUND_LIMIT = 500, SEARCH_LIMIT = 200;
const SEARCH_PATIENCE_MS = 15 * 1000, SEARCH_CATCH_UP_MS = 5 * 1000;
const TRIES_PER_TEXT = 3, CRASHES_PER_ROUND = 3;
const WAITING = `embedding IS NULL AND embedded_at = 'epoch'`;

function vectorDim(vec) {
    return Array.isArray(vec) ? vec.length : null;
}

function hasExpectedDim(vec) {
    return vectorDim(vec) === DEFAULT_DIM;
}

async function normalizeEmbeddingColumn(pool) {
    const result = await pool.query(`
        SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) AS column_type
        FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = 'chat_messages'::regclass
          AND a.attname = 'embedding'
          AND NOT a.attisdropped
        LIMIT 1
    `);
    const columnType = result.rows?.[0]?.column_type;
    if (!columnType || columnType === EXPECTED_VECTOR_TYPE) return;

    console.warn(`[ChatEmbedding] normalizing embedding column ${columnType} -> ${EXPECTED_VECTOR_TYPE}`);
    await pool.query('DROP INDEX IF EXISTS idx_chat_embedding_hnsw');
    await pool.query(`
        UPDATE chat_messages
        SET embedding = NULL, embedded_at = NULL
        WHERE embedding IS NOT NULL
          AND vector_dims(embedding) <> ${DEFAULT_DIM}
    `);
    await pool.query(`
        ALTER TABLE chat_messages
        ALTER COLUMN embedding TYPE vector(${DEFAULT_DIM})
        USING embedding::vector(${DEFAULT_DIM})
    `);
}

async function initSchema(pool) {
    poolRef = pool;
    // Soft-fail each step independently so ALTER succeeds even if EXTENSION is
    // privileged-only on this PG install (common on hosted PG).
    let extensionOk = false;
    try {
        await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
        extensionOk = true;
    } catch (err) {
        console.warn('[ChatEmbedding] pgvector extension unavailable:', err.message);
    }
    if (!extensionOk) {
        vectorEnabled = false;
        return false;
    }
    try {
        await pool.query(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS embedding vector(${DEFAULT_DIM})`);
        await pool.query(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMP WITH TIME ZONE`);
        await normalizeEmbeddingColumn(pool);
    } catch (err) {
        console.warn('[ChatEmbedding] embedding column migration failed:', err.message);
        vectorEnabled = false;
        return false;
    }
    try {
        // HNSW is fast; falls back to sequential scan if index not present. Safe either way.
        // Build single-threaded: a parallel index build (max_parallel_maintenance_workers>0)
        // allocates a ~60MB dynamic-shared-memory segment in the container's /dev/shm, which is
        // too small on hosted PG (Railway ~64MB) and fails with "could not resize shared memory
        // segment ... No space left on device". Pinning the setting to 0 on the build connection
        // avoids /dev/shm entirely so the index actually builds (was perpetually falling back to
        // seq-scan). Use a dedicated client so the SET applies to the same session as the build.
        const idxClient = await pool.connect();
        try {
            await idxClient.query('SET max_parallel_maintenance_workers = 0');
            await idxClient.query(`CREATE INDEX IF NOT EXISTS idx_chat_embedding_hnsw
                ON chat_messages USING hnsw (embedding vector_cosine_ops)`);
        } finally {
            idxClient.release();
        }
    } catch (err) {
        console.warn('[ChatEmbedding] HNSW index creation failed (search still works, just slower):', err.message);
    }
    vectorEnabled = true;
    console.log('[ChatEmbedding] pgvector schema ready');
    if (pickProvider() === 'local' && !checkTimer) {
        checkTimer = setInterval(() => { runRoundIfDue(); }, CHECK_EVERY_MS);
        checkTimer.unref();
    }
    return true;
}

function isVectorEnabled() { return vectorEnabled; }

let checkTimer = null;
let roundRunning = false;
const tries = new Map();     // message id → how often its text made the model fail

/**
 * Embeds waiting messages one by one: of one device newest first, else of all oldest first. Stops at the first
 * failure that is not about the text itself; what is left waits for the next round. When the model fails on a text, a
 * plain one is tried next: only if that works is the text to blame. A text the model fails on TRIES_PER_TEXT times, or
 * that has nothing to embed, is marked done without a vector (embedded_at set, embedding empty): keyword search still
 * finds it. Never throws. Returns how many messages got a vector.
 */
async function embedWaiting({ deviceId = null, limit = ROUND_LIMIT, budgetMs = Infinity } = {}) {
    if (!vectorEnabled || !poolRef) return 0;
    const until = Date.now() + budgetMs;
    let done = 0, crashes = 0;
    const embed = text => {
        const left = until - Date.now();
        return generateEmbedding(text, { role: 'passage', throwErrors: true, ...(Number.isFinite(left) ? { patienceMs: Math.max(left, 1) } : {}) });
    };
    try {
        const { rows } = await poolRef.query(
            `SELECT id, text FROM chat_messages WHERE ${WAITING}${deviceId ? ' AND device_id = $2' : ''}
             ORDER BY created_at ${deviceId ? 'DESC' : 'ASC'} LIMIT $1`,
            deviceId ? [limit, deviceId] : [limit]
        );
        for (const { id, text } of rows) {
            if (Date.now() >= until) break;
            let literal = null;
            try {
                const vec = await embed(text);
                if (vec && !hasExpectedDim(vec)) throw Object.assign(new Error(`dim=${vectorDim(vec)} expected=${DEFAULT_DIM}`), { code: 'MODEL' });
                literal = toPgVectorLiteral(vec);
            } catch (err) {
                if (err.code === 'CRASH') crashes++;
                const textToBlame = (err.code === 'TEXT' || err.code === 'CRASH') && crashes < CRASHES_PER_ROUND
                    && await embed('ok').then(Boolean, () => false);
                if (!textToBlame) {
                    if (err.code !== 'BUSY') console.warn('[ChatEmbedding] model unavailable, the rest waits:', err.message);
                    break;
                }
                const n = (tries.get(id) || 0) + 1;
                tries.set(id, n);
                console.warn(`[ChatEmbedding] message ${id} failed (${n}/${TRIES_PER_TEXT}):`, err.message);
                if (n < TRIES_PER_TEXT) continue;
            }
            tries.delete(id);
            await poolRef.query(
                'UPDATE chat_messages SET embedding = $1::vector, embedded_at = NOW() WHERE id = $2 AND embedding IS NULL',
                [literal, id]
            );
            if (literal) done++;
        }
    } catch (err) {
        console.warn('[ChatEmbedding] round failed:', err.message);
    }
    return done;
}

/** A round over all devices, once enough messages wait or one has waited long enough. */
async function runRoundIfDue() {
    if (roundRunning || !vectorEnabled || !poolRef) return 0;
    roundRunning = true;
    try {
        const { rows: [waiting] } = await poolRef.query(
            `SELECT COUNT(*)::int AS n, MIN(created_at) < NOW() - $1 * INTERVAL '1 millisecond' AS old FROM chat_messages WHERE ${WAITING}`,
            [ROUND_AT_AGE_MS]
        );
        if (!waiting || (waiting.n < ROUND_AT_COUNT && !waiting.old)) return 0;
        return await embedWaiting();
    } catch (err) {
        console.warn('[ChatEmbedding] check failed:', err.message);
        return 0;
    } finally {
        roundRunning = false;
    }
}

/**
 * The vector of a search text, or null when there is none in time (the caller then searches by keyword). With the
 * local model, the device's waiting messages are embedded first.
 */
async function prepareSearch(deviceId, queryText, opts = {}) {
    if (!vectorEnabled) return null;
    const local = pickProvider() === 'local';
    const vec = await generateEmbedding(queryText, { ...opts, deviceId, ...(local ? { patienceMs: SEARCH_PATIENCE_MS } : {}) });
    if (vec && local) {
        const from = Date.now();
        await embedWaiting({ deviceId, limit: SEARCH_LIMIT, budgetMs: SEARCH_CATCH_UP_MS });
        if (Date.now() - from >= SEARCH_CATCH_UP_MS && !roundRunning) {      // out of time: the rest while the caller reads, for the next search
            roundRunning = true;
            embedWaiting({ deviceId }).finally(() => { roundRunning = false; });
        }
    }
    return vec;
}

/** Keyword matches among the messages a search had no time to embed first. */
async function searchWaitingByKeyword(deviceId, queryText, opts = {}) {
    if (!vectorEnabled || pickProvider() !== 'local') return [];
    return searchByKeyword(deviceId, queryText, { ...opts, waitingOnly: true });
}

/**
 * Fire-and-forget: generates an embedding for the message and writes it to
 * chat_messages.embedding. Safe to call when the pipeline is disabled — it
 * becomes a no-op. With the local model the message waits for the next round.
 */
function embedMessageAsync(messageId, text, opts = {}) {
    if (!vectorEnabled || !messageId || !text) return;
    if (pickProvider() === 'local') {
        poolRef.query(`UPDATE chat_messages SET embedded_at = 'epoch' WHERE id = $1 AND embedding IS NULL`, [messageId])
            .catch(err => console.warn('[ChatEmbedding] could not queue', messageId, err.message));
        return;
    }
    setImmediate(async () => {
        try {
            // Stored chat messages are "passages" for asymmetric (e5-style) local
            // models; the role hint is ignored by symmetric providers (openai/voyage).
            const vec = await generateEmbedding(text, { ...opts, role: 'passage' });
            if (!vec) return;
            if (!hasExpectedDim(vec)) {
                console.warn(`[ChatEmbedding] skip embedding write for ${messageId}: dim=${vectorDim(vec)} expected=${DEFAULT_DIM}`);
                return;
            }
            const literal = toPgVectorLiteral(vec);
            if (!literal) return;
            await poolRef.query(
                `UPDATE chat_messages SET embedding = $1::vector, embedded_at = NOW() WHERE id = $2`,
                [literal, messageId]
            );
        } catch (err) {
            // Non-critical: silently skip
            if (!err.message.includes('does not exist')) {
                console.warn('[ChatEmbedding] embedMessageAsync failed for', messageId, err.message);
            }
        }
    });
}

/** With opts.agentCode the reader is an agent, not the owner. */
function agentFilter(deviceId, opts, params, column) {
    if (opts.agentCode === undefined) return '';
    const own = agentMayRead(deviceId, opts.agentCode, params.length + 1, column);
    params.push(...own.values);
    return ' AND ' + own.sql;
}

/**
 * Semantic cosine search using pgvector. Caller must pre-auth.
 * @returns {Promise<Array>} rows: {id, text, created_at, distance, is_from_user, is_from_bot, entity_id, source}
 */
async function searchBySemantic(deviceId, queryEmbedding, opts = {}) {
    if (!vectorEnabled || !queryEmbedding) return [];
    if (!hasExpectedDim(queryEmbedding)) {
        console.warn(`[ChatEmbedding] skip semantic search: query dim=${vectorDim(queryEmbedding)} expected=${DEFAULT_DIM}`);
        return [];
    }
    const literal = toPgVectorLiteral(queryEmbedding);
    if (!literal) return [];
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 5, 1), 50);
    const params = [deviceId, literal, limit];
    let filter = '';
    if (opts.entityId != null && Number.isInteger(opts.entityId)) {
        filter = ` AND entity_id = $${params.length + 1}`;
        params.push(opts.entityId);
    }
    filter += agentFilter(deviceId, opts, params);
    const sql = `
        SELECT id, entity_id, text, source, is_from_user, is_from_bot, created_at,
               embedding <=> $2::vector AS distance
        FROM chat_messages
        WHERE device_id = $1 AND embedding IS NOT NULL${filter}
        ORDER BY embedding <=> $2::vector
        LIMIT $3
    `;
    const result = await poolRef.query(sql, params);
    return result.rows;
}

/**
 * Keyword (ILIKE) fallback when pgvector isn't available or API key missing.
 * Not as smart but always works.
 */
async function searchByKeyword(deviceId, queryText, opts = {}) {
    if (!poolRef || !queryText) return [];
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 5, 1), 50);
    const like = '%' + queryText.replace(/[\\%_]/g, '\\$&') + '%';
    const params = [deviceId, like, limit];
    let filter = '';
    if (opts.entityId != null && Number.isInteger(opts.entityId)) {
        filter = ` AND entity_id = $${params.length + 1}`;
        params.push(opts.entityId);
    }
    filter += agentFilter(deviceId, opts, params);
    if (opts.waitingOnly) filter += ` AND ${WAITING}`;
    const sql = `
        SELECT id, entity_id, text, source, is_from_user, is_from_bot, created_at
        FROM chat_messages
        WHERE device_id = $1 AND text ILIKE $2 ESCAPE '\\'${filter}
        ORDER BY created_at DESC
        LIMIT $3
    `;
    const result = await poolRef.query(sql, params);
    return result.rows;
}

async function countUnembeddedForDevice(deviceId) {
    if (!vectorEnabled || !poolRef) return 0;
    try {
        const r = await poolRef.query(
            `SELECT COUNT(*)::int AS n FROM chat_messages WHERE device_id = $1 AND embedding IS NULL AND text IS NOT NULL`,
            [deviceId]
        );
        return r.rows[0]?.n || 0;
    } catch (err) {
        console.warn('[ChatEmbedding] countUnembeddedForDevice failed:', err.message);
        return 0;
    }
}

/**
 * Look up a single chat message scoped to device. Returns null if not found
 * or if the pool isn't initialized.
 */
async function findMessage(deviceId, messageId) {
    if (!poolRef || !deviceId || !messageId) return null;
    const hasEmbeddingExpr = vectorEnabled ? '(embedding IS NOT NULL)' : 'FALSE';
    try {
        const r = await poolRef.query(
            `SELECT id, entity_id, text, source, is_from_user, is_from_bot, created_at,
                    ${hasEmbeddingExpr} AS has_embedding
             FROM chat_messages
             WHERE id = $1 AND device_id = $2
             LIMIT 1`,
            [messageId, deviceId]
        );
        return r.rows[0] || null;
    } catch (err) {
        console.warn('[ChatEmbedding] findMessage failed:', err.message);
        return null;
    }
}

/**
 * Nearest-neighbor search anchored on a stored message's embedding. Excludes
 * the anchor message itself. Returns [] when pgvector is off or the anchor
 * has no embedding — caller decides fallback strategy.
 */
async function searchRelatedBySemantic(deviceId, messageId, opts = {}) {
    if (!vectorEnabled || !poolRef || !deviceId || !messageId) return [];
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 5, 1), 50);
    const params = [deviceId, messageId, limit];
    let filter = '';
    if (opts.entityId != null && Number.isInteger(opts.entityId)) {
        filter = ` AND c.entity_id = $${params.length + 1}`;
        params.push(opts.entityId);
    }
    filter += agentFilter(deviceId, opts, params, 'c.source');
    const sql = `
        WITH anchor AS (
            SELECT embedding FROM chat_messages
            WHERE id = $2 AND device_id = $1 AND embedding IS NOT NULL
        )
        SELECT c.id, c.entity_id, c.text, c.source, c.is_from_user, c.is_from_bot, c.created_at,
               c.embedding <=> (SELECT embedding FROM anchor) AS distance
        FROM chat_messages c
        WHERE c.device_id = $1
          AND c.embedding IS NOT NULL
          AND c.id <> $2
          AND EXISTS (SELECT 1 FROM anchor)${filter}
        ORDER BY c.embedding <=> (SELECT embedding FROM anchor)
        LIMIT $3
    `;
    const result = await poolRef.query(sql, params);
    return result.rows;
}

module.exports = {
    initSchema,
    isVectorEnabled,
    embedMessageAsync,
    embedWaiting,
    runRoundIfDue,
    prepareSearch,
    searchWaitingByKeyword,
    searchBySemantic,
    searchByKeyword,
    countUnembeddedForDevice,
    findMessage,
    searchRelatedBySemantic
};
