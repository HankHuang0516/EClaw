'use strict';
// syncGithubStatuses (device-feedback.js): what a feedback row keeps after its issue link was looked up. Real table in pg-mem.
const fs = require('fs');
const path = require('path');
const { newDb } = require('pg-mem');
const feedback = require('../../device-feedback');

const LINK = 'https://github.com/owner/repo/issues/7';
const env = { token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPO };
const realFetch = global.fetch;
let pool, errors;

beforeEach(async () => {
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.GITHUB_REPO = 'owner/repo';
    jest.spyOn(console, 'log').mockImplementation(() => {});
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { Pool } = newDb().adapters.createPg();
    pool = new Pool();
    await pool.query('CREATE TABLE feedback (id INT PRIMARY KEY, status TEXT, resolution TEXT, github_issue_url TEXT)');
});
afterEach(async () => { jest.restoreAllMocks(); await pool.end(); });
afterAll(() => {
    global.fetch = realFetch;
    for (const [key, value] of [['GITHUB_TOKEN', env.token], ['GITHUB_REPO', env.repo]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
});

const answer = (status, state) => { global.fetch = jest.fn(async () => ({ ok: status === 200, status, json: async () => ({ state }) })); };
const add = (id, status, url) => pool.query('INSERT INTO feedback VALUES ($1, $2, NULL, $3)', [id, status, url]);
const rows = async () => (await pool.query('SELECT * FROM feedback ORDER BY id')).rows;
const view = async () => { const list = await rows(); await feedback.syncGithubStatuses(pool, list); return list; };

it.each([404, 410])('a link answered with %i is dropped, the status stays, and it is not looked up again', async status => {
    await add(1, 'open', LINK);
    answer(status);
    const shown = await view();
    expect(shown[0]).toMatchObject({ status: 'open', github_issue_url: null });
    expect(await rows()).toEqual([{ id: 1, status: 'open', resolution: null, github_issue_url: null }]);
    await view();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
});

it.each([401, 403, 429, 500])('a link answered with %i is kept for the next time', async status => {
    await add(1, 'open', LINK);
    answer(status);
    expect((await view())[0].github_issue_url).toBe(LINK);
    expect(await rows()).toEqual([{ id: 1, status: 'open', resolution: null, github_issue_url: LINK }]);
});

it('one missing link does not stop the rest of the list', async () => {
    await add(1, 'open', LINK);
    await add(2, 'open', 'https://github.com/owner/repo/issues/8');
    global.fetch = jest.fn(async url => (String(url).endsWith('/7')
        ? { ok: false, status: 410, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ state: 'closed' }) }));
    await view();
    expect(await rows()).toEqual([
        { id: 1, status: 'open', resolution: null, github_issue_url: null },
        { id: 2, status: 'resolved', resolution: 'GitHub issue closed', github_issue_url: 'https://github.com/owner/repo/issues/8' }
    ]);
});

it('the feedback history draws the link only when there is one', () => {
    const page = fs.readFileSync(path.join(__dirname, '../../public/portal/feedback.html'), 'utf8');
    const uses = page.split('\n').filter(line => line.includes('item.github_issue_url'));
    expect(uses[0].trim()).toBe('if (item.github_issue_url) {');
    expect(uses).toHaveLength(2);
});
