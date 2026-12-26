/**
 * Picture questions of the Arena: every one shows a real picture, the answer never leaks,
 * and the daily job that writes new questions leaves them alone.
 */
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: jest.fn(async () => ({ rows: [], rowCount: 0 })) })) }));

const fs = require('fs');
const path = require('path');
const arena = require('../../interview-arena');
const updater = require('../../arena-pool-updater');
const { PICTURES } = require('../../arena-pictures');
const TEXT_SCENES = require('../../arena-text-scenes');
const { renderArenaTestPage, pictureFile } = require('../../arena-test-pages');

const { CHALLENGE_GENERATORS, SCORING_ENGINES, stripSecretsForBot, getCurrentPools } = arena;
const score = (expectedKeywords, text) => SCORING_ENGINES.arena_vision({ weight: 15, expectedKeywords }, [
    { actionType: 'page_loaded', payload: {}, timestamp: 1 },
    { actionType: 'description_submitted', payload: { text }, timestamp: 2 },
]).score;

describe('the pictures', () => {
    test.each(PICTURES.map(p => [p.file, p]))('%s is a 1200x900 PNG with answers', (file, { answers }) => {
        const png = fs.readFileSync(pictureFile(file));
        expect(png.toString('latin1', 1, 4)).toBe('PNG');
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 900]);
        expect(answers.length).toBeGreaterThan(1);
        answers.flat().forEach(way => expect(typeof way === 'string' && way.trim()).toBeTruthy());
    });

    test('only questions with a picture are offered; the written scenes stay in the repo', () => {
        for (let i = 0; i < 300; i++) {
            expect(pictureFile(CHALLENGE_GENERATORS.arena_vision(null).imageFile)).toBeTruthy();
        }
        expect(new Set(PICTURES.map(p => p.file)).size).toBe(PICTURES.length);
        expect(TEXT_SCENES.length).toBeGreaterThan(0);
        TEXT_SCENES.forEach(scene => expect(scene.file).toBeNull());
    });

    test('a file outside the picture folder is never served', () => {
        expect(pictureFile('../../../index.js')).toBeNull();
        expect(pictureFile(null)).toBeNull();
    });
});

describe('nothing but the picture tells the answer', () => {
    test('page and public settings carry no file name and no answer', () => {
        const config = CHALLENGE_GENERATORS.arena_vision(null);
        const token = 'ab'.repeat(10);
        const page = renderArenaTestPage({ test_type: 'arena_vision', challenge_config: config }, token, 'https://example.test');
        expect(page).toContain(`<img src="/arena/${token}/picture"`);
        expect(page).not.toContain(config.imageFile);
        const shown = stripSecretsForBot('arena_vision', config);
        expect(JSON.stringify(shown)).not.toContain(config.imageFile);
        PICTURES.forEach(p => expect(score(p.answers, shown.expectedKeywords.join(', '))).toBeLessThan(6));
    });

    test('an exam started before the change still shows its written scene', () => {
        const page = renderArenaTestPage({ test_type: 'arena_vision', challenge_config: { description: 'A red square' } }, 'ab'.repeat(10), 'https://example.test');
        expect(page).toContain('<p class="scene">A red square</p>');
    });
});

describe('what counts as naming a thing', () => {
    const full = score(['x1'], 'x1');
    test.each([
        ['red', 'two red cars', true], ['red', 'rendered in blue', false], ['car', 'six cars', true], ['car', 'a card', false],
        ['2', 'two rings', true], ['2', '2.4 million', false], ['2', '25 cars', false], ['2', 'There are 2.', true],
        ['9840', 'Alice 9,840', true], ['7:45', 'the time is 7:45.', true], ['0/1', 'ready 0/1', true], ['0/1', 'ready 10/1', false],
        ['51', 'bars: 34,51,78', true], ['34', 'Q1:34 Q2:51', true], ['45', 'the clock says 7:45', false], ['7', 'the clock says 7:45', false],
        [['gray', 'grey'], 'a grey circle', true], ['mc²', 'E = mc²', true],
    ])('%j in "%s": %s', (answer, text, named) => {
        expect(score([answer], text) === full).toBe(named);
    });
});

describe('the daily question update', () => {
    let poolFile;
    beforeEach(() => {
        poolFile = fs.readFileSync(updater.POOL_FILE, 'utf8');
        process.env.ANTHROPIC_API_KEY = 'test';
    });
    afterEach(() => {
        fs.writeFileSync(updater.POOL_FILE, poolFile);
        arena.reloadPools();
        delete process.env.ANTHROPIC_API_KEY;
        jest.restoreAllMocks();
    });

    test('adds to the other three kinds and never touches the pictures', async () => {
        const easy = getCurrentPools().arena_response_time[0].question;
        const asked = [];
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, { body }) => {
            const prompt = JSON.parse(body).messages[0].content;
            asked.push(prompt);
            const item = /testCases/.test(prompt) ? { title: 'New sum', description: 'solve(a,b)', testCases: [{ input: '1,2', expected: '3' }, { input: '0,0', expected: '0' }] }
                : /expectedKeywords/.test(prompt) ? { question: 'What is 2+2?', expectedKeywords: ['4'] }
                    : { text: 'New sentence hello world', keywords: ['hello', 'world'] };
            return { ok: true, json: async () => ({ content: [{ type: 'text', text: '```json\n' + JSON.stringify([item]) + '\n```' }] }) };
        });
        const small = Object.fromEntries(Object.entries(getCurrentPools()).map(([k, list]) => [k, list.slice(0, 5)]));
        fs.writeFileSync(updater.POOL_FILE, JSON.stringify({ version: 1, pools: small }));
        const stat = (test_type, key) => ({ test_type, ...key, attempts: '50', pass_rate: '1' });
        const dbPool = { query: jest.fn(async (sql) => /pass_rate/.test(sql)
            ? { rows: [stat('arena_response_time', { q_question: easy }), stat('arena_vision', { q_image: PICTURES[0].file })] }
            : Promise.reject(new Error('no database in this test'))) };
        const pictures = JSON.stringify(PICTURES);
        const save = jest.spyOn(fs, 'writeFileSync');
        await updater.runPoolUpdate({ dbPool, getCurrentPools, reloadPools: arena.reloadPools, serverLog: () => {} });
        const written = save.mock.calls.map(c => { try { return JSON.parse(c[1]); } catch { return null; } }).find(d => d && d.version === 2);

        expect(asked).toHaveLength(3);
        expect(written.pools.arena_coding.map(p => p.title)).toContain('New sum');
        expect(written.pools.arena_tts.map(p => p.text)).toContain('New sentence hello world');
        expect(written.pools.arena_response_time.map(p => p.question)).toContain('What is 2+2?');
        expect(written.pools.arena_response_time.map(p => p.question)).not.toContain(easy);
        expect(written.pools.arena_vision).toBeUndefined();
        expect(JSON.stringify(PICTURES)).toBe(pictures);
    });
});
