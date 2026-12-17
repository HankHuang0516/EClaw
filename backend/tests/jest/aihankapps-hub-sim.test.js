/* global describe, test, expect */
'use strict';

// #144 sim.run counterexamples: validation boundary, lease, stop switch, env stripping.
const fs = require('fs');
const os = require('os');
const path = require('path');
const commander = require('../../aihankapps-hub-commander');
const sim = require('../../aihankapps-hub-sim-executor');

const good = { card: 144, platform: 'ios', timeoutSec: 120, idempotencyKey: 'sim-144-a',
    steps: [{ action: 'open', url: 'https://eclawbot.com/AiHankApps/hub/' }, { action: 'screenshot' },
        { action: 'elements' }, { action: 'tap', x: 0.5, y: 0.5 }, { action: 'type', text: 'hello' },
        { action: 'scroll', direction: 'down' }, { action: 'back' }] };
const validate = args => commander.validateCommand({ verb: 'sim.run', args });

describe('sim.run validation (#144)', () => {
    test('accepts allowlisted steps and normalizes', () => {
        const out = validate(good);
        expect(out.verb).toBe('sim.run');
        expect(out.args.steps).toHaveLength(7);
        expect(out.args.timeoutSec).toBe(120);
    });
    test.each([
        ['arbitrary shell field', { ...good, shell: 'rm -rf /' }],
        ['arbitrary app field', { ...good, app: 'com.example.bank' }],
        ['arbitrary domain', { ...good, steps: [{ action: 'open', url: 'https://evil.example.org/' }] }],
        ['http not https', { ...good, steps: [{ action: 'open', url: 'http://eclawbot.com/' }] }],
        ['login path', { ...good, steps: [{ action: 'open', url: 'https://eclawbot.com/login' }] }],
        ['shell action', { ...good, steps: [{ action: 'shell' }] }],
        ['tap out of bounds', { ...good, steps: [{ action: 'tap', x: 2, y: 0.5 }] }],
        ['password text', { ...good, steps: [{ action: 'type', text: 'my password is x' }] }],
        ['payment text', { ...good, steps: [{ action: 'type', text: '付款 100' }] }],
        ['too many steps', { ...good, steps: Array(13).fill({ action: 'screenshot' }) }],
        ['timeout too long', { ...good, timeoutSec: 9999 }],
        ['bad platform', { ...good, platform: 'windows' }],
        ['missing idempotency key', { ...good, idempotencyKey: undefined }],
    ])('rejects %s', (_name, args) => {
        expect(() => validate(args)).toThrow();
    });
});

describe('sim executor guards (#144)', () => {
    test('tool whitelist refuses unknown actions', () => {
        expect(() => sim.toolCall({ action: 'shell' }, 'dev')).toThrow('SIM_ACTION_FORBIDDEN');
        expect(sim.toolCall({ action: 'screenshot' }, 'dev').name).toBe('mobile_take_screenshot');
    });
    test('lease conflict, expiry steal, owner-only release', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-lease-'));
        const leasePath = path.join(dir, 'lease.json');
        expect(sim.acquireLease(leasePath, 'a', 1000, 1000).ok).toBe(true);
        expect(sim.acquireLease(leasePath, 'b', 1000, 1500).ok).toBe(false); // conflict
        expect(sim.acquireLease(leasePath, 'b', 1000, 2500).ok).toBe(true); // expired: timeout release
        sim.releaseLease(leasePath, 'a'); // not owner: no-op
        expect(fs.existsSync(leasePath)).toBe(true);
        sim.releaseLease(leasePath, 'b');
        expect(fs.existsSync(leasePath)).toBe(false);
    });
    test('mcp env strips credentials', () => {
        const env = sim.mcpEnv({ PATH: '/usr/bin', HUB_PASSCODE: 'x', API_KEY: 'y', AUTH_TOKEN: 'z' });
        expect(env.PATH).toBe('/usr/bin');
        expect(Object.keys(env).some(k => /passcode|key|token/i.test(k))).toBe(false);
    });
    test('runSteps stops on timeout and on error', async () => {
        const call = async () => ({ content: [] });
        const timed = await sim.runSteps([{ action: 'screenshot' }], 'dev', call, Date.now() - 1);
        expect(timed[0]).toMatchObject({ ok: false, error: 'SIM_TIMEOUT' });
        const failed = await sim.runSteps([{ action: 'screenshot' }, { action: 'back' }], 'dev',
            async () => { throw new Error('boom'); }, Date.now() + 10000);
        expect(failed).toHaveLength(1);
        expect(failed[0].error).toBe('boom');
    });
});
