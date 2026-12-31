/**
 * Device Telemetry Module
 *
 * Structured debug buffer per device (~1 MB cap).
 * Captures device-side operations (pushed from client) and
 * backend-side API calls (auto-captured via middleware).
 *
 * Entry types:
 *   From device:  page_view, user_action, user_input, bot_response,
 *                 push_received, error, lifecycle
 *   From backend: api_req, push_sent, gatekeeper
 */

const MAX_BUFFER_BYTES = 1024 * 1024; // 1 MB per device
const MAX_ENTRIES      = 5000;         // safety cap (avoids runaway row counts)
const PRUNE_BATCH      = 500;          // delete this many oldest rows when pruning

// In-memory size cache: deviceId → { totalBytes, entryCount }
const sizeCache = {};

// Optional serverLog (set via initTelemetryTable)
let _serverLog = null;

// ============================================
// DB SETUP
// ============================================

/**
 * Create the telemetry table (call once at startup).
 * @param {import('pg').Pool} pool
 */
async function initTelemetryTable(pool, serverLog) {
    if (!pool) return;
    if (serverLog) _serverLog = serverLog;
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS device_telemetry (
                id         SERIAL PRIMARY KEY,
                device_id  TEXT        NOT NULL,
                ts         BIGINT      NOT NULL,
                type       VARCHAR(32) NOT NULL,
                action     VARCHAR(128),
                page       VARCHAR(64),
                input      JSONB,
                output     JSONB,
                duration   INTEGER,
                meta       JSONB,
                size_bytes INTEGER     DEFAULT 0,
                created_at TIMESTAMP   DEFAULT NOW()
            )
        `);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_dtel_device    ON device_telemetry(device_id)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_dtel_device_ts ON device_telemetry(device_id, ts DESC)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_dtel_type      ON device_telemetry(device_id, type)`);
        console.log('[Telemetry] Database table ready');
    } catch (err) {
        console.error('[Telemetry] Failed to create table:', err.message);
    }
}

// ============================================
// SIZE MANAGEMENT
// ============================================

/**
 * Load size cache for a device (lazy, on first access).
 */
async function ensureSizeCache(pool, deviceId) {
    if (sizeCache[deviceId]) return sizeCache[deviceId];
    if (!pool) {
        sizeCache[deviceId] = { totalBytes: 0, entryCount: 0 };
        return sizeCache[deviceId];
    }
    try {
        const r = await pool.query(
            `SELECT COALESCE(SUM(size_bytes), 0) AS total, COUNT(*) AS cnt
             FROM device_telemetry WHERE device_id = $1`,
            [deviceId]
        );
        sizeCache[deviceId] = {
            totalBytes: parseInt(r.rows[0].total) || 0,
            entryCount: parseInt(r.rows[0].cnt) || 0
        };
    } catch (err) {
        // Don't throw — telemetry must never break callers — but at least log
        // so schema drift on device_telemetry doesn't silently disable pruning.
        console.warn('[DeviceTelemetry] ensureSizeCache failed for', deviceId, ':', err.message);
        sizeCache[deviceId] = { totalBytes: 0, entryCount: 0 };
    }
    return sizeCache[deviceId];
}

/**
 * Prune oldest entries until the device is under its quota.
 */
async function pruneIfNeeded(pool, deviceId, incomingBytes = 0, incomingEntries = 0) {
    if (!pool) return;
    const cache = await ensureSizeCache(pool, deviceId);
    // Include the size of what the caller is about to insert — a buffer
    // sitting just under the cap must still make room, otherwise every
    // new entry overflows and gets dropped while prune never triggers.
    if (cache.totalBytes + incomingBytes <= MAX_BUFFER_BYTES &&
        cache.entryCount + incomingEntries <= MAX_ENTRIES) return;

    const prevEntryCount = cache.entryCount;
    try {
        // Delete oldest PRUNE_BATCH entries and recalculate
        await pool.query(
            `DELETE FROM device_telemetry
             WHERE id IN (
                 SELECT id FROM device_telemetry
                 WHERE device_id = $1
                 ORDER BY ts ASC
                 LIMIT $2
             )`,
            [deviceId, PRUNE_BATCH]
        );
        // Recalculate from DB
        const r = await pool.query(
            `SELECT COALESCE(SUM(size_bytes), 0) AS total, COUNT(*) AS cnt
             FROM device_telemetry WHERE device_id = $1`,
            [deviceId]
        );
        // Mutate in place — appendEntries holds a reference to this object;
        // reassigning would leave its post-prune capacity check reading stale
        // full-buffer numbers and dropping every new entry.
        cache.totalBytes = parseInt(r.rows[0].total) || 0;
        cache.entryCount = parseInt(r.rows[0].cnt) || 0;
        if (process.env.DEBUG === 'true') console.log(`[Telemetry] Pruned ${PRUNE_BATCH} entries for ${deviceId}, now ${sizeCache[deviceId].entryCount} entries / ${(sizeCache[deviceId].totalBytes / 1024).toFixed(1)} KB`);
        if (_serverLog) _serverLog('info', 'telemetry', `[Telemetry] Pruned ${PRUNE_BATCH} entries for ${deviceId}, now ${sizeCache[deviceId].entryCount} entries / ${(sizeCache[deviceId].totalBytes / 1024).toFixed(1)} KB`, { deviceId });

        // Recurse if still no room — but only if the last pass actually
        // deleted something, so an oversized incoming entry (or an empty
        // table) can never spin forever.
        const stillNoRoom = cache.totalBytes + incomingBytes > MAX_BUFFER_BYTES ||
                            cache.entryCount + incomingEntries > MAX_ENTRIES;
        if (stillNoRoom && cache.entryCount < prevEntryCount && cache.entryCount > 0) {
            await pruneIfNeeded(pool, deviceId, incomingBytes, incomingEntries);
        }
    } catch (err) {
        console.error('[Telemetry] Prune error:', err.message);
    }
}

// ============================================
// WRITE
// ============================================

// What is written to the AI assistant is not logged, here or by the installed apps: it is deleted within days (see the privacy page).
const ASSISTANT = /\/api\/ai-support\/chat(?:\/|$)/;
// Nor where a device is: the server keeps that in memory only.
const POSITION = /\/api\/(?:device\/location|gps)(?:\/|$)/;
const POSITION_KEYS = new Set(['lat', 'lng', 'latitude', 'longitude']);
// A crash report of the Android app ends with lines of its own log; these ones have a position.
const POSITION_LINES = /(\[Location\] [A-Za-z ]+: )[-\d.]+, ?[-\d.]+/g;

// Deeper than this nothing is recorded.
const MAX_DEPTH = 8;

// Sensitive keys to strip from logged data
const SENSITIVE_KEYS = ['deviceSecret', 'botSecret', 'password', 'secret', 'token', 'jwt', 'cookie'];

/**
 * Sanitise an object: remove secrets and positions, truncate long strings.
 */
function sanitize(obj, maxStrLen = 200, depth = 0) {
    if (!obj || typeof obj !== 'object') return obj;
    if (depth >= MAX_DEPTH) return '[nested]';
    const out = Array.isArray(obj) ? [] : {};
    for (const [k, value] of Object.entries(obj)) {
        const v = typeof value === 'string' ? value.replace(POSITION_LINES, '$1[REDACTED]') : value;
        if (SENSITIVE_KEYS.some(s => k.toLowerCase().includes(s)) || POSITION_KEYS.has(k.toLowerCase())) {
            out[k] = '[REDACTED]';
        } else if (typeof v === 'string' && v.length > maxStrLen) {
            out[k] = v.substring(0, maxStrLen) + `…(${v.length})`;
        } else if (v && typeof v === 'object') {
            out[k] = sanitize(v, maxStrLen, depth + 1);
        } else {
            out[k] = v;
        }
    }
    return out;
}

// One rule for every route, present and future: of an API call only the fields that name or classify something
// keep their value (ids, types, states); any other string is recorded by its length.
const API_ACTION = /^(?:GET|POST|PUT|PATCH|DELETE)\s+\//;
const VALUE_KEY = /^(?:id|type|status|state|action|page|platform|version|lang|language|locale|level|category|mode|order|sort|limit|offset|since|until|source|channel|role|priority|provider|publicCode|targetCode|gameCode)$|(?:Id|Ids|_id|_ids|Type|Status|State|Version|Category|Mode|Level)$/;
const VALUE = /^[A-Za-z0-9_.:+-]{1,64}$/;
const FIELD_NAME = /^[\w.$[\]-]{1,64}$/;
const LENGTH = /^\[(?:text \d+|nested)\]$/;
// What an app reports about itself. Any other type follows the rule of an API call.
const APP_TYPES = new Set(['page_view', 'user_action', 'push_received', 'push_sent', 'gatekeeper', 'error', 'crash', 'lifecycle']);

const keepsValue = (key, text) => VALUE_KEY.test(key) && VALUE.test(text);
const fieldName = key => (FIELD_NAME.test(key) ? key : `[field ${key.length}]`);

function fieldsOnly(value, key = '', depth = 0) {
    if (typeof value === 'string') {
        return keepsValue(key, value) || LENGTH.test(value) ? value : `[text ${value.length}]`;
    }
    if (!value || typeof value !== 'object') return value;
    if (depth >= MAX_DEPTH) return '[nested]';
    if (Array.isArray(value)) return value.map(item => fieldsOnly(item, key, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [fieldName(k), fieldsOnly(v, k, depth + 1)]));
}

/** The strings of a request that are recorded by their length only. */
function sentTexts(value, key = '', depth = 0, found = new Set()) {
    if (typeof value === 'string') {
        if (value.trim() && !keepsValue(key, value) && !LENGTH.test(value)) found.add(value.trim());
    } else if (value && typeof value === 'object' && depth < MAX_DEPTH) {
        for (const [k, v] of Object.entries(value)) {
            if (found.size >= 200) break;
            sentTexts(v, Array.isArray(value) ? key : k, depth + 1, found);
        }
    }
    return found;
}

const WORD = /\w/;
const lower = text => text.replace(/[A-Z]/g, c => c.toLowerCase()); // same length, unlike toLowerCase()
const PREFIX = 12; // a message may repeat only the beginning of a long text

/** An error in the server's own words; what it repeats of the request is given by its length. */
function withoutSent(message, texts) {
    let out = message.slice(0, 2000);
    for (const text of [...texts].sort((a, b) => b.length - a.length)) {
        const cut = /(?:\.\.\.|…)$/.test(text); // an app shortens long fields before it reports them
        const whole = cut ? text.replace(/(?:\.\.\.|…)$/, '') : text;
        const start = lower(whole.slice(0, PREFIX));
        if (!start) continue;
        for (let from = 0, at; (at = lower(out).indexOf(start, from)) >= 0;) {
            let end = at + start.length;
            while (end < out.length && end - at < whole.length && lower(out[end]) === lower(whole[end - at])) end++;
            if (cut && end - at === whole.length) end = out.length;
            // `a` or `on` inside another word is not a quote
            const inWord = (WORD.test(out[at]) && WORD.test(out[at - 1] || '')) || (WORD.test(out[end - 1]) && WORD.test(out[end] || ''));
            if (inWord && whole.length < PREFIX) { from = at + 1; continue; }
            const mark = `[text ${end - at}]`;
            out = out.slice(0, at) + mark + out.slice(end);
            from = at + mark.length;
        }
    }
    return out.slice(0, 200);
}

/** An answer keeps its error, and its message when the call failed. */
function answerFields(output, sent) {
    if (!output || typeof output !== 'object') return null;
    const failed = output.success === false || output.status >= 400;
    let texts;
    return Object.fromEntries(Object.entries(output).map(([k, v]) => {
        const own = typeof v === 'string' && (k === 'error' || (k === 'message' && failed));
        return [fieldName(k), own ? withoutSent(v, texts || (texts = sentTexts(sent))) : fieldsOnly(v, k)];
    }));
}

/** An action or page without its query, and with only the plain parts of a path. */
function placeOnly(text, max) {
    if (typeof text !== 'string' || !text) return null;
    const place = text.split('?')[0];
    if (!API_ACTION.test(place)) return place.slice(0, max);
    const [method, ...rest] = place.split(/\s+(?=\/)/);
    return (method + ' ' + rest.join(' ').split('/').map(part => (/^[\w.:@~+,-]*$/.test(part) ? part : '[text]')).join('/')).slice(0, max);
}

/** The words in a path, as an answer would repeat them. */
function pathTexts(path) {
    return path.split('/').slice(2).filter(part => part.includes('%')).map(part => {
        try { return decodeURIComponent(part); } catch { return part; }
    });
}

// Set on entries whose parts were already prepared here; a client cannot send a symbol.
const PREPARED = Symbol('prepared');

/** The parts of an entry as they may be stored. */
function storedParts(entry) {
    const { type, action, input, output, meta } = entry;
    if (entry[PREPARED] || (APP_TYPES.has(type) && !API_ACTION.test(action || ''))) return { input, output, meta };
    const isCall = type === 'api_req' || type === 'api_call' || API_ACTION.test(action || '');
    return { input: fieldsOnly(input), output: isCall ? answerFields(output, [input, meta]) : fieldsOnly(output), meta: fieldsOnly(meta) };
}

/** One entry as a row of the table. */
function storedRow(entry) {
    const ts       = entry.ts || Date.now();
    const type     = String(entry.type || 'unknown').substring(0, 32);
    const action   = placeOnly(entry.action, 128);
    const page     = placeOnly(entry.page, 64);
    const parts    = storedParts(entry);
    const input    = parts.input && !ASSISTANT.test(action) && !POSITION.test(action) ? sanitize(parts.input) : null;
    const output   = parts.output ? sanitize(parts.output) : null;
    const duration = typeof entry.duration === 'number' ? Math.round(entry.duration) : null;
    const meta     = parts.meta ? sanitize(parts.meta) : null;
    // Estimate row size (JSON overhead)
    const sizeBytes = Buffer.byteLength(JSON.stringify({ ts, type, action, page, input, output, duration, meta }), 'utf8');
    return { ts, type, action, page, input, output, duration, meta, sizeBytes };
}

/**
 * Append one or more telemetry entries for a device.
 * @param {import('pg').Pool} pool
 * @param {string} deviceId
 * @param {Array<object>} entries - array of { ts, type, action?, page?, input?, output?, duration?, meta? }
 * @returns {Promise<{ accepted: number, dropped: number, bufferUsed: number }>}
 */
async function appendEntries(pool, deviceId, entries) {
    if (!pool || !deviceId || !entries || entries.length === 0) {
        return { accepted: 0, dropped: 0, bufferUsed: 0 };
    }

    const cache = await ensureSizeCache(pool, deviceId);
    let accepted = 0;
    let dropped = 0;

    for (const entry of entries) {
        let row;
        try {
            row = storedRow(entry);
        } catch (err) {
            console.error('[Telemetry] Entry not recorded:', err.name);
            dropped++;
            continue;
        }
        const { ts, type, action, page, input, output, duration, meta, sizeBytes } = row;

        // Will this exceed the cap? Prune first, telling prune how much
        // room the incoming entry needs.
        if (cache.totalBytes + sizeBytes > MAX_BUFFER_BYTES || cache.entryCount >= MAX_ENTRIES) {
            await pruneIfNeeded(pool, deviceId, sizeBytes, 1);
        }

        // If still over after pruning, drop entry
        if (cache.totalBytes + sizeBytes > MAX_BUFFER_BYTES) {
            dropped++;
            continue;
        }

        try {
            await pool.query(
                `INSERT INTO device_telemetry
                 (device_id, ts, type, action, page, input, output, duration, meta, size_bytes)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [deviceId, ts, type, action, page,
                 input ? JSON.stringify(input) : null,
                 output ? JSON.stringify(output) : null,
                 duration, meta ? JSON.stringify(meta) : null, sizeBytes]
            );
            cache.totalBytes += sizeBytes;
            cache.entryCount++;
            accepted++;
        } catch (err) {
            console.error('[Telemetry] Insert error:', err.message);
            dropped++;
        }
    }

    return { accepted, dropped, bufferUsed: cache.totalBytes };
}

/**
 * Fire-and-forget: capture a single backend-side API call.
 * Called from middleware or directly — never awaited.
 */
function captureApiCall(pool, deviceId, data) {
    if (!pool || !deviceId) return;
    appendEntries(pool, deviceId, [{
        ts:       Date.now(),
        type:     'api_req',
        action:   `${data.method} ${data.path}`,
        page:     null,
        input:    data.input || null,
        output:   data.output || null,
        duration: data.duration ?? null,
        meta:     data.meta || null,
        [PREPARED]: data.prepared === true
    }]).catch(() => {});
}

// ============================================
// READ
// ============================================

/**
 * Retrieve telemetry entries for a device.
 * @param {import('pg').Pool} pool
 * @param {string} deviceId
 * @param {object} filters - { type?, page?, action?, since?, until?, limit? }
 * @returns {Promise<Array>}
 */
async function getEntries(pool, deviceId, filters = {}) {
    if (!pool) return [];

    let query = 'SELECT ts, type, action, page, input, output, duration, meta FROM device_telemetry WHERE device_id = $1';
    const params = [deviceId];

    if (filters.type) {
        params.push(filters.type);
        query += ` AND type = $${params.length}`;
    }
    if (filters.page) {
        params.push(filters.page);
        query += ` AND page = $${params.length}`;
    }
    if (filters.action) {
        params.push(`%${filters.action}%`);
        query += ` AND action LIKE $${params.length}`;
    }
    if (filters.since) {
        params.push(parseInt(filters.since));
        query += ` AND ts >= $${params.length}`;
    }
    if (filters.until) {
        params.push(parseInt(filters.until));
        query += ` AND ts <= $${params.length}`;
    }

    const limit = Math.min(parseInt(filters.limit) || 500, 2000);
    params.push(limit);
    query += ` ORDER BY ts DESC LIMIT $${params.length}`;

    try {
        const result = await pool.query(query, params);
        return result.rows.reverse(); // oldest first
    } catch (err) {
        console.error('[Telemetry] Query error:', err.message);
        return [];
    }
}

/**
 * Get summary / overview for a device's telemetry buffer.
 */
async function getSummary(pool, deviceId) {
    if (!pool) return null;
    try {
        const r = await pool.query(
            `SELECT
                COUNT(*)                          AS entry_count,
                COALESCE(SUM(size_bytes), 0)      AS total_bytes,
                MIN(ts)                           AS oldest_ts,
                MAX(ts)                           AS newest_ts
             FROM device_telemetry WHERE device_id = $1`,
            [deviceId]
        );
        const row = r.rows[0];
        // Type breakdown
        const types = await pool.query(
            `SELECT type, COUNT(*) AS cnt FROM device_telemetry
             WHERE device_id = $1 GROUP BY type ORDER BY cnt DESC`,
            [deviceId]
        );
        return {
            entryCount:  parseInt(row.entry_count) || 0,
            totalBytes:  parseInt(row.total_bytes) || 0,
            maxBytes:    MAX_BUFFER_BYTES,
            usagePercent: Math.round(((parseInt(row.total_bytes) || 0) / MAX_BUFFER_BYTES) * 100),
            oldestTs:    row.oldest_ts ? parseInt(row.oldest_ts) : null,
            newestTs:    row.newest_ts ? parseInt(row.newest_ts) : null,
            typeBreakdown: types.rows.reduce((acc, r) => { acc[r.type] = parseInt(r.cnt); return acc; }, {})
        };
    } catch (err) {
        console.error('[Telemetry] Summary error:', err.message);
        return null;
    }
}

/**
 * Clear all telemetry entries for a device.
 */
async function clearEntries(pool, deviceId) {
    if (!pool) return;
    try {
        await pool.query('DELETE FROM device_telemetry WHERE device_id = $1', [deviceId]);
        sizeCache[deviceId] = { totalBytes: 0, entryCount: 0 };
        if (process.env.DEBUG === 'true') console.log(`[Telemetry] Cleared buffer for device ${deviceId}`);
        if (_serverLog) _serverLog('info', 'telemetry', `[Telemetry] Cleared buffer for device ${deviceId}`, { deviceId });
    } catch (err) {
        console.error('[Telemetry] Clear error:', err.message);
    }
}

// ============================================
// EXPRESS MIDDLEWARE — auto-capture API calls
// ============================================

/**
 * Returns Express middleware that auto-captures device-scoped API calls.
 * Attach AFTER body parsers, BEFORE route handlers.
 *
 * @param {import('pg').Pool} pool
 * @param {Function} deviceLookup - (deviceId) => device object or null
 */
function createMiddleware(pool, deviceLookup) {
    // Paths to skip (telemetry endpoints themselves, static, health)
    const SKIP = ['/api/device-telemetry', '/favicon', '/shared/', '/portal/'];

    return (req, res, next) => {
        // Only capture API requests
        if (!req.path.startsWith('/api/') || SKIP.some(p => req.path.startsWith(p))) {
            return next();
        }

        const start = Date.now();
        // Save path before Express sub-routers strip mount point
        const capturedPath = req.path;

        // Intercept res.json to capture output
        const originalJson = res.json.bind(res);
        res.json = function (data) {
            try {
                record(data);
            } catch (err) {
                // The answer goes out whatever happens to its record.
                console.error('[Telemetry] Call not recorded:', err.name);
            }
            return originalJson(data);
        };

        function record(data) {
            const duration = Date.now() - start;

            // Determine deviceId from body or query
            const deviceId = req.body?.deviceId || req.query?.deviceId;
            if (deviceId && deviceLookup(deviceId)) {
                const inputSummary = {};
                const body = req.body || {};
                // Copy only non-sensitive fields for input summary; strings by the rule above fieldsOnly
                const sent = [body, req.method === 'GET' ? req.query : null, pathTexts(capturedPath)];
                for (const [k, v] of Object.entries(body)) {
                    if (SENSITIVE_KEYS.some(s => k.toLowerCase().includes(s))) continue;
                    inputSummary[fieldName(k)] = fieldsOnly(v, k);
                }
                // Copy query params too (for GET requests)
                if (req.method === 'GET') {
                    for (const [k, v] of Object.entries(req.query)) {
                        if (SENSITIVE_KEYS.some(s => k.toLowerCase().includes(s))) continue;
                        inputSummary[fieldName(k)] = fieldsOnly(v, k);
                    }
                }

                // Summarize output (keep it small)
                const outputSummary = {};
                if (data && typeof data === 'object') {
                    if ('success' in data) outputSummary.success = data.success;
                    if ('error' in data)   outputSummary.error = data.error;
                    if ('message' in data)  outputSummary.message = data.message;
                    if ('count' in data)   outputSummary.count = data.count;
                    // Capture counts from entity/list responses (fixes logging blind spot for #16)
                    if ('activeCount' in data) outputSummary.activeCount = data.activeCount;
                    // Capture array lengths for any response containing lists
                    for (const [k, v] of Object.entries(data)) {
                        if (Array.isArray(v)) {
                            outputSummary[k + 'Count'] = v.length;
                        }
                    }
                }
                outputSummary.status = res.statusCode;

                captureApiCall(pool, deviceId, {
                    method:   req.method,
                    path:     capturedPath,
                    input:    inputSummary,
                    output:   answerFields(outputSummary, sent),
                    duration: duration,
                    prepared: true
                });
            }
        }

        next();
    };
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
    initTelemetryTable,
    appendEntries,
    captureApiCall,
    getEntries,
    getSummary,
    clearEntries,
    createMiddleware,
    sanitize,
    MAX_BUFFER_BYTES,
    MAX_ENTRIES
};
