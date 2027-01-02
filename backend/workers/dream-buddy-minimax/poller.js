'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { infer } = require('./runner');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function configuration(env) {
    const base = new URL(env.DREAM_BUDDY_GATEWAY_URL || 'https://eclawbot.com');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
        base.pathname !== '/') throw new Error('invalid_gateway_url');
    if (typeof env.DREAM_BUDDY_WORKER_TOKEN !== 'string' || env.DREAM_BUDDY_WORKER_TOKEN.length < 32) {
        throw new Error('worker_credential_required');
    }
    return { base: base.origin + '/api/app-bot/inference', token: env.DREAM_BUDDY_WORKER_TOKEN };
}
// 2026-12-16 to 12-24: the pinned CLI was deleted while this process kept running. It went on reporting
// ready for eight days although every message would have failed. A missing CLI now ends the process: launchd
// starts it again each minute, and it stays "not ready" until the self-check below works again.
const cliPresent = env => !env.DREAM_BUDDY_MCODE_BIN || fs.existsSync(env.DREAM_BUDDY_MCODE_BIN);
// 2027-01-02: six polls failed while this Mac was overloaded, and each one cost up to 28 seconds. A failed poll is
// asked again almost at once; only repeated failures wait longer.
const RETRY_MS = [250, 1000, 2000, 5000];
// The server calls the worker offline after 30 seconds without a heartbeat and then refuses new messages, so one
// lost heartbeat must not use up that time: a short limit and one more try.
const HEARTBEAT_LIMIT_MS = 5000;
// How long each step took: time, step, seconds, ok. Never the dream, the answer, the job or the device.
const STEPS = ['next', 'tool', 'model', 'deliver', 'total', 'request'];
function timingLine(step, ms, ok, now = new Date()) {
    if (!STEPS.includes(step) || !Number.isFinite(ms)) return null;
    return JSON.stringify({ at: now.toISOString(), step, seconds: Math.round(ms / 100) / 10, ok: ok === true });
}
function timingFile(file) {
    return (step, ms, ok) => {
        const line = file && timingLine(step, ms, ok);
        if (line) fs.appendFile(file, line + '\n', { mode: 0o600 }, () => {}); // a full disk must not cost an answer
    };
}
async function run({ env = process.env, fetchRequest = fetch, inferReply = infer, signal,
    timing = timingFile(env.DREAM_BUDDY_TIMING_LOG),
    cliReady = () => cliPresent(env) } = {}) {
    const config = configuration(env);
    const api = async (route, body, limit = 15000, extraHeaders) => {
        const response = await fetchRequest(config.base + route, { method: body ? 'POST' : 'GET',
            headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json', ...(extraHeaders || {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
            redirect: 'error', signal: AbortSignal.timeout(limit) });
        if (!response.ok) throw new Error('gateway_unavailable');
        return response.status === 204 ? null : response.json();
    };
    // Do not advertise readiness until the actual text inference/auth works.
    await inferReply('只回覆「連線成功」。');
    await api('/worker/heartbeat', {});
    let heartbeatFlight = false;
    const heartbeat = setInterval(async () => {
        if (heartbeatFlight || !cliReady()) return;
        heartbeatFlight = true;
        try {
            await api('/worker/heartbeat', {}, HEARTBEAT_LIMIT_MS)
                .catch(() => api('/worker/heartbeat', {}, HEARTBEAT_LIMIT_MS));
        } catch { /* next request fails closed */ }
        finally { heartbeatFlight = false; }
    }, 10000);
    let failures = 0;
    let claimAttempt = randomUUID();
    try {
        while (!signal?.aborted) {
            if (!cliReady()) throw new Error('cli_missing');
            const asked = Date.now();
            try {
                const job = await api('/worker/next', undefined, 15000, { 'X-Claim-Attempt': claimAttempt });
                if (!job) { claimAttempt = randomUUID(); failures = 0; await delay(3000, undefined, { signal }); continue; }
                if (!UUID.test(job.jobId) || typeof job.leaseToken !== 'string' || job.leaseToken.length < 32 ||
                    typeof job.prompt !== 'string' || !job.prompt || job.prompt.length > 12000) {
                    claimAttempt = randomUUID(); throw new Error('invalid_job');
                }
                claimAttempt = randomUUID(); failures = 0; // Only after the check: a server that keeps sending bad jobs must be asked less often.
                const claimed = Date.now();
                timing('next', claimed - asked, true);
                let result, delivered = false;
                const steps = [];
                try { result = { status: 'completed', reply: await inferReply(job.prompt, { mark: (step, ms) => steps.push([step, ms]) }) }; }
                catch { result = { status: 'failed' }; }
                for (const [step, ms] of steps) timing(step, ms, result.status === 'completed');
                // Retry delivery of this SAME result only; never rerun an uncertain inference.
                for (let attempt = 0; attempt < 3; attempt++) {
                    const sent = Date.now();
                    try { await api('/worker/jobs/' + job.jobId + '/result',
                        { ...result, leaseToken: job.leaseToken }); delivered = true; timing('deliver', Date.now() - sent, true); break; }
                    catch { timing('deliver', Date.now() - sent, false); if (attempt < 2) await delay(1500, undefined, { signal }); }
                }
                timing('total', Date.now() - claimed, delivered && result.status === 'completed');
            } catch {
                if (signal?.aborted) break;
                timing('request', Date.now() - asked, false);
                console.error('[DreamBuddyMiniMax] worker request failed');
                await delay(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)], undefined, { signal }).catch(() => {});
            }
        }
    } finally { clearInterval(heartbeat); }
}
if (require.main === module) run().catch(error => {
    console.error(error?.message === 'cli_missing' ? '[DreamBuddyMiniMax] the MiniMax CLI file is missing'
        : '[DreamBuddyMiniMax] text inference is not ready'); process.exitCode = 1;
});
module.exports = { run, configuration, timingLine };
