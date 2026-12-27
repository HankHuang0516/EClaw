'use strict';
// Board #1201: the nearby-recommendations endpoint used to return mock data
// with made-up shop names, addresses and distances, while the guide presented
// it as real, instant nearby recommendations. The mock data is removed: the
// endpoint now answers plainly that there are currently no nearby
// recommendations, and no demo shop name may appear in its response.
// These tests fail on the old version (which returns the mock shops).
const express = require('express');
const request = require('supertest');

// Every demo shop name the old endpoint returned, Chinese and English.
const DEMO_NAMES = [
    '鼎泰豐', 'Din Tai Fung',
    'CoCo壹番屋', 'CoCo Ichibanya',
    '林東芳牛肉麵', 'Lin Dong Fang Beef Noodle',
    '饒河街夜市', 'Raohe Street Night Market',
    '阜杭豆漿', 'Fuhang Soy Milk',
    '好記擔擔麵', 'Haoji Dan Dan Noodles',
    '台北市立停車場', 'Taipei City Parking',
    '信義停車場', 'Xinyi Parking',
    '大安森林公園停車場', "Da'an Forest Park Parking",
    '捷運台北101停車場', 'MRT Taipei 101 Parking',
    '中正紀念堂', 'Chiang Kai-shek Memorial Hall',
    '大安森林公園', "Da'an Forest Park",
    '台北101', 'Taipei 101',
    '龍山寺', 'Longshan Temple',
];

function buildApp() {
    const app = express();
    jest.isolateModules(() => require('../../gps-recommendations')(app, { safeEqual: (a, b) => a === b, devices: { pos: { deviceSecret: 's', entities: {} } } }));
    return app;
}

test('a valid request says there are currently no nearby recommendations', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/gps/recommendations').query({ deviceId: 'pos', deviceSecret: 's', lat: 25.033, lng: 121.5654 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.totalCount).toBe(0);
    expect(res.body.message).toBe('目前沒有附近推薦');
    expect(res.body.results).toEqual({ restaurants: [], parking: [], attractions: [] });
    // No demo shop name, address, distance or rating anywhere in the reply.
    const body = JSON.stringify(res.body);
    for (const name of DEMO_NAMES) {
        expect(body).not.toContain(name);
    }
    expect(body).not.toMatch(/distance_m|walk_minutes|rating|reviews|price_level/);
});

test('category filters still shape the empty reply', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/gps/recommendations').query({ deviceId: 'pos', deviceSecret: 's', lat: 25.033, lng: 121.5654, categories: 'restaurant' });
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual({ restaurants: [] });
    expect(JSON.stringify(res.body)).not.toContain('鼎泰豐');
});

test('auth and validation are unchanged', async () => {
    const app = buildApp();
    const ask = (q) => request(app).get('/api/gps/recommendations').query(q);
    expect((await ask({ deviceId: 'pos', deviceSecret: 's', lat: 25.033, lng: 121.5654 })).status).toBe(200);
    expect((await ask({ deviceId: 'pos', deviceSecret: 's', lat: 912, lng: 121.5 })).status).toBe(400);
    expect((await ask({ deviceId: 'pos', lat: 25.033, lng: 121.5654 })).status).toBe(403);
    expect((await ask({ deviceId: 'nobody', deviceSecret: 's', lat: 25.033, lng: 121.5654 })).status).toBe(404);
    expect((await ask({ deviceSecret: 's', lat: 25.033, lng: 121.5654 })).status).toBe(400);
});
