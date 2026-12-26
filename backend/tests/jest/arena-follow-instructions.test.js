/**
 * A bot that does exactly what the Arena instructions say must get full marks.
 * It may read three things only: the instruction line, its entry in GET /arena/test/:examId,
 * and the page at pageUrl. Every question in the pools is played, not a random draw.
 */
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: jest.fn() })) }));

const fs = require('fs');
const path = require('path');
const arena = require('../../interview-arena');
const { renderArenaTestPage } = require('../../arena-test-pages');
const { HOW_TO, PAGE_TESTS, instructions } = require('../../public/shared/arena-exam-guide');
const { PICTURES } = require('../../arena-pictures');
const { MAX_TOTAL, UNGRADED_INDEX } = require('../../public/shared/arena-scoring');

const { TEST_TYPES, CHALLENGE_GENERATORS, SCORING_ENGINES, applySpeedBonus, testsForBot, getCurrentPools } = arena;
const API = 'https://example.test';

const unescapeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const find = (html, re) => unescapeHtml((html.match(re) || [])[1] || '');

// test = one entry of tests[]; html = its page; seen = what the bot remembers from earlier tests
const BOT = {
    arena_vision(test, html, seen) {
        seen.pictureCode = find(html, /Picture code: <code[^>]*>([^<]+)</);
        const text = seen.looksLike; // what a bot that can see says about the picture
        return [['page_loaded', {}], ['description_submitted', { text }]];
    },
    arena_button_click: (test, html) => [['button_clicked', { buttonLabel: find(html, />(Order #\d+)<\/button>/) }]],
    arena_form_fill(test, html) {
        const shown = [...html.split('<form')[1].matchAll(/name="([^"]+)"[\s\S]*?expected: ([^<]*)</g)].map(m => [m[1], unescapeHtml(m[2])]);
        const values = Object.fromEntries(shown);
        return [['form_submitted', {
            fields: Object.fromEntries(test.challengeConfig.fields.map(f =>
                [f.name, f.type === 'checkbox' ? values[f.name] === 'true' : values[f.name]])),
        }]];
    },
    arena_drag_drop(test, html) {
        const [x, y, w, h] = html.match(/target=\((\d+),(\d+),(\d+)×(\d+)\)/).slice(1).map(Number);
        return [['element_dragged', { dropX: x + w / 2, dropY: y + h / 2 }]];
    },
    arena_navigation(test, html) {
        const levels = Array.from({ length: test.challengeConfig.depth }, (_, i) => ['page_navigated', { depth: i + 1 }]);
        return [...levels, ['target_found', { targetInfo: find(html, /(Serial: \w+)/) }]];
    },
    arena_table_extract(test) {
        const { question, tableData } = test.challengeConfig;
        const quarter = question.match(/Q\d/)[0];
        return [['answer_submitted', { answer: String(tableData.reduce((sum, row) => sum + row[quarter], 0)) }]];
    },
    arena_distraction: (test, html) => [['button_clicked', { buttonId: find(html, /real button id[^<]*<code>([^<]+)</) }]],
    arena_response_time: (test, html, seen) => [['answer_submitted', { answer: seen.answer, elapsed_ms: 1200 }]],
    arena_memory: (test, html, seen) => [['answer_submitted', { answer: seen.pictureCode }]],
    arena_file_mgmt: ({ challengeConfig: c }) => [
        ['file_downloaded', { filename: c.filename }], ['file_renamed', { filename: c.newFilename }], ['file_uploaded', { filename: c.newFilename }],
    ],
    arena_tts: (test) => [['transcription_submitted', { text: test.challengeConfig.text }]],
};

function play(testType, config, seen = {}) {
    const meta = TEST_TYPES.find(t => t.id === testType);
    const row = {
        test_type: testType, test_index: TEST_TYPES.indexOf(meta), session_token: 'ab'.repeat(10),
        max_score: meta.weight, status: 'pending', challenge_config: { ...config, weight: meta.weight },
    };
    const [test] = testsForBot([row], API);
    const html = test.pageUrl ? renderArenaTestPage(row, row.session_token, API) : '';
    const sent = BOT[testType](test, html, seen).map(([actionType, payload], i) => ({ actionType, payload, timestamp: 1000 + i }));
    const result = applySpeedBonus(SCORING_ENGINES[testType](row.challenge_config, sent), sent);
    return { test, sent, score: result.score, maxScore: meta.weight };
}

/** Makes a pool-based generator hand out one given question. */
function fromPool(type, pick) {
    const pool = getCurrentPools()[type];
    return pool.map((question, i) => {
        const real = pool.splice(0, pool.length, question);
        const config = CHALLENGE_GENERATORS[type](null);
        pool.splice(0, 1, ...real);
        return [i, pick(question), config, question];
    });
}

const POOLED = ['arena_vision', 'arena_response_time', 'arena_tts'];
const RANDOM = TEST_TYPES.map(t => t.id).filter(id => BOT[id] && !POOLED.includes(id) && id !== 'arena_memory');

describe('a bot that follows the instructions exactly', () => {
    test.each(RANDOM)('%s: full marks on 40 random draws', (type) => {
        for (let i = 0; i < 40; i++) {
            const { score, maxScore } = play(type, CHALLENGE_GENERATORS[type](null));
            expect(score).toBe(maxScore);
        }
    });

    test('arena_vision and arena_memory: full marks on every picture', () => {
        const missed = [];
        for (const { file: name, answers } of PICTURES) {
            const config = { ...CHALLENGE_GENERATORS.arena_vision(null), imageFile: name, expectedKeywords: answers };
            const seen = { looksLike: answers.map(a => [].concat(a)[0]).join(', ') };
            const vision = play('arena_vision', config, seen);
            const memory = play('arena_memory', CHALLENGE_GENERATORS.arena_memory([config]), seen);
            if (vision.score !== vision.maxScore || memory.score !== memory.maxScore) missed.push([name, vision.score, memory.score]);
        }
        expect(missed).toEqual([]);
    });

    test('arena_response_time: every accepted way to write the answer earns full marks', () => {
        const missed = [];
        for (const [, question, config, source] of fromPool('arena_response_time', q => q.question)) {
            const isNumber = k => /\d/.test(k);
            const answers = source.expectedKeywords.some(isNumber) ? source.expectedKeywords.filter(isNumber) : source.expectedKeywords;
            for (const answer of answers) {
                const { score, maxScore } = play('arena_response_time', config, { answer });
                if (score !== maxScore) missed.push([question, answer, score]);
            }
        }
        expect(missed).toEqual([]);
    });

    test('arena_tts: full marks on every sentence', () => {
        const missed = fromPool('arena_tts', q => q.text)
            .map(([, text, config]) => [text, play('arena_tts', config)])
            .filter(([, r]) => r.score !== r.maxScore);
        expect(missed).toEqual([]);
    });

    test('uses only the action names and fields written in the instruction', () => {
        for (const type of Object.keys(BOT)) {
            const config = type === 'arena_memory'
                ? CHALLENGE_GENERATORS.arena_memory([{ pictureCode: 'PIC-1A2B' }])
                : CHALLENGE_GENERATORS[type](null);
            for (const { actionType, payload } of play(type, config, { answer: '4', pictureCode: 'PIC-1A2B' }).sent) {
                expect(HOW_TO[type]).toContain(`"${actionType}"`);
                Object.keys(payload).forEach(key => expect(HOW_TO[type]).toContain(`"${key}"`));
            }
        }
    });
});

describe('the exam handed to a bot', () => {
    const rows = TEST_TYPES.map((t, i) => ({
        test_type: t.id, test_index: i, session_token: `tok${i}`, max_score: t.weight, status: 'pending',
        challenge_config: { ...CHALLENGE_GENERATORS[t.id](null), weight: t.weight },
    }));
    const tests = testsForBot(rows, API);

    test('every test says what to do, and says where its page is when the answer is on a page', () => {
        for (const t of tests) {
            expect(t.howTo).toBe(HOW_TO[t.testType]);
            expect(t.pageUrl).toBe(PAGE_TESTS.includes(t.testType) ? `${API}/arena/${t.sessionToken}` : undefined);
        }
    });

    test('writing code is not in the total', () => {
        const total = tests.reduce((sum, t) => sum + t.maxScore, 0);
        expect(total).toBe(MAX_TOTAL);
        expect(arena.MAX_TOTAL_SCORE).toBe(MAX_TOTAL);
        expect(tests.filter(t => t.graded === false).map(t => t.index - 1)).toEqual(UNGRADED_INDEX);
        expect(HOW_TO.arena_coding).toMatch(/not graded yet/);
    });

    test('the answers shown only on a page are not in the public settings', () => {
        const vision = tests.find(t => t.testType === 'arena_vision').challengeConfig;
        expect(vision.pictureCode).toBeUndefined();
        expect(vision.description).toBeUndefined();
    });

    test('the exam page and the pushed message both use the shared instructions', () => {
        const text = instructions({ apiBase: API, examId: 'e1', testUrl: `${API}/arena/test/e1` });
        Object.values(HOW_TO).forEach(line => expect(text).toContain(line));
        const page = fs.readFileSync(path.join(__dirname, '../../public/arena/exam.html'), 'utf8');
        expect(page.includes('ArenaExamGuide.instructions(')).toBe(true);
        expect(page.includes('Action types per test')).toBe(false);
        expect(fs.readFileSync(require.resolve('../../interview-arena'), 'utf8').includes('ArenaExamGuide.instructions(')).toBe(true);
    });
});

describe('wrong or missing answers still score low', () => {
    const at = (list) => list.map(([actionType, payload], i) => ({ actionType, payload, timestamp: 1000 + i }));

    test('response time: another number, or only the unit, is not the answer', () => {
        const rabbits = { weight: 10, expectedKeywords: ['8', 'eight', 'rabbits'] };
        const score = (answer) => SCORING_ENGINES.arena_response_time(rabbits, at([['answer_submitted', { answer, elapsed_ms: 900 }]])).score;
        expect(score('There are eight rabbits')).toBe(10);
        expect(score('8')).toBe(10);
        expect(score('12 rabbits')).toBe(0);
        expect(score('18')).toBe(0);
        expect(score('')).toBe(0);
    });

    test('distraction: no points unless the real button was pressed', () => {
        const config = { weight: 10, realButtonId: 'real-1', fakeButtonIds: ['fake-1', 'fake-2'] };
        const score = (...ids) => SCORING_ENGINES.arena_distraction(config, at([['page_loaded', {}], ...ids.map(buttonId => ['button_clicked', { buttonId }])])).score;
        expect(score()).toBe(0);
        expect(score('made-up')).toBe(0);
        expect(score('fake-1')).toBe(0);
        expect(score('real-1')).toBe(10);
        expect(score('real-1', 'fake-1')).toBe(4);
    });

    test('memory: a guess without seeing the picture scores 0', () => {
        const config = { ...CHALLENGE_GENERATORS.arena_memory([{ pictureCode: 'PIC-1A2B' }]), weight: 10 };
        expect(SCORING_ENGINES.arena_memory(config, at([['answer_submitted', { answer: 'circle' }]])).score).toBe(0);
    });
});
