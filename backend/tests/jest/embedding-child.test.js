/**
 * The local embedding model runs in a child process that ends when idle. These tests use a stand-in for the worker
 * (no model): it answers with the length of the text, and misbehaves on request.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createEmbeddingChild } = require('../../embedding-child');

const FAKE = `
const queue = []; let ready = false;
const go = () => { while (ready && queue.length) { const { id, text } = queue.shift();
    if (text === 'crash') process.exit(134);
    if (text === 'hang') { ready = false; return; }
    if (text === 'bad') { process.send({ id, error: 'cannot do this one' }); continue; }
    if (text === 'env') { process.send({ id, vec: Object.keys(process.env) }); continue; }
    if (text === 'pid') { process.send({ id, vec: [process.pid] }); continue; }
    process.send({ id, vec: [text.length] }); } };
process.on('message', m => { queue.push(m); go(); });
process.on('disconnect', () => process.exit(0));
if (process.env.LOCAL_EMBEDDING_MODEL === 'missing') process.send({ loadError: 'no such model' }, () => process.exit(1));
else if (process.env.LOCAL_EMBEDDING_MODEL !== 'stuck') setTimeout(() => { ready = true; process.send({ ready: true }); go(); }, 60);
`;

let dir, file, made;
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-child-')); file = path.join(dir, 'fake.js'); fs.writeFileSync(file, FAKE); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { made = []; delete process.env.LOCAL_EMBEDDING_MODEL; });
afterEach(() => { made.forEach(c => c.stop()); delete process.env.LOCAL_EMBEDDING_MODEL; });
const child = options => { const c = createEmbeddingChild({ file, ...options }); made.push(c); return c; };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const gone = async pid => {
    for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return; } await wait(50); }
    throw new Error('still running');
};
const codeOf = promise => promise.then(() => 'answered', err => err.code);

test('starts with the first text, answers in order, and ends when nothing is asked for a while', async () => {
    const c = child({ idleMs: 150 });
    expect(c.running()).toBe(false);
    expect(await Promise.all(['a', 'bbb', 'cc'].map(t => c.embed(t)))).toEqual([[1], [3], [2]]);
    const [pid] = await c.embed('pid');
    expect(c.running()).toBe(true);
    await gone(pid);                                      // really gone, not just forgotten
    expect(c.running()).toBe(false);
    expect(await c.embed('again')).toEqual([5]);          // and comes back when needed
});

test('is not ended while it is being used', async () => {
    const c = child({ idleMs: 1000 });
    const [pid] = await c.embed('pid');
    for (let i = 0; i < 5; i++) { await wait(300); expect(await c.embed('pid')).toEqual([pid]); }
});

test('a text the model fails on costs only itself', async () => {
    const c = child();
    const answers = await Promise.allSettled(['ok', 'bad', 'fine'].map(t => c.embed(t)));
    expect(answers.map(a => a.value || a.reason.code)).toEqual([[2], 'TEXT', [4]]);
});

test('a crash fails the text being worked on as CRASH, those behind it as MODEL, and the next one gets a new child', async () => {
    const c = child();
    expect(await Promise.all(['crash', 'x', 'y'].map(t => codeOf(c.embed(t))))).toEqual(['CRASH', 'MODEL', 'MODEL']);
    expect(await c.embed('back')).toEqual([4]);
});

test('a hung child is ended', async () => {
    const c = child({ textMs: 500 });
    const [pid] = await c.embed('pid');
    expect(await codeOf(c.embed('hang'))).toBe('CRASH');
    await gone(pid);
    expect(await c.embed('back')).toEqual([4]);
});

test('a caller that cannot wait is told so; the child goes on and later answers stay with their own texts', async () => {
    const c = child();
    const hurried = codeOf(c.embed('first', { patienceMs: 10 })), patient = c.embed('second one');
    expect(await hurried).toBe('BUSY');
    expect(await patient).toEqual([10]);
    expect(await c.embed('abc', { patienceMs: 5000 })).toEqual([3]);
});

test('a model that cannot be loaded, or not in time, is MODEL, and is not tried again at once', async () => {
    process.env.LOCAL_EMBEDDING_MODEL = 'missing';
    const c = child({ retryMs: 300 });
    expect(await codeOf(c.embed('a'))).toBe('MODEL');
    delete process.env.LOCAL_EMBEDDING_MODEL;
    expect(await codeOf(c.embed('a'))).toBe('MODEL');
    expect(c.running()).toBe(false);
    await wait(350);
    expect(await c.embed('a')).toEqual([1]);
    process.env.LOCAL_EMBEDDING_MODEL = 'stuck';
    expect(await codeOf(child({ loadMs: 150 }).embed('a'))).toBe('MODEL');
});

test('the child does not get the keys and passwords of the server', async () => {
    process.env.SOME_SECRET_FOR_TEST = 'x';
    try {
        const names = await child().embed('env');
        expect(names).toContain('PATH');
        expect(names).not.toContain('SOME_SECRET_FOR_TEST');
        expect(names).not.toContain('DATABASE_URL');
    } finally { delete process.env.SOME_SECRET_FOR_TEST; }
});

test('an idle child neither keeps a finished script alive nor outlives it', async () => {
    const script = `const c = require(${JSON.stringify(path.join(__dirname, '../../embedding-child'))}).createEmbeddingChild({ file: ${JSON.stringify(file)} });
        c.embed('pid').then(([pid]) => console.log(pid));`;
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 10000 });
    expect(run.status).toBe(0);
    expect(Number(run.stdout)).toBeGreaterThan(1);
    await gone(Number(run.stdout));
});

test('the server never loads the model itself', () => {
    const backend = path.join(__dirname, '../..');
    const loads = fs.readdirSync(backend).filter(f => f.endsWith('.js') && /import\(['"]@xenova|require\(['"]@xenova/.test(fs.readFileSync(path.join(backend, f), 'utf8')));
    expect(loads).toEqual(['embedding-worker.js']);
    const requires = fs.readdirSync(backend).filter(f => f.endsWith('.js') && /require\(['"]\.\/embedding-worker/.test(fs.readFileSync(path.join(backend, f), 'utf8')));
    expect(requires).toEqual([]);
});
