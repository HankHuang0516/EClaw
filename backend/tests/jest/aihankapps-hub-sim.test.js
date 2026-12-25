/* global describe, test, expect */
'use strict';

// #144 sim.run counterexamples: validation boundary, supervised sim-manager run, pixel tap,
// iOS back, fixed mobile-mcp install, env stripping.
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
    test('supervised sim-manager run argv (no lease subcommand)', () => {
        expect(sim.simManagerArgs('ios', 'card-144-cmd-9', '/repo', 120, ['node', 'x.js']))
            .toEqual(['run', 'ios', '--session', 'card-144-cmd-9', '--project', '/repo', '--boot',
                '--budget-seconds', '420', '--', 'node', 'x.js']);
        expect(sim.simManagerArgs('android', 's', '/repo', 600, [])[8]).toBe('900');
    });
    test('tap converts 0..1 to pixels; iOS back is a left-edge swipe, Android BACK', () => {
        const screen = { width: 400, height: 800 };
        expect(sim.toolCall({ action: 'tap', x: 0.5, y: 0.25 }, 'dev', 'ios', screen).arguments)
            .toEqual({ device: 'dev', x: 200, y: 200 });
        expect(() => sim.toolCall({ action: 'tap', x: 0.5, y: 0.5 }, 'dev', 'ios', null))
            .toThrow('SIM_SCREEN_UNKNOWN');
        const iosBack = sim.toolCall({ action: 'back' }, 'dev', 'ios', screen);
        expect(iosBack.name).toBe('mobile_swipe_on_screen');
        expect(iosBack.arguments).toMatchObject({ direction: 'right', x: 2 });
        expect(sim.toolCall({ action: 'back' }, 'dev', 'android', screen).arguments.button).toBe('BACK');
        expect(sim.parseScreenSize({ content: [{ type: 'text', text: '{"width":390,"height":844}' }] }))
            .toEqual({ width: 390, height: 844 });
    });
    test('fixed mobile-mcp install, never npx @latest', () => {
        expect(sim.MCP_BIN).toContain(path.join('.local', 'share', 'mobile-mcp'));
        expect(sim.MCP_BIN).not.toContain('npx');
        const src = fs.readFileSync(path.join(__dirname, '..', '..', 'aihankapps-hub-sim-executor.js'), 'utf8');
        expect(src).not.toContain('@latest');
        expect(src).not.toContain("'lease'");
    });
    test('mcp env strips credentials', () => {
        const env = sim.mcpEnv({ PATH: '/usr/bin', HUB_PASSCODE: 'x', API_KEY: 'y', AUTH_TOKEN: 'z' });
        expect(env.PATH).toBe('/usr/bin');
        expect(Object.keys(env).some(k => /passcode|key|token/i.test(k))).toBe(false);
    });
    test('runSteps fetches screen size before a tap', async () => {
        const seen = [];
        const results = await sim.runSteps([{ action: 'tap', x: 0.5, y: 0.5 }], 'dev', 'ios',
            async call => { seen.push(call); return call.name === 'mobile_get_screen_size'
                ? { content: [{ type: 'text', text: '{"width":400,"height":800}' }] } : { content: [] }; },
            Date.now() + 10000);
        expect(results[0].ok).toBe(true);
        expect(seen[1].arguments).toEqual({ device: 'dev', x: 200, y: 400 });
    });
    test('runSteps stops on timeout and on error', async () => {
        const call = async () => ({ content: [] });
        const timed = await sim.runSteps([{ action: 'screenshot' }], 'dev', 'ios', call, Date.now() - 1);
        expect(timed[0]).toMatchObject({ ok: false, error: 'SIM_TIMEOUT' });
        const failed = await sim.runSteps([{ action: 'screenshot' }, { action: 'back' }], 'dev', 'android',
            async () => { throw new Error('boom'); }, Date.now() + 10000);
        expect(failed).toHaveLength(1);
        expect(failed[0].error).toBe('boom');
    });
    test('claim marks queued -> running once, console only', async () => {
        const cmd = { id: 9, verb: 'sim.run', args: good, state: 'queued', requested_by: 'muse-4',
            created_at: new Date(), output: null, completed_at: null };
        const query = async (sql, args = []) => {
            sql = sql.replace(/\s+/g, ' ').trim();
            if (/^(CREATE|ALTER|DO|INSERT INTO aihankapps_hub_commander_seat \(id\)|SELECT pg_advisory|BEGIN|COMMIT|ROLLBACK|DROP)/.test(sql)) return { rows: [] };
            if (sql.startsWith('SELECT * FROM aihankapps_hub_commander_seat')) {
                return { rows: [{ id: 1, holder: 'muse-4', commands_enabled: true, version: 1 }] };
            }
            if (sql.startsWith("UPDATE aihankapps_hub_commands SET state = 'running'")) {
                if (cmd.state !== 'queued') return { rows: [] };
                cmd.state = 'running'; return { rows: [{ ...cmd }] };
            }
            if (sql.startsWith('SELECT 1 FROM aihankapps_hub_commands')) return { rows: [{}] };
            throw new Error('unmocked SQL: ' + sql);
        };
        const pool = { query, connect: async () => ({ query, release: () => {} }) };
        await expect(commander.claimCommand(pool, 'muse-4', 9)).rejects.toThrow('COMMANDER_FORBIDDEN');
        expect((await commander.claimCommand(pool, 'console', 9)).state).toBe('running');
        await expect(commander.claimCommand(pool, 'console', 9)).rejects.toThrow('COMMANDER_CONFLICT');
    });
});

describe('sim runner Mac fixes (#144 return)', () => {
    test('android device is the AVD name, never the emulator serial', () => {
        const env = { SIM_MANAGER_AVD: 'Pixel_8_API_35', SIM_MANAGER_SERIAL: 'emulator-5568',
            SIM_MANAGER_UDID: 'UDID-1' };
        expect(sim.deviceFor('android', env)).toBe('Pixel_8_API_35');
        expect(sim.deviceFor('ios', env)).toBe('UDID-1');
        expect(sim.deviceFor('android', { SIM_MANAGER_SERIAL: 'emulator-5568' })).toBeUndefined();
    });
    test('screenshot kind sniffs JPEG bytes over any label', () => {
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        expect(sim.imageKind(jpeg, 'image/png')).toEqual({ type: 'image/jpeg', ext: '.jpg' });
        expect(sim.imageKind(png, 'image/jpeg')).toEqual({ type: 'image/png', ext: '.png' });
    });
    test('isError tool result is a failed step, not ok', async () => {
        const results = await sim.runSteps([{ action: 'screenshot' }, { action: 'back' }],
            'Pixel_8', 'android',
            async () => ({ isError: true, content: [{ type: 'text', text: 'Device not found' }] }),
            Date.now() + 10000);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ ok: false, error: 'Device not found' });
        expect(sim.toolError({ content: [] })).toBeNull();
    });
});

describe('android Chrome first-run (#144 return 2)', () => {
    const elementsOut = elements => ({ content: [{ type: 'text',
        text: 'Found these elements on screen: ' + JSON.stringify(elements) }] });
    const fre = elementsOut([
        { type: 'TextView', text: 'Make Chrome your own', coordinates: { x: 40, y: 200, width: 400, height: 60 } },
        { type: 'Button', text: 'Use without an account', coordinates: { x: 40, y: 900, width: 400, height: 80 } },
    ]);
    const page = elementsOut([
        { type: 'TextView', text: 'Example Domain', coordinates: { x: 40, y: 200, width: 400, height: 60 } },
    ]);
    const noSleep = { sleep: async () => {} };

    test('adb prep is fixed argv with disable-fre, serial from env only', async () => {
        const seen = [];
        const out = await sim.prepareAndroidChrome(
            { SIM_MANAGER_SERIAL: 'emulator-5568', ANDROID_HOME: '/sdk' },
            (bin, args, opts, cb) => { seen.push([bin, args]); cb(null); });
        expect(out).toEqual({ ok: true });
        expect(seen[0][0]).toBe(path.join('/sdk', 'platform-tools', 'adb'));
        expect(seen.map(([, args]) => args.join(' ')).join('\n')).toContain('--disable-fre');
        expect(seen.every(([, args]) => args[0] === '-s' && args[1] === 'emulator-5568')).toBe(true);
        expect(await sim.prepareAndroidChrome({}, () => { throw new Error('must not run'); }))
            .toEqual({ ok: false, reason: 'no_serial' });
    });

    test('open landing on FRE taps skip, re-opens, then verifies the page', async () => {
        const calls = [];
        const queue = [fre, page, page];
        const results = await sim.runSteps(
            [{ action: 'open', url: 'https://example.com/' }], 'Pixel_8', 'android',
            async call => {
                calls.push(call);
                return call.name === 'mobile_list_elements_on_screen' ? queue.shift() : { content: [] };
            },
            Date.now() + 10000, noSleep);
        expect(results[0].ok).toBe(true);
        expect(calls.map(c => c.name)).toEqual(['mobile_open_url', 'mobile_list_elements_on_screen',
            'mobile_click_on_screen_at_coordinates', 'mobile_list_elements_on_screen',
            'mobile_open_url', 'mobile_list_elements_on_screen']);
        expect(calls[2].arguments).toEqual({ device: 'Pixel_8', x: 240, y: 940 });
    });

    test('open still on FRE after dismiss+reopen is a failed step, not ok', async () => {
        const results = await sim.runSteps(
            [{ action: 'open', url: 'https://example.com/' }, { action: 'screenshot' }],
            'Pixel_8', 'android',
            async call => call.name === 'mobile_list_elements_on_screen' ? fre : { content: [] },
            Date.now() + 10000, noSleep);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ ok: false, error: 'SIM_ANDROID_CHROME_FIRST_RUN' });
    });

    test('no XML content found retries after 1.5s, in elements step and open verify', async () => {
        const noXml = { isError: true, content: [{ type: 'text', text: 'no XML content found' }] };
        const sleeps = [];
        const sleep = async ms => { sleeps.push(ms); };
        let n = 0;
        const results = await sim.runSteps([{ action: 'elements' }], 'Pixel_8', 'android',
            async () => (++n < 3 ? noXml : page), Date.now() + 10000, { sleep });
        expect(results[0].ok).toBe(true);
        expect(n).toBe(3);
        expect(sleeps).toEqual([1500, 1500]);
        // Open verification reads elements through the same retry.
        const queue = [noXml, fre, page, page];
        const opened = await sim.runSteps(
            [{ action: 'open', url: 'https://example.com/' }], 'Pixel_8', 'android',
            async call => call.name === 'mobile_list_elements_on_screen' ? queue.shift() : { content: [] },
            Date.now() + 10000, { sleep });
        expect(opened[0].ok).toBe(true);
    });

    test('no XML still failing after 3 retries is a failed step; other errors do not retry', async () => {
        const noXml = { isError: true, content: [{ type: 'text', text: 'no XML content found' }] };
        let n = 0;
        const results = await sim.runSteps([{ action: 'elements' }], 'Pixel_8', 'android',
            async () => { n++; return noXml; }, Date.now() + 10000, noSleep);
        expect(results[0]).toMatchObject({ ok: false, error: 'no XML content found' });
        expect(n).toBe(4); // first try + 3 retries
        let m = 0;
        const other = await sim.runSteps([{ action: 'elements' }], 'Pixel_8', 'android',
            async () => { m++; return { isError: true, content: [{ type: 'text', text: 'Device not found' }] }; },
            Date.now() + 10000, noSleep);
        expect(other[0].ok).toBe(false);
        expect(m).toBe(1);
    });

    test('ios open does not run Android FRE verification', async () => {
        const calls = [];
        const results = await sim.runSteps(
            [{ action: 'open', url: 'https://example.com/' }], 'UDID-1', 'ios',
            async call => { calls.push(call.name); return { content: [] }; },
            Date.now() + 10000, noSleep);
        expect(results[0].ok).toBe(true);
        expect(calls).toEqual(['mobile_open_url']);
    });
});
