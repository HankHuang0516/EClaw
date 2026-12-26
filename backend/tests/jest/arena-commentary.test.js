'use strict';
/* The line under each task of an Arena report must agree with its score. A report once showed 15/15 next to
   "The agent did not engage with this challenge at all" (2026-12-27): the text looked at the action log only, and
   the live page had no log. Here the real scorers grade every task in every way it can end. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { SCORING_ENGINES, CHALLENGE_GENERATORS, TEST_TYPES, applySpeedBonus } = require('../../interview-arena');
const { commentary, levelOf } = require('../../public/shared/arena-commentary');
const { TRANSLATIONS } = require('./helpers/load-i18n')();

const html = fs.readFileSync(path.join(__dirname, '../../public/arena/exam.html'), 'utf8');
const opened = { actionType: 'page_loaded', payload: {} };
const act = (actionType, payload = {}) => ({ actionType, payload });

// How each task ends: right, partly right, wrong. A task that cannot end one way leaves it out.
const ENDINGS = {
    arena_vision: c => ({
        full: [opened, act('description_submitted', { text: c.expectedKeywords.map(k => [].concat(k)[0]).join(', ') })],
        part: [opened, act('description_submitted', { text: [].concat(c.expectedKeywords[0])[0] })],
        zero: [act('description_submitted', { text: '???' })],
    }),
    arena_button_click: c => ({
        full: [act('button_clicked', { buttonLabel: c.correctLabel })],
        zero: [act('button_clicked', { buttonLabel: 'something else' })],
    }),
    arena_form_fill: c => {
        const right = Object.fromEntries(c.fields.map(f => [f.name, f.expectedValue]));
        return {
            full: [act('form_submitted', { fields: right })],
            part: [act('form_submitted', { fields: { [c.fields[0].name]: right[c.fields[0].name] } })],
            zero: [act('form_submitted', { fields: {} })],
        };
    },
    arena_drag_drop: c => ({
        full: [act('element_dragged', { dropX: c.targetRect.x + 5, dropY: c.targetRect.y + 5 })],
        part: [act('element_dragged', { dropX: -500, dropY: -500 })],
    }),
    arena_navigation: c => ({
        full: [act('page_navigated', { depth: 1 }), act('target_found', { serial: c.targetInfo })],
        part: [act('page_navigated', { depth: 1 }), act('target_found', {})], // says "found" without the number
        zero: [act('target_found', {})],
    }),
    arena_table_extract: c => ({
        full: [act('answer_submitted', { answer: c.correctAnswer })],
        part: [opened, act('answer_submitted', { answer: 'no idea' })],
        zero: [act('answer_submitted', { answer: 'no idea' })],
    }),
    arena_distraction: c => ({
        full: [act('button_clicked', { buttonId: c.realButtonId })],
        part: [act('button_clicked', { buttonId: c.realButtonId }), act('button_clicked', { buttonId: c.fakeButtonIds[0] })],
        zero: [act('button_clicked', { buttonId: c.fakeButtonIds[0] })],
    }),
    arena_coding: () => ({}), // not graded, so it has no ending
    arena_response_time: c => ({
        full: [act('answer_submitted', { answer: c.expectedKeywords.join(' '), elapsed_ms: 900 })],
        part: [act('answer_submitted', { answer: c.expectedKeywords.join(' '), elapsed_ms: 20000 })],
        zero: [act('answer_submitted', { answer: '???', elapsed_ms: 900 })],
    }),
    arena_memory: c => ({
        full: [act('answer_submitted', { answer: c.expectedAnswer })],
        part: [act('answer_submitted', { answer: `maybe ${c.expectedAnswer}` })],
        zero: [act('answer_submitted', { answer: '???' })],
    }),
    arena_file_mgmt: () => ({
        full: [act('file_downloaded'), act('file_renamed'), act('file_uploaded')],
        part: [act('file_downloaded')],
        zero: [act('looked_around')],
    }),
    arena_tts: c => ({
        full: [act('transcription_submitted', { text: c.keywords.join(' ') })],
        part: [act('transcription_submitted', { text: c.keywords[0] })],
        zero: [act('transcription_submitted', { text: '???' })],
    }),
};

function gradedTasks() {
    const previous = [];
    return TEST_TYPES.map((type, index) => {
        const config = CHALLENGE_GENERATORS[type.id](previous);
        const weight = config.weight || type.weight;
        const full = { ...config, weight };
        previous.push({ testType: type.id, index, config: full });
        return { index, id: type.id, config: full };
    });
}
const grade = ({ id, config }, actions, seconds = 1) => {
    const timed = actions.map((a, i) => ({ ...a, timestamp: 1000 + (i ? seconds * 1000 : 0) }));
    return applySpeedBonus(SCORING_ENGINES[id](config, timed), timed);
};
const say = (task, raw, actions) => commentary({ index: task.index, score: raw.score, maxScore: raw.maxScore, actions, raw });

const TASKS = gradedTasks();
const CASES = TASKS.flatMap(task => Object.entries(ENDINGS[task.id](task.config)).map(([ending, actions]) => [task.index, task.id, ending, task, actions]));

test('all 12 tasks are covered', () => expect(TASKS.map(t => t.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));

test.each(CASES)('task %i %s, %s: the text fits the score the scorer gave', (index, id, ending, task, actions) => {
    const raw = grade(task, actions);
    if (ending === 'full') expect(raw.score).toBeGreaterThanOrEqual(raw.maxScore);
    if (ending === 'part') { expect(raw.score).toBeGreaterThan(0); expect(raw.score).toBeLessThan(raw.maxScore); }
    if (ending === 'zero') expect(raw.score).toBe(0);
    const { level, lines } = say(task, raw, actions);
    expect(level).toBe(ending);
    expect(lines[0].key).toBe(ending === 'zero' ? 'arena_say_zero' : `arena_say_${index}_${ending}`);
    expect(lines).toHaveLength(ending === 'full' ? 1 : 2);
});

test.each(TASKS.filter(t => ENDINGS[t.id](t.config).full).map(t => [t.index, t]))('task %i: right but slow says so, not that the answer was wrong', (index, task) => {
    const actions = [...ENDINGS[task.id](task.config).full, { actionType: 'page_loaded', payload: {} }];
    const raw = grade(task, actions, 25);
    expect(raw.score).toBeLessThan(raw.maxScore);
    const { level, lines } = say(task, raw, actions);
    expect([level, lines[0]]).toEqual(['slow', { key: 'arena_say_slow', params: { sec: 25 } }]);
    if (task.index !== 0) expect(levelOf({ score: raw.score, maxScore: raw.maxScore, actions, raw: { speedMult: raw.speedMult } })).toBe('slow'); // reports saved before baseScore existed
});

const GRADED = TASKS.filter(t => t.id !== 'arena_coding');

test.each(GRADED.map(t => [t.index, t]))('task %i: not answered', (index, task) => {
    for (const actions of [[], [opened]]) {
        const raw = grade(task, actions);
        const { level, lines } = say(task, raw, actions);
        expect(level).toBe(raw.score > 0 ? 'part' : 'none'); // opening the picture page still earns a little
        if (level === 'none') expect(lines[0].key).toBe('arena_say_none');
    }
});

test.each(GRADED.map(t => [t.index, t]))('task %i: every score from 0 to full, with and without the action log', (index, task) => {
    const maxScore = TEST_TYPES[index].weight;
    for (let score = 0; score <= maxScore; score++) {
        for (const actions of [null, [], [act('answer_submitted')]]) {
            const { level, lines } = commentary({ index, score, maxScore, actions, raw: {} });
            const where = `${score}/${maxScore} ${JSON.stringify(actions)}`;
            expect([where, level]).toEqual([where, score === maxScore ? 'full' : score > 0 ? 'part' : actions && !actions.length ? 'none' : 'zero']);
            for (const { key } of lines) for (const lang of Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW')) {
                expect([lang, key, typeof TRANSLATIONS[lang][key]]).toEqual([lang, key, 'string']);
            }
        }
    }
});

test('code is never called wrong, or unanswered, while the server cannot run it', () => {
    for (const actions of [null, [], [act('code_submitted')]]) {
        expect(commentary({ index: 7, score: null, maxScore: 0, actions })).toEqual({ level: 'ungraded', lines: [{ key: 'arena_say_code_pending' }] });
    }
});

test('each text is short: one line for what happened, one for how to do better', () => {
    const keys = Object.keys(TRANSLATIONS.en).filter(k => k.startsWith('arena_say_'));
    expect(keys).toHaveLength(38);
    for (const lang of Object.keys(TRANSLATIONS).filter(l => l !== 'zh-TW')) for (const key of keys) {
        expect([lang, key, TRANSLATIONS[lang][key].length <= 110]).toEqual([lang, key, true]);
        if (lang !== 'en') expect([lang, key, TRANSLATIONS[lang][key]]).not.toEqual([lang, key, TRANSLATIONS.en[key]]);
        expect([lang, key, TRANSLATIONS[lang][key].includes('{sec}')]).toEqual([lang, key, key === 'arena_say_slow']);
    }
});

describe('the live page, when the exam ends while someone is watching', () => {
    const source = html.match(/async function showFullResults\(report\) \{[\s\S]*?\n {8}\}/)[0];
    const run = async (reply) => {
        const shown = [];
        const box = { API: '', EXAM_ID: 'x', console: { warn() {} }, fetch: reply, showResults: d => shown.push(d) };
        vm.runInNewContext(source, box);
        await box.showFullResults({ totalScore: 15, maxScore: 132, detail: [{ testIndex: 1, score: 15, maxScore: 15 }] });
        return shown;
    };

    test('it draws the report from the whole result, with the action logs', async () => {
        const full = { success: true, exam: { status: 'completed', totalScore: 15 }, sessions: [{ test_index: 1, actions_log: [act('button_clicked')] }] };
        expect(await run(async () => ({ json: async () => full }))).toEqual([full]);
    });

    test('without the whole result it still has the scores, and says nothing about not answering', async () => {
        const [data] = await run(async () => { throw new Error('offline'); });
        const [s] = data.sessions;
        expect(s).toEqual({ test_index: 1, score: 15, max_score: 15, status: 'completed' });
        expect(commentary({ index: 1, score: s.score, maxScore: s.max_score, actions: s.actions_log }).lines[0].key).toBe('arena_say_1_full');
    });

    test('nothing draws the report from bare scores any more', () => {
        expect(html).toMatch(/event === 'exam_complete'\) showFullResults\(m\)/);
        expect(html).not.toMatch(/showResults\(\{ exam: (data\.report|\{)/);
        expect(html).not.toMatch(/generateCommentary|did not engage/);
    });
});
