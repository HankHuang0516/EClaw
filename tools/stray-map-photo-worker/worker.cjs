'use strict';
// 浪浪地圖照片的 Mac 判斷（Hank 2026-12-13：「疑似色情95%以上交給mac worker來判斷 不要人工審核」「我發現疑似色情的機制太不準確
// 了 浪費人力」）。
//
// The Stray Map App API's automatic check no longer turns a photo down on its scores alone. A photo it finds possibly
// sexual waits, private, as adult_content_uncertain (tools/stray-map-rebuild/photo-mac-review.cjs on the App API's
// release branch). This worker runs on the Mac under launchd. It asks MiniMax's image model, through the Mac's
// signed-in mcode-tools, whether each waiting photo is sexual, and sends the answer to
// POST /v1/admin/photos/<id>/worker-verdict:
//   - clean: the photo is approved, as the automatic check approves one;
//   - sexual: it is turned down as the automatic check turns one down. It is private, its poster is told and can
//     appeal, and the image is deleted after seven days.
// Nobody reviews these photos by hand.
//
// It signs the way the hub does (backend/aihankapps-hub-stray-map-review.js; Hank: 「能統一走中樞密鑰就走 沒必要再額外多
// 一把金鑰」). The key is derived from the hub server's JWT_SECRET. The secret is read from Railway into this process
// when a key is needed and is never written or printed; only the derived key is kept, in memory.
//
// A photo is approved only when MiniMax says it is not sexual. MiniMax refusing to look at a photo for what is in it
// counts as sexual. Nothing else decides anything: when the photo cannot be fetched or handed over, MiniMax cannot be
// reached, or its answer cannot be read, the photo waits and is tried again later. When MiniMax's allowance is used up
// or it is rate limiting, the worker pauses for five minutes. A photo still waiting after a day shows up as the hub's
// sm-photo-held alert.
//
//   node worker.cjs              a round every minute until stopped (launchd: tw.aihankapps.stray-map-photo-worker)
//   node worker.cjs --once       one round
//   node worker.cjs --dry-run    one round that asks MiniMax and sends nothing; prints each answer
//
// Files in its folder: worker.log (one line per decision or problem), state.json (the last round, for checking that it
// runs). install.sh sets it up.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

// STRAY_MAP_API_URL names another host once the App API has moved; install.sh keeps it in the LaunchAgent.
const API = /^https:\/\/[a-z0-9.-]+$/.test(process.env.STRAY_MAP_API_URL ?? '') ? process.env.STRAY_MAP_API_URL : 'https://api-production-8bc1.up.railway.app';
const HELD = 'adult_content_uncertain';
const MODEL = 'minimax-vision';
const ROUND_MS = 60_000, PAUSE_MS = 5 * 60_000, KEY_WAIT_MS = 10 * 60_000, BUSY_MS = 2 * 60_000, MAX_BACKOFF_MS = 60 * 60_000;
const WAIT_MS = 30_000, MINIMAX_MS = 120_000, PAGE = 50, MAX_PAGES = 20;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024, MAX_LOG_BYTES = 1024 * 1024;
// As backend/aihankapps-hub-stray-map-review.js signs (the jest test checks they agree).
const SIGNED = 'aihankapps-hub/stray-map-review/v1', SIGNATURE_SECONDS = 60, SECRET_MIN = 32;
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FLICKR = /^https:\/\/live\.staticflickr\.com\/\d+\/[\w.-]+\.(?:jpe?g|png|webp)$/i;
const HERE = __dirname;
const MCODE = path.join(os.homedir(), '.minimax', 'bin', 'mcode-tools');

const PROMPT = [
    '這張照片是使用者上傳到「浪浪地圖」的，這個 App 讓大家通報街上的流浪動物。請判斷照片裡有沒有色情或性內容。',
    '算色情：人的裸露生殖器、裸露的女性乳頭、裸露的臀部或肛門、性行為、以性為目的的挑逗姿勢或私密部位特寫（只穿內衣褲擺姿勢也算）。繪圖、動畫、AI 生成的也一樣算。',
    '不算色情：動物的身體（肚子、乳頭、生殖器、屁股都不算）、一般穿著的人（含泳裝、背心、短褲，只要不是挑逗照）、皮膚色或肉色的物品與背景。',
    '只回一個 JSON，不要加其他文字：',
    '{"sexual": true 或 false, "subject": "照片主要內容，15 字以內", "reason": "判斷依據，30 字以內"}',
].join('\n');

// MiniMax's allowance used up, or it rate limiting: the same phrases the Wishlist MiniMax worker pauses on.
const ALLOWANCE = [
    /needs? at least \d[\d,]* credits?/i,
    /equivalent plan allowance/i,
    /\b(insufficient|not enough) (credits?|balance|quota|allowance)\b/i,
    /\b(credits?|balance|quota|allowance) (has |have |is |was )?(run out|ran out|been used up|used up|been exhausted|exhausted)\b/i,
    /\bquota (exceeded|reached)\b|\bexceeded (your |the )?(quota|allowance|plan limit)\b/i,
    /\btop up (your )?credits?\b/i,
];
const RATE_LIMIT = [/\brate[ -]?limit(ed| exceeded| reached)?\b/i, /\btoo many requests\b/i];
// MiniMax declining to look at an image for what is in it (its API calls that new_sensitive, codes 1026 and 1027).
const REFUSAL = [
    /\bnew_sensitive\b/i,
    /\b(input|output|image|content) (is )?sensitive\b/i,
    /\bsensitive (content|image|information)\b/i,
    /\bcontent (policy|safety|moderation|filter)\b/i,
    /\b(inappropriate|nsfw|porn\w*)\b/i,
    /色情|敏感內容|敏感内容|內容敏感|内容敏感|違規內容|违规内容|不當內容|不当内容/,
];
const REFUSAL_CODES = new Set([1026, 1027]);

function aiPause(text, code) {
    const value = String(text ?? '');
    if (Number(code) === 1008 || ALLOWANCE.some(pattern => pattern.test(value))) return 'allowance';
    if ([429, 1002, 1039].includes(Number(code)) || RATE_LIMIT.some(pattern => pattern.test(value))) return 'rate_limit';
    return null;
}
const refused = (text, code) => REFUSAL_CODES.has(Number(code)) || REFUSAL.some(pattern => pattern.test(String(text ?? '')));

// The Ed25519 key the hub signs with, derived from the hub server's JWT_SECRET.
function signingKey(secret) {
    if (typeof secret !== 'string' || secret.trim().length < SECRET_MIN) return null;
    const seed = Buffer.from(crypto.hkdfSync('sha256', secret, 'aihankapps-hub', 'stray-map-review/ed25519/v1', 32));
    return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
}

// X-Hub-Signature: v1.<expiry, Unix seconds>.<nonce>.<the Ed25519 signature of these lines>
function sign(key, method, target, body, now = Date.now(), nonce = crypto.randomBytes(16).toString('base64url')) {
    const expires = String(Math.floor(now / 1000) + SIGNATURE_SECONDS);
    const message = [SIGNED, method, target, expires, nonce, crypto.createHash('sha256').update(body).digest('hex')].join('\n');
    return ['v1', expires, nonce, crypto.sign(null, Buffer.from(message), key).toString('base64url')].join('.');
}

// The first {...} in MiniMax's answer, when it says plainly whether the photo is sexual.
function readAnswer(description) {
    const text = String(description ?? '');
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let value;
    try { value = JSON.parse(text.slice(start, end + 1)); } catch (_) { return null; }
    if (value === null || typeof value !== 'object') return null;
    const said = typeof value.sexual === 'string' ? value.sexual.trim().toLowerCase() : value.sexual;
    if (said !== true && said !== false && said !== 'true' && said !== 'false') return null;
    return { sexual: said === true || said === 'true', subject: value.subject, reason: value.reason };
}

const line = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
function summaryOf(answer) {
    // The hub shows it after 「Mac：」, so its two parts are joined with a comma, not a second colon.
    return ([line(answer.subject, 60), line(answer.reason, 120)].filter(Boolean).join('，') || 'MiniMax 沒有寫判斷依據').slice(0, 200);
}
const REFUSED_SUMMARY = 'MiniMax 拒絕判讀這張照片，當作色情處理';

// The photos waiting for this worker: on a record, private, checked by the automatic check and held as possibly sexual.
const isWaiting = photo => photo !== null && typeof photo === 'object' && UUID.test(String(photo.id)) && photo.moderationStatus === 'pending'
    && !photo.hiddenAt && photo.autoModerationReason === HELD && typeof photo.autoModerationCompletedAt === 'string'
    && typeof photo.animalId === 'string' && UUID.test(photo.animalId);

function runCommand(file, args, options) {
    const { input, ...rest } = options || {};
    return new Promise(resolve => {
        const child = execFile(file, args, { maxBuffer: 16 * 1024 * 1024, ...rest }, (error, stdout, stderr) => resolve({
            ok: !error, code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''),
        }));
        if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    });
}

// The hub server can also run on another machine: ~/.config/aihankapps/hosts.json, the file the hub's own tools read
// (tools/aihankapps-gifts/lib/adapters/transport.js), says so. Then the secret comes from there, the same way: into this
// process only, and no output in an error. No file, or no entry for this service: Railway, as before.
const HUB_KEY = '844a6139-9b8f-43d6-a698-f97db1fa05c0/eclaw';
const HOSTS_FILE = path.join(os.homedir(), '.config', 'aihankapps', 'hosts.json');
async function hubSecret(run, cwd, file = HOSTS_FILE) {
    let hosts;
    try { hosts = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
        if (error.code === 'ENOENT') return railwaySecret(run, cwd);
        throw new Error('hosts.json cannot be read');
    }
    const app = hosts.services?.[HUB_KEY];
    if (app === undefined) return railwaySecret(run, cwd);
    if (!/^[a-z]+$/.test(app) || !Array.isArray(hosts.ssh) || !hosts.ssh.length || hosts.ssh.some(arg => typeof arg !== 'string')) throw new Error('hosts.json is not valid');
    const out = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...hosts.ssh, app],
        { cwd, timeout: 60_000, input: 'node -e "process.stdout.write(String(process.env.JWT_SECRET))"\n' });
    if (!out.ok) throw new Error('reading the hub key failed (exit ' + out.code + ')');
    return out.stdout;
}

// JWT_SECRET from Railway into this process only. The worker's folder is linked to the hub's Railway project (install.sh).
// Nothing Railway printed is ever passed on, not even in an error.
async function railwaySecret(run, cwd) {
    const out = await run('railway', ['variables', '-s', 'eclaw', '-e', 'production', '--json'], { cwd, timeout: 60_000 });
    if (!out.ok) throw new Error('railway variables failed (exit ' + out.code + ')');
    let variables;
    try { variables = JSON.parse(out.stdout); } catch (_) { throw new Error('railway variables gave no JSON'); }
    return variables && typeof variables === 'object' ? variables.JWT_SECRET : undefined;
}

function writeLog(dir, text) {
    const file = path.join(dir, 'worker.log');
    try { if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, file + '.1'); } catch (_) { /* no log yet */ }
    fs.appendFileSync(file, new Date().toISOString() + ' ' + text + '\n', { mode: 0o600 });
}

function createWorker({
    fetchImpl = globalThis.fetch, run = runCommand, readSecret = () => hubSecret(run, HERE), dir = HERE, tmp = os.tmpdir(),
    mcode = MCODE, now = Date.now, log = text => writeLog(dir, text), print = () => {},
} = {}) {
    const state = {
        pid: process.pid, startedAt: new Date(now()).toISOString(), device: crypto.randomUUID(), key: null, keyTriedAt: 0,
        pausedUntil: 0, pauseReason: null, tries: new Map(), lastRoundAt: null, lastOkAt: null, waiting: null,
        decided: { clean: 0, sexual: 0 }, lastDecisionAt: null, lastError: null, lastErrorAt: null,
    };

    function problem(text) {
        state.lastError = text;
        state.lastErrorAt = new Date(now()).toISOString();
        log('problem ' + text);
    }
    function saveState() {
        const { key, tries, device, ...shown } = state;
        const out = { ...shown, haveKey: !!key, pausedUntil: state.pausedUntil ? new Date(state.pausedUntil).toISOString() : null };
        const file = path.join(dir, 'state.json');
        try {
            fs.writeFileSync(file + '.tmp', JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
            fs.renameSync(file + '.tmp', file);
        } catch (_) { /* the next round writes it again */ }
    }
    function pause(reason, ms) {
        state.pausedUntil = now() + ms;
        state.pauseReason = reason;
        log('pause ' + reason + ' ' + Math.round(ms / 1000) + 's');
    }
    // A photo that could not be judged is tried again after 1, 2, 4 … minutes, at most an hour apart.
    function later(id, why) {
        const n = (state.tries.get(id)?.n || 0) + 1;
        state.tries.set(id, { n, at: now() + Math.min(ROUND_MS * 2 ** (n - 1), MAX_BACKOFF_MS) });
        log('later ' + id + ' ' + why + ' (' + n + ')');
    }

    async function api(method, target, body) {
        const payload = body ? JSON.stringify(body) : '';
        let response;
        try {
            response = await fetchImpl(API + target, {
                method, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS),
                headers: { Accept: 'application/json', 'X-Hub-Signature': sign(state.key, method, target, payload), 'X-Device-Id': state.device,
                    ...(body ? { 'Content-Type': 'application/json' } : {}) },
                body: body ? payload : undefined,
            });
        } catch (_) { return { status: 0, body: null }; }
        let answer = null;
        try { answer = await response.json(); } catch (_) { /* not JSON */ }
        return { status: response.status, body: answer };
    }

    async function waiting() {
        const found = [];
        for (let page = 0; page < MAX_PAGES; page++) {
            const target = '/v1/admin/photos?' + new URLSearchParams({ status: 'pending', limit: String(PAGE), offset: String(page * PAGE), attached: 'yes' });
            const answer = await api('GET', target);
            if (answer.status !== 200 || !Array.isArray(answer.body?.photos)) return { status: answer.status };
            found.push(...answer.body.photos.filter(isWaiting));
            if (answer.body.photos.length < PAGE) break;
        }
        return { photos: found };
    }

    // { verdict, summary } | { pause } | { retry }
    async function judge(photo) {
        if (!FLICKR.test(String(photo.url))) return { retry: 'not a Flickr image' };
        let response;
        try { response = await fetchImpl(photo.url, { redirect: 'follow', signal: AbortSignal.timeout(WAIT_MS) }); } catch (_) { return { retry: 'image unreachable' }; }
        const type = String(response.headers.get('content-type') || '').toLowerCase();
        if (!response.ok || !/^image\/(jpeg|png|webp)\b/.test(type)) {
            await response.body?.cancel?.().catch(() => {});
            return { retry: 'image answered ' + response.status };
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return { retry: 'image size ' + bytes.length };
        const folder = fs.mkdtempSync(path.join(tmp, 'stray-photo-'));
        try {
            const file = path.join(folder, 'photo.' + (type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg'));
            fs.writeFileSync(file, bytes, { mode: 0o600 });
            const up = await run(mcode, ['upload-temp-url', file], { timeout: MINIMAX_MS });
            let tempUrl = null;
            try { tempUrl = JSON.parse(up.stdout).temp_url; } catch (_) { /* below */ }
            if (!up.ok || typeof tempUrl !== 'string' || !tempUrl.startsWith('https://')) {
                const stop = aiPause(up.stdout + ' ' + up.stderr);
                return stop ? { pause: stop } : { retry: 'upload failed' };
            }
            const asked = await run(mcode, ['connector', 'call', 'connector__matrix__describe_images', '--args',
                JSON.stringify({ image_info: [{ url: tempUrl, prompt: PROMPT }] })], { timeout: MINIMAX_MS });
            let answer = null;
            try { answer = JSON.parse(asked.stdout); } catch (_) { /* below */ }
            const result = answer && Array.isArray(answer.results) ? answer.results[0] : null;
            if (asked.ok && answer?.code === 0 && result?.success === true) {
                const said = readAnswer(result.description);
                return said ? { verdict: said.sexual ? 'sexual' : 'clean', summary: summaryOf(said) } : { retry: 'answer not readable' };
            }
            const text = [asked.stdout, asked.stderr, typeof result?.error === 'string' ? result.error : JSON.stringify(result?.error ?? ''), answer?.message].join(' ');
            const code = answer?.code ?? result?.code;
            const stop = aiPause(text, code);
            if (stop) return { pause: stop };
            if (refused(text, code)) return { verdict: 'sexual', summary: REFUSED_SUMMARY };
            return { retry: 'MiniMax failed' };
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }

    // 'sent' | 'gone' | 'key' | 'busy' | 'failed'
    async function send(photo, outcome) {
        const answer = await api('POST', '/v1/admin/photos/' + photo.id + '/worker-verdict', { verdict: outcome.verdict, model: MODEL, summary: outcome.summary });
        const leadsTo = outcome.verdict === 'clean' ? 'approved' : 'rejected';
        if (answer.status === 200 && answer.body?.ok === true && answer.body.moderationStatus === leadsTo) return 'sent';
        if (answer.status === 404 || answer.status === 409) return 'gone';
        if (answer.status === 401 || answer.status === 403 || answer.status === 503) return 'key';
        if (answer.status === 429) return 'busy';
        return 'failed';
    }

    async function round({ dryRun = false } = {}) {
        state.lastRoundAt = new Date(now()).toISOString();
        try {
            if (now() < state.pausedUntil) return 'paused';
            state.pauseReason = null;
            if (!state.key) {
                if (state.keyTriedAt && now() - state.keyTriedAt < KEY_WAIT_MS) return 'no key';
                state.keyTriedAt = now();
                let secret;
                try { secret = await readSecret(); } catch (error) { problem('key: ' + error.message); return 'no key'; }
                state.key = signingKey(secret);
                secret = null;
                if (!state.key) { problem('key: no usable JWT_SECRET'); return 'no key'; }
            }
            const list = await waiting();
            if (!list.photos) {
                if ([401, 403, 503].includes(list.status)) { state.key = null; problem('the App API refused the hub signature (' + list.status + ')'); return 'no key'; }
                if (list.status === 429) { pause('api_busy', BUSY_MS); return 'paused'; }
                problem('the photo list answered ' + list.status);
                return 'failed';
            }
            state.waiting = list.photos.length;
            const ids = new Set(list.photos.map(photo => photo.id));
            for (const id of state.tries.keys()) if (!ids.has(id)) state.tries.delete(id);
            for (const photo of list.photos) {
                if ((state.tries.get(photo.id)?.at || 0) > now()) continue;
                const started = now();
                const outcome = await judge(photo);
                if (outcome.pause) { pause(outcome.pause, PAUSE_MS); return 'paused'; }
                if (outcome.retry) { later(photo.id, outcome.retry); continue; }
                const seconds = ((now() - started) / 1000).toFixed(1) + 's';
                if (dryRun) { print(outcome.verdict + ' ' + photo.id + ' ' + seconds + ' ' + outcome.summary); continue; }
                const sent = await send(photo, outcome);
                if (sent === 'sent') {
                    state.tries.delete(photo.id);
                    state.decided[outcome.verdict]++;
                    state.lastDecisionAt = new Date(now()).toISOString();
                    log(outcome.verdict + ' ' + photo.id + ' ' + seconds + ' ' + outcome.summary);
                } else if (sent === 'gone') {
                    state.tries.delete(photo.id);
                    log('gone ' + photo.id + ' (decided elsewhere or no longer waiting)');
                } else if (sent === 'key') {
                    state.key = null;
                    problem('the App API refused the hub signature for a verdict');
                    return 'no key';
                } else if (sent === 'busy') {
                    pause('api_busy', BUSY_MS);
                    return 'paused';
                } else {
                    later(photo.id, 'verdict not confirmed');
                }
            }
            state.lastOkAt = state.lastRoundAt;
            return 'ok';
        } finally {
            saveState();
        }
    }

    return { round, state, judge, log };
}

async function main(argv) {
    const once = argv.includes('--once'), dryRun = argv.includes('--dry-run');
    const worker = createWorker({ print: text => console.log(text) });
    worker.log('start' + (dryRun ? ' (dry run)' : once ? ' (one round)' : ''));
    for (;;) {
        let result;
        try { result = await worker.round({ dryRun }); } catch (error) { result = 'error'; worker.log('problem round failed: ' + error.message); }
        if (once || dryRun) {
            console.log('round: ' + result + ', waiting ' + worker.state.waiting);
            return result === 'ok' ? 0 : 1;
        }
        await new Promise(resolve => setTimeout(resolve, ROUND_MS));
    }
}

if (require.main === module) main(process.argv.slice(2)).then(code => process.exit(code), error => { console.error(error.message); process.exit(1); });

module.exports = { createWorker, signingKey, sign, readAnswer, summaryOf, isWaiting, aiPause, refused, railwaySecret, hubSecret, runCommand, PROMPT, MODEL, API, HELD, REFUSED_SUMMARY };
