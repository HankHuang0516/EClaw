/**
 * Exams stored out of 147 are shown by today's rules (writing code left out, 0 points for an
 * unanswered button task) wherever a score appears, and the stored rows are not rewritten.
 */
const mockQueries = [];
let mockRows = {};
jest.mock('pg', () => ({
    Pool: jest.fn(() => ({
        query: jest.fn(async (sql, params) => {
            const text = sql.replace(/\s+/g, ' ').trim();
            mockQueries.push(text);
            const key = Object.keys(mockRows).find(k => text.includes(k));
            const rows = key ? (typeof mockRows[key] === 'function' ? mockRows[key](params) : mockRows[key]) : [];
            return { rows, rowCount: rows.length };
        }),
    })),
}));

const express = require('express');
const request = require('supertest');
const arenaFactory = require('../../interview-arena');
const { currentReport, currentCardScore, currentCapabilities, MAX_TOTAL } = require('../../public/shared/arena-scoring');

const BUTTONS = { realButtonId: 'real-1', fakeButtonIds: ['fake-1'], weight: 10 };
const untouched = { config: BUTTONS, actions: [{ actionType: 'page_loaded', payload: {} }] };
const pressed = { config: BUTTONS, actions: [{ actionType: 'button_clicked', payload: { buttonId: 'real-1' } }] };

// An exam as it was stored: each task's score, code included, adding up to the total
const oldReport = (scores) => {
    const detail = arenaFactory.TEST_TYPES.map((t, i) => ({ testType: t.id, testIndex: i, name: t.name, score: scores[t.id] || 0, maxScore: t.weight }));
    return { totalScore: detail.reduce((s, d) => s + d.score, 0), maxScore: 147, detail };
};
const lbRow = (name, scores, distraction, id = name) => {
    const detail = oldReport(scores);
    return { id, exam_id: `exam-${id}`, name, score: detail.totalScore, max_score: 147, detail, distraction };
};

const devices = {};
const saveDeviceData = jest.fn(async () => {});
const arena = arenaFactory({ serverLog: () => {}, io: null, devices, saveDeviceData });
const app = express().use(express.json()).use('/api/arena', arena.router);

beforeEach(() => { mockQueries.length = 0; mockRows = {}; saveDeviceData.mockClear(); jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

const writes = () => mockQueries.filter(q => /^(UPDATE|INSERT|DELETE)/i.test(q));

describe('counting a stored report by today\'s rules', () => {
    const report = oldReport({ arena_vision: 15, arena_coding: 15, arena_distraction: 4, arena_tts: 10 });

    test('leaves out the code points and the maximum they came with', () => {
        const now = currentReport(report);
        expect(now).toMatchObject({ totalScore: 29, maxScore: MAX_TOTAL });
        expect(now.detail[7]).toMatchObject({ testType: 'arena_coding', score: 0, maxScore: 0, graded: false });
        expect(report.totalScore).toBe(44); // the stored object is not changed
    });

    test('an unanswered button task counts 0', () => {
        expect(currentReport(report, { distractionUnanswered: true })).toMatchObject({ totalScore: 25, maxScore: MAX_TOTAL });
    });

    test('gives the same result the second time', () => {
        const once = currentReport(report, { distractionUnanswered: true });
        expect(currentReport(once, { distractionUnanswered: true })).toEqual(once);
        const card = currentCardScore({ score: 82, maxScore: 147 }, { python_exec: { probes: [{ id: 'arena_coding', score: 15 }] } });
        expect(card).toMatchObject({ score: 67, maxScore: 132, normalized: 51 });
        expect(currentCardScore(card, { python_exec: { probes: [{ id: 'arena_coding', score: 15 }] } })).toEqual(card);
    });

    test('a score from the other interview (out of 100) stays as it is', () => {
        const other = { score: 80, maxScore: 100, normalized: 80, source: 'webhook_interview' };
        expect(currentCardScore(other, {})).toBe(other);
        const caps = { python_exec: { supported: true, probes: [{ id: 'code_probe', score: 1, maxScore: 1 }] } };
        expect(currentCapabilities(caps)).toEqual(caps);
    });

    test('an ability that rests on the ungraded task alone is not shown as failed', () => {
        const caps = { vision: { probes: [{ id: 'arena_vision' }] }, python_exec: { supported: false, probes: [{ id: 'arena_coding' }] } };
        expect(Object.keys(currentCapabilities(caps))).toEqual(['vision']);
    });
});

describe('where scores are shown', () => {
    test('leaderboard: old and new scores are ranked by the same count', async () => {
        const recent = { ...lbRow('new', { arena_vision: 15, arena_tts: 10 }, pressed), max_score: 132 };
        recent.detail = currentReport(recent.detail);
        recent.score = recent.detail.totalScore;
        mockRows = { 'FROM arena_leaderboard lb': [
            lbRow('code', { arena_vision: 15, arena_coding: 15 }, pressed),               // 30 → 15
            lbRow('idle', { arena_form_fill: 15, arena_distraction: 4 }, untouched),      // 19 → 15
            lbRow('real', { arena_button_click: 15, arena_distraction: 4 }, pressed),     // 19, real button pressed
            recent,                                                                       // 25
        ] };
        const { body } = await request(app).get('/api/arena/leaderboard');
        expect(body.leaderboard.map(r => [r.name, r.score, r.max_score])).toEqual([
            ['new', 25, 132], ['real', 19, 132], ['code', 15, 132], ['idle', 15, 132],
        ]);
        expect(body.leaderboard.every(r => !('distraction' in r))).toBe(true); // the button ids stay on the server
        expect(writes()).toEqual([]);
    });

    test('exam report: the rows add up to the total, and code is marked as not graded', async () => {
        const report = oldReport({ arena_vision: 15, arena_coding: 15, arena_distraction: 4 });
        mockRows = {
            'FROM arena_exams e': [{ id: 'e1', status: 'completed', total_score: 34, max_score: 147, report }],
            'FROM arena_sessions WHERE exam_id': report.detail.map(d => ({
                test_type: d.testType, test_index: d.testIndex, status: 'completed', score: d.score, max_score: d.maxScore,
                challenge_config: d.testType === 'arena_distraction' ? BUTTONS : {}, actions_log: untouched.actions,
            })),
        };
        const { body } = await request(app).get('/api/arena/exam/e1/results');
        expect(body.exam).toMatchObject({ totalScore: 15, maxScore: 132, report: { totalScore: 15, maxScore: 132 } });
        expect(body.sessions[7]).toMatchObject({ score: null, max_score: 0, graded: false });
        expect(body.sessions[6].score).toBe(0);
        expect(body.sessions.reduce((sum, s) => sum + s.score, 0)).toBe(15);
        expect(body.sessions.reduce((sum, s) => sum + s.max_score, 0)).toBe(132);
        expect(writes()).toEqual([]);
    });

    test('comments and feedback use the same count', async () => {
        const report = oldReport({ arena_vision: 15, arena_coding: 15 });
        mockRows = {
            'FROM arena_comments c': [{ id: 1, nickname: 'a', text: 'hi', score: 30, max_score: 147, report, distraction: pressed }, { id: 2, nickname: 'b', text: 'hi', score: null }],
            'FROM arena_feedback f': [{ id: 1, total_score: 30, max_score: 147, report, distraction: pressed }, { id: 2, total_score: null }],
        };
        const comments = (await request(app).get('/api/arena/comments')).body.comments;
        expect(comments[0]).toEqual({ id: 1, nickname: 'a', text: 'hi', score: 15, max_score: 132 });
        expect(comments[1].score).toBeNull();
        const feedback = (await request(app).get('/api/arena/feedback')).body.feedback;
        expect(feedback[0]).toEqual({ id: 1, total_score: 15, max_score: 132 });
        expect(feedback[1].total_score).toBeNull();
    });
});

describe('stored results stay as they were', () => {
    test('finalizing a finished exam again changes neither the exam nor the listing', async () => {
        const report = oldReport({ arena_vision: 15, arena_coding: 15 });
        mockRows = {
            'FROM arena_sessions WHERE exam_id': report.detail.map(d => ({ id: d.testIndex, test_type: d.testType, test_index: d.testIndex, status: 'completed', score: d.score, max_score: d.maxScore, challenge_config: {}, actions_log: [] })),
            'UPDATE arena_exams': [], // the WHERE clause skips a finished exam
            'FROM arena_exams e LEFT JOIN bot_listings': [{ id: 'e1', listing_id: 'l1' }],
        };
        const { body } = await request(app).post('/api/arena/exam/e1/finalize');
        expect(body.report).toMatchObject({ totalScore: 15, maxScore: 132 });
        expect(writes()).toHaveLength(1);
        expect(writes()[0]).toMatch(/UPDATE arena_exams .*status <> 'completed'/);
    });

    test('starting the server does not rewrite a card that already has this exam', async () => {
        const card = { score: 82, maxScore: 147, normalized: 56, examId: 'e1' };
        const capabilities = { vision: { supported: true, probes: [{ id: 'arena_vision', score: 15, maxScore: 15 }] } };
        devices.d1 = { entities: { 1: { isBound: true, identity: { interviewCapabilities: card, public: { capabilities } } } } };
        mockRows = { 'SELECT DISTINCT ON': [{ id: 'e1', total_score: 82, max_score: 147, report: {}, owner_device_id: 'd1', owner_entity_id: 1, completed_at: new Date() }] };
        expect(await arena.backfillArenaEntityBindings()).toMatchObject({ scanned: 1, updated: 0, skipped: 1 });
        expect(devices.d1.entities[1].identity.interviewCapabilities).toBe(card);
        expect(saveDeviceData).not.toHaveBeenCalled();
    });
});
