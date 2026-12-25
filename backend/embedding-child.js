/**
 * The local embedding model, kept out of the server's own process.
 *
 * Loaded in-process it took several hundred MB for as long as the server ran, and every text it worked on held up all
 * other requests. Here a child process (embedding-worker.js) starts with the first text, ends after IDLE_MS without
 * one, and takes its memory with it. When it crashes, hangs or cannot load the model, only the texts it was given fail.
 *
 * Errors carry a code: 'TEXT' when the model refused this very text; 'CRASH' when the child died or hung while on it,
 * which may be the text or the machine (out of memory, too busy); 'BUSY' when the caller's patience ran out (the child
 * goes on); 'MODEL' for everything else, which says nothing about the text.
 */
'use strict';

const { fork } = require('child_process');
const path = require('path');

const DEFAULTS = {
    idleMs: 2 * 60 * 1000,
    loadMs: 3 * 60 * 1000,       // the first load after a release downloads the weights
    textMs: 60 * 1000,           // no answer for this long after loading: hung
    retryMs: 60 * 1000,          // after a failed load, how long to refuse at once instead of trying again
    maxHeapMb: 512,             // with a small young generation the child takes about 100 MB less
    file: path.join(__dirname, 'embedding-worker.js')
};
// What the child needs of the server's environment; none of its keys and passwords.
const PASS_ON = ['PATH', 'HOME', 'TMPDIR', 'LD_LIBRARY_PATH', 'NODE_ENV', 'MALLOC_ARENA_MAX', 'LOCAL_EMBEDDING_MODEL', 'LOCAL_EMBEDDING_DIM',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'];

const fault = (code, message) => Object.assign(new Error(message), { code });

function createEmbeddingChild(options = {}) {
    const cfg = { ...DEFAULTS, ...options };
    let child = null, ready = false, nextId = 1, failedAt = 0, idleTimer = null, watchdog = null;
    const waiting = new Map();   // id → { resolve, reject, timer }, in the order the child works on them

    function settle(id, error, vec) {
        const w = waiting.get(id);
        if (!w) return;
        waiting.delete(id);
        clearTimeout(w.timer);
        if (error) w.reject(error); else w.resolve(vec);
    }
    // The child of this moment is finished with; whatever it was working on fails.
    function lose(from, reason, code = 'CRASH') {
        if (child !== from) return;
        const [atWork, ...behind] = [...waiting.keys()], wasReady = ready;
        child = null; ready = false;
        clearTimeout(watchdog); clearTimeout(idleTimer);
        from.removeAllListeners('message');
        from.kill('SIGKILL');
        if (!wasReady) failedAt = Date.now();
        if (atWork !== undefined) settle(atWork, fault(wasReady ? code : 'MODEL', reason));
        for (const id of behind) settle(id, fault('MODEL', reason));
    }
    function watch() {
        clearTimeout(watchdog);
        const from = child;
        if (waiting.size) watchdog = setTimeout(() => lose(from, ready ? 'no answer' : 'model not loaded in time'), ready ? cfg.textMs : cfg.loadMs);
    }
    // While nothing is asked of it the child must not keep a finished script alive.
    function settleDown() {
        clearTimeout(idleTimer);
        if (!child || waiting.size) return;
        clearTimeout(watchdog);
        if (child.channel) child.channel.unref();
        idleTimer = setTimeout(stop, cfg.idleMs);
        idleTimer.unref();
    }
    function start() {
        const env = {};
        for (const key of PASS_ON) if (process.env[key] !== undefined) env[key] = process.env[key];
        const own = child = fork(cfg.file, [], { env, execArgv: [`--max-old-space-size=${cfg.maxHeapMb}`, '--max-semi-space-size=2'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        ready = false;
        own.unref();
        own.on('message', message => {
            if (child !== own) return;
            if (message.ready) ready = true;
            else if (message.loadError) return lose(own, message.loadError);
            else settle(message.id, message.error ? fault('TEXT', message.error) : null, message.vec);
            watch(); settleDown();
        });
        own.on('error', err => lose(own, err.message));
        own.on('exit', (code, signal) => lose(own, `ended (${signal || code})`));
    }

    /** The vector of one text. `patienceMs`: give up waiting after this long, without stopping the child. */
    function embed(text, { patienceMs } = {}) {
        if (!child) {
            if (failedAt && Date.now() - failedAt < cfg.retryMs) return Promise.reject(fault('MODEL', 'model failed to load a moment ago'));
            try { start(); } catch (err) { child = null; failedAt = Date.now(); return Promise.reject(fault('MODEL', err.message)); }
        }
        clearTimeout(idleTimer);
        return new Promise((resolve, reject) => {
            const id = nextId++, w = { resolve, reject, timer: null };
            waiting.set(id, w);
            // Its place in the queue stays, so that the child's answers still match who is being worked on.
            if (patienceMs) w.timer = setTimeout(() => { reject(fault('BUSY', 'not answered in time')); w.resolve = w.reject = () => {}; }, patienceMs);
            if (child.channel) child.channel.ref();
            if (waiting.size === 1) watch();
            child.send({ id, text }, () => {});      // a failed send is followed by 'exit'
        });
    }
    function stop() {
        if (child) lose(child, 'stopped', 'MODEL');
        failedAt = 0;
    }
    return { embed, stop, running: () => Boolean(child) };
}

module.exports = { createEmbeddingChild, ...createEmbeddingChild() };
