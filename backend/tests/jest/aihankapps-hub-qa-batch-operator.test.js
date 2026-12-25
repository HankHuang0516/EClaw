'use strict';
require('./helpers/mock-setup');
jest.mock('../../../tools/aihankapps-gifts/lib/adapters/transport', () => ({ runRailway: jest.fn() }));
jest.mock('../../../tools/aihankapps-hub/triage', () => ({ HUB: {}, containerScript: (_script, request) => JSON.stringify(request) }));
const fs = require('fs');
const crypto = require('crypto');
const { runRailway } = require('../../../tools/aihankapps-gifts/lib/adapters/transport');
const operator = require('../../../tools/aihankapps-hub/qa');
const qa = require('../../aihankapps-hub-qa');
const { cardFingerprint } = require('../../aihankapps-hub-qa-scope');
const { run } = require('../../scripts/aihankapps-hub-qa');
const pool = require('../../db')._mockPool;
const legacy = 'timehut-batch01', next = 'timehut-batch02';
const gif = Buffer.from('GIF89a' + '0'.repeat(8));
const sha256 = crypto.createHash('sha256').update(gif).digest('hex');
const success = { success: true };
const CAPABILITY = 'https://synthetic.r2.cloudflarestorage.com/private?signature=synthetic';
function requests() { return runRailway.mock.calls.map(call => JSON.parse(call[1])); }
function input(value) { jest.spyOn(fs, 'readFileSync').mockImplementation(file => file === 'input.json' ? JSON.stringify(value) : gif); }
function uploads(batch) {
    return Array.from({ length: 10 }, (_, n) => ({ item: String(n + 1).padStart(2, '0'), path: 'original.gif', size: gif.length, sha256, ...(batch === undefined ? {} : { batch }) }));
}
function card(ordinal, text = 'Synthetic evidence', batch = next) {
    const id = String(ordinal).padStart(2, '0');
    return { id, revision: 'r1', title: text, before: text, after: text, status: 'pending', releaseStatus: 'review',
        sha256, bytes: gif.length, mediaKey: `aihankapps-hub/qa/timehut/${batch}/${id}-${sha256}.gif` };
}
const wireLength = request => Buffer.from(JSON.stringify(request), 'utf8').toString('base64').length;
beforeEach(() => { runRailway.mockReset(); runRailway.mockReturnValue({ value: success }); });

test('read 0 keeps the legacy envelope; selected reads forward batch without changing the cursor', async () => {
    await expect(operator.main(['read', '0'])).resolves.toEqual(success);
    await operator.main(['read', '123', next]);
    expect(requests()).toEqual([{ action: 'read', after: '0' }, { action: 'read', after: '123', batch: next }]);
    const read = jest.spyOn(qa, 'read').mockResolvedValue(success);
    await run(pool, { action: 'read', after: 0 });
    expect(read).toHaveBeenLastCalledWith(pool, { after: '0', limit: 500, summary: false });
    await run(pool, { action: 'read', after: '123', batch: next, limit: 2 });
    expect(read).toHaveBeenLastCalledWith(pool, { after: '123', batch: next, limit: 2, summary: false });
    await run(pool, { action: 'read', after: '124', summary: true });
    expect(read).toHaveBeenLastCalledWith(pool, { after: '124', limit: 500, summary: true });
});

test.each([null, '', 'timehut-batch00', 'timehut-batch000000', 'timehut-batch1', 'timehut-batch1234567', '../timehut-batch02', 2])('explicit invalid read batch is rejected before transport: %p', async batch => {
    await expect(operator.main(['read', '0', batch])).rejects.toThrow('QA_BATCH');
    expect(runRailway).not.toHaveBeenCalled();
});

test.each([legacy, next, 'timehut-batch000001', 'timehut-batch999999', undefined])('upload binds every original to its batch, defaulting only absent batch: %p', async batch => {
    input(uploads(batch));
    const url = 'https://synthetic.r2.cloudflarestorage.com/private?signature=synthetic';
    runRailway.mockReturnValue({ value: { success: true, media: { key: 'private', url } } });
    const send = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const answer = await operator.main(['upload', 'input.json']);
    expect(requests()).toEqual(uploads(batch).map(v => ({ action: 'prepare-media', batch: batch === undefined ? legacy : batch, item: v.item, sha256, size: gif.length })));
    expect(answer.receipts).toHaveLength(10);
    expect(answer.receipts.every(r => r.batch === (batch === undefined ? legacy : batch) && r.uploaded)).toBe(true);
    expect(send).toHaveBeenCalledTimes(10);
    expect(send.mock.calls[0][1]).toMatchObject({ method: 'PUT', body: gif, headers: { 'Content-Type': 'image/gif' } });
    expect(JSON.stringify([answer, stdout.mock.calls, stderr.mock.calls])).not.toMatch(/signature=|cloudflarestorage|private/);
});

test.each([null, '', false, 2, 'timehut-batch00', 'timehut-batch1234567'])('invalid explicit upload batch never silently becomes legacy: %p', async batch => {
    const list = uploads(next); list[9].batch = batch; input(list);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_BATCH');
    expect(runRailway).not.toHaveBeenCalled();
});

test('upload uses each entry batch rather than a file-wide or active batch', async () => {
    const list = uploads(next); delete list[0].batch; list[1].batch = 'timehut-batch03'; input(list);
    runRailway.mockReturnValue({ value: { success: true, media: { url: 'https://synthetic.r2.cloudflarestorage.com/x' } } });
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const answer = await operator.main(['upload', 'input.json']);
    const batches = [legacy, 'timehut-batch03', ...Array(8).fill(next)];
    expect(requests().map(r => r.batch)).toEqual(batches);
    expect(answer.receipts.map(r => r.batch)).toEqual(batches);
});

test.each([1, 12])('upload accepts %i batch/item entries including long canonical IDs and cross-batch repetition', async count => {
    const list = Array.from({ length: count }, (_, index) => {
        const batch = index % 2 ? legacy : next;
        return { batch, item: '1' + String(Math.floor(index / 2) + 1).repeat(42),
            path: 'original.gif', size: gif.length, sha256, app: 'timehut' };
    });
    input(list);
    runRailway.mockReturnValue({ value: { success: true, media: { url: CAPABILITY } } });
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const result = await operator.main(['upload', 'input.json']);
    expect(result.receipts.map(({ batch, item }) => ({ batch, item })))
        .toEqual(list.map(({ batch, item }) => ({ batch, item })));
    expect(requests()).toEqual(list.map(({ batch, item, size, sha256 }) => ({ action: 'prepare-media', batch, item, size, sha256 })));
    expect(fetch.mock.calls.every(([, options]) => options.redirect === 'error')).toBe(true);
});

test.each(['00', '1', '010', '01 ', '1e5', 12, null])('upload rejects a late noncanonical item before requesting any capability: %p', async item => {
    const list = uploads(next);
    list.at(-1).item = item;
    input(list);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_UPLOAD_LIST');
    expect(runRailway).not.toHaveBeenCalled();
});

test('upload rejects duplicate items in the same effective batch before transport', async () => {
    const first = uploads().at(0);
    input([first, { ...first, batch: legacy }]);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_UPLOAD_LIST');
    expect(runRailway).not.toHaveBeenCalled();
});

test('upload rejects another app even in the last entry', async () => {
    const list = uploads(next);
    list.at(-1).app = 'Timehut';
    input(list);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_APP');
    expect(runRailway).not.toHaveBeenCalled();
});

test('upload preserves list and changed-original guards before requesting a capability', async () => {
    input([]); await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_UPLOAD_LIST');
    fs.readFileSync.mockRestore();
    const list = uploads(next); list[0].sha256 = '0'.repeat(64); input(list);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_LOCAL_CHANGED');
    expect(runRailway).not.toHaveBeenCalled();
});

test.each(['http://synthetic.r2.cloudflarestorage.com/x', 'https://example.invalid/x'])('upload rejects a capability outside the HTTPS R2 origin: %s', async url => {
    input(uploads(next)); runRailway.mockReturnValue({ value: { success: true, media: { url } } });
    const send = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_UPLOAD_ORIGIN');
    expect(send).not.toHaveBeenCalled();
});

test('upload stops on HTTP failure without returning a capability', async () => {
    input(uploads(next)); runRailway.mockReturnValue({ value: { success: true, media: { url: 'https://synthetic.r2.cloudflarestorage.com/x' } } });
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 403 });
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow('QA_UPLOAD_HTTP_403');
    expect(runRailway).toHaveBeenCalledTimes(1);
});

test('upload does not propagate a failed transport message containing the private capability', async () => {
    input([uploads(next).at(0)]);
    runRailway.mockReturnValue({ value: { success: true, media: { url: CAPABILITY } } });
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error(CAPABILITY));
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(operator.main(['upload', 'input.json'])).rejects.toThrow(/^QA_UPLOAD_FAILED$/);
    expect(stderr).not.toHaveBeenCalled();
});

test('publish preserves the exact snapshot ID and archive payload through both bridges', async () => {
    const batch = { id: next, app: 'timehut', reviewState: 'archived', items: Array.from({ length: 12 }, (_, n) => card(n + 1)) };
    input(batch); await operator.main(['publish', 'input.json']);
    expect(requests()).toEqual([{ action: 'publish', batch }]);
    const publish = jest.spyOn(qa, 'publish').mockResolvedValue(success);
    await run(pool, requests()[0]); expect(publish).toHaveBeenCalledWith(pool, batch);
});

test('publish forwards a snapshot in its existing display order', async () => {
    const batch = { id: next, app: 'timehut', items: [card(2), card(1)] };
    input(batch);
    await operator.main(['publish', 'input.json']);
    expect(requests()).toEqual([{ action: 'publish', batch }]);
});

test('read-items sends a single page request and preserves the continuation metadata', async () => {
    const page = { success: true, batch: next, items: [{ id: '102' }], nextOffset: 102, hasMore: true, total: 200 };
    runRailway.mockReturnValue({ value: page });
    await expect(operator.main(['read-items', next])).resolves.toEqual(page);
    await expect(operator.main(['read-items', next, '101'])).resolves.toEqual(page);
    expect(requests()).toEqual([{ action: 'read-items', batch: next, offset: 0 }, { action: 'read-items', batch: next, offset: 101 }]);
});

test.each(['-1', '+1', '02', '', '1.0', '1e2', '9007199254740992'])('read-items rejects an invalid offset: %p', async offset => {
    await expect(operator.main(['read-items', next, offset])).rejects.toThrow('QA_ITEMS_OFFSET');
    expect(runRailway).not.toHaveBeenCalled();
});

test('read-items requires an explicit batch', async () => {
    await expect(operator.main(['read-items'])).rejects.toThrow('QA_BATCH');
    expect(runRailway).not.toHaveBeenCalled();
});

test('revise sends only the replacement card and exact previous revision in one request', async () => {
    const id = '900719925474099312345';
    const item = { ...card(id, '更新後的驗收證據'), revision: 'r2' };
    const value = { batch: next, previousRevision: 'r1', item };
    const receipt = { success: true, published: next, item: id, duplicate: false };
    input(value);
    runRailway.mockReturnValue({ value: receipt });
    await expect(operator.main(['revise', 'input.json'])).resolves.toEqual(receipt);
    expect(requests()).toEqual([{ action: 'revise', ...value }]);
    const revise = jest.spyOn(qa, 'revise').mockResolvedValue(receipt);
    await expect(run(pool, requests()[0])).resolves.toEqual(receipt);
    expect(revise).toHaveBeenCalledWith(pool, requests()[0]);
});

test.each([
    [{ batch: undefined }, 'QA_BATCH'],
    [{ previousRevision: undefined }, 'QA_REVISE_PREVIOUS'],
    [{ previousRevision: 'r1/r2' }, 'QA_REVISE_PREVIOUS'],
    [{ item: null }, 'QA_BATCH_ITEM'],
    [{ item: card('010') }, 'QA_BATCH_ITEM'],
    [{ item: card(102, 'Wrong batch', legacy) }, 'QA_BATCH_ITEM'],
    [{ item: { ...card(102), revision: '' } }, 'QA_BATCH_ITEM'],
    [{ previousRevision: 'r2' }, 'QA_REVISE'],
    [{ items: [] }, 'QA_REVISE_FIELDS']
])('revise rejects invalid input before transport: %p', async (overrides, error) => {
    input({ batch: next, previousRevision: 'r1', item: { ...card(102), revision: 'r2' }, ...overrides });
    await expect(operator.main(['revise', 'input.json'])).rejects.toThrow(error);
    expect(runRailway).not.toHaveBeenCalled();
});

test('revise surfaces a stale previous revision without retrying or publishing', async () => {
    input({ batch: next, previousRevision: 'r1', item: { ...card(102), revision: 'r2' } });
    runRailway.mockReturnValue({ value: { success: false, error: 'QA_REVISION_CONFLICT' } });
    await expect(operator.main(['revise', 'input.json'])).rejects.toThrow('QA_REVISION_CONFLICT');
    expect(runRailway).toHaveBeenCalledTimes(1);
});

test('append chunks a high-offset UTF-8 list below the actual base64 limit, with progress only on the final request', async () => {
    const value = { batch: next, offset: 96, items: Array.from({ length: 32 }, (_, n) => card(97 + n, '回憶🙂'.repeat(300))),
        progress: { phaseSummary: '完成本次檢查', coverage: { ios: 42 }, coverageNote: '私有', updatedAt: '2026-12-03T00:00:00.000Z' } };
    input(value);
    await expect(operator.main(['append', 'input.json'])).resolves.toEqual(success);
    const calls = requests();
    expect(calls.length).toBeGreaterThan(2);
    expect(calls.flatMap(c => c.items)).toEqual(value.items);
    let offset = value.offset;
    for (const [index, request] of calls.entries()) {
        expect(request).toMatchObject({ action: 'append', batch: value.batch, offset });
        expect(wireLength(request)).toBeLessThan(60 * 1024);
        expect(request.progress).toEqual(index === calls.length - 1 ? value.progress : undefined);
        offset += request.items.length;
    }
    expect(offset).toBe(128);
});

test('append preserves the full list when progress fits only in a final zero-item request', async () => {
    const value = { batch: next, offset: 9, items: [card(10, '字'.repeat(1700))],
        progress: { coverageNote: '碼'.repeat(11000) } };
    input(value);
    await operator.main(['append', 'input.json']);
    expect(requests()).toEqual([
        { action: 'append', batch: next, offset: 9, items: value.items },
        { action: 'append', batch: next, offset: 10, items: [], progress: value.progress }
    ]);
    expect(requests().every(r => wireLength(r) < 60 * 1024)).toBe(true);
});

test('append accepts the last smaller base64 envelope and rejects one at the cap', async () => {
    const value = { batch: next, offset: 0, items: [{ ...card(1), evidence: '' }] };
    const encodedBytes = Buffer.byteLength(JSON.stringify({ action: 'append', ...value }));
    value.items[0].evidence = 'x'.repeat((60 * 1024 / 4 - 1) * 3 - encodedBytes);
    input(value);
    await expect(operator.main(['append', 'input.json'])).resolves.toEqual(success);
    expect(wireLength(requests()[0])).toBe(60 * 1024 - 4);

    value.items[0].evidence += 'x';
    runRailway.mockClear();
    expect(wireLength({ action: 'append', ...value })).toBe(60 * 1024);
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('REQUEST_TOO_LARGE');
    expect(runRailway).not.toHaveBeenCalled();
});

test('progress-only append forwards the exact batch and offset', async () => {
    const value = { batch: next, offset: 112, items: [], progress: { phaseSummary: 'Synthetic progress' } };
    input(value);
    await operator.main(['append', 'input.json']);
    expect(requests()).toEqual([{ action: 'append', ...value }]);
});

test.each([undefined, { phaseSummary: 'Synthetic completion' }])('archive forwards one exact empty append with optional progress: %p', async progress => {
    const reviewedCards = Array.from({ length: 112 }, (_, n) => card(n + 1));
    const value = { batch: next, offset: reviewedCards.length, items: [], archive: cardFingerprint(reviewedCards) };
    if (progress !== undefined) value.progress = progress;
    input(value);
    await expect(operator.main(['append', 'input.json'])).resolves.toEqual(success);
    expect(requests()).toEqual([{ action: 'append', ...value }]);
    const append = jest.spyOn(qa, 'append').mockResolvedValue(success);
    await expect(run(pool, requests()[0])).resolves.toEqual(success);
    expect(append).toHaveBeenCalledWith(pool, requests()[0]);
});

test.each([true, false, null, 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64)])('archive rejects an invalid fingerprint: %p', async archive => {
    input({ batch: next, offset: 12, items: [], archive });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_APPEND_ARCHIVE');
    expect(runRailway).not.toHaveBeenCalled();
});

test('archive rejects nonempty items before transport', async () => {
    input({ batch: next, offset: 12, items: [card(13)], archive: 'a'.repeat(64) });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_APPEND_ARCHIVE');
    expect(runRailway).not.toHaveBeenCalled();
});

test('append rejects unknown input fields before transport', async () => {
    input({ batch: next, offset: 12, items: [card(13)], action: 'publish' });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_APPEND_FIELDS');
    expect(runRailway).not.toHaveBeenCalled();
});

test.each([
    [9, '10', {}], [9, '10', { phaseSummary: 'phase', items: [] }], [9, '010', undefined],
    [9, '10', { coverage: [] }], [9, '10', { updatedAt: 123 }],
    [9, '11', undefined], [-1, '01', undefined], [0.5, '01', undefined], ['9', '10', undefined],
    [Number.MAX_SAFE_INTEGER, '10', undefined]
])('append rejects invalid offset, sequence or progress before transport: %p / %p / %p', async (offset, id, progress) => {
    input({ batch: next, offset, items: [{ ...card(10), id }], progress });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow();
    expect(runRailway).not.toHaveBeenCalled();
});

test('append rejects a duplicate or cross-batch media identity late in a multi-request input', async () => {
    const items = Array.from({ length: 16 }, (_, n) => card(n + 1, '字'.repeat(400)));
    input({ batch: next, offset: 0, items: [...items, card(16)] });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_ITEM_SEQUENCE');
    fs.readFileSync.mockRestore();
    input({ batch: next, offset: 0, items: [...items, card(17, 'Wrong album batch', legacy)] });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_BATCH_ITEM');
    expect(runRailway).not.toHaveBeenCalled();
});

test('append validates oversized later cards or progress before sending earlier slices', async () => {
    const first = card(1, '字'.repeat(900));
    input({ batch: next, offset: 0, items: [first, { ...card(2), evidence: '字'.repeat(16000) }] });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('REQUEST_TOO_LARGE');
    fs.readFileSync.mockRestore();
    input({ batch: next, offset: 0, items: [first], progress: { coverageNote: '字'.repeat(16000) } });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('REQUEST_TOO_LARGE');
    expect(runRailway).not.toHaveBeenCalled();
});

test.each([{ revision: '' }, { bytes: -1 }])('append validates later card identity fields before transport: %p', async invalid => {
    const items = Array.from({ length: 12 }, (_, n) => card(n + 1, '字'.repeat(650)));
    input({ batch: next, offset: 0, items: [...items, { ...card(13), ...invalid }] });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_BATCH_ITEM');
    expect(runRailway).not.toHaveBeenCalled();
});

test('append rejects empty intake without progress', async () => {
    input({ batch: next, offset: 12, items: [] });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_APPEND_EMPTY');
    expect(runRailway).not.toHaveBeenCalled();
});

test('rerunning append after a committed slice loses its receipt replays the same offsets without duplicating cards', async () => {
    const value = { batch: next, offset: 10, items: Array.from({ length: 22 }, (_, n) => card(11 + n, '字'.repeat(650))),
        progress: { phaseSummary: 'Synthetic completion' } };
    const stored = Array.from({ length: value.offset }, (_, n) => card(n + 1));
    let committedProgress;
    input(value);
    runRailway.mockImplementation((_target, payload) => {
        const request = JSON.parse(payload);
        const overlap = Math.min(request.items.length, stored.length - request.offset);
        expect(overlap).toBeGreaterThanOrEqual(0);
        expect(stored.slice(request.offset, request.offset + overlap)).toEqual(request.items.slice(0, overlap));
        stored.push(...request.items.slice(overlap));
        if (request.progress) committedProgress = request.progress;
        if (runRailway.mock.calls.length === 2) throw new Error('QA_REMOTE_INTERRUPTED');
        return { value: { success: true, nextOffset: stored.length } };
    });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_REMOTE_INTERRUPTED');
    const interrupted = requests();
    expect(interrupted).toHaveLength(2);
    expect(committedProgress).toBeUndefined();
    await expect(operator.main(['append', 'input.json'])).resolves.toEqual({ success: true, nextOffset: 32 });
    expect(requests().slice(2, 4)).toEqual(interrupted);
    expect(stored.slice(value.offset)).toEqual(value.items);
    expect(committedProgress).toEqual(value.progress);
});

test('append surfaces a stale-prefix conflict and does not send the remaining slices', async () => {
    input({ batch: next, offset: 5, items: Array.from({ length: 10 }, (_, n) => card(n + 6, '字'.repeat(1000))) });
    runRailway.mockReturnValue({ value: { success: false, error: 'QA_EXTENSION_CONFLICT' } });
    await expect(operator.main(['append', 'input.json'])).rejects.toThrow('QA_EXTENSION_CONFLICT');
    expect(runRailway).toHaveBeenCalledTimes(1);
});

test.each([undefined, next])('results preserve optional batch and exact globally unique key: %p', async batch => {
    const value = { key: 'batch02-fix-01', item: '01', commentId: '123', body: 'Synthetic result', ...(batch === undefined ? {} : { batch }) };
    input(value); await operator.main(['result', 'input.json']);
    expect(requests()).toEqual([{ ...value, action: 'result' }]);
    const result = jest.spyOn(qa, 'result').mockResolvedValue(success);
    await run(pool, requests()[0]); expect(result).toHaveBeenCalledWith(pool, { ...value, action: 'result' });
});

test('container prepare-media preserves batch and returns capabilities only to the bridge', async () => {
    const value = { action: 'prepare-media', batch: next, item: '01', sha256, size: gif.length };
    const media = { key: 'synthetic', url: 'https://synthetic.invalid/signed' };
    const prepare = jest.spyOn(qa, 'prepareMedia').mockResolvedValue(media);
    await expect(run(pool, value)).resolves.toEqual({ success: true, media });
    expect(prepare).toHaveBeenCalledWith(value);
});

test('backend batch conflicts propagate unchanged through the operator', async () => {
    input({ id: next, app: 'timehut', items: [card(1)] }); runRailway.mockReturnValue({ value: { success: false, error: 'QA_ACTIVE_BATCH_CONFLICT' } });
    await expect(operator.main(['publish', 'input.json'])).rejects.toThrow('QA_ACTIVE_BATCH_CONFLICT');
    expect(pool.query).not.toHaveBeenCalled();
});

test('updates paginates ALL batches and retains active/cleared direct replies and checkpoint semantics', () => {
    const active = 'human-timehut-qa-review-batch02', closed = 'human-timehut-qa-review-batch01';
    const checkpoint = { batch: next, lastFetchedCursor: '4', lastFullyHandledCursor: '3' };
    const before = JSON.stringify(checkpoint);
    const qaRead = jest.fn()
        .mockReturnValueOnce({ success: true, batch: { id: next, reviewState: 'active' }, comments: [{ id: '5', batch: legacy }], nextCursor: '5', hasMore: true })
        .mockReturnValueOnce({ success: true, batch: { id: next, reviewState: 'active' }, comments: [{ id: '6', batch: next }], nextCursor: '6', hasMore: false });
    const answer = operator.collectUpdates(checkpoint, { qaRead, alertsRead: () => ({ alerts: [{ id: active, ack: { at: 20, planAt: 21, plan: 'Active reply' } }], acks: [{ id: closed, at: 10, planAt: 11, plan: 'Closed reply' }] }) });
    expect(qaRead.mock.calls.map(c => c[0])).toEqual([{ action: 'read', after: '4', summary: true }, { action: 'read', after: '5', summary: true }]);
    expect(answer.comments.map(c => [c.id, c.batch])).toEqual([['5', legacy], ['6', next]]);
    expect(answer.alertResponses).toEqual(expect.arrayContaining([expect.objectContaining({ id: active, active: true, plan: 'Active reply' }), expect.objectContaining({ id: closed, active: false, plan: 'Closed reply' })]));
    expect(answer.nextCursor).toBe('6'); expect(answer.batchState).toBe('active');
    expect(JSON.stringify(checkpoint)).toBe(before);
});

const ref = n => 'human-timehut-qa-review-' + String(n).padStart(4, '0');
const commentPage = { success: true, batch: null, comments: [], nextCursor: '0', hasMore: false };
function snapshotTransport(snapshot, pages) {
    runRailway.mockImplementation((_target, payload) => {
        if (payload === undefined) return { value: snapshot };
        const request = JSON.parse(payload);
        if (request.action !== 'alert-replies') throw new Error('UNEXPECTED_ACTION');
        return { value: pages(request) };
    });
}

test('supplement pages over 500 old acknowledgements and finds a late changed plan on a closed review', () => {
    const now = 2000000000000, oldAt = now - 90 * 86400000;
    const acks = Array.from({ length: 502 }, (_, n) => ({ id: ref(n), at: oldAt, planAt: n === 501 ? now : oldAt, plan: n === 501 ? 'Late changed closed plan' : 'Current plan ' + n, title: 'Synthetic', triage: null, answered: false }));
    const snapshot = { success: true, computedAt: now - 1, alerts: [{ id: ref(0), severity: 'high', ack: { at: oldAt, planAt: oldAt, plan: 'Stale active plan' } }],
        acks: [{ id: ref(0), at: oldAt, planAt: oldAt, plan: 'Stale active plan', extra: 'retained' }, { id: 'other-app', plan: 'Unrelated' }] };
    const observed = [];
    snapshotTransport(snapshot, request => {
        observed.push(request);
        const start = request.after === '' ? 0 : Number(request.after.slice(-4)) + 1;
        const rows = acks.slice(start, start + request.limit);
        return { success: true, acks: rows, nextCursor: rows.at(-1).id, hasMore: rows.length === request.limit };
    });
    const cp = { lastFetchedCursor: '0', lastFullyHandledCursor: '0', alertReplies: { [ref(501)]: { signature: 'previous-plan-signature', status: 'DONE' } } };
    const before = JSON.stringify(cp), original = JSON.stringify(snapshot);
    const answer = operator.collectUpdates(cp, { qaRead: () => commentPage });
    expect(observed).toEqual(['', ref(99), ref(199), ref(299), ref(399), ref(499)].map(after => ({ action: 'alert-replies', after, limit: 100 })));
    expect(answer.alertReplySource).toEqual({ mode: 'timehut-paginated', complete: true, pages: 6 });
    expect(answer.alertResponses).toHaveLength(502);
    expect(answer.alertResponses).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: ref(0), active: true, plan: 'Current plan 0' }),
        expect.objectContaining({ id: ref(501), active: false, at: oldAt, planAt: now, plan: 'Late changed closed plan', answered: false })
    ]));
    expect(JSON.stringify(cp)).toBe(before); expect(JSON.stringify(snapshot)).toBe(original);
    const merged = operator.alertSnapshot();
    expect(merged.acks.find(a => a.id === ref(0))).toMatchObject({ extra: 'retained', plan: 'Current plan 0' });
    expect(merged.acks.find(a => a.id === 'other-app')).toEqual(snapshot.acks[1]);
    expect(merged.alerts[0]).toMatchObject({ id: ref(0), severity: 'high', ack: { plan: 'Current plan 0' } });
});

test('completed supplement is authoritative for removed ack facts without removing an active warning', () => {
    const snapshot = { success: true, alerts: [{ id: ref(1), triage: { state: 'human' }, ack: { at: 1, plan: 'Removed plan' } }], acks: [{ id: ref(1), at: 1, plan: 'Removed plan' }] };
    snapshotTransport(snapshot, () => ({ success: true, acks: [], nextCursor: '', hasMore: false }));
    const merged = operator.alertSnapshot();
    expect(merged.alerts[0]).toMatchObject({ id: ref(1), ack: null, triage: { state: 'human' } });
    expect(merged.acks).toEqual([]);
    const answer = operator.collectUpdates({}, { qaRead: () => commentPage });
    expect(answer.alertResponses).toEqual([]);
    expect(answer.alertStates).toEqual([expect.objectContaining({ id: ref(1), active: true, confirmed: false })]);
});

test('supplement bounds long UTF-8 plans and notes below the transport stdout buffer per page', () => {
    snapshotTransport({ success: true }, request => {
        expect(request.limit).toBe(100);
        const rows = request.after === '' ? Array.from({ length: request.limit }, (_, n) => ({ id: ref(n), at: 1, planAt: 2, title: '題'.repeat(200), plan: '策'.repeat(1000), triage: { state: 'done', note: '註'.repeat(1000), at: 3 }, answered: true })) : [];
        const page = { success: true, acks: rows, nextCursor: rows.length ? rows.at(-1).id : request.after, hasMore: rows.length === request.limit };
        expect(Buffer.byteLength('GIFT_RESULT ' + JSON.stringify(page))).toBeLessThan(1024 * 1024);
        return page;
    });
    expect(operator.alertSnapshot().acks).toHaveLength(100);
});

test('current production unknown action keeps the legacy snapshot and discloses incomplete late-reply coverage', () => {
    const snapshot = { success: true, alerts: [{ id: ref(1), ack: { at: 1, plan: 'Legacy active reply' } }], acks: [{ id: ref(2), at: 2, plan: 'Legacy closed reply' }] };
    snapshotTransport(snapshot, () => ({ success: false, error: 'QA_ACTION' }));
    const answer = operator.collectUpdates({}, { qaRead: () => commentPage });
    expect(answer.alertReplySource).toEqual({ mode: 'legacy-alerts', complete: false, reason: 'QA_ACTION' });
    expect(answer.alertResponses).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: ref(1), active: true, plan: 'Legacy active reply' }),
        expect.objectContaining({ id: ref(2), active: false, plan: 'Legacy closed reply' })
    ]));
});

test.each(['QA_ALERT_CURSOR', 'QA_OPERATOR_FAILED', 'QA_REMOTE_FAILED', 'DB_UNAVAILABLE'])('supplement error propagates without pretending legacy coverage: %s', error => {
    snapshotTransport({ success: true, alerts: [], acks: [] }, () => ({ success: false, error }));
    const qaRead = jest.fn();
    expect(() => operator.collectUpdates({}, { qaRead })).toThrow(error);
    expect(qaRead).not.toHaveBeenCalled();
});

test('failure after a successful page aborts rather than returning partial acknowledgement history', () => {
    snapshotTransport({ success: true, alerts: [], acks: [] }, request => request.after === ''
        ? { success: true, acks: [{ id: ref(1), at: 1 }], nextCursor: ref(1), hasMore: true }
        : { success: false, error: 'QA_OPERATOR_FAILED' });
    expect(() => operator.alertSnapshot()).toThrow('QA_OPERATOR_FAILED');
});

test('repeated reply cursor is detected before polling another page', () => {
    snapshotTransport({ success: true, alerts: [], acks: [] }, () => ({ success: true, acks: [{ id: ref(1) }], nextCursor: ref(1), hasMore: true }));
    expect(() => operator.alertSnapshot()).toThrow('QA_ALERT_CURSOR_STALLED');
    expect(runRailway).toHaveBeenCalledTimes(3);
});

test('empty unfinished page cannot stall the reply scan', () => {
    snapshotTransport({ success: true }, () => ({ success: true, acks: [], nextCursor: '', hasMore: true }));
    expect(() => operator.alertSnapshot()).toThrow('QA_ALERT_CURSOR_STALLED');
});

test.each([
    { acks: null, nextCursor: '', hasMore: false },
    { acks: [{ id: 'other-app' }], nextCursor: 'other-app', hasMore: false },
    { acks: [{ id: ref(1) }], nextCursor: ref(2), hasMore: false },
    { acks: [], nextCursor: '', hasMore: 'true' }
])('malformed supplement page fails closed: %p', page => {
    snapshotTransport({ success: true }, () => ({ success: true, ...page }));
    expect(() => operator.alertSnapshot()).toThrow('QA_ALERT_REPLY_PAGE');
});

test('failed global alert snapshot does not trigger a supplement or a degraded success', () => {
    runRailway.mockReturnValue({ value: { success: false, error: 'ALERTS_FAILED' } });
    expect(() => operator.alertSnapshot()).toThrow('QA_ALERTS_FAILED');
    expect(runRailway).toHaveBeenCalledTimes(1);
});

test.each([{}, { after: ref(2), limit: 2 }, { after: null, limit: 0 }])('container alert-replies forwards explicit values and only defaults omissions: %p', options => {
    const answer = { success: true, acks: [], nextCursor: '', hasMore: false };
    const read = jest.spyOn(qa, 'alertReplies').mockResolvedValue(answer);
    return run(pool, { action: 'alert-replies', ...options }).then(value => {
        expect(value).toEqual(answer);
        expect(read).toHaveBeenCalledWith(pool, { after: options.after === undefined ? '' : options.after, limit: options.limit === undefined ? 500 : options.limit });
        expect(pool.query).not.toHaveBeenCalled();
    });
});
