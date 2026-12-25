/**
 * Runs the local embedding model in a process of its own, started and ended by embedding-child.js.
 *
 * Takes { id, text } over IPC, answers { id, vec } or { id, error }, one text at a time in the order received.
 * Announces { ready: true } once the model is loaded, or { loadError } and ends when it cannot be.
 */
'use strict';

const { LOCAL_MODEL } = require('./embedding-client');

let pipe = null, busy = false;
const queue = [];

async function work() {
    if (busy || !pipe) return;
    busy = true;
    while (queue.length) {
        const { id, text } = queue.shift();
        try {
            const output = await pipe(text, { pooling: 'mean', normalize: true });
            process.send({ id, vec: Array.from(output.data) });
        } catch (err) {
            process.send({ id, error: String(err && err.message || err).slice(0, 200) });
        }
    }
    busy = false;
}

process.on('message', message => { queue.push(message); work(); });
process.on('disconnect', () => process.exit(0));       // the server is gone

(async () => {
    try {
        const { pipeline, env } = await import('@xenova/transformers');
        env.allowRemoteModels = true;                  // first run downloads the weights, later ones read them from disk
        pipe = await pipeline('feature-extraction', LOCAL_MODEL);
    } catch (err) {
        process.send({ loadError: String(err && err.message || err).slice(0, 200) }, () => process.exit(1));
        return;
    }
    process.send({ ready: true });
    work();
})();
