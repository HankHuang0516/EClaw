'use strict';
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { infer, invocation, parseReply, CONFIG } = require('../../workers/dream-buddy-minimax/runner');
const { configuration, run, timingLine } = require('../../workers/dream-buddy-minimax/poller');

test('untrusted mobile text has no coding tools or shared session; child never inherits callback/other secrets', () => {
    const call = invocation('/tmp/dream-job', '/tmp/dream-runtime', {
        HOME: '/tmp/owner', PATH: '/bin', DREAM_BUDDY_WORKER_TOKEN: 'private', OTHER_API_KEY: 'private',
    });
    expect(call.args).toEqual(expect.arrayContaining(['--mode', 'lightweight', '--permission', 'off', '--max-steps', '1']));
    expect(call.args).not.toContain('--continue');
    expect(call.args).not.toContain('--session');
    expect(call.env.DREAM_BUDDY_WORKER_TOKEN).toBeUndefined();
    expect(call.env.OTHER_API_KEY).toBeUndefined();
    expect(CONFIG.agents.default.tools).toEqual([]);
    expect(CONFIG.agents.default.builtinTools).toEqual([]);
    expect(CONFIG.agents.default.features.delegation).toBe(false);
    expect(CONFIG.memory.enabled).toBe(false);
});
test('only the documented successful final text is delivered, never reasoning/errors/tool output', () => {
    const good = { type: 'exec.result', schemaVersion: 1, status: 'succeeded', output: '雲朵在睡覺嗎？' };
    expect(parseReply(JSON.stringify(good))).toBe(good.output);
    for (const value of [{ ...good, status: 'failed', error: { message: 'private' } },
        { ...good, output: ' ' }, { ...good, output: {} }, { ...good, output: 'x'.repeat(2001) },
        { ...good, type: 'tool.result' }]) expect(() => parseReply(JSON.stringify(value))).toThrow();
    expect(() => parseReply('private stderr')).toThrow('invalid_cli_result');
});
test('prompt uses stdin without shell expansion and temporary workspace is removed after success', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dream-worker-test-'));
    let directory;
    const prompt = '$(touch /do-not-run) `a` 夢境';
    try {
        const spawnProcess = jest.fn((_executable, args, options) => {
            directory = options.cwd;
            expect(options.shell).toBe(false);
            expect(args.join(' ')).not.toContain(prompt);
            const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough();
            let received = '';
            child.stdin.on('data', data => { received += data.toString(); });
            child.stdin.on('finish', () => {
                expect(received).toBe(prompt);
                child.stdout.emit('data', Buffer.from(JSON.stringify({ schemaVersion: 1,
                    type: 'exec.result', status: 'succeeded', output: 'reply' })));
                child.emit('close', 0);
            });
            return child;
        });
        expect(await infer(prompt, { executable: '/test/mcode', dataDir, spawnProcess })).toBe('reply');
        await expect(fs.stat(directory)).rejects.toHaveProperty('code', 'ENOENT');
    } finally { await fs.rm(dataDir, { recursive: true, force: true }); }
});
test('gateway requires HTTPS, rejects URL credentials and does not reuse Wishlist credentials', () => {
    const token = 'd'.repeat(48);
    expect(configuration({ DREAM_BUDDY_WORKER_TOKEN: token }).base).toBe('https://eclawbot.com/api/app-bot/inference');
    for (const url of ['http://localhost', 'https://user:secret@example.com/', 'https://example.com/other', 'https://example.com/?secret=x']) {
        expect(() => configuration({ DREAM_BUDDY_WORKER_TOKEN: token, DREAM_BUDDY_GATEWAY_URL: url })).toThrow();
    }
    expect(() => configuration({ WISHLIST_MINIMAX_CALLBACK_TOKEN: token })).toThrow('worker_credential_required');
});
test('failed actual text readiness check never announces a healthy worker', async () => {
    const fetchRequest = jest.fn();
    await expect(run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest,
        inferReply: async () => { throw new Error('login_required'); } })).rejects.toThrow('login_required');
    expect(fetchRequest).not.toHaveBeenCalled();
});
test('a CLI deleted after startup stops readiness reports and ends the worker without taking a job', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dream-worker-test-'));
    const cli = path.join(directory, 'mcode');
    await fs.writeFile(cli, '');
    const calls = [];
    try {
        const fetchRequest = async url => {
            calls.push(url.split('/').pop());
            if (url.endsWith('/next')) await fs.rm(cli); // Deleted while the worker is idle.
            return { ok: true, status: url.endsWith('/next') ? 204 : 200, json: async () => ({ success: true }) };
        };
        await expect(run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48), DREAM_BUDDY_MCODE_BIN: cli },
            fetchRequest, inferReply: async () => 'ready' })).rejects.toThrow('cli_missing');
        expect(calls).toEqual(['heartbeat', 'next']);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
test('lost callback response resends the same result without another inference', async () => {
    const controller = new AbortController();
    const bodies = [];
    let callbacks = 0;
    const inferReply = jest.fn().mockResolvedValueOnce('ready').mockResolvedValueOnce('a dream reply');
    const fetchRequest = async (url, options) => {
        if (url.endsWith('/next')) return { ok: true, status: 200, json: async () => ({
            jobId: '12b861c8-6fb3-4c98-a691-96e3bc36539a', leaseToken: 'l'.repeat(48), prompt: 'synthetic prompt',
        }) };
        if (url.endsWith('/result')) {
            bodies.push(JSON.parse(options.body));
            if (++callbacks === 1) throw new Error('lost acknowledgement');
            controller.abort();
        }
        return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest, inferReply, signal: controller.signal });
    expect(inferReply).toHaveBeenCalledTimes(2); // readiness + one job
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[0].reply).toBe('a dream reply');
});
test('each step leaves only its time, its name and whether it worked', async () => {
    const controller = new AbortController(), seen = [], secret = 'a private dream', jobId = '12b861c8-6fb3-4c98-a691-96e3bc36539a';
    let calls = 0;
    const inferReply = async (prompt, { mark } = {}) => { mark?.('tool', 5234); mark?.('model', 1418); return prompt ? 'a private reply' : ''; };
    const fetchRequest = async url => {
        if (url.endsWith('/next')) return { ok: true, status: 200, json: async () => ({ jobId, leaseToken: 'l'.repeat(48), prompt: secret }) };
        if (url.endsWith('/result')) { if (++calls === 1) throw new Error('lost'); controller.abort(); }
        return { ok: true, status: 200, json: async () => ({}) };
    };
    await run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest, inferReply, signal: controller.signal,
        timing: (...step) => seen.push(step) });
    expect(seen.map(([step, , ok]) => [step, ok])).toEqual([['next', true], ['tool', true], ['model', true], ['deliver', false], ['deliver', true], ['total', true]]);
    const line = timingLine('tool', 5234, true, new Date(0));
    expect(JSON.parse(line)).toEqual({ at: '1970-01-01T00:00:00.000Z', step: 'tool', seconds: 5.2, ok: true });
    expect(timingLine(secret, 1, true)).toBeNull();
    expect(JSON.stringify(seen)).not.toMatch(/private|12b861c8/);
});
// 2027-01-02: the worker's machine was overloaded and one lost poll cost 20 seconds and more.
const quiet = async work => { const log = jest.spyOn(console, 'error').mockImplementation(() => {}); try { return await work(); } finally { log.mockRestore(); } };
const workerEnv = { DREAM_BUDDY_GATEWAY_URL: 'https://gateway.example', DREAM_BUDDY_WORKER_TOKEN: 'w'.repeat(43) };
const empty = { ok: true, status: 204, json: async () => null };
test('a failed poll is asked again within a second; repeated failures wait longer', async () => quiet(async () => {
    const stop = new AbortController(); const polls = [];
    const fetchRequest = async url => {
        if (!url.endsWith('/worker/next')) return empty;
        polls.push(Date.now());
        if (polls.length === 4) { stop.abort(); return empty; }
        throw new Error('timeout');
    };
    await run({ env: workerEnv, fetchRequest, inferReply: async () => 'ok', signal: stop.signal, timing: () => {}, cliReady: () => true }).catch(() => {});
    const gaps = polls.slice(1).map((at, i) => at - polls[i]);
    expect(gaps[0]).toBeLessThan(900); expect(gaps[1]).toBeGreaterThan(900); expect(gaps[2]).toBeGreaterThan(1900);
}), 15000);
test('one lost heartbeat is sent again before the server calls the worker offline', async () => quiet(async () => {
    const stop = new AbortController(); const beats = [];
    const fetchRequest = async (url, options) => {
        if (!url.endsWith('/worker/heartbeat')) return empty;
        beats.push(Date.now());
        if (beats.length !== 2) { if (beats.length === 3) stop.abort(); return empty; }
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('timeout'))));
    };
    await run({ env: workerEnv, fetchRequest, inferReply: async () => 'ok', signal: stop.signal, timing: () => {}, cliReady: () => true }).catch(() => {});
    expect(beats).toHaveLength(3); expect(beats[2] - beats[0]).toBeLessThan(20000);
}), 40000);
test('a server that keeps sending bad jobs is asked less and less often', async () => {
    const controller = new AbortController(), asked = [], inferReply = jest.fn(async () => 'ready');
    const fetchRequest = async url => {
        if (url.endsWith('/next') && asked.push(Date.now()) === 4) controller.abort();
        return { ok: true, status: 200, json: async () => ({ jobId: 'not-a-job' }) };
    };
    await run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest, inferReply, signal: controller.signal, timing: () => {} });
    const gaps = asked.slice(1).map((at, index) => at - asked[index]);
    expect(gaps[0]).toBeLessThan(900);
    expect(gaps[1]).toBeGreaterThanOrEqual(950);
    expect(gaps[2]).toBeGreaterThanOrEqual(1950);
    expect(inferReply).toHaveBeenCalledTimes(1); // The self-check only; a bad job is never run.
}, 15000);

test('lost claim response retries with same X-Claim-Attempt, not a second job', async () => {
    const controller = new AbortController(); const attempts = []; let calls = 0;
    const fetchRequest = async (url, options) => {
        if (url.endsWith('/next')) { attempts.push(options.headers['X-Claim-Attempt']);
            if (++calls === 1) throw new Error('lost');
            return { ok: true, status: 200, json: async () => ({ jobId: '12b861c8-6fb3-4c98-a691-96e3bc36539a', leaseToken: 'l'.repeat(48), prompt: 'synthetic' }) }; }
        if (url.endsWith('/result')) controller.abort();
        return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest, inferReply: async () => 'ready', signal: controller.signal });
    expect(attempts).toHaveLength(2); expect(attempts[0]).toBeTruthy(); expect(attempts[1]).toBe(attempts[0]);
});

test('invalid_job rotates X-Claim-Attempt for the next claim', async () => {
    const controller = new AbortController(); const attempts = []; let calls = 0;
    const fetchRequest = async (url, options) => {
        if (url.endsWith('/next')) { attempts.push(options.headers['X-Claim-Attempt']);
            if (++calls === 1) return { ok: true, status: 200, json: async () => ({ jobId: 'bad', leaseToken: 'x', prompt: '' }) };
            return { ok: true, status: 200, json: async () => ({ jobId: '12b861c8-6fb3-4c98-a691-96e3bc36539a', leaseToken: 'l'.repeat(48), prompt: 'synthetic' }) }; }
        if (url.endsWith('/result')) controller.abort();
        return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await run({ env: { DREAM_BUDDY_WORKER_TOKEN: 't'.repeat(48) }, fetchRequest, inferReply: async () => 'ready', signal: controller.signal });
    expect(attempts).toHaveLength(2); expect(attempts[1]).not.toBe(attempts[0]);
});
