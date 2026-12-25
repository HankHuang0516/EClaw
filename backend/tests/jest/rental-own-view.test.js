/**
 * While an entity is rented out, a reply goes to the renter and its owner sees
 * the state only, on both reply routes and wherever the last message is read.
 */
require('./helpers/mock-setup');
const mockReview = jest.fn(async () => {});
jest.mock('../../kanban', () => (...args) => Object.assign(jest.requireActual('../../kanban')(...args), { autoReviewOnTransform: (...reply) => mockReview(...reply) }));
const request = require('supertest');
const db = require('../../db');

const OWNER = 'owner-device-1';
const RENTER = 'renter-device-2';
const CONTRACT = 'contract-1';
const TEXT = 'the reply for the renter with all of its words';

describe('a rented-out entity', () => {
    let app;
    let server;
    let pools;
    let botSecret;
    let emitted;
    let entity;
    let rented;

    const saved = () => pools.flatMap(pool => pool.query.mock.calls)
        .filter(([sql]) => /INSERT INTO chat_messages/.test(sql)).map(([, params]) => ({ device: params[0], entity: params[1], text: params[2] }));
    const post = (path, body) => request(server).post(path).set('Host', 'localhost').send(body);
    const routes = {
        transform: () => post('/api/transform', { deviceId: OWNER, entityId: 0, botSecret, state: 'IDLE', message: TEXT }),
        channel: () => post('/api/channel/message', { channel_api_key: 'synthetic-key', deviceId: OWNER, entityId: 0, botSecret, state: 'IDLE', message: TEXT }),
        'channel to nobody': () => post('/api/channel/message', { channel_api_key: 'synthetic-key', deviceId: OWNER, entityId: 0, botSecret, state: 'IDLE', message: TEXT, speakTo: ['zzzzzz'] }),
    };

    beforeAll(async () => {
        app = require('../../index');
        pools = require('pg').Pool.mock.results.map(result => result.value);
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        const registered = await post('/api/device/register', { deviceId: OWNER, deviceSecret: 'synthetic-own', entityId: 0 });
        botSecret = (await post('/api/bind', { code: registered.body.bindingCode, name: 'Example' })).body.botSecret;
        await post('/api/device/register', { deviceId: RENTER, deviceSecret: 'synthetic-renter', entityId: 0 });
    });
    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => app.httpServer.close(resolve));
    });
    beforeEach(() => {
        db.getChannelAccountByKey = jest.fn(async () => ({ id: 1, device_id: OWNER, channel_api_key: 'synthetic-key' }));
        db._getPool = jest.fn(() => ({ query: jest.fn(async () => ({ rowCount: 1, rows: [{ renter_device_id: RENTER }] })) }));
        entity = app.devices[OWNER].entities[0];
        Object.assign(entity, { bindingType: 'channel', channelAccountId: 1, rental_status: 'leased_out', rental_contract_id: CONTRACT, message: 'before' });
        rented = app.devices[RENTER].entities[0];
        Object.assign(rented, { isBound: true, rental_status: 'leased_in', rental_contract_id: CONTRACT, message: '' });
        emitted = [];
        const io = app.io;
        jest.spyOn(io, 'to').mockImplementation(room => ({ emit: (event, data) => emitted.push({ room, event, data }) }));
        mockReview.mockClear();
    });
    afterEach(() => jest.restoreAllMocks());

    it.each(Object.keys(routes))('a reply reaches the renter and not its owner: %s', async route => {
        const earlier = saved().length;
        expect((await routes[route]()).status).toBe(200);
        expect(saved().slice(earlier)).toEqual([{ device: RENTER, entity: 0, text: TEXT }]);
        expect(rented.message).toBe(TEXT);
        const views = room => emitted.filter(e => e.event === 'entity:update' && e.room === `device:${room}`).map(e => e.data);
        expect(views(RENTER).map(view => view.message)).toContain(TEXT);
        expect(views(OWNER).length).toBeGreaterThan(0);
        expect(JSON.stringify(views(OWNER))).not.toContain(TEXT);
        expect(mockReview).not.toHaveBeenCalled();
    });

    it('a note of the bridge about itself stays with the owner', async () => {
        const earlier = saved().length;
        const note = 'Codex bridge error: could not start';
        await post('/api/channel/message', { channel_api_key: 'synthetic-key', deviceId: OWNER, entityId: 0, botSecret, state: 'IDLE', message: note });
        expect(saved().slice(earlier)).toEqual([{ device: OWNER, entity: 0, text: note }]);
        expect(rented.message).toBe('');
    });

    it('outside a rental the owner reads the reply', async () => {
        Object.assign(entity, { rental_status: null, rental_contract_id: null });
        const earlier = saved().length;
        await routes.channel();
        expect(saved().slice(earlier)).toEqual([{ device: OWNER, entity: 0, text: TEXT }]);
        expect(rented.message).toBe('');
        expect(mockReview).toHaveBeenCalled();
    });

    it('the owner reads the state and an empty message', async () => {
        entity.message = TEXT;
        const own = { deviceId: OWNER, deviceSecret: 'synthetic-own' };
        const read = path => request(server).get(path).set('Host', 'localhost').query({ ...own, entityId: 0 });
        const answers = [
            (await read('/api/entities')).body.entities[0],
            (await read('/api/status')).body,
            (await post('/api/device/status', { ...own, entityId: 0 })).body,
        ];
        for (const answer of answers) {
            expect(answer).toMatchObject({ entityId: 0, state: entity.state, message: '' });
        }
        entity.rental_status = null;
        expect((await read('/api/status')).body.message).toBe(TEXT);
    });
});

describe('the end of a rental', () => {
    const end = devices => require('../../rental')({ authMiddleware: (req, res, next) => next(), walletModule: { withTransaction: async () => {}, LEDGER_TYPES: {} } }).clearOwnerEntityLeasedOut(devices, { ownerDeviceId: OWNER, ownerEntityId: 0 });

    it('takes the last reply to the renter with it', () => {
        const devices = { [OWNER]: { entities: { 0: { rental_status: 'leased_out', rental_contract_id: CONTRACT, message: TEXT } } } };
        end(devices);
        expect(devices[OWNER].entities[0]).toEqual({ rental_status: null, rental_contract_id: null, message: '' });
    });

    it('leaves the message of an entity that was not rented out', () => {
        const devices = { [OWNER]: { entities: { 0: { rental_status: null, rental_contract_id: null, message: 'own' } } } };
        end(devices);
        expect(devices[OWNER].entities[0].message).toBe('own');
    });
});
