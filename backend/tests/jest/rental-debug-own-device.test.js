/**
 * 租用整理工具只處理登入帳號自己綁定的裝置。
 */

const express = require('express');
const request = require('supertest');

jest.mock('pg', () => ({
    Pool: jest.fn(() => ({
        query: jest.fn(async (sql) => ({
            rows: /FROM rental_contracts/.test(sql) ? [] : [{ title: 'Listed Bot' }],
            rowCount: 0,
        })),
        connect: jest.fn(),
        on: jest.fn(),
    })),
}));

const rentalFactory = require('../../rental');

const rentalSlot = () => ({ isBound: true, name: 'Listed Bot', rental_status: 'ended' });

function setup(user) {
    const devices = {
        'device-a': { entities: { 0: { isBound: true, name: 'Own Bot' }, 1: rentalSlot() } },
        'device-b': { entities: { 0: { isBound: true, name: 'Own Bot' }, 1: rentalSlot() } },
    };
    const saveDeviceData = jest.fn(async () => {});
    const rental = rentalFactory({
        authMiddleware: (req, _res, next) => { req.user = user; next(); },
        walletModule: { withTransaction: jest.fn(), applyLedgerEntry: jest.fn(), LEDGER_TYPES: {} },
    });
    rental.setInterviewDeps({ devices, saveDeviceData, publicCodeIndex: {} });
    const app = express();
    app.use(express.json());
    app.use('/api/rental', rental.router);
    return { app, devices, saveDeviceData };
}

const cleanup = (app, body) => request(app).post('/api/rental/debug/cleanup-ghosts').send(body);

describe('租用整理工具的裝置範圍', () => {
    it.each([
        ['null', { userId: 'user-1', deviceId: null }],
        ['沒有欄位', { userId: 'user-1' }],
    ])('帳號沒有綁定裝置（%s）：不處理任何裝置', async (_name, user) => {
        const { app, devices, saveDeviceData } = setup(user);
        const res = await cleanup(app, { deviceId: 'device-b' });
        expect(res.body).toEqual({ success: false, error: 'deviceId required' });
        expect(Object.keys(devices['device-b'].entities)).toEqual(['0', '1']);
        expect(saveDeviceData).not.toHaveBeenCalled();
    });

    it('帳號有綁定裝置：只整理自己的裝置', async () => {
        const { app, devices, saveDeviceData } = setup({ userId: 'user-1', deviceId: 'device-a' });
        const res = await cleanup(app, { deviceId: 'device-b' });
        expect(res.body.removed).toEqual([{ slot: '1', name: 'Listed Bot' }]);
        expect(Object.keys(devices['device-a'].entities)).toEqual(['0']);
        expect(Object.keys(devices['device-b'].entities)).toEqual(['0', '1']);
        expect(saveDeviceData.mock.calls.map(([id]) => id)).toEqual(['device-a']);
    });
});
