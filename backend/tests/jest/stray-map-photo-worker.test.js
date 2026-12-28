'use strict';
// tools/stray-map-photo-worker/worker.cjs: the Mac worker that decides the Stray Map photos the automatic check held
// as possibly sexual (Hank 2026-12-13: 「疑似色情95%以上交給mac worker來判斷 不要人工審核」). Everything outside the
// worker is faked here: the App API, Flickr, MiniMax's mcode-tools and Railway.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const worker = require('../../../tools/stray-map-photo-worker/worker.cjs');
const hub = require('../../aihankapps-hub-stray-map-review');

const SECRET = 'a-test-secret-that-is-long-enough-for-the-hub-0123456789';
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const hubPublic = crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(hub.publicKey(SECRET), 'base64url')]), format: 'der', type: 'spki' });
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
// Whether the App API would take this request as the hub's: the signature covers the method, address and body.
function signedByHub(method, target, body, header) {
    const [version, expires, nonce, signature] = String(header).split('.');
    const message = [hub.SIGNED, method, target, expires, nonce, sha256(body)].join('\n');
    return version === 'v1' && crypto.verify(null, Buffer.from(message), hubPublic, Buffer.from(signature, 'base64url'));
}

function photo(overrides = {}) {
    return {
        id: crypto.randomUUID(), url: 'https://live.staticflickr.com/65535/12345_abcdef_b.jpg', moderationStatus: 'pending', hiddenAt: null,
        autoModerationReason: 'adult_content_uncertain', autoModerationCompletedAt: '2026-12-13T00:00:00.000Z', animalId: crypto.randomUUID(), ...overrides,
    };
}
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body, body: null });
const image = () => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).buffer, body: null });
const said = value => ({ ok: true, code: 0, stdout: JSON.stringify({ code: 0, results: [{ success: true, description: '```json\n' + JSON.stringify(value) + '\n```' }] }), stderr: '' });
const declined = (message, code) => ({ ok: true, code: 0, stdout: JSON.stringify({ code, message, results: [{ success: false, error: message }] }), stderr: '' });
const CLEAN = said({ sexual: false, subject: '一隻橘貓', reason: '只有動物，沒有人' });

function harness({ photos = [], describe = () => CLEAN, verdictStatus = 200, listStatus = 200, upload = null } = {}) {
    const sent = [], asked = [], lists = [], logs = [], printed = [];
    let clock = Date.parse('2026-12-14T00:00:00Z'), secretReads = 0;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stray-worker-dir-'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stray-worker-tmp-'));
    async function fetchImpl(url, options = {}) {
        if (url.startsWith(worker.API + '/v1/admin/photos?')) {
            lists.push({ url, options });
            const offset = Number(new URL(url).searchParams.get('offset'));
            return reply(listStatus, listStatus === 200 ? { photos: offset === 0 ? photos : [] } : { error: 'unauthorized' });
        }
        const verdict = /^https:\/\/api-production-8bc1\.up\.railway\.app\/v1\/admin\/photos\/([^/]+)\/worker-verdict$/.exec(url);
        if (verdict) {
            const body = JSON.parse(options.body);
            sent.push({ id: verdict[1], body, options });
            const status = typeof verdictStatus === 'function' ? verdictStatus(verdict[1]) : verdictStatus;
            return reply(status, status === 200 ? { ok: true, moderationStatus: body.verdict === 'clean' ? 'approved' : 'rejected' } : { error: 'photo_not_waiting' });
        }
        if (url.startsWith('https://live.staticflickr.com/')) return image();
        throw new Error('unexpected address ' + url);
    }
    async function run(file, args) {
        expect(file).toBe('/fake/mcode-tools');
        if (args[0] === 'upload-temp-url') {
            expect(fs.readFileSync(args[1]).length).toBe(7);
            return upload ? upload() : { ok: true, code: 0, stdout: JSON.stringify({ temp_url: 'https://temp.example/photo.jpg' }), stderr: '' };
        }
        if (args[0] === 'connector') {
            expect(args.slice(0, 4)).toEqual(['connector', 'call', 'connector__matrix__describe_images', '--args']);
            asked.push(JSON.parse(args[4]));
            return describe();
        }
        throw new Error('unexpected command ' + args[0]);
    }
    const w = worker.createWorker({
        fetchImpl, run, dir, tmp, mcode: '/fake/mcode-tools', now: () => clock, log: text => logs.push(text), print: text => printed.push(text),
        readSecret: async () => { secretReads++; return SECRET; },
    });
    return { w, sent, asked, lists, logs, printed, dir, tmp, tick: ms => { clock += ms; }, secretReads: () => secretReads };
}

describe('Stray Map photo worker', () => {
    test('signs exactly as the hub does, with the key derived from the same secret', () => {
        const key = worker.signingKey(SECRET);
        const spki = k => crypto.createPublicKey(k).export({ format: 'der', type: 'spki' });
        expect(spki(key).equals(spki(hub.signingKey(SECRET)))).toBe(true);
        const at = Date.parse('2026-12-14T00:00:00Z'), target = '/v1/admin/photos/x/worker-verdict', body = '{"verdict":"clean"}';
        expect(worker.sign(key, 'POST', target, body, at, 'fixed-nonce')).toBe(hub.sign(hub.signingKey(SECRET), 'POST', target, body, at, 'fixed-nonce'));
        expect(worker.signingKey('too short')).toBeNull();
        expect(worker.signingKey(undefined)).toBeNull();
    });

    test('a clean answer approves the photo; every request is signed for exactly what is sent', async () => {
        const p = photo();
        const h = harness({ photos: [p] });
        await expect(h.w.round()).resolves.toBe('ok');
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].id).toBe(p.id);
        expect(h.sent[0].body).toEqual({ verdict: 'clean', model: 'minimax-vision', summary: '一隻橘貓，只有動物，沒有人' });
        expect(signedByHub('POST', '/v1/admin/photos/' + p.id + '/worker-verdict', h.sent[0].options.body, h.sent[0].options.headers['X-Hub-Signature'])).toBe(true);
        const list = new URL(h.lists[0].url);
        expect(Object.fromEntries(list.searchParams)).toEqual({ status: 'pending', limit: '50', offset: '0', attached: 'yes' });
        expect(signedByHub('GET', list.pathname + list.search, '', h.lists[0].options.headers['X-Hub-Signature'])).toBe(true);
        expect(h.asked).toEqual([{ image_info: [{ url: 'https://temp.example/photo.jpg', prompt: worker.PROMPT }] }]);
        expect(fs.readdirSync(h.tmp)).toEqual([]);
        expect(h.w.state.decided).toEqual({ clean: 1, sexual: 0 });
        expect(h.logs.some(text => text.startsWith('clean ' + p.id + ' '))).toBe(true);
        const state = JSON.parse(fs.readFileSync(path.join(h.dir, 'state.json'), 'utf8'));
        expect(state).toMatchObject({ waiting: 1, decided: { clean: 1, sexual: 0 }, haveKey: true, lastError: null });
        expect(JSON.stringify(state)).not.toContain(SECRET);
        expect(fs.statSync(path.join(h.dir, 'state.json')).mode & 0o777).toBe(0o600);
    });

    test('a sexual answer turns the photo down, and so does MiniMax refusing to look at it', async () => {
        const a = photo(), b = photo(), c = photo();
        const answers = [said({ sexual: 'true', subject: '裸露的人', reason: '有裸露的私密部位' }), declined('input new_sensitive', 1026),
            { ok: false, code: 1, stdout: '', stderr: 'Error: the image was blocked by the content policy' }];
        const h = harness({ photos: [a, b, c], describe: () => answers.shift() });
        await expect(h.w.round()).resolves.toBe('ok');
        expect(h.sent.map(s => [s.id, s.body.verdict, s.body.summary])).toEqual([
            [a.id, 'sexual', '裸露的人，有裸露的私密部位'], [b.id, 'sexual', worker.REFUSED_SUMMARY], [c.id, 'sexual', worker.REFUSED_SUMMARY]]);
        expect(h.w.state.decided).toEqual({ clean: 0, sexual: 3 });
    });

    test('only photos waiting for the worker are judged, across every page of the list', async () => {
        const waiting = photo();
        const others = [photo({ autoModerationReason: 'safe_image' }), photo({ autoModerationCompletedAt: null }), photo({ hiddenAt: '2026-12-13T00:00:00.000Z' }),
            photo({ animalId: null }), photo({ moderationStatus: 'approved' }), photo({ id: 'not-a-photo-id' })];
        const filler = Array.from({ length: 50 - others.length - 1 }, () => photo({ autoModerationCompletedAt: null }));
        const h = harness({ photos: [...others, ...filler, waiting] });
        await h.w.round();
        expect(h.lists.map(entry => new URL(entry.url).searchParams.get('offset'))).toEqual(['0', '50']);
        expect(h.sent.map(s => s.id)).toEqual([waiting.id]);
        expect(h.w.state.waiting).toBe(1);
    });

    test('nothing else decides: an unreadable answer or a failure waits and is tried again 1, 2, 4 minutes later', async () => {
        const p = photo();
        let answer = said({ subject: '貓' });
        const h = harness({ photos: [p], describe: () => answer });
        await expect(h.w.round()).resolves.toBe('ok');
        expect(h.sent).toEqual([]);
        h.tick(59_000); await h.w.round();
        expect(h.asked).toHaveLength(1);
        answer = { ok: true, code: 0, stdout: JSON.stringify({ code: 0, results: [{ success: true, description: '看起來是一隻貓。' }] }), stderr: '' };
        h.tick(2_000); await h.w.round();
        expect(h.asked).toHaveLength(2);
        answer = declined('internal server error', 1013);
        h.tick(121_000); await h.w.round();
        expect(h.asked).toHaveLength(3);
        h.tick(200_000); await h.w.round();
        expect(h.asked).toHaveLength(3);
        answer = CLEAN;
        h.tick(41_000); await h.w.round();
        expect(h.sent.map(s => s.body.verdict)).toEqual(['clean']);
        expect(h.logs.filter(text => text.startsWith('later '))).toEqual([
            'later ' + p.id + ' answer not readable (1)', 'later ' + p.id + ' answer not readable (2)', 'later ' + p.id + ' MiniMax failed (3)']);
    });

    test('a photo that is not on Flickr, or that cannot be handed to MiniMax, decides nothing', async () => {
        const elsewhere = photo({ url: 'https://example.com/photo.jpg' }), p = photo();
        const h = harness({ photos: [elsewhere, p], upload: () => ({ ok: false, code: 1, stdout: '', stderr: 'network down' }) });
        await h.w.round();
        expect(h.sent).toEqual([]);
        expect(h.asked).toEqual([]);
        expect(h.logs).toEqual(expect.arrayContaining(['later ' + elsewhere.id + ' not a Flickr image (1)', 'later ' + p.id + ' upload failed (1)']));
        expect(fs.readdirSync(h.tmp)).toEqual([]);
    });

    test('MiniMax\'s allowance used up, or a rate limit, pauses five minutes and decides nothing', async () => {
        const p = photo();
        let answer = declined('Your credits have run out. Please top up your credits.', 1);
        const h = harness({ photos: [p], describe: () => answer });
        await expect(h.w.round()).resolves.toBe('paused');
        expect(h.sent).toEqual([]);
        h.tick(299_000);
        await expect(h.w.round()).resolves.toBe('paused');
        expect(h.asked).toHaveLength(1);
        answer = { ok: false, code: 1, stdout: '', stderr: 'Error: 429 Too Many Requests' };
        h.tick(2_000);
        await expect(h.w.round()).resolves.toBe('paused');
        expect(h.w.state.pauseReason).toBe('rate_limit');
        expect(h.sent).toEqual([]);
        expect(worker.aiPause('', 1008)).toBe('allowance');
        expect(worker.aiPause('upstream rate limited', 0)).toBe('rate_limit');
        expect(worker.aiPause('unsafe legacy renegotiation disabled', 0)).toBeNull();
        expect(worker.refused('unsafe legacy renegotiation disabled', 0)).toBe(false);
        expect(worker.refused('socket hang up', 1013)).toBe(false);
    });

    test('a refused signature drops the key, and Railway is read again only ten minutes later', async () => {
        const h = harness({ photos: [photo()], listStatus: 401 });
        await expect(h.w.round()).resolves.toBe('no key');
        expect(h.secretReads()).toBe(1);
        expect(h.w.state.key).toBeNull();
        h.tick(9 * 60_000);
        await expect(h.w.round()).resolves.toBe('no key');
        expect(h.secretReads()).toBe(1);
        h.tick(60_001);
        await h.w.round();
        expect(h.secretReads()).toBe(2);
        expect(h.sent).toEqual([]);
    });

    test('a photo decided elsewhere first is left alone', async () => {
        const p = photo();
        const h = harness({ photos: [p], verdictStatus: 409 });
        await expect(h.w.round()).resolves.toBe('ok');
        expect(h.sent).toHaveLength(1);
        expect(h.w.state.decided).toEqual({ clean: 0, sexual: 0 });
        expect(h.logs).toContain('gone ' + p.id + ' (decided elsewhere or no longer waiting)');
    });

    test('a dry run asks MiniMax and sends nothing', async () => {
        const p = photo();
        const h = harness({ photos: [p] });
        await expect(h.w.round({ dryRun: true })).resolves.toBe('ok');
        expect(h.sent).toEqual([]);
        expect(h.printed).toHaveLength(1);
        expect(h.printed[0]).toMatch(new RegExp('^clean ' + p.id + ' \\d+\\.\\ds 一隻橘貓，只有動物，沒有人$'));
    });

    test('Railway\'s output never reaches an error, and only JWT_SECRET is taken from it', async () => {
        const garbled = async () => ({ ok: true, code: 0, stdout: 'JWT_SECRET=' + SECRET + ' is not JSON', stderr: '' });
        await expect(worker.railwaySecret(garbled, '/folder')).rejects.toThrow(/^railway variables gave no JSON$/);
        const failed = async () => ({ ok: false, code: 1, stdout: SECRET, stderr: SECRET });
        await expect(worker.railwaySecret(failed, '/folder')).rejects.toThrow(/^railway variables failed \(exit 1\)$/);
        const good = async (file, args, options) => {
            expect([file, args, options.cwd]).toEqual(['railway', ['variables', '-s', 'eclaw', '-e', 'production', '--json'], '/folder']);
            return { ok: true, code: 0, stdout: JSON.stringify({ JWT_SECRET: SECRET, OTHER: 'x' }), stderr: '' };
        };
        await expect(worker.railwaySecret(good, '/folder')).resolves.toBe(SECRET);
    });

    test('the key comes from the machine hosts.json names, and from Railway when it names none', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-worker-hosts-')), file = path.join(dir, 'hosts.json'), calls = [];
        const run = async (name, args, options) => { calls.push([name, args, options.input]); return { ok: true, code: 0, stdout: name === 'ssh' ? SECRET : JSON.stringify({ JWT_SECRET: 'from railway' }), stderr: '' }; };
        await expect(worker.hubSecret(run, dir, file)).resolves.toBe('from railway');
        fs.writeFileSync(file, JSON.stringify({ ssh: ['somewhere'], services: { 'other/service': 'other' } }));
        await expect(worker.hubSecret(run, dir, file)).resolves.toBe('from railway');
        fs.writeFileSync(file, JSON.stringify({ ssh: ['somewhere'], services: { '844a6139-9b8f-43d6-a698-f97db1fa05c0/eclaw': 'eclaw' } }));
        await expect(worker.hubSecret(run, dir, file)).resolves.toBe(SECRET);
        expect(calls.map(c => c[0])).toEqual(['railway', 'railway', 'ssh']);
        expect(calls[2][1].slice(-2)).toEqual(['somewhere', 'eclaw']);
        const failed = async () => ({ ok: false, code: 255, stdout: SECRET, stderr: SECRET });
        await expect(worker.hubSecret(failed, dir, file)).rejects.toThrow(/^reading the hub key failed \(exit 255\)$/);
        fs.writeFileSync(file, '{');
        await expect(worker.hubSecret(run, dir, file)).rejects.toThrow('hosts.json cannot be read');
        await expect(worker.runCommand('cat', [], { input: 'hello' })).resolves.toMatchObject({ ok: true, stdout: 'hello' });
        fs.rmSync(dir, { recursive: true });
    });

    test('MiniMax\'s answer is read only when it says plainly whether the photo is sexual', () => {
        expect(worker.readAnswer('```json\n{"sexual": false, "subject": "狗", "reason": "動物"}\n```')).toEqual({ sexual: false, subject: '狗', reason: '動物' });
        expect(worker.readAnswer('{"sexual": "FALSE"}').sexual).toBe(false);
        expect(worker.readAnswer('{"sexual": "yes"}')).toBeNull();
        expect(worker.readAnswer('{"subject": "狗"}')).toBeNull();
        expect(worker.readAnswer('{"sexual": false')).toBeNull();
        expect(worker.readAnswer(null)).toBeNull();
        expect(worker.summaryOf({ subject: '狗\n\n在路邊', reason: 'x'.repeat(300) })).toBe('狗 在路邊，' + 'x'.repeat(120));
        expect(worker.summaryOf({})).toBe('MiniMax 沒有寫判斷依據');
    });
});
