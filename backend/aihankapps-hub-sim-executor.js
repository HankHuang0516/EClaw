'use strict';

// #144 Mac runner for sim.run (mac-interfaces.md): claim the queued command (queued -> running),
// then run THIS file as a child of the supervised `sim-manager run <platform> --session ... --project
// ... --boot -- <argv>` (there is no sim-manager lease subcommand; sim-manager lends and takes back
// the machine itself). The child reads the device from SIM_MANAGER_UDID (ios) / SIM_MANAGER_AVD
// (android AVD name, NOT the emulator-XXXX serial: mobile-mcp says Device not found for serials) and
// drives the Mac's fixed mobile-mcp install (never runtime npx). The hub passcode is read from
// its file here and never passed to mobile-mcp (env stripped), never logged. Stop switch:
// commandsEnabled=false from the queue response means do not run anything. Mac-side steps (executor
// verb allowlist / skip sim.run, LaunchAgent) are listed in the PR description.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const commander = require('./aihankapps-hub-commander');

const MCP_BIN = process.env.MOBILE_MCP_BIN ||
    path.join(os.homedir(), '.local', 'share', 'mobile-mcp', 'node_modules', '.bin', 'mcp-server-mobile');

// mobile-mcp tool whitelist: hub action -> MCP tool. Anything else is refused before it runs.
// mobile_get_screen_size is internal only (tap coordinates are pixels, hub steps carry 0..1).
const MCP_TOOLS = Object.freeze({
    open: 'mobile_open_url',
    screenshot: 'mobile_take_screenshot',
    elements: 'mobile_list_elements_on_screen',
    tap: 'mobile_click_on_screen_at_coordinates',
    type: 'mobile_type_keys',
    scroll: 'mobile_swipe_on_screen',
    back: 'mobile_press_button',
});
const SCREEN_TOOL = 'mobile_get_screen_size';

function toolCall(step, device, platform, screen) {
    if (step.action === 'back' && platform === 'ios') {
        // iOS has no BACK button (HOME/VOLUME/ENTER/LOCK only): left-edge swipe instead.
        if (!screen) throw new Error('SIM_SCREEN_UNKNOWN');
        return { name: MCP_TOOLS.scroll, arguments: { device, direction: 'right',
            x: 2, y: Math.round(screen.height / 2), distance: Math.round(screen.width * 0.6) } };
    }
    const name = MCP_TOOLS[step.action];
    if (!name) throw Object.assign(new Error('SIM_ACTION_FORBIDDEN'), { code: 'SIM_ACTION_FORBIDDEN' });
    const args = { device };
    if (step.action === 'open') args.url = step.url;
    if (step.action === 'tap') {
        if (!screen) throw new Error('SIM_SCREEN_UNKNOWN');
        args.x = Math.round(step.x * screen.width); // hub 0..1 -> mobile-mcp pixels
        args.y = Math.round(step.y * screen.height);
    }
    if (step.action === 'type') { args.text = step.text; args.submit = false; }
    if (step.action === 'scroll') args.direction = step.direction;
    if (step.action === 'back') args.button = 'BACK'; // Android only; iOS handled above
    return { name, arguments: args };
}

function parseScreenSize(out) {
    const texts = out && Array.isArray(out.content)
        ? out.content.filter(c => c.type === 'text').map(c => c.text) : [JSON.stringify(out || {})];
    for (const text of texts) {
        try {
            const parsed = JSON.parse(text);
            const width = Number(parsed.width ?? parsed.screenWidth);
            const height = Number(parsed.height ?? parsed.screenHeight);
            if (width > 0 && height > 0) return { width, height };
        } catch (_) { /* try the loose form below */ }
        const match = /(\d{3,5})\s*[x×]\s*(\d{3,5})/.exec(text);
        if (match) return { width: Number(match[1]), height: Number(match[2]) };
    }
    return null;
}

// Android: mobile-mcp wants the AVD name (SIM_MANAGER_AVD), not the emulator-XXXX serial
// (SIM_MANAGER_SERIAL) -- every step fails 'Device not found' with the serial (Mac 實跑 #654).
function deviceFor(platform, env = process.env) {
    return platform === 'ios' ? env.SIM_MANAGER_UDID : env.SIM_MANAGER_AVD;
}

// mobile-mcp screenshots are JPEG bytes; declaring PNG gets the upload refused by the hub's
// magic-byte check and fails the whole command (Mac 實跑). Sniff the bytes, trust no label.
function imageKind(data, mimeType) {
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
        return { type: 'image/jpeg', ext: '.jpg' };
    }
    if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return { type: 'image/png', ext: '.png' };
    }
    if (mimeType === 'image/jpeg') return { type: 'image/jpeg', ext: '.jpg' };
    return { type: 'image/png', ext: '.png' };
}

// A tool result with isError is a failed step, not ok (Mac 實跑: Device not found was recorded ok).
function toolError(out) {
    if (!out || !out.isError) return null;
    const texts = Array.isArray(out.content)
        ? out.content.filter(c => c.type === 'text').map(c => c.text) : [];
    return texts.join(' ').slice(0, 500) || 'SIM_TOOL_ERROR';
}

// Strip anything credential-shaped before spawning mobile-mcp / sim-manager.
function mcpEnv(env = process.env) {
    const clean = {};
    for (const [key, value] of Object.entries(env)) {
        if (/passcode|password|secret|token|api[_-]?key|authorization/i.test(key)) continue;
        clean[key] = value;
    }
    clean.MOBILEMCP_DISABLE_TELEMETRY = '1';
    return clean;
}

// Android Chrome first-run (FRE): a fresh AVD lands open on "Make Chrome your own" and
// mobile_open_url still reports ok (#681/#701 screenshots were the FRE page, not the target).
// Before the first Android open, set Chrome's testing flags via adb (fixed argv, no user input,
// serial only from sim-manager's env): --disable-fre skips the welcome/sign-in flow. The debug-app
// selection is what lets Chrome read /data/local/tmp/chrome-command-line. Best effort only:
// on the shared Play-image emulator the adb flags do not take effect (Mac selftest 急件714),
// so closing FRE relies on tapping the skip button in verifyAndroidOpen below, not on adb.
function adbBin(env = process.env) {
    if (env.ADB_BIN) return env.ADB_BIN;
    const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
    return sdk ? path.join(sdk, 'platform-tools', 'adb') : 'adb';
}

function androidChromePrepArgs(serial) {
    return [
        ['-s', serial, 'shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome'],
        ['-s', serial, 'shell',
            "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"],
        ['-s', serial, 'shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.POST_NOTIFICATIONS'],
        ['-s', serial, 'shell', 'am', 'force-stop', 'com.android.chrome'],
    ];
}

async function prepareAndroidChrome(env = process.env, execFileFn = execFile) {
    const serial = env.SIM_MANAGER_SERIAL;
    if (!serial) return { ok: false, reason: 'no_serial' };
    const bin = adbBin(env);
    const failures = [];
    for (const args of androidChromePrepArgs(serial)) {
        try {
            await new Promise((resolve, reject) => {
                execFileFn(bin, args, { env: mcpEnv(env), timeout: 15000 },
                    error => error ? reject(error) : resolve());
            });
        } catch (error) { failures.push(String(error.message || error).slice(0, 200)); }
    }
    return failures.length ? { ok: false, reason: 'adb_failed', failures } : { ok: true };
}

// Landing verification for Android open: read the element list, and if Chrome FRE is showing,
// tap its skip/no-account button (coordinates from the element list, pixels), then re-open the
// target once FRE is gone (the original intent is lost behind FRE). Still FRE after that is a
// failed open (SIM_ANDROID_CHROME_FIRST_RUN), never a false ok.
const FRE_MARKERS = /make chrome your own|welcome to chrome|sign in to chrome|use without an account/i;
const FRE_DISMISS = /use without an account|no thanks|not now|skip|continue without/i;

function parseElements(out) {
    const texts = out && Array.isArray(out.content)
        ? out.content.filter(c => c.type === 'text').map(c => c.text) : [];
    const elements = [];
    for (const text of texts) {
        const start = text.indexOf('[');
        if (start < 0) continue;
        try {
            const parsed = JSON.parse(text.slice(start));
            if (Array.isArray(parsed)) elements.push(...parsed);
        } catch (_) { /* not a JSON element list */ }
    }
    return { texts, elements };
}

function elementCenter(element) {
    const rect = element && (element.coordinates || element.rect);
    if (!rect) return null;
    const x = Number(rect.x); const y = Number(rect.y);
    const width = Number(rect.width || 0); const height = Number(rect.height || 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
}

// Shared emulator: listing elements often fails the first time with 'no XML content found'
// (Mac selftest 急件714, twice); waiting 1.5s and retrying succeeds within 2 tries. Every
// element read goes through here: retry that error up to 3 times, other errors fail at once.
async function listElements(device, call, deadline, sleep) {
    for (let retry = 0; ; retry++) {
        if (deadline && Date.now() > deadline) throw new Error('SIM_TIMEOUT');
        let out; let error = null;
        try {
            out = await call({ name: MCP_TOOLS.elements, arguments: { device } });
            error = toolError(out);
        } catch (e) { error = String(e.message || e); }
        if (!error) return out;
        if (!/no XML content found/i.test(error) || retry >= 3) throw new Error(error);
        await sleep(1500);
    }
}

async function verifyAndroidOpen(step, device, call, deadline, sleep) {
    let dismissed = false;
    let reopened = false;
    for (let attempt = 0; attempt < 5; attempt++) {
        if (Date.now() > deadline) throw new Error('SIM_TIMEOUT');
        const out = await listElements(device, call, deadline, sleep);
        const { texts, elements } = parseElements(out);
        const labels = elements.map(e => [e.text, e.label, e.name, e.value].filter(Boolean).join(' '));
        const fre = FRE_MARKERS.test(texts.join('\n')) || labels.some(label => FRE_MARKERS.test(label));
        if (!fre) {
            if (dismissed && !reopened) {
                reopened = true;
                const again = await call(toolCall(step, device, 'android', null));
                const againError = toolError(again);
                if (againError) throw new Error(againError);
                await sleep(1000);
                continue;
            }
            return;
        }
        const target = elements.find((e, i) => FRE_DISMISS.test(labels[i]) && elementCenter(e));
        if (target) {
            const center = elementCenter(target);
            const tapOut = await call({ name: MCP_TOOLS.tap,
                arguments: { device, x: center.x, y: center.y } });
            const tapError = toolError(tapOut);
            if (tapError) throw new Error(tapError);
            dismissed = true;
            await sleep(1000);
            continue;
        }
        if (!reopened) {
            reopened = true;
            const again = await call(toolCall(step, device, 'android', null));
            const againError = toolError(again);
            if (againError) throw new Error(againError);
            await sleep(1000);
            continue;
        }
        throw new Error('SIM_ANDROID_CHROME_FIRST_RUN');
    }
    throw new Error('SIM_ANDROID_CHROME_FIRST_RUN');
}


async function runSteps(steps, device, platform, call, deadline, { sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    const results = [];
    let screen = null;
    for (const step of steps) {
        if (Date.now() > deadline) {
            results.push({ action: step.action, ok: false, error: 'SIM_TIMEOUT' });
            break;
        }
        try {
            if ((step.action === 'tap' || (step.action === 'back' && platform === 'ios')) && !screen) {
                const sizeOut = await call({ name: SCREEN_TOOL, arguments: { device } });
                const sizeError = toolError(sizeOut);
                if (sizeError) throw new Error(sizeError);
                screen = parseScreenSize(sizeOut);
                if (!screen) throw new Error('SIM_SCREEN_UNKNOWN');
            }
            const out = step.action === 'elements'
                ? await listElements(device, call, deadline, sleep)
                : await call(toolCall(step, device, platform, screen));
            const error = toolError(out);
            if (error) throw new Error(error);
            if (step.action === 'open' && platform === 'android') {
                await sleep(1000); // let Chrome settle before reading the landing screen
                await verifyAndroidOpen(step, device, call, deadline, sleep);
            }
            results.push({ action: step.action, ok: true, result: out });
        } catch (error) {
            results.push({ action: step.action, ok: false, error: String(error.message || error) });
            break;
        }
    }
    return results;
}

// Minimal MCP stdio client (JSON-RPC lines). Fixed installed binary, no shell, no npx.
function startMcp(spawnFn = spawn, bin = MCP_BIN) {
    const child = spawnFn(bin, [], { env: mcpEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = ''; let seq = 0; const pending = new Map();
    child.stdout.on('data', chunk => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
            if (!line.trim()) continue;
            let msg; try { msg = JSON.parse(line); } catch { continue; }
            const waiter = pending.get(msg.id);
            if (waiter) { pending.delete(msg.id); msg.error ? waiter.reject(new Error(JSON.stringify(msg.error))) : waiter.resolve(msg.result); }
        }
    });
    const rpc = (method, params) => new Promise((resolve, reject) => {
        const id = ++seq; pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    return {
        async call({ name, arguments: args }) {
            if (![...Object.values(MCP_TOOLS), SCREEN_TOOL].includes(name)) throw new Error('SIM_TOOL_FORBIDDEN');
            return rpc('tools/call', { name, arguments: args });
        },
        async init() {
            await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'hub-sim-executor', version: '1' } });
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        },
        stop() { try { child.kill('SIGTERM'); } catch (_) { /* gone */ } },
    };
}

// Supervised sim-manager run argv (mac-interfaces.md §1): sim-manager borrows/returns the machine;
// the child gets it via SIM_MANAGER_UDID (ios) / SIM_MANAGER_AVD (android). Budget covers queue
// + boot + steps, capped at sim-manager's 2400s.
function simManagerArgs(platform, session, project, timeoutSec, childArgv) {
    const budget = Math.min(2400, timeoutSec + 300);
    return ['run', platform, '--session', session, '--project', project, '--boot',
        '--budget-seconds', String(budget), '--', ...childArgv];
}

async function hub(base, passcode, method, route, body, raw) {
    const res = await fetch(base + route, {
        method,
        headers: { authorization: 'Bearer ' + passcode, 'user-agent': 'hub-sim-executor/1',
            ...(raw ? { 'content-type': raw.type } : { 'content-type': 'application/json' }) },
        body: raw ? raw.data : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { /* keep text */ }
    if (!res.ok) throw Object.assign(new Error('HUB ' + res.status + ' ' + text.slice(0, 300)), { status: res.status });
    return json;
}

// Child mode: runs inside `sim-manager run`, device from the environment sim-manager set.
async function runChild(job, { passcode, startMcpFn = startMcp, env = process.env, now = Date.now, prepareFn = prepareAndroidChrome } = {}) {
    const device = deviceFor(job.args.platform, env);
    if (!device) throw new Error('SIM_NO_DEVICE');
    const chromePrep = job.args.platform === 'android' && job.args.steps.some(step => step.action === 'open')
        ? await prepareFn(env) : null;
    const mcp = startMcpFn();
    try {
        await mcp.init();
        const results = await runSteps(job.args.steps, device, job.args.platform,
            call => mcp.call(call), now() + job.args.timeoutSec * 1000);
        const attachments = [];
        for (const [i, r] of results.entries()) {
            const image = r.ok && r.result && Array.isArray(r.result.content)
                ? r.result.content.find(c => c.type === 'image' && c.data) : null;
            if (!image) continue;
            const data = Buffer.from(image.data, 'base64');
            const kind = imageKind(data, image.mimeType);
            const up = await hub(job.base, passcode, 'POST',
                '/api/aihankapps/hub/tasks/' + job.args.card + '/attachments?filename=sim-' + job.commandId + '-' + i + kind.ext,
                undefined, { type: kind.type, data });
            attachments.push(up.attachment ? up.attachment.id : up.id);
            delete r.result; r.attachment = attachments[attachments.length - 1];
        }
        const failed = results.some(r => !r.ok);
        // /commands results are holder-only; the verifier reads the card. Post the result as a
        // card note while the command is still running (console note right is scoped to the
        // card named in a queued/running sim.run, same as attachments). Best effort: a note
        // failure is recorded in the command output, never masks the run result.
        let noteError = null;
        try {
            const lines = results.map((r, i) => (i + 1) + '. ' + r.action + ' ' +
                (r.ok ? 'ok' + (r.attachment ? ' 附件' + r.attachment : '') : '失敗 ' + String(r.error || '').slice(0, 300)));
            await hub(job.base, passcode, 'POST', '/api/aihankapps/hub/tasks/' + job.args.card + '/note',
                { note: commander.maskSecrets('【sim.run #' + job.commandId + ' ' + job.args.platform + ' ' +
                    (failed ? '失敗' : '完成') + '】\n' + lines.join('\n') +
                    (attachments.length ? '\n截圖附件：' + attachments.join(', ') : '')).slice(0, 3500) });
        } catch (error) { noteError = String(error.message || error).slice(0, 200); }
        const output = commander.maskSecrets(JSON.stringify(
            { platform: job.args.platform, card: job.args.card, attachments, chromePrep, noteError, results })).slice(0, 3900);
        await hub(job.base, passcode, 'POST', '/api/aihankapps/hub/commands/' + job.commandId + '/result',
            { state: failed ? 'failed' : 'done', output });
        return { ran: 1, commandId: job.commandId, attachments, failed };
    } finally {
        mcp.stop();
    }
}

function spawnSupervised(argv, env) {
    return new Promise((resolve, reject) => {
        const child = spawn('sim-manager', argv, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let err = '';
        child.stdout.on('data', () => {});
        child.stderr.on('data', c => { err += c; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, err: err.slice(-500) }));
    });
}

async function runOnce({ base = 'https://eclawbot.com', passcode, passcodeFile, project,
    supervisedFn = spawnSupervised } = {}) {
    const queue = await hub(base, passcode, 'GET', '/api/aihankapps/hub/commands?state=queued');
    if (!queue.commandsEnabled) return { ran: 0, reason: 'commands_disabled' }; // stop switch
    const command = (queue.commands || []).find(c => c.verb === 'sim.run');
    if (!command) return { ran: 0, reason: 'no_sim_command' };
    const args = commander.simArgs(command.args); // re-validate on the runner side too
    // Claim first (queued -> running): the Mac executor sweep / a second runner must not also take it.
    try {
        await hub(base, passcode, 'POST', '/api/aihankapps/hub/commands/' + command.id + '/claim', {});
    } catch (error) {
        if (error.status === 409) return { ran: 0, reason: 'claimed_by_other', commandId: command.id };
        throw error;
    }
    // Job file carries no passcode (child reads the passcode file itself); 600, deleted after.
    const jobPath = path.join(os.tmpdir(), 'hub-sim-job-' + command.id + '-' + process.pid + '.json');
    fs.writeFileSync(jobPath, JSON.stringify({ base, commandId: command.id, args }), { mode: 0o600 });
    try {
        const argv = simManagerArgs(args.platform, 'card-' + args.card + '-cmd-' + command.id,
            project || process.env.SIM_PROJECT || path.resolve(__dirname, '..'), args.timeoutSec,
            [process.execPath, __filename, '--sim-child', jobPath]);
        const env = mcpEnv();
        if (passcodeFile) env.HUB_CRED_FILE = passcodeFile; // path only, never the value
        const { code, err } = await supervisedFn(argv, env);
        if (code !== 0) {
            // Child posts its own result on success; only report here if it never got to (75 yielded,
            // 124 sim-manager timeout, other = spawn/boot failure). A 409 means the child did report.
            try {
                await hub(base, passcode, 'POST', '/api/aihankapps/hub/tasks/' + args.card + '/note',
                    { note: commander.maskSecrets('【sim.run #' + command.id + ' ' + args.platform +
                        ' 失敗】sim-manager exit ' + code + ' ' + err).slice(0, 3500) });
            } catch (_) { /* card note is best effort; command result below still posts */ }
            try {
                await hub(base, passcode, 'POST', '/api/aihankapps/hub/commands/' + command.id + '/result',
                    { state: 'failed', output: commander.maskSecrets(
                        'sim.run failed: sim-manager exit ' + code + ' ' + err).slice(0, 3900) });
            } catch (error) { if (error.status !== 409) throw error; }
            return { ran: 1, commandId: command.id, failed: true, exitCode: code };
        }
        return { ran: 1, commandId: command.id, failed: false };
    } finally {
        try { fs.unlinkSync(jobPath); } catch (_) { /* gone */ }
    }
}

if (require.main === module) {
    const passcodeFile = process.env.HUB_CRED_FILE || process.env.HUB_PASSCODE_FILE ||
        path.join(os.homedir(), '.aihankapps-hub', 'passcode');
    const passcode = fs.readFileSync(passcodeFile, 'utf8').trim();
    const childAt = process.argv.indexOf('--sim-child');
    const work = childAt >= 0
        ? runChild(JSON.parse(fs.readFileSync(process.argv[childAt + 1], 'utf8')), { passcode })
        : runOnce({ passcode, passcodeFile });
    work.then(r => console.log(JSON.stringify(r)))
        .catch(error => { console.error(String(error.message || error)); process.exit(1); });
}

module.exports = { MCP_TOOLS, MCP_BIN, toolCall, parseScreenSize, deviceFor, imageKind, toolError,
    adbBin, androidChromePrepArgs, prepareAndroidChrome, parseElements, listElements, verifyAndroidOpen,
    mcpEnv, runSteps, startMcp,
    simManagerArgs, runChild, runOnce };
