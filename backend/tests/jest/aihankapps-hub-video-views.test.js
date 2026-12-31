'use strict';

// 看板 #712: 兒童爆款影片逐日觀看數。驗證整批擋錯、缺日不補 0、
// 待統計不假 0、增減只跟前一日同編號比。
const express = require('express');
const request = require('./helpers/local-supertest');
const vv = require('../../aihankapps-hub-video-views');
const mailbox = require('../../aihankapps-hub-mailbox');

const good = {
    date: '2026-12-21', subscribers: 42, uploadedCount: 101, pendingCount: 44,
    videos: [
        { code: 'B-07', title: '開心情緒跟唱律動', url: 'https://www.youtube.com/shorts/abc123XYZ-_', views: 120, likes: 3, comments: 0 },
        { code: 'J-10', title: '八大行星', url: 'https://www.youtube.com/shorts/def456UVW-_', views: 30 },
    ],
};

describe('cleanPayload (#712)', () => {
    test('accepts a well-formed daily batch', () => {
        const out = vv.cleanPayload(good, '2026-12-21');
        expect(out.date).toBe('2026-12-21');
        expect(out.videos).toHaveLength(2);
        expect(out.videos[1].likes).toBeNull();
        expect(out.uploadedCount).toBe(101);
    });
    test.each([
        ['negative views', { ...good, videos: [{ code: 'B-07', views: -1 }] }],
        ['fractional views', { ...good, videos: [{ code: 'B-07', views: 1.5 }] }],
        ['bad code', { ...good, videos: [{ code: 'XX-1', views: 1 }] }],
        ['bad code no dash non-trial', { ...good, videos: [{ code: 'A01', views: 1 }] }],
        ['duplicate code', { ...good, videos: [{ code: 'B-07', views: 1 }, { code: 'B-07', views: 2 }] }],
        ['non-youtube url', { ...good, videos: [{ code: 'B-07', views: 1, url: 'https://example.com/x' }] }],
        ['future date', { ...good, date: '2026-12-22' }],
        ['bad date', { ...good, date: '2026-02-30' }],
        ['negative pending', { ...good, pendingCount: -1 }],
        ['videos not array', { ...good, videos: {} }],
    ])('rejects %s whole-batch', (_name, body) => {
        expect(() => vv.cleanPayload(body, '2026-12-21')).toThrow('VIDEO_VIEWS_SHAPE');
    });
});

describe('buildVideoViews (#712)', () => {
    const rows = [
        { day: '2026-12-19', code: 'B-07', title: 'b', url: 'u1', views: 100 },
        { day: '2026-12-19', code: 'J-10', title: 'j', url: 'u2', views: 10 },
        // 12-20 缺日：不補 0
        { day: '2026-12-21', code: 'B-07', title: 'b', url: 'u1', views: 120, updatedAt: 1797800000000 },
        { day: '2026-12-21', code: 'K-09', title: 'k', url: 'u3', views: 5 },
    ];
    const meta = [{ day: '2026-12-21', subscribers: 42, uploadedCount: 101, pendingCount: 44, updatedAt: 1797800000000 }];
    const out = vv.buildVideoViews({ rows, meta, today: '2026-12-21', generatedAt: 1 });

    test('daily totals: missing day is null, delta not computed across the gap', () => {
        expect(out.daily).toHaveLength(7);
        expect(out.daily[5]).toMatchObject({ date: '2026-12-20', total: null, delta: null });
        expect(out.daily[6]).toMatchObject({ date: '2026-12-21', total: 125, delta: null });
        expect(out.latestTotal).toBe(125);
        expect(out.latestDelta).toBeNull();
    });
    test('per-video delta only vs previous day same code; missing code is 待統計', () => {
        const b = out.videos.find(v => v.code === 'B-07');
        const k = out.videos.find(v => v.code === 'K-09');
        expect(b.delta).toBeNull(); // 前一日缺日，不拿 12-19 冒充前日
        expect(k.delta).toBeNull();
        expect(out.missing.map(v => v.code)).toEqual(['J-10']);
        expect(out.uploadedCount).toBe(101);
        expect(out.pendingCount).toBe(44);
        expect(out.stale).toBe(false);
    });
    test('consecutive days compute deltas', () => {
        const out2 = vv.buildVideoViews({
            rows: [
                { day: '2026-12-20', code: 'B-07', views: 100 },
                { day: '2026-12-21', code: 'B-07', views: 130 },
            ],
            meta: [], today: '2026-12-23', generatedAt: 1,
        });
        expect(out2.videos[0].delta).toBe(30);
        expect(out2.latestDelta).toBe(30);
        expect(out2.weekDelta).toBe(30);
        expect(out2.stale).toBe(true); // 最新統計落後今天超過一天
    });
    test('trial codes T01-T03 accepted as-is; unaccounted gap is surfaced', () => {
        const payload = vv.cleanPayload({
            date: '2026-12-21', uploadedCount: 101, pendingCount: 51,
            videos: [
                { code: 'T01', views: 8 }, { code: 'T02', views: 6 }, { code: 'T03', views: 7 },
            ],
        }, '2026-12-21');
        expect(payload.videos.map(v => v.code)).toEqual(['T01', 'T02', 'T03']);
        const full = vv.buildVideoViews({
            rows: payload.videos.map(v => ({ day: '2026-12-21', ...v })),
            meta: [{ day: '2026-12-21', uploadedCount: 3, pendingCount: 51 }],
            today: '2026-12-21', generatedAt: 1,
        });
        expect(full.latestTotal).toBe(21);
        expect(full.unaccountedCount).toBe(0);
        // 101 已上線、表內 98、已知待統計 0：差 3 支必須交代，不能無聲
        const gap = vv.buildVideoViews({
            rows: [{ day: '2026-12-21', code: 'I-05', views: 422 }],
            meta: [{ day: '2026-12-21', uploadedCount: 101, pendingCount: 51 }],
            today: '2026-12-21', generatedAt: 1,
        });
        expect(gap.unaccountedCount).toBe(100);
        expect(out.unaccountedCount).toBe(98); // 101 - 表內2 - 待統計1
    });
    test('no rows is empty state, not zeros', () => {
        const empty = vv.buildVideoViews({ rows: [], meta: [], today: '2026-12-21', generatedAt: 1 });
        expect(empty.hasData).toBe(false);
        expect(empty.latestTotal).toBeNull();
        expect(empty.daily.every(d => d.total === null)).toBe(true);
    });
});

describe('writeDay/readRows with a fake pool (#712)', () => {
    // 12/28 19:47 正式站：產出者表還沒建，錯誤接住了但交易已作廢，整個影片區塊讀不到。替身照 Postgres 的規矩：出錯後只認退回。
    test('one missing table does not abort the rest of the transaction', async () => {
        for (const absent of ['aihankapps_hub_video_producers', 'aihankapps_hub_video_views', 'aihankapps_hub_ops_ingest', 'aihankapps_hub_task_attachments']) {
            let aborted = false;
            const tx = async sql => {
                if (/^ROLLBACK TO SAVEPOINT/.test(sql)) { aborted = false; return { rows: [] }; }
                if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
                if (new RegExp('FROM ' + absent + '\\b').test(sql)) { aborted = true; throw Object.assign(new Error(`relation "${absent}" does not exist`), { code: '42P01' }); }
                return { rows: [] };
            };
            await expect(vv.readRows(tx, '2026-12-08')).resolves.toMatchObject({ rows: [], meta: [] });
            expect(aborted).toBe(false);
        }
    });

    test('writes each video plus meta; readRows tolerates missing table', async () => {
        const calls = [];
        const pool = { query: async (sql, values) => { calls.push([sql, values]); return { rows: [] }; } };
        const result = await vv.writeDay(pool, vv.cleanPayload(good, '2026-12-21'));
        expect(result).toEqual({ date: '2026-12-21', videos: 2 });
        expect(calls.filter(([sql]) => /INSERT INTO aihankapps_hub_video_views \(/.test(sql))).toHaveLength(2);
        expect(calls.filter(([sql]) => /INSERT INTO aihankapps_hub_video_views_meta/.test(sql))).toHaveLength(1);
        const missing = async sql => { if (/SAVEPOINT/.test(sql)) return { rows: [] }; throw new Error('relation "aihankapps_hub_video_views" does not exist'); };
        await expect(vv.readRows(missing, '2026-12-08')).resolves.toMatchObject({ rows: [], meta: [] });
    });
});

describe('誰可以送逐日觀看數（看板 #508 改派）', () => {
    const SECRET = 'fake-only-secret-for-video-views-in-tests';
    const setup = async () => {
        const calls = [];
        const pool = { query: async (sql, values) => { calls.push([sql, values]); return { rows: [] }; } };
        const app = express(), router = express.Router();
        vv.mount(router, { getPool: () => pool, secret: SECRET, version: '1', todayOf: () => '2026-12-21',
            isAdmin: req => req.get('x-test-admin') === '1', log: { error() {} } });
        app.use(router);
        const inserts = () => calls.filter(([sql]) => /^INSERT/.test(sql.trim())).length;
        return { client: await request(app), inserts };
    };
    const bearer = actor => ({ Authorization: 'Bearer ' + mailbox.passcode(SECRET, actor, '1') });

    test.each(['muse-1', 'muse-4'])('%s 可以送', async actor => {
        const { client, inserts } = await setup();
        const res = await client.post('/video-views').set(bearer(actor)).send(good).expect(200);
        expect(res.body).toMatchObject({ success: true, me: actor, videos: 2 });
        expect(inserts()).toBe(3); // 2 支影片 + 1 筆 meta（種子對照表在 prepare 已寫過並快取）
    });
    test('管理者照舊可以代送', async () => {
        const { client } = await setup();
        expect((await client.post('/video-views').set('x-test-admin', '1').send(good).expect(200)).body.me).toBe('hank');
    });
    test.each(['muse-2', 'muse-5', 'muse-14', 'muse-40', 'commander', 'console', 'dot'])('%s 送會被擋，什麼都不寫', async actor => {
        const { client, inserts } = await setup();
        const res = await client.post('/video-views').set(bearer(actor)).send(good).expect(403);
        expect(res.body.error).toBe('VIDEO_VIEWS_FORBIDDEN');
        expect(inserts()).toBe(0);
    });
    test('沒有通行碼回 401', async () => {
        const { client, inserts } = await setup();
        await client.post('/video-views').send(good).expect(401);
        expect(inserts()).toBe(0);
    });
});

describe('#1282 近7天明細／產出者／趨勢雙數', () => {
    const rows = [
        { day: '2026-12-20', code: 'B-07', title: 'b', url: 'u1', views: 100 },
        { day: '2026-12-20', code: 'J-10', title: 'j', url: 'u2', views: 10 },
        { day: '2026-12-21', code: 'B-07', title: 'b', url: 'u1', views: 130 },
        { day: '2026-12-21', code: 'J-10', title: 'j', url: 'u2', views: 12 },
        { day: '2026-12-21', code: 'K-09', title: 'k', url: 'u3', views: 5 },
    ];
    const meta = [
        { day: '2026-12-20', uploadedCount: 2 },
        { day: '2026-12-21', uploadedCount: 3 },
    ];
    const producers = [
        { code: 'B-07', producer: 'muse-3', producedDate: '2026-12-20' },
        { code: 'K-09', producer: 'muse-5', producedDate: '2026-12-21' },
    ];
    const out = vv.buildVideoViews({ rows, meta, producers, today: '2026-12-21', generatedAt: 1 });

    test('明細逐支近7天新增、合計＋差額與 weekDelta 對帳', () => {
        expect(out.weekDelta).toBe(37); // 總計 110 -> 147
        const b = out.weekDetail.find(v => v.code === 'B-07');
        const j = out.weekDetail.find(v => v.code === 'J-10');
        expect(b).toMatchObject({ weekDelta: 30, producer: 'muse-3', producedDate: '2026-12-20' });
        expect(j.weekDelta).toBe(2);
        expect(j.producer).toBeUndefined(); // 未記錄不送欄位，畫面寫未記錄
        const sum = out.weekDetail.reduce((t, v) => t + v.weekDelta, 0);
        expect(sum + out.weekDetailOther).toBe(out.weekDelta);
        expect(out.weekDetailOther).toBe(5); // K-09 新進表內
    });
    test('趨勢逐日產出（交片日）與上線（uploaded_count 差）分開算', () => {
        const d20 = out.daily.find(d => d.date === '2026-12-20');
        const d21 = out.daily.find(d => d.date === '2026-12-21');
        expect(d20.producedCount).toBe(1);
        expect(d21.producedCount).toBe(1);
        expect(d21.uploadedDelta).toBe(1);
        expect(d20.uploadedDelta).toBeNull(); // 前一日沒 meta，不補 0
        expect(out.producerUnrecorded).toBe(1); // J-10
        expect(out.videos.find(v => v.code === 'K-09')).toMatchObject({ producer: 'muse-5', producedDate: '2026-12-21' });
    });
    test('payload 帶 producer/producedDate 通過、格式錯整批擋、舊 payload 照舊', () => {
        const p = vv.cleanPayload({ date: '2026-12-21', videos: [{ code: 'B-07', views: 1, producer: 'muse-3', producedDate: '2026-12-20' }] }, '2026-12-21');
        expect(p.videos[0]).toMatchObject({ producer: 'muse-3', producedDate: '2026-12-20' });
        expect(() => vv.cleanPayload({ date: '2026-12-21', videos: [{ code: 'B-07', views: 1, producer: 'bad name!' }] }, '2026-12-21')).toThrow('VIDEO_VIEWS_SHAPE');
        expect(() => vv.cleanPayload({ date: '2026-12-21', videos: [{ code: 'B-07', views: 1, producedDate: '2026-12-22' }] }, '2026-12-21')).toThrow('VIDEO_VIEWS_SHAPE');
        const old = vv.cleanPayload(good, '2026-12-21');
        expect(old.videos[0].producer).toBeNull();
    });
    test('writeDay 有 producer 才寫產出者表', async () => {
        const calls = [];
        const pool = { query: async (sql, values) => { calls.push([sql, values]); return { rows: [] }; } };
        await vv.writeDay(pool, vv.cleanPayload({
            date: '2026-12-21',
            videos: [
                { code: 'B-07', views: 1, producer: 'muse-3', producedDate: '2026-12-20' },
                { code: 'J-10', views: 2 },
            ],
        }, '2026-12-21'));
        const prod = calls.filter(([sql]) => /INSERT INTO aihankapps_hub_video_producers/.test(sql));
        expect(prod).toHaveLength(1);
        expect(prod[0][1]).toEqual(['B-07', 'muse-3', '2026-12-20']);
    });
});

describe('#1284 pipeline C/E', () => {
    test('deliveries count as produced, roster/coverage/unuploaded computed', () => {
        const at = Date.UTC(2026, 11, 28, 4, 0); // Taipei 12/28 12:00
        const out = vv.buildVideoViews({ rows: [], meta: [], producers: [], today: '2026-12-28', generatedAt: at,
            deliveries: [
                { id: 1, filename: '20261228-muse-6-1.mp4', uploadedBy: 'muse-6', createdAt: at, url: '/x/1' },
                { id: 2, filename: '20261228-muse-6-2.mp4', uploadedBy: 'muse-6', createdAt: at, url: '/x/2' },
                { id: 3, filename: 'old.mp4', uploadedBy: 'muse-7', createdAt: Date.UTC(2026, 11, 20, 4, 0), url: '/x/3' },
            ] });
        expect(out.daily[out.daily.length - 1].producedCount).toBe(2);
        expect(out.pipeline.deliveredToday).toBe(2);
        expect(out.pipeline.roster).toHaveLength(39);
        expect(out.pipeline.rosterDeliveredToday).toBe(1);
        expect(out.pipeline.unuploadedOverdue).toBe(1);
        expect(out.pipeline.reconcileDiff).toBe(0);
    });

    test('#990 上架的片算進當天上線數，沒資料的日子仍是 null', () => {
        const day = (m, d, h) => Date.UTC(2026, m - 1, d, h, 0);
        const out = vv.buildVideoViews({ rows: [], producers: [], today: '2026-12-28', generatedAt: day(12, 28, 4),
            meta: [{ day: '2026-12-26', uploadedCount: 152 }, { day: '2026-12-27', uploadedCount: 152 }],
            deliveries: [
                { id: 1, status: 'uploaded', uploadedBy: 'muse-3', createdAt: day(12, 27, 4), uploadedAt: day(12, 27, 13) },
                { id: 2, status: 'uploaded', uploadedBy: 'muse-4', createdAt: day(12, 27, 4), uploadedAt: day(12, 27, 17) }, // 台北 12/28 01:00
                { id: 3, status: 'waiting', uploadedBy: 'muse-5', createdAt: day(12, 26, 4), uploadedAt: null },
            ] });
        const up = Object.fromEntries(out.trend14.map(d => [d.date, d.uploadedDelta]));
        expect(up['2026-12-27']).toBe(1);
        expect(up['2026-12-28']).toBe(1);
        expect(up['2026-12-26']).toBeNull();
        expect(out.daily.find(d => d.date === '2026-12-27').uploadedDelta).toBe(1);
    });
});

describe('#1325 全片對帳 (Hank #622)', () => {
    const at = Date.UTC(2026, 11, 28, 4, 0);
    const producers = Array.from({ length: 12 }, (_, i) => ({
        code: 'A-' + String(i + 1).padStart(2, '0'), producer: 'muse-3', producedDate: '2026-12-20',
    }));
    const deliveries = [
        { id: 1, filename: 'a.mp4', title: 'a', status: 'uploaded', uploadedBy: 'muse-6', createdAt: at, uploadedAt: at },
        { id: 2, filename: 'b.mp4', title: 'b', status: 'uploaded', uploadedBy: 'muse-6', createdAt: at, uploadedAt: at },
        { id: 3, filename: 'c.mp4', title: 'c', status: 'uploaded', uploadedBy: 'muse-7', createdAt: at, uploadedAt: at },
        { id: 4, filename: 'd.mp4', title: 'd', status: 'waiting', uploadedBy: 'muse-7', createdAt: at },
        { id: 5, filename: 'e.mp4', title: 'e', status: 'waiting', uploadedBy: 'muse-8', createdAt: at },
        { id: 6, filename: 'f.mp4', title: 'f', status: 'scheduled', uploadedBy: 'muse-8', createdAt: at },
        { id: 7, filename: '', title: 'g', status: 'waiting', uploadedBy: 'muse-9', createdAt: at },
        { id: 8, filename: 'h.mp4', title: 'h', status: 'dropped', uploadedBy: 'muse-9', createdAt: at },
        // 封面附件誤當交片: filename 與 title 都空，不算一支
        { id: 9, filename: '', title: null, status: 'waiting', uploadedBy: 'muse-7', createdAt: at },
    ];
    const base = {
        rows: [{ day: '2026-12-27', code: 'A-01', views: 40 }],
        meta: [{ day: '2026-12-27', uploadedCount: 10, pendingCount: 2 }],
        producers, deliveries, today: '2026-12-28', generatedAt: at,
    };
    test('產出＋舊片＝已上線＋待上＋淘汰，封面誤計排除', () => {
        const out = vv.buildVideoViews(base);
        expect(out.accounting).toMatchObject({
            producedDeliveries: 8, legacyTotal: 12, producedTotal: 20,
            uploadedTotal: 13, waitingTotal: 6, droppedTotal: 1,
            legacyPending: 2, excludedPhantom: 1, diff: 0,
        });
        expect(out.pipeline.deliveredToday).toBe(8);
        expect(out.pipeline.unuploadedWaiting).toBe(4);
        // 最新統計日不在 daily 尾格 (今天) 也要有總觀看，不能變 null
        expect(out.latestDate).toBe('2026-12-27');
        expect(out.latestTotal).toBe(40);
    });
    test('故意造差額會被列出 (產出者表比 meta 多一支)', () => {
        const out = vv.buildVideoViews({
            ...base,
            producers: [...producers, { code: 'A-13', producer: 'muse-3', producedDate: '2026-12-20' }],
        });
        expect(out.accounting.diff).toBe(1);
    });
});

describe('#1325 olderTotals: 片子掉出 14 天清單總數不變', () => {
    test('移到 olderTotals 後四個數字不變', () => {
        const at = Date.UTC(2026, 11, 28, 4, 0);
        const producers = Array.from({ length: 12 }, (_, i) => ({
            code: 'A-' + String(i + 1).padStart(2, '0'), producer: 'muse-3', producedDate: '2026-12-20',
        }));
        const mk = (id, status) => ({ id, filename: id + '.mp4', title: 't' + id, status, uploadedBy: 'muse-6', createdAt: at, uploadedAt: status === 'uploaded' ? at : null });
        const all = [mk(1, 'uploaded'), mk(2, 'uploaded'), mk(3, 'waiting'), mk(4, 'dropped')];
        const base = {
            rows: [{ day: '2026-12-27', code: 'A-01', views: 40 }],
            meta: [{ day: '2026-12-27', uploadedCount: 10, pendingCount: 2 }],
            producers, today: '2026-12-28', generatedAt: at,
        };
        const before = vv.buildVideoViews({ ...base, deliveries: all }).accounting;
        const after = vv.buildVideoViews({
            ...base, deliveries: all.slice(2),
            olderTotals: { uploaded: 2, waiting: 0, dropped: 0 },
        }).accounting;
        for (const k of ['producedTotal', 'uploadedTotal', 'waitingTotal', 'droppedTotal', 'diff']) {
            expect(after[k]).toBe(before[k]);
        }
        expect(after.olderTotals).toEqual({ uploaded: 2, waiting: 0, dropped: 0 });
    });
});
