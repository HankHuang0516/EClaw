'use strict';

// #144 Mac runner for sim.run (mac-interfaces.md): claim the queued command (queued -> running),
// then run THIS file as a child of the supervised `sim-manager run <platform> --session ... --project
// ... --boot -- <argv>` (there is no sim-manager lease subcommand; sim-manager lends and takes back
// the machine itself). The child reads the device from SIM_MANAGER_UDID / SIM_MANAGER_SERIAL and
// drives the Mac's fixed mobile-mcp install (never runtime npx). The hub passcode is read from
// its file here and never passed to mobile-mcp (env stripped), never logged. Stop switch:
// commandsEnabled=false from the queue response means do not run anything. Mac-side steps (executor
// verb allowlist / skip sim.run, LaunchAgent) are listed in the PR description.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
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

async function runSteps(steps, device, platform, call, deadline) {
    const results = [];
    let screen = null;
    for (const step of steps) {
        if (Date.now() > deadline) {
            results.push({ action: step.action, ok: false, error: 'SIM_TIMEOUT' });
            break;
        }
        try {
            if ((step.action === 'tap' || (step.action === 'back' && platform === 'ios')) && !screen) {
                screen = parseScreenSize(await call({ name: SCREEN_TOOL, arguments: { device } }));
                if (!screen) throw new Error('SIM_SCREEN_UNKNOWN');
            }
            const out = await call(toolCall(step, device, platform, screen));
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
// the child gets it via SIM_MANAGER_UDID (ios) / SIM_MANAGER_SERIAL (android). Budget covers queue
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
async function runChild(job, { passcode, startMcpFn = startMcp, env = process.env, now = Date.now } = {}) {
    const device = job.args.platform === 'ios' ? env.SIM_MANAGER_UDID : env.SIM_MANAGER_SERIAL;
    if (!device) throw new Error('SIM_NO_DEVICE');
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
            const up = await hub(job.base, passcode, 'POST',
                '/api/aihankapps/hub/tasks/' + job.args.card + '/attachments?filename=sim-' + job.commandId + '-' + i + '.png',
                undefined, { type: 'image/png', data: Buffer.from(image.data, 'base64') });
            attachments.push(up.attachment ? up.attachment.id : up.id);
            delete r.result; r.attachment = attachments[attachments.length - 1];
        }
        const failed = results.some(r => !r.ok);
        const output = commander.maskSecrets(JSON.stringify(
            { platform: job.args.platform, card: job.args.card, attachments, results })).slice(0, 3900);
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

module.exports = { MCP_TOOLS, MCP_BIN, toolCall, parseScreenSize, mcpEnv, runSteps, startMcp,
    simManagerArgs, runChild, runOnce };
