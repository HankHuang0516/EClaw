'use strict';
// AI assistant answered by one outside agent (Muse) instead of the CLI proxy. Off by default: with AI_HELPER_MUSE unset
// nothing here runs and the assistant works exactly as before.
//
// The clients need no change. They already submit a question and poll /api/ai-support/chat/poll/:id every 3 seconds;
// this module only decides who writes the answer into that row. The Android app gives up after about 150 seconds, so
// LIVE_MS is the latest moment a sentence must be there.
//
//   0 s      question stored with personal data and secrets removed, waiting for the agent
//   60 s     nobody took it → the fallback answers (FALLBACK_AFTER_MS); the agent can no longer take it
//   130 s    still no answer → the person is told it will take longer; the answer then arrives as a notification and
//            in front of the next answer in the same chat
//
// The agent has three calls and nothing else: is there a question, take one, hand in one. It never learns who asked.
//   GET  /api/ai-helper/muse/pending              → { pending, trouble, filling, another }  public, yes or no only, for its wake-up check
//   POST /api/ai-helper/muse/next                 → 204 or { jobId, lease, answerBySeconds, prompt }
//   POST /api/ai-helper/muse/jobs/:jobId/answer   { lease, status: 'answered'|'cannot', reply?, feedback? }
//   GET  /api/ai-helper/muse/stats?days=7         administrator session only; counts and waiting times, no text
//
// Settings: AI_HELPER_MUSE = off (default) | admin (only administrators and ADMIN_DEVICE_IDS) | on
//   AI_HELPER_MUSE_AGENTS = the hub agents let in, e.g. muse-7,muse-8, each with the hub passcode it already has. There
//   is no other credential. An agent taken off this list or put on AIHANKAPPS_HUB_MAILBOX_DISABLED, and any passcode of
//   an earlier AIHANKAPPS_HUB_MAILBOX_VERSION, is refused from the moment the server runs with the new value.
//   AI_HELPER_FALLBACK = off to stop using the proxy; AI_HELPER_DAILY_PER_USER (20); AI_HELPER_DAILY_TOTAL (200)
//   AI_HELPER_TEST_DEVICES = devices of ours, besides administrators', whose questions may be marked as a test
//   (acceptance: true; ai-support.js); AI_HELPER_DAILY_TESTS (40) of those a day
const crypto = require('crypto');
const express = require('express');
const mailbox = require('./aihankapps-hub-mailbox');
const { prepareQuestion, buildPrompt, checkReply, shorten, texts, feedbackLine, lateNotice, TEXT } = require('./ai-helper-muse-text');
const { say } = require('./ai-support-say');

const FALLBACK_AFTER_MS = 60_000, LIVE_MS = 130_000, LEASE_MS = 100_000, PASS_MS = 60_000, FALLBACK_STUCK_MS = 180_000;
const HOUR_MS = 3_600_000, DAY_MS = 86_400_000, KEEP_DAYS = 40, UNREAD_DAYS = 7, MAX_TRIES = 3, PENDING_CACHE_MS = 2_000, EXCERPT = 40;
const FEW_LEFT = 3, TROUBLE_MS = 600_000;
const FAILED = ['no_answer', 'late', 'queue_failed', 'save_failed', 'everybody_limit'];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha = value => crypto.createHash('sha256').update(String(value)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const limit = (value, fallback) => (/^\d{1,5}$/.test(String(value || '')) ? Number(value) : fallback);

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS ai_helper_muse_jobs (
        job_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        device_id TEXT,
        page TEXT,
        platform TEXT,
        app_version TEXT,
        images INTEGER NOT NULL DEFAULT 0,
        question TEXT,
        history TEXT,
        status TEXT NOT NULL DEFAULT 'queued',
        tries INTEGER NOT NULL DEFAULT 0,
        rejected INTEGER NOT NULL DEFAULT 0,
        lease_hash TEXT,
        lease_until TIMESTAMPTZ,
        leased_by TEXT,
        fallback_at TIMESTAMPTZ,
        late BOOLEAN NOT NULL DEFAULT FALSE,
        answered_by TEXT,
        reply TEXT,
        delivered TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        answered_at TIMESTAMPTZ
    );
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS leased_by TEXT;
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS passed_by TEXT;
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS passed_at TIMESTAMPTZ;
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS test BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS counted BOOLEAN NOT NULL DEFAULT TRUE;
    CREATE TABLE IF NOT EXISTS ai_helper_troubles (at TIMESTAMPTZ NOT NULL, reason TEXT NOT NULL, device TEXT);
    ALTER TABLE ai_helper_troubles ADD COLUMN IF NOT EXISTS request TEXT;
    CREATE INDEX IF NOT EXISTS idx_aht_at ON ai_helper_troubles(at);
    ALTER TABLE ai_helper_muse_jobs ADD COLUMN IF NOT EXISTS lang TEXT;
    CREATE INDEX IF NOT EXISTS idx_ahmj_status ON ai_helper_muse_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_ahmj_user ON ai_helper_muse_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_ahmj_created ON ai_helper_muse_jobs(created_at);`;

function modeOf(env = process.env) {
    const mode = String(env.AI_HELPER_MUSE || '').trim().toLowerCase();
    return mode === 'on' || mode === 'admin' ? mode : 'off';
}
/** The agents let in: listed, a muse, and not disabled in the hub. */
function agentsOf(env = process.env) {
    const listed = String(env.AI_HELPER_MUSE_AGENTS || '').split(',').map(id => id.trim()), disabled = mailbox.disabledOf(env);
    return mailbox.MUSE_IDS.filter(id => listed.includes(id) && !disabled.has(id));
}
/** Switched on and an agent is let in: only then does any question go to it. */
const isActive = (env = process.env) => modeOf(env) !== 'off' && agentsOf(env).length > 0;
/** Whether the older assistant may still be asked. Off: what a person writes goes to the agent or nowhere, and the privacy page says so. */
const fallbackOn = (env = process.env) => String(env.AI_HELPER_FALLBACK || '').trim().toLowerCase() !== 'off';
/** The agent let in whose hub passcode a Bearer token is. Anything missing or malformed: null, which closes the entry. */
function agentFor(token, env = process.env) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 512) return null;
    return agentsOf(env).find(id => {
        const expected = mailbox.passcode(env.JWT_SECRET, id, mailbox.versionOf(env));
        return !!expected && same(token, expected);
    }) || null;
}

/**
 * @param pool            the backend's pool (also holds ai_chat_requests)
 * @param askFallback     ({ question, history, page }) → answer text; throws when it cannot
 * @param fallbackReady   () → whether askFallback is set up at all
 * @param notify          (deviceId, { title, body }) → sends the person a notification
 * @param isAdminDevice   (deviceId) → boolean
 */
module.exports = function createLane({ pool, askFallback, fallbackReady = () => false, notify = async () => {},
    isAdminDevice = () => false, log = () => {}, env = process.env, now = () => Date.now() }) {
    const at = (offset = 0) => new Date(now() + offset);
    const mode = () => modeOf(env);
    const active = () => isActive(env);
    const eligible = ({ deviceId, isAdmin }) => active() && (mode() === 'on' || isAdmin === true || (!!deviceId && isAdminDevice(deviceId)));
    const hasFallback = () => fallbackOn(env) && fallbackReady();
    /** For these people the older assistant is out of use altogether. */
    const alone = who => eligible(who) && !fallbackOn(env);
    let ready = null, lastPoll = null, lastSweep = 0, pendingCache = { at: 0 };

    const init = () => (ready = ready || pool.query(SCHEMA).catch(error => { ready = null; throw error; }));

    // ---- a new question --------------------------------------------------------------------------------------------------
    /** Administrators have no allowance of their own, only the total for everybody. */
    const unlimited = ({ deviceId, isAdmin }) => isAdmin === true || (!!deviceId && isAdminDevice(deviceId));
    /** What is left of a person's allowance, and when the oldest question in it stops counting. */
    const everybody = () => limit(env.AI_HELPER_DAILY_TOTAL, 200);
    async function allowance(userId) {
        const mine = (await pool.query(`SELECT created_at FROM ai_helper_muse_jobs
            WHERE user_id = $1 AND created_at > $2 AND counted = TRUE ORDER BY created_at`, [userId, at(-DAY_MS)])).rows;
        const most = limit(env.AI_HELPER_DAILY_PER_USER, 20);
        // With the limit lowered meanwhile, more than one has to run out first.
        const frees = mine[Math.max(0, mine.length - most)];
        return { left: Math.max(0, most - mine.length), retryAfterMs: frees ? Math.max(1000, new Date(frees.created_at).getTime() + DAY_MS - now()) : 1000 };
    }
    /** Whose questions may be marked as a test: an administrator's, and those of the devices kept for it. */
    const mayTest = who => unlimited(who) || (!!who.deviceId && String(env.AI_HELPER_TEST_DEVICES || '').split(',').map(id => id.trim()).includes(who.deviceId));
    /** → null when it may go in, otherwise { retryAfterMs } for this person or { full: true, freesMs, elsewhere } for everybody:
     *  when there is room again, and whether the fallback may still answer meanwhile. */
    async function refuse({ userId, deviceId, isAdmin, test = false }) {
        await init();
        if (test) { // they count towards the total for everybody, so they get a small part of it at most
            const tests = (await pool.query('SELECT created_at FROM ai_helper_muse_jobs WHERE test = TRUE AND created_at > $1 ORDER BY created_at', [at(-DAY_MS)])).rows;
            if (tests.length >= limit(env.AI_HELPER_DAILY_TESTS, 40)) return { retryAfterMs: tests[0] ? Math.max(1000, new Date(tests[0].created_at).getTime() + DAY_MS - now()) : DAY_MS };
        } else if (!unlimited({ deviceId, isAdmin })) {
            const { left, retryAfterMs } = await allowance(userId);
            if (left === 0) return { retryAfterMs };
        }
        const all = (await pool.query('SELECT created_at FROM ai_helper_muse_jobs WHERE created_at > $1 ORDER BY created_at', [at(-DAY_MS)])).rows;
        const most = everybody();
        if (all.length < most) return null;
        const frees = all[all.length - most];
        return { full: true, elsewhere: hasFallback(), freesMs: frees ? Math.max(1000, new Date(frees.created_at).getTime() + DAY_MS - now()) : DAY_MS };
    }

    const progress = (requestId, text) => pool.query(
        `UPDATE ai_chat_requests SET status = 'processing', progress = $2 WHERE id = $1 AND status IN ('pending', 'processing')`,
        // Installed clients print an unknown tool name as it is, which is how this sentence reaches the waiting screen.
        [requestId, JSON.stringify({ type: 'status', event: 'tool_use', tool: text, updated_at: now() })]);

    async function enqueue({ requestId, userId, deviceId, message, history, known, platform, appVersion, page, images, lang, later = false, since = now(), isAdmin = false, test = false }) {
        await init();
        const q = prepareQuestion({ message, history, known });
        await pool.query(`INSERT INTO ai_helper_muse_jobs
            (job_id, request_id, user_id, device_id, page, platform, app_version, images, question, history, created_at, lang, late, test, counted)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [crypto.randomUUID(), requestId, userId, deviceId || null, String(page || '').slice(0, 32) || null, String(platform || '').slice(0, 32) || null,
            String(appVersion || '').slice(0, 32) || null, images || 0, q.question, JSON.stringify(q.history), new Date(since), lang || null, later, test, !test && !unlimited({ deviceId, isAdmin })]);
        pendingCache = { at: 0 };
        await progress(requestId, texts(q.question, lang).queued);
        // Polls move the clock along. These two cover a person who closed the chat before the answer came.
        for (const ms of [FALLBACK_AFTER_MS, LIVE_MS]) setTimeout(() => tick().catch(report), ms + 1000).unref();
    }

    // A push message has room for about 4 KB and carries the text twice; links are not tappable there.
    const pushBody = reply => {
        const plain = reply.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
        return plain.length > 380 ? plain.slice(0, 380) + '…' : plain;
    };

    // ---- when it did not work ---------------------------------------------------------------------------------------------
    const noted = new Map();
    /** A question that was turned away, late or lost: when, why and a fingerprint of the device. Never a word of the question.
     *  `requestId` keeps the entries of one question together. */
    async function trouble(reason, { deviceId, isAdmin }, requestId = null) {
        if (/^(?:person|hour)_limit$/.test(reason) && unlimited({ deviceId, isAdmin })) reason = 'admin_limit';
        const device = deviceId ? sha(deviceId).toString('hex').slice(0, 8) : null, key = `${reason} ${device}`;
        if (reason.endsWith('_limit')) {
            if (now() - (noted.get(key) ?? -Infinity) < 60_000) return; // pressing "send" ten times is one entry
            if (noted.size > 1000) noted.clear();
            noted.set(key, now());
        }
        log('warn', `question not answered (${reason})`);
        if (!active()) return;
        try {
            await init();
            await pool.query('INSERT INTO ai_helper_troubles (at, reason, device, request) VALUES ($1, $2, $3, $4)', [at(), reason, device, requestId]);
        } catch (error) { report(error); }
    }

    /** Worth somebody's attention: within ten minutes one question that nobody could answer, two that failed otherwise, or an administrator turned away.
     *  A person who used up the day's questions is only counted. */
    async function troubled() {
        try {
            const rows = (await pool.query('SELECT reason, request FROM ai_helper_troubles WHERE at > $1', [at(-TROUBLE_MS)])).rows;
            // One question may be late first and lost in the end.
            return rows.some(r => r.reason === 'no_answer') || new Set(rows.filter(r => FAILED.includes(r.reason)).map(r => r.request || Symbol('unknown'))).size >= 2 || rows.some(r => r.reason === 'admin_limit');
        } catch (error) { report(error); return false; }
    }

    /** Four fifths of the day's questions for everybody are used: time to look, before people are turned away. */
    async function filling() {
        try {
            const { n } = (await pool.query('SELECT COUNT(*) AS n FROM ai_helper_muse_jobs WHERE created_at > $1', [at(-DAY_MS)])).rows[0];
            return Number(n) >= everybody() * 0.8;
        } catch (error) { report(error); return false; }
    }

    // ---- answers ---------------------------------------------------------------------------------------------------------
    /** With few questions left the answer says so, before the next one is turned away. */
    async function leftLine(job) {
        if (!job.counted) return '';
        try {
            const { left, retryAfterMs } = await allowance(job.user_id);
            const lang = job.lang || (texts(job.question) === TEXT.zh ? 'zh-TW' : 'en');
            return left > FEW_LEFT ? '' : `\n\n${left ? say(lang, 'left').replace('{n}', left) : say(lang, 'last', retryAfterMs)}`;
        } catch (error) { report(error); return ''; } // the answer itself never waits for this
    }
    async function deliver(job) {
        const words = texts(job.question, job.lang);
        if (!job.late) {
            // A test question leaves the person's own unread answers alone.
            const earlier = job.test ? [] : (await pool.query(`SELECT job_id, question, reply, lang FROM ai_helper_muse_jobs
                WHERE user_id = $1 AND delivered = 'waiting' ORDER BY created_at`, [job.user_id])).rows;
            const response = (earlier.length === 0 ? job.reply
                : earlier.map(e => `${texts(e.question, e.lang).earlier(e.question)}\n${e.reply}\n\n`).join('') + `${words.now}\n${job.reply}`) + await leftLine(job);
            const took = new Date(job.answered_at).getTime() - new Date(job.created_at).getTime();
            const shown = await pool.query(`UPDATE ai_chat_requests SET status = 'completed', response = $2, latency_ms = $3,
                completed_at = NOW(), images = NULL, progress = NULL WHERE id = $1 AND status IN ('pending', 'processing')`,
            [job.request_id, response, took]);
            if (shown.rowCount === 1) {
                const done = [job.job_id, ...earlier.map(e => e.job_id)];
                for (const id of done) {
                    await pool.query('UPDATE ai_helper_muse_jobs SET delivered = $2, reply = NULL, question = NULL WHERE job_id = $1',
                        [id, id === job.job_id ? 'live' : 'later']);
                }
                if (!job.test) pool.query('INSERT INTO ai_chat_queries (user_id, is_admin, page, latency_ms) VALUES ($1, $2, $3, $4)',
                    [job.user_id, false, job.page, took]).catch(() => {});
                return;
            }
        }
        if (job.test) { // nobody is waiting for it: no notification, and nothing in front of the person's next answer
            await pool.query(`UPDATE ai_helper_muse_jobs SET late = TRUE, delivered = 'later', reply = NULL, question = NULL
                WHERE job_id = $1 AND delivered IS NULL`, [job.job_id]);
            return;
        }
        // The chat already said "later" (or the row is gone): keep the answer for the next message and send it now.
        const waiting = await pool.query(`UPDATE ai_helper_muse_jobs SET late = TRUE, delivered = 'waiting'
            WHERE job_id = $1 AND delivered IS NULL`, [job.job_id]);
        if (waiting.rowCount === 1 && job.device_id) await notify(job.device_id, { title: words.pushTitle, body: pushBody(job.reply) });
    }
    /** Settles a job once. `where` is the state it must still be in; a second caller gets null. */
    async function finish(jobId, by, reply, where = 'TRUE', values = []) {
        const done = await pool.query(`UPDATE ai_helper_muse_jobs SET status = 'answered', answered_by = $2, reply = $3, answered_at = $4,
            history = NULL, question = SUBSTRING(question FROM 1 FOR ${EXCERPT}), lease_until = NULL
            WHERE job_id = $1 AND status IN ('queued', 'leased', 'fallback') AND ${where} RETURNING *`,
        [jobId, by, reply, at(), ...values]);
        if (!done.rows[0]) return null;
        if (by === 'none' && !done.rows[0].test) await trouble('no_answer', { deviceId: done.rows[0].device_id }, done.rows[0].request_id);
        await deliver(done.rows[0]);
        return done.rows[0];
    }
    /** The late answers a person has not seen yet, and whether more are on the way. A client shows them, then says so with seen(). */
    async function waiting(userId) {
        if (!active()) return { answers: [], pending: false };
        await init();
        const rows = (await pool.query(`SELECT job_id, question, reply, lang, delivered FROM ai_helper_muse_jobs
            WHERE user_id = $1 AND late = TRUE AND test = FALSE AND (delivered = 'waiting' OR status IN ('queued', 'leased', 'fallback')) ORDER BY created_at`, [userId])).rows;
        const ready = rows.filter(r => r.delivered === 'waiting');
        return { answers: ready.map(r => ({ id: r.job_id, text: `${texts(r.question, r.lang).earlier(r.question)}\n${r.reply}` })), pending: ready.length < rows.length };
    }
    async function seen(userId, ids) {
        if (!active()) return;
        await init();
        for (const id of ids.filter(id => UUID.test(id)).slice(0, 50)) {
            await pool.query(`UPDATE ai_helper_muse_jobs SET delivered = 'later', reply = NULL, question = NULL
                WHERE job_id = $1 AND user_id = $2 AND delivered = 'waiting'`, [id, userId]);
        }
    }
    const apology = job => `${texts(job.question, job.lang).cannot}\n${feedbackLine(job.question, job.page, job.lang)}`;

    // The fallback only talks: it gets the same cleaned question, no account, no device, no logs, and nothing it
    // proposes is carried out. Its answer passes the same check.
    async function runFallback(job) {
        let reply = null;
        try {
            const answer = await askFallback({ question: job.question, history: JSON.parse(job.history || '[]'), page: job.page });
            const text = typeof answer === 'string' ? shorten(answer) : answer;
            const reason = checkReply(text, job.lang);
            if (reason) log('warn', `fallback answer not used (${reason})`); else reply = text;
        } catch (error) { log('warn', `fallback failed: ${String(error && error.message).slice(0, 120)}`); }
        await finish(job.job_id, reply ? 'fallback' : 'none', reply || apology(job), `status = 'fallback'`);
    }

    // ---- the clock -------------------------------------------------------------------------------------------------------
    // Every step is one conditional UPDATE, so several server processes may run it at the same time.
    async function tick() {
        await init();
        await pool.query(`UPDATE ai_helper_muse_jobs SET status = 'queued', lease_until = NULL WHERE status = 'leased' AND lease_until <= $1`, [at()]);
        const giveUpAt = at(active() ? -FALLBACK_AFTER_MS : 0);
        if (hasFallback()) {
            const taken = (await pool.query(`UPDATE ai_helper_muse_jobs SET status = 'fallback', fallback_at = $1
                WHERE status = 'queued' AND (created_at <= $2 OR tries >= ${MAX_TRIES}) RETURNING *`, [at(), giveUpAt])).rows;
            for (const job of taken) runFallback(job).catch(report);
        } else {
            // Given back by one agent and taken by no other: told so just before the "later" of LIVE_MS, and at least PASS_MS after it was given back.
            const lost = (await pool.query(`SELECT * FROM ai_helper_muse_jobs WHERE status = 'queued' AND (tries >= ${MAX_TRIES} OR created_at <= $1
                OR (passed_at <= $2 AND created_at <= $3))`, [at(active() ? -DAY_MS : 0), at(-PASS_MS), at(5000 - LIVE_MS)])).rows;
            for (const job of lost) await finish(job.job_id, 'none', apology(job), `status = 'queued'`);
        }
        const stuck = (await pool.query(`SELECT * FROM ai_helper_muse_jobs WHERE status = 'fallback' AND fallback_at <= $1`, [at(-FALLBACK_STUCK_MS)])).rows;
        for (const job of stuck) await finish(job.job_id, 'none', apology(job), `status = 'fallback'`);

        const late = (await pool.query(`UPDATE ai_helper_muse_jobs SET late = TRUE
            WHERE late = FALSE AND status IN ('queued', 'leased', 'fallback') AND created_at <= $1 RETURNING request_id, question, page, lang, user_id, counted, device_id, test`, [at(-LIVE_MS)])).rows;
        for (const job of late) {
            if (!job.test) await trouble('late', { deviceId: job.device_id }, job.request_id);
            await pool.query(`UPDATE ai_chat_requests SET status = 'completed', response = $2, completed_at = NOW(), images = NULL, progress = NULL
                WHERE id = $1 AND status IN ('pending', 'processing')`, [job.request_id, lateNotice(job.question, job.page, job.lang) + await leftLine(job)]);
        }
        // A process that stopped between settling and showing the answer.
        const unshown = (await pool.query(`SELECT * FROM ai_helper_muse_jobs WHERE status = 'answered' AND delivered IS NULL AND answered_at <= $1`, [at(-10_000)])).rows;
        for (const job of unshown) await deliver(job);

        if (now() - lastSweep < 300_000) return;
        lastSweep = now();
        await pool.query(`UPDATE ai_helper_muse_jobs SET delivered = 'unseen', reply = NULL, question = NULL
            WHERE delivered = 'waiting' AND answered_at <= $1`, [at(-UNREAD_DAYS * DAY_MS)]);
        await pool.query('DELETE FROM ai_helper_muse_jobs WHERE created_at <= $1', [at(-KEEP_DAYS * DAY_MS)]);
        await pool.query('DELETE FROM ai_helper_troubles WHERE at <= $1', [at(-UNREAD_DAYS * DAY_MS)]);
    }
    const report = error => log('error', `ai helper queue: ${String(error && error.message).slice(0, 160)}`);
    let ticking = null;
    /** For the clients' polls: shares one run, never fails the poll. */
    function nudge() {
        if (!active()) return Promise.resolve();
        ticking = ticking || tick().catch(report).finally(() => { ticking = null; });
        return ticking;
    }
    /** At start and every hour, switched on or off: what is over its time is erased even when nobody asks anything.
     *  Switched off while questions were waiting: they go to the fallback instead of being lost. */
    async function start() {
        const drain = async () => {
            const table = await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_name = 'ai_helper_muse_jobs'`);
            if (table.rows.length) await tick();
        };
        setInterval(() => drain().catch(report), HOUR_MS).unref();
        if (active()) return init();
        setTimeout(() => drain().catch(report), 120_000).unref();
        return drain();
    }

    // ---- the agent's three calls -----------------------------------------------------------------------------------------
    const router = express.Router();
    const fail = (res, code, error, extra = {}) => res.status(code).json({ success: false, error, ...extra });
    const broken = (res, error) => { report(error); return fail(res, 503, 'unavailable'); };
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    const fromAgent = req => {
        const match = /^Bearer (\S+)$/i.exec(String(req.get('Authorization') || '').trim());
        const agent = active() && match ? agentFor(match[1], env) : null;
        if (agent) lastPoll = now();
        return agent;
    };
    const agentOnly = (req, res, next) => {
        if (!(req.helperAgent = fromAgent(req))) return fail(res, 403, 'forbidden');
        next();
    };

    // No credential needed (a wake-up check cannot hold one), so it says yes or no and nothing else:
    // is a question waiting, does the assistant need looking after (troubled), are the day's questions running out (filling),
    // did one agent give a question back, so that another has to come (another). "Last checked" on the
    // administrator's page is only moved by a call that carries the agent's.
    router.get('/pending', async (req, res) => {
        if (!active()) return res.json({ pending: false, trouble: false, filling: false, another: false });
        fromAgent(req);
        if (now() - pendingCache.at >= PENDING_CACHE_MS) {
            try {
                await init();
                const rows = (await pool.query(`SELECT status, lease_until, passed_by FROM ai_helper_muse_jobs
                    WHERE status = 'leased' OR (status = 'queued' AND tries < ${MAX_TRIES})`)).rows;
                // Not while the agent is busy with one: it asks for the next itself. An expired lease counts as waiting.
                // One that was given back is for another agent, so it waits whatever the first one is busy with.
                const another = rows.some(r => r.status === 'queued' && r.passed_by);
                const value = another || (rows.length > 0 && !rows.some(r => r.status === 'leased' && new Date(r.lease_until).getTime() > now()));
                pendingCache = { at: now(), trouble: await troubled(), filling: await filling(), value, another };
            } catch (error) { return broken(res, error); }
        }
        res.json({ pending: pendingCache.value, trouble: pendingCache.trouble, filling: pendingCache.filling, another: pendingCache.another });
    });

    router.post('/next', agentOnly, async (req, res) => {
        try {
            await tick();
            const lease = crypto.randomBytes(32).toString('base64url');
            // One at a time. What another agent gave back only waits for this one to have its hands free.
            const take = async () => {
                const held = (await pool.query(`SELECT leased_by FROM ai_helper_muse_jobs WHERE status = 'leased'`)).rows;
                const open = held.some(r => r.leased_by === req.helperAgent) ? undefined : (await pool.query(`SELECT job_id, passed_by FROM ai_helper_muse_jobs
                    WHERE status = 'queued' AND tries < ${MAX_TRIES} AND (passed_by <> $1${held.length ? '' : ' OR passed_by IS NULL'}) ORDER BY late, created_at LIMIT 1`,
                [req.helperAgent])).rows[0];
                if (!open) return null;
                // The outer status test is evaluated again after the row lock, so two callers never share a job.
                return (await pool.query(`UPDATE ai_helper_muse_jobs SET status = 'leased', tries = tries + 1, lease_hash = $1, lease_until = $2, leased_by = $3
                    WHERE status = 'queued' AND job_id = $4 AND (passed_by IS NULL OR passed_by <> $3)
                    AND NOT EXISTS (SELECT 1 FROM ai_helper_muse_jobs b WHERE b.status = 'leased'${open.passed_by ? ' AND b.leased_by = $3' : ''}) RETURNING *`,
                [sha(lease).toString('hex'), at(LEASE_MS), req.helperAgent, open.job_id])).rows[0];
            };
            // undefined: somebody else was faster. Look once more, there may be another one for this agent.
            let job = await take();
            if (job === undefined) job = await take();
            pendingCache = { at: 0 };
            if (!job) return res.status(204).end();
            if (!job.late) await progress(job.request_id, texts(job.question, job.lang).writing);
            const left = new Date(job.created_at).getTime() + LIVE_MS - now();
            res.json({ success: true, jobId: job.job_id, lease,
                answerBySeconds: Math.floor(Math.min(LEASE_MS, job.late || left <= 0 ? LEASE_MS : left) / 1000),
                prompt: buildPrompt({ question: job.question, history: JSON.parse(job.history || '[]'), platform: job.platform,
                    appVersion: job.app_version, page: job.page, images: job.images, lang: job.lang }) });
        } catch (error) { broken(res, error); }
    });

    router.post('/jobs/:jobId/answer', agentOnly, async (req, res) => {
        const { lease, status, reply, feedback } = req.body || {};
        if (typeof lease !== 'string' || !lease || lease.length > 256 || !['answered', 'cannot'].includes(status) ||
            (feedback !== undefined && typeof feedback !== 'boolean')) return fail(res, 400, 'invalid_answer');
        // A job that is unknown, somebody else's, expired or already answered by the fallback: one and the same reply.
        const gone = () => fail(res, 409, 'lease_invalid');
        if (!UUID.test(req.params.jobId)) return gone();
        try {
            await init();
            const hash = sha(lease).toString('hex');
            const job = (await pool.query('SELECT * FROM ai_helper_muse_jobs WHERE job_id = $1 AND lease_hash = $2 AND leased_by = $3',
                [req.params.jobId, hash, req.helperAgent])).rows[0];
            if (!job) return gone();
            if (job.status === 'answered' && job.answered_by === 'muse') return res.json({ success: true, status: 'answered', duplicate: true });
            const held = `status = 'leased' AND lease_hash = $5 AND lease_until > $4`;
            const reason = status === 'answered' ? checkReply(reply, job.lang) : null;
            if (status === 'cannot' || (reason && job.rejected + 1 >= MAX_TRIES)) {
                // Without a fallback another agent gets to try, once. Nothing changes on the person's waiting screen.
                const another = !hasFallback() && !job.passed_by && agentsOf(env).some(id => id !== req.helperAgent);
                const given = await pool.query(`UPDATE ai_helper_muse_jobs SET status = 'queued', tries = $4, rejected = 0, lease_until = NULL, passed_by = $5, passed_at = $6
                    WHERE job_id = $1 AND status = 'leased' AND lease_hash = $2 AND lease_until > $3`,
                [job.job_id, hash, at(), another ? 0 : MAX_TRIES, another ? req.helperAgent : job.passed_by, another ? at() : job.passed_at]);
                if (given.rowCount !== 1) return gone();
                pendingCache = { at: 0 };
                if (another) setTimeout(() => tick().catch(report), PASS_MS + 1000).unref(); // the person may have closed the chat
                await tick();
                return res.json({ success: true, status: 'passed_on', ...(reason ? { reason } : {}) });
            }
            if (reason) {
                const kept = await pool.query(`UPDATE ai_helper_muse_jobs SET rejected = rejected + 1
                    WHERE job_id = $1 AND status = 'leased' AND lease_hash = $2 AND lease_until > $3`, [job.job_id, hash, at()]);
                return kept.rowCount === 1 ? fail(res, 422, 'reply_rejected', { reason }) : gone();
            }
            const text = reply.trim() + (feedback ? `\n\n${feedbackLine(job.question, job.page, job.lang)}` : '');
            if (!await finish(job.job_id, 'muse', text, held, [hash])) return gone();
            res.json({ success: true, status: 'answered' });
        } catch (error) { broken(res, error); }
    });

    // ---- what the administrator sees ---------------------------------------------------------------------------------------
    const pick = (sorted, q) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] / 1000) : null);
    function summarize(rows) {
        const count = test => rows.filter(test).length;
        const waits = rows.filter(r => r.delivered === 'live').map(r => new Date(r.answered_at) - new Date(r.created_at)).sort((a, b) => a - b);
        return { asked: rows.length, byMuse: count(r => r.answered_by === 'muse'), byFallback: count(r => r.answered_by === 'fallback'),
            unanswered: count(r => r.answered_by === 'none'), open: count(r => r.status !== 'answered'),
            late: count(r => r.late), lateNotSeenInChat: count(r => ['waiting', 'unseen'].includes(r.delivered)),
            medianWaitSeconds: pick(waits, 0.5), p95WaitSeconds: pick(waits, 0.95) };
    }
    async function stats(req, res) {
        const days = Math.min(30, Math.max(1, parseInt(req.query.days, 10) || 7));
        res.set('Cache-Control', 'no-store');
        const answer = { success: true, mode: mode(), fallback: hasFallback(), days,
            agentLastCheckedAt: lastPoll ? new Date(lastPoll).toISOString() : null };
        if (!active()) return res.json({ ...answer, total: summarize([]), daily: [] });
        try {
            await init();
            const rows = (await pool.query(`SELECT status, late, answered_by, delivered, created_at, answered_at, test FROM ai_helper_muse_jobs
                WHERE created_at > $1 ORDER BY created_at`, [at(-days * DAY_MS)])).rows;
            const real = rows.filter(r => !r.test), byDay = new Map();
            const turnedAway = (await pool.query('SELECT at, reason, device FROM ai_helper_troubles WHERE at > $1 ORDER BY at DESC LIMIT 100', [at(-days * DAY_MS)])).rows;
            for (const row of real) {
                const day = new Date(new Date(row.created_at).getTime() + 8 * 3_600_000).toISOString().slice(0, 10); // Taipei
                byDay.set(day, [...(byDay.get(day) || []), row]);
            }
            res.json({ ...answer, total: summarize(real), tests: summarize(rows.filter(r => r.test)), turnedAway, daily: [...byDay].map(([day, list]) => ({ day, ...summarize(list) })) });
        } catch (error) { broken(res, error); }
    }

    return { router, stats, eligible, alone, refuse, enqueue, waiting, seen, nudge, tick, start, mode, unlimited, mayTest, trouble };
};
Object.assign(module.exports, { modeOf, isActive, fallbackOn, agentsOf, agentFor, FALLBACK_AFTER_MS, LIVE_MS, LEASE_MS, MAX_TRIES });
