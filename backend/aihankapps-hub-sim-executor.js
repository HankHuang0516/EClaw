'use strict';

// #144 Mac executor for sim.run: drains the hub command queue as console, leases ONE test simulator
// via sim-manager, runs mobile-mcp with a fixed tool whitelist, attaches screenshots to the card and
// writes the result back. The hub passcode is read here and never passed to mobile-mcp (env stripped),
// never logged. Stop switch: commandsEnabled=false from the queue response means do not run anything.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const commander = require('./aihankapps-hub-commander');

// mobile-mcp tool whitelist: hub action -> MCP tool. Anything else is refused before it runs.
const MCP_TOOLS = Object.freeze({
    open: 'mobile_open_url',
    screenshot: 'mobile_take_screenshot',
    elements: 'mobile_list_elements_on_screen',
    tap: 'mobile_click_on_screen_at_coordinates',
    type: 'mobile_type_keys',
    scroll: 'mobile_swipe_on_screen',
    back: 'mobile_press_button',
});

function toolCall(step, device) {
    const name = MCP_TOOLS[step.action];
    if (!name) throw Object.assign(new Error('SIM_ACTION_FORBIDDEN'), { code: 'SIM_ACTION_FORBIDDEN' });
    const args = { device };
    if (step.action === 'open') args.url = step.url;
    if (step.action === 'tap') { args.x = step.x; args.y = step.y; }
    if (step.action === 'type') { args.text = step.text; args.submit = false; }
    if (step.action === 'scroll') args.direction = step.direction;
    if (step.action === 'back') args.button = 'BACK';
    return { name, arguments: args };
}

// One lease at a time, file-backed so two executor processes on the Mac cannot both take a simulator.
// An expired lease is stealable (timeout release); a live lease owned by someone else is a conflict.
function acquireLease(leasePath, owner, ttlMs, now = Date.now()) {
    try {
        const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
        if (current.owner !== owner && current.expiresAt > now) {
            return { ok: false, reason: 'lease_conflict', owner: current.owner, expiresAt: current.expiresAt };
        }
    } catch (_) { /* no lease file yet */ }
    const lease = { owner, expiresAt: now + ttlMs };
    fs.mkdirSync(path.dirname(leasePath), { recursive: true });
    fs.writeFileSync(leasePath, JSON.stringify(lease), { mode: 0o600 });
    return { ok: true, ...lease };
}
function releaseLease(leasePath, owner) {
    try {
        const current = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
        if (current.owner === owner) fs.unlinkSync(leasePath);
    } catch (_) { /* already gone */ }
}

// Strip anything credential-shaped before spawning mobile-mcp.
function mcpEnv(env = process.env) {
    const clean = {};
    for (const [key, value] of Object.entries(env)) {
        if (/passcode|password|secret|token|api[_-]?key|authorization/i.test(key)) continue;
        clean[key] = value;
    }
    clean.MOBILEMCP_DISABLE_TELEMETRY = '1';
    return clean;
}

async function runSteps(steps, device, call, deadline) {
    const results = [];
    for (const step of steps) {
        if (Date.now() > deadline) {
            results.push({ action: step.action, ok: false, error: 'SIM_TIMEOUT' });
            break;
        }
        try {
            const out = await call(toolCall(step, device));
            results.push({ action: step.action, ok: true, result: out });
        } catch (error) {
            results.push({ action: step.action, ok: false, error: String(error.message || error) });
            break;
        }
    }
    return results;
}

// Minimal MCP stdio client (JSON-RPC lines). Command is fixed: npx mobile-mcp, no shell.
function startMcp(spawnFn = spawn) {
    const child = spawnFn('npx', ['-y', '@mobilenext/mobile-mcp@latest'], { env: mcpEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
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
            if (!Object.values(MCP_TOOLS).includes(name)) throw new Error('SIM_TOOL_FORBIDDEN');
            return rpc('tools/call', { name, arguments: args });
        },
        async init() {
            await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'hub-sim-executor', version: '1' } });
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        },
        stop() { try { child.kill('SIGTERM'); } catch (_) { /* gone */ } },
    };
}

// sim-manager lease on the Mac: fixed argv, no shell. Returns the leased device id.
function leaseDevice(platform, timeoutSec, execFn) {
    const run = execFn || ((cmd, args) => new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { env: mcpEnv() });
        let out = ''; let err = '';
        child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve(out) : reject(new Error(err || ('sim-manager exit ' + code))));
    }));
    return run('sim-manager', ['lease', '--platform', platform, '--ttl', String(timeoutSec), '--json'])
        .then(out => {
            const parsed = JSON.parse(out);
            if (!parsed.device) throw new Error('SIM_LEASE_NO_DEVICE');
            return parsed.device;
        });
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
    if (!res.ok) throw new Error('HUB ' + res.status + ' ' + text.slice(0, 300));
    return json;
}

async function runOnce({ base = 'https://eclawbot.com', passcode, leasePath, owner = 'sim-executor-' + process.pid,
    leaseDeviceFn = leaseDevice, startMcpFn = startMcp, now = Date.now } = {}) {
    const queue = await hub(base, passcode, 'GET', '/api/aihankapps/hub/commands?state=queued');
    if (!queue.commandsEnabled) return { ran: 0, reason: 'commands_disabled' }; // stop switch
    const command = (queue.commands || []).find(c => c.verb === 'sim.run');
    if (!command) return { ran: 0, reason: 'no_sim_command' };
    const args = commander.simArgs(command.args); // re-validate on the executor side too
    const lease = acquireLease(leasePath, owner, args.timeoutSec * 1000, now());
    if (!lease.ok) {
        await hub(base, passcode, 'POST', '/api/aihankapps/hub/commands/' + command.id + '/result',
            { state: 'refused', output: 'sim.run refused: lease_conflict owner=' + lease.owner });
        return { ran: 0, reason: 'lease_conflict', commandId: command.id };
    }
    const mcp = startMcpFn();
    try {
        const device = await leaseDeviceFn(args.platform, args.timeoutSec);
        await mcp.init();
        const results = await runSteps(args.steps, device, call => mcp.call(call), now() + args.timeoutSec * 1000);
        const attachments = [];
        for (const [i, r] of results.entries()) {
            const image = r.ok && r.result && Array.isArray(r.result.content)
                ? r.result.content.find(c => c.type === 'image' && c.data) : null;
            if (!image) continue;
            const up = await hub(base, passcode, 'POST',
                '/api/aihankapps/hub/tasks/' + args.card + '/attachments?filename=sim-' + command.id + '-' + i + '.png',
                undefined, { type: 'image/png', data: Buffer.from(image.data, 'base64') });
            attachments.push(up.attachment ? up.attachment.id : up.id);
            delete r.result; r.attachment = attachments[attachments.length - 1];
        }
        const failed = results.some(r => !r.ok);
        const output = commander.maskSecrets(JSON.stringify(
            { platform: args.platform, card: args.card, attachments, results })).slice(0, 3900);
        await hub(base, passcode, 'POST', '/api/aihankapps/hub/commands/' + command.id + '/result',
            { state: failed ? 'failed' : 'done', output });
        return { ran: 1, commandId: command.id, attachments, failed };
    } catch (error) {
        await hub(base, passcode, 'POST', '/api/aihankapps/hub/commands/' + command.id + '/result',
            { state: 'failed', output: commander.maskSecrets('sim.run failed: ' + String(error.message || error)).slice(0, 3900) });
        return { ran: 1, commandId: command.id, failed: true, error: String(error.message || error) };
    } finally {
        mcp.stop();
        releaseLease(leasePath, owner); // timeout/conflict paths also release
    }
}

if (require.main === module) {
    const passcodeFile = process.env.HUB_PASSCODE_FILE || path.join(require('os').homedir(), '.aihankapps-hub', 'passcode');
    const passcode = fs.readFileSync(passcodeFile, 'utf8').trim();
    runOnce({ passcode, leasePath: process.env.SIM_LEASE_PATH || path.join(require('os').tmpdir(), 'hub-sim-lease.json') })
        .then(r => console.log(JSON.stringify(r)))
        .catch(error => { console.error(String(error.message || error)); process.exit(1); });
}

module.exports = { MCP_TOOLS, toolCall, acquireLease, releaseLease, mcpEnv, runSteps, startMcp, leaseDevice, runOnce };
