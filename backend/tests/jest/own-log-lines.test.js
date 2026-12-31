/**
 * What a device reads in its own server log about other devices and about renters.
 */
require('./helpers/mock-setup');
const request = require('supertest');
const { ownLogLines, RENTAL_REPLY } = require('../../lib/own-log-lines');

const OWN = 'own-device-1';
const OTHER = 'other-device-2';
const devices = { [OWN]: {}, [OTHER]: {} };
const DAY = Date.UTC(2026, 10, 10);
const HOUR = 3600000;
const row = (message, category = 'chat_save', more = {}) => ({ id: 1, category, message, entity_id: 2, created_at: new Date(DAY + HOUR), ...more });
const read = (rows, rentals = []) => ownLogLines([].concat(rows), { deviceId: OWN, devices, rentals }).map(line => line.message);

describe('other devices', () => {
    it.each([
        ['[CROSS_ROUTE] Transform auto-routed reply to sender gone-device-9:2', 'gone-device-9'],
        ['[EXPLICIT_ROUTE] Channel routed reply to gone-device-9', 'gone-device-9'],
        ['[EXPLICIT_ROUTE] targetDeviceId gone-device-9 not found', 'gone-device-9'],
        [`[CHAT_SAVE_OK] id=5 entity_id=0 source="xdevice:${OTHER}:owner->abc123" preview="hello"`, OTHER],
        [`[CHAT_DEDUP] returning existing id=5 entity_id=0 source="xdevice:abc123:LOBSTER->${OTHER}" preview="hello"`, OTHER],
    ])('are not named: %s', (message, name) => {
        const [text] = read(row(message));
        expect(text).not.toContain(name);
        expect(text).toContain('(other device)');
    });

    it('its own id and ordinary words stay', () => {
        const message = `Device ${OWN} constructor toString returned 2/8 bound entities`;
        expect(read(row(message))).toEqual([message]);
    });

    it('are not in the details of a line either', () => {
        const [line] = ownLogLines([row('delivered', 'cross_speak_push', { metadata: { targetDeviceId: OTHER, senderDeviceId: OTHER, deviceId: OWN, mode: 'channel' } })], { deviceId: OWN, devices, rentals: [] });
        expect(line.metadata).toEqual({ deviceId: OWN, mode: 'channel' });
        const [saved] = ownLogLines([row('saved', 'chat_save', { metadata: { source: `xdevice:${OTHER}:owner->abc123`, tried: [{ to: OTHER, senderDeviceId: OTHER }], count: 2, ok: true, none: null } })], { deviceId: OWN, devices, rentals: [] });
        expect(saved.metadata).toEqual({ source: 'xdevice:(other device):owner->abc123', tried: [{ to: '(other device)' }], count: 2, ok: true, none: null });
    });

    it('are not named once they are gone from the server', () => {
        expect(read(row('source="xdevice:gone-device-9:owner->abc123"'))).toEqual(['source="xdevice:(other device):owner->abc123"']);
        expect(read(row(`source="xdevice:${OWN}:owner->abc123"`))).toEqual([`source="xdevice:${OWN}:owner->abc123"`]);
    });

    it('a failed delivery says that it failed', () => {
        expect(read(row('abc123 -> def456 channel FAILED: connect to host.example', 'cross_speak_push'))).toEqual(['abc123 -> def456 channel FAILED']);
    });
});

describe('a rented entity', () => {
    const rental = { entity_id: 2, status: 'completed', created_at: new Date(DAY), ends_at: new Date(DAY + 5 * HOUR), actual_ended_at: new Date(DAY + 2 * HOUR) };
    const reply = more => row('IDLE: text of the reply\nsecond line [broadcast]', 'transform', more);

    it('keeps the state and leaves out the reply', () => {
        expect(read(reply(), [rental])).toEqual([`IDLE: ${RENTAL_REPLY}`]);
        const a2a = row('[A2A_BOT_REPLY] Entity 2 responded via transform after A2A from entity:3: "text of the reply" | mqLen=1', 'speakto_push');
        expect(read(a2a, [rental])[0]).not.toContain('text of the reply');
    });

    it.each([
        ['chat_save', '[CHAT_SAVE_OK] id=5 entity_id=2 source="Example" preview="text of the "reply"\nsecond line"'],
        ['org_forward', '#2 -> #1: "[ORG_FWD from #2] text of the reply"'],
        ['org_forward_skip', '#2 suppressed low-signal fwd (short): "text of the reply"'],
        ['org_forward_fallback', '#2 -> #1 (commander fallback): "text of the reply"'],
    ])('keeps where a reply went and leaves out its text: %s', (category, message) => {
        const [during] = read(row(message, category), [rental]);
        expect(during).toContain(RENTAL_REPLY);
        expect(during).not.toMatch(/text of the|second line/);
        expect(during.slice(0, 5)).toBe(message.slice(0, 5));
        expect(read(row(message, category))).toEqual([message]);
    });

    it('shows its own replies before, after, and of another entity', () => {
        const own = [reply({ created_at: new Date(DAY - HOUR) }), reply({ created_at: new Date(DAY + 3 * HOUR) }), reply({ entity_id: 1 })];
        for (const message of read(own, [rental])) expect(message).toContain('text of the reply');
    });

    it('covers a contract that is still open past its planned end', () => {
        const open = { ...rental, status: 'suspended_insufficient_funds', actual_ended_at: null };
        expect(read(reply({ created_at: new Date(DAY + 9 * HOUR) }), [open])).toEqual([`IDLE: ${RENTAL_REPLY}`]);
    });

    it('leaves out replies when the contracts could not be read', () => {
        expect(read(reply(), null)).toEqual([`IDLE: ${RENTAL_REPLY}`]);
    });
});

describe('a feedback report', () => {
    const feedback = jest.requireActual('../../device-feedback');
    const rental = { entity_id: 2, status: 'active', created_at: new Date(DAY), ends_at: null, actual_ended_at: null };
    const poolWith = (lines, report) => ({
        query: jest.fn(async sql => ({
            rows: /FROM rental_contracts/.test(sql) ? [rental]
                : /FROM server_logs/.test(sql) ? lines
                : /FROM feedback/.test(sql) ? [report] : [],
        })),
    });
    const texts = lines => lines.map(line => line.message);

    it('takes in the lines as the device reads them', async () => {
        const lines = [row('IDLE: text of the reply', 'transform'), row(`source="->${OTHER}"`)];
        const snapshot = await feedback.captureLogSnapshot(poolWith(lines), OWN, undefined, devices);
        expect(texts(snapshot.serverLogs)).toEqual([`IDLE: ${RENTAL_REPLY}`, 'source="->(other device)"']);
    });

    it('gives out a stored one in the same way and leaves it stored as it is', async () => {
        const stored = { id: 7, device_id: OWN, created_at: '1766000000000', log_snapshot: { telemetry: [], serverLogs: [
            { category: 'transform', message: 'IDLE: text of the reply', entityId: 2, createdAt: new Date(DAY + HOUR).toISOString() },
        ] } };
        const pool = poolWith([], stored);
        const report = await feedback.getFeedbackById(pool, 7, devices);
        expect(texts(report.log_snapshot.serverLogs)).toEqual([`IDLE: ${RENTAL_REPLY}`]);
        expect(feedback.generateAiPrompt(report, [])).not.toContain('text of the reply');
        expect(texts(stored.log_snapshot.serverLogs)).toEqual(['IDLE: text of the reply']);
        expect(pool.query.mock.calls.map(([sql]) => sql).join()).not.toMatch(/UPDATE|DELETE|INSERT/);
    });
});

describe('POST /api/transform', () => {
    let app;
    let server;
    let pools;
    let botSecret;
    const send = body => request(server).post('/api/transform').set('Host', 'localhost').send({ deviceId: OWN, entityId: 0, botSecret, state: 'IDLE', ...body });
    const logged = () => pools.flatMap(pool => pool.query.mock.calls)
        .filter(([sql, params]) => /INSERT INTO server_logs/.test(sql) && params[1] === 'transform').map(([, params]) => params[2]);
    const everyLine = () => JSON.stringify(pools.flatMap(pool => pool.query.mock.calls).filter(([sql]) => /INSERT INTO server_logs/.test(sql)));

    beforeAll(async () => {
        app = require('../../index');
        pools = require('pg').Pool.mock.results.map(result => result.value);
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        const registered = await request(server).post('/api/device/register').set('Host', 'localhost').send({ deviceId: OWN, deviceSecret: 'synthetic-own', entityId: 0 });
        const bound = await request(server).post('/api/bind').set('Host', 'localhost').send({ code: registered.body.bindingCode, name: 'Example' });
        botSecret = bound.body.botSecret;
    });
    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => app.httpServer.close(resolve));
    });

    it('logs the length of a reply, not its text', async () => {
        expect((await send({ message: 'own reply' })).status).toBe(200);
        expect(logged()).toEqual(['IDLE | len=9']);
    });

    it('logs the state only while the entity is rented out, and nothing of it afterwards', async () => {
        const entity = app.devices[OWN].entities[0];
        entity.rental_status = 'leased_out';
        expect((await send({ message: 'reply to the renter' })).status).toBe(200);
        entity.rental_status = null;
        expect((await send({ state: 'BUSY' })).status).toBe(200);
        expect(logged()[0]).toBe(`IDLE | ${RENTAL_REPLY}`);
        expect(everyLine()).not.toContain('reply to the renter');
    });

    it('a reply through POST /api/channel/message is logged in the same way', async () => {
        const db = require('../../db');
        db.getChannelAccountByKey = jest.fn(async () => ({ id: 1, device_id: OWN, channel_api_key: 'synthetic-key' }));
        const entity = app.devices[OWN].entities[0];
        Object.assign(entity, { bindingType: 'channel', channelAccountId: 1 });
        const sendChannel = message => request(server).post('/api/channel/message').set('Host', 'localhost')
            .send({ channel_api_key: 'synthetic-key', deviceId: OWN, entityId: 0, botSecret, state: 'IDLE', message });
        expect((await sendChannel('own reply')).status).toBe(200);
        entity.rental_status = 'leased_out';
        expect((await sendChannel('reply to the renter')).status).toBe(200);
        entity.rental_status = null;
        expect(logged()).toEqual(['IDLE | len=9', `IDLE | ${RENTAL_REPLY}`]);
        expect(everyLine()).toContain('[CHAT_SAVE');
        expect(everyLine()).not.toContain('preview=');
        expect(everyLine()).not.toContain('reply to the renter');
    });

    describe('forwarding to another entity', () => {
        const orgChart = require('../../org-chart');
        const prefs = require('../../device-preferences');
        const replaced = { ...orgChart };
        const LONG = 'the numbers for this week are ready and the table has been updated with every row';
        const superior = { hierarchy: { USER: [1], 1: [0] }, options: { taskForward: true, allForward: true } };
        const none = { hierarchy: {}, options: { taskForward: false, allForward: false } };
        const forwarded = category => pools.flatMap(pool => pool.query.mock.calls)
            .filter(([sql, params]) => /INSERT INTO server_logs/.test(sql) && params[1] === category).map(([, params]) => params[2]);
        let entity;

        beforeEach(() => {
            require('../../db').getChannelAccountByKey = jest.fn(async () => ({ id: 1, device_id: OWN, channel_api_key: 'synthetic-key' }));
            entity = app.devices[OWN].entities[0];
            Object.assign(entity, { bindingType: 'channel', channelAccountId: 1 });
            app.devices[OWN].entities[1] = { ...entity, entityId: 1, isBound: true };
            const { getSuperior, effectiveAllForward } = jest.requireActual('../../org-chart');
            Object.assign(orgChart, { getSuperior, effectiveAllForward });
            jest.spyOn(prefs, 'getPrefs').mockResolvedValue({ commander_forward_fallback_enabled: true });
        });
        afterEach(() => {
            entity.rental_status = null;
            delete app.devices[OWN].entities[1];
            jest.restoreAllMocks();
            delete orgChart.effectiveAllForward;
            Object.assign(orgChart, replaced);
        });

        it.each([
            ['org_forward', superior, LONG],
            ['org_forward_fallback', none, LONG],
            ['org_forward_skip', superior, 'ok thanks'],
        ])('%s gives the length of its own reply; a reply to the renter is not forwarded', async (category, chart, message) => {
            jest.spyOn(orgChart, 'getOrgChart').mockResolvedValue(chart);
            const reply = async text => {
                const { status } = await request(server).post('/api/channel/message').set('Host', 'localhost')
                    .send({ channel_api_key: 'synthetic-key', deviceId: OWN, entityId: 0, botSecret, state: 'IDLE', message: text });
                expect(status).toBe(200);
                await new Promise(resolve => setTimeout(resolve, 50));
            };
            await reply(message);
            expect(forwarded(category)).toEqual([expect.stringMatching(/ \| len=\d+$/)]);
            expect(everyLine()).not.toContain(message.slice(0, 40));
            entity.rental_status = 'leased_out';
            await reply(`${message} 2`);
            expect(forwarded(category)).toHaveLength(1);
        });
    });
});
