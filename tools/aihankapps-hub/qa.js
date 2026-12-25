#!/usr/bin/env node
'use strict';
// Private operator bridge. Upload URLs and cloud credentials never enter logs.
const fs = require('fs');
const crypto = require('crypto');
const { runRailway } = require('../aihankapps-gifts/lib/adapters/transport');
const { HUB, containerScript } = require('./triage');
const { validItem, itemId } = require('../../backend/aihankapps-hub-qa-scope');
const APP = 'timehut';
const LEGACY_BATCH = 'timehut-batch01';
const SHA = /^[a-f0-9]{64}$/;
const REVISION = /^[a-zA-Z0-9._-]{1,80}$/;
const MAX_GIF_BYTES = 20 * 1024 * 1024;
const CARD_TEXT_FIELDS = ['title', 'before', 'after', 'status', 'releaseStatus'];
// Match the base64 argument budget in triage.containerScript.
const APPEND_ARG_LIMIT = 60 * 1024;
const APPEND_FIELDS = new Set(['batch', 'offset', 'items', 'progress', 'archive']);
const REVISE_FIELDS = new Set(['batch', 'previousRevision', 'item']);
const PROGRESS_FIELDS = new Set(['phaseSummary', 'coverage', 'coverageNote', 'updatedAt']);
// Long UTF-8 plans plus triage notes must fit the shared transport's stdout
// buffer. Bound each RPC, not the total family history scanned.
const ALERT_REPLY_PAGE = 100;
const ownAlert = id => typeof id === 'string' && /^human-timehut-qa-review-/.test(id);
function batchId(value) {
    if (value === undefined) return LEGACY_BATCH;
    if (typeof value !== 'string' || !/^timehut-batch[0-9]{2,6}$/.test(value) || Number(value.slice('timehut-batch'.length)) <= 0) throw new Error('QA_BATCH');
    return value;
}
function remote(request) {
    const r = runRailway(HUB, containerScript('aihankapps-hub-qa.js', request), { timeoutMs: 60000 });
    if (!r.value || !r.value.success) throw new Error(r.value && r.value.error || 'QA_REMOTE_FAILED');
    return r.value;
}
function explicitBatch(value) {
    if (value === undefined) throw new Error('QA_BATCH');
    return batchId(value);
}
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
function validateCard(batch, item) {
    if (!isRecord(item) || !validItem(item.id) || typeof item.revision !== 'string' || !REVISION.test(item.revision)
        || !Number.isInteger(item.bytes) || item.bytes < 14 || item.bytes > MAX_GIF_BYTES
        || typeof item.sha256 !== 'string' || !SHA.test(item.sha256)
        || item.mediaKey !== `aihankapps-hub/qa/${APP}/${batch}/${item.id}-${item.sha256}.gif`) {
        throw new Error('QA_BATCH_ITEM');
    }
    if (CARD_TEXT_FIELDS.some(key => typeof item[key] !== 'string' || !item[key] || item[key].length > 2000)) {
        throw new Error('QA_BATCH_TEXT');
    }
}
function validateSequence(batch, offset, items) {
    if (!Array.isArray(items) || !Number.isSafeInteger(offset + items.length)) throw new Error('QA_BATCH_ITEMS');
    for (const [index, item] of items.entries()) {
        if (!isRecord(item) || !validItem(item.id) || item.id !== itemId(offset + index + 1)) {
            throw new Error('QA_ITEM_SEQUENCE');
        }
        validateCard(batch, item);
    }
}
function validProgress(progress) {
    return isRecord(progress) && Object.keys(progress).length > 0
        && Object.keys(progress).every(key => PROGRESS_FIELDS.has(key))
        && (progress.phaseSummary === undefined || (typeof progress.phaseSummary === 'string' && progress.phaseSummary.length <= 3000))
        && (progress.coverage === undefined || isRecord(progress.coverage))
        && (progress.coverageNote === undefined || typeof progress.coverageNote === 'string')
        && (progress.updatedAt === undefined || typeof progress.updatedAt === 'string');
}
function appendRequests(value) {
    if (!isRecord(value) || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error('QA_APPEND_OFFSET');
    if (Object.keys(value).some(key => !APPEND_FIELDS.has(key))) throw new Error('QA_APPEND_FIELDS');
    const { offset, items, progress, archive } = value;
    const batch = explicitBatch(value.batch);
    validateSequence(batch, offset, items);
    if (progress !== undefined && !validProgress(progress)) throw new Error('QA_APPEND_PROGRESS');
    // For archive, supply items: [], the reviewed count as offset, and
    // cardFingerprint(reviewedCards) from backend/aihankapps-hub-qa-scope.js.
    if (archive !== undefined && (items.length || typeof archive !== 'string' || !SHA.test(archive))) {
        throw new Error('QA_APPEND_ARCHIVE');
    }
    if (!items.length && progress === undefined && archive === undefined) throw new Error('QA_APPEND_EMPTY');

    const fits = size => 4 * Math.ceil(size / 3) < APPEND_ARG_LIMIT;
    const bytes = value => Buffer.byteLength(JSON.stringify(value));
    const slice = offset => ({ action: 'append', batch, offset, items: [] });
    const requests = [];
    let current = slice(offset);
    if (archive !== undefined) current.archive = archive;
    let size = bytes(current);
    for (const card of items) {
        const cardSize = bytes(card);
        if (current.items.length && !fits(size + 1 + cardSize)) {
            requests.push(current);
            current = slice(current.offset + current.items.length);
            size = bytes(current);
        }
        size += cardSize + (current.items.length ? 1 : 0);
        if (!fits(size)) throw new Error('REQUEST_TOO_LARGE');
        current.items.push(card);
    }
    if (progress !== undefined) {
        if (!fits(bytes({ ...current, progress })) && current.items.length) {
            requests.push(current);
            current = slice(current.offset + current.items.length);
        }
        current.progress = progress;
        if (!fits(bytes(current))) throw new Error('REQUEST_TOO_LARGE');
    }
    requests.push(current);
    return requests;
}
function append(value) {
    // Plan everything before transport. Repeat the same file after interruption
    // to reuse the exact offsets and slices expected by server-side replay.
    let result;
    for (const request of appendRequests(value)) result = remote(request);
    return result;
}
function revise(value) {
    if (!isRecord(value) || Object.keys(value).some(key => !REVISE_FIELDS.has(key))) throw new Error('QA_REVISE_FIELDS');
    const batch = explicitBatch(value.batch);
    const { previousRevision, item } = value;
    if (typeof previousRevision !== 'string' || !REVISION.test(previousRevision)) throw new Error('QA_REVISE_PREVIOUS');
    validateCard(batch, item);
    if (item.revision === previousRevision) throw new Error('QA_REVISE');
    // Upload a changed GIF first via the standard upload manifest. Its
    // batch, item, sha256 and size must match this card's media identity.
    return remote({ action: 'revise', batch, previousRevision, item });
}
function uploadEntries(value) {
    if (!Array.isArray(value) || !value.length) throw new Error('QA_UPLOAD_LIST');
    const seen = new Set();
    return value.map(entry => {
        if (!isRecord(entry) || !validItem(entry.item) || typeof entry.path !== 'string' || !entry.path
            || !Number.isSafeInteger(entry.size) || entry.size < 14 || entry.size > MAX_GIF_BYTES
            || typeof entry.sha256 !== 'string' || !SHA.test(entry.sha256)) throw new Error('QA_UPLOAD_LIST');
        if (entry.app !== undefined && entry.app !== APP) throw new Error('QA_APP');
        const batch = batchId(entry.batch);
        const identity = batch + '/' + entry.item;
        if (seen.has(identity)) throw new Error('QA_UPLOAD_LIST');
        seen.add(identity);
        return { ...entry, batch };
    });
}
function alertSnapshot() {
    // The alerts script re-reads what keeps failing for up to 90 s before it reports it (2026-12-15), like triage.js and
    // the collector: give it their 240 s.
    const r = runRailway(HUB, containerScript('aihankapps-hub-alerts.js'), { timeoutMs: 240000 });
    if (!r.value || !r.value.success) throw new Error('QA_ALERTS_FAILED');
    const answer = r.value, replies = new Map(), seen = new Set(['']);
    let cursor = '', pages = 0, page;
    do {
        try { page = remote({ action: 'alert-replies', after: cursor, limit: ALERT_REPLY_PAGE }); }
        catch (e) {
            // Only an old deployment's unknown action permits a degraded read.
            // Never disguise a failed/partial database scan as complete history.
            if (e.message !== 'QA_ACTION') throw e;
            return { ...answer, alertReplySource: { mode: 'legacy-alerts', complete: false, reason: 'QA_ACTION' } };
        }
        if (!Array.isArray(page.acks) || page.acks.length > ALERT_REPLY_PAGE || typeof page.hasMore !== 'boolean' || typeof page.nextCursor !== 'string' || page.nextCursor.length > 200
            || page.acks.some(a => !a || !ownAlert(a.id) || a.id.length > 200)
            || (page.acks.length && page.nextCursor !== page.acks[page.acks.length - 1].id)) throw new Error('QA_ALERT_REPLY_PAGE');
        const next = page.nextCursor;
        if (page.hasMore && (!page.acks.length || seen.has(next))) throw new Error('QA_ALERT_CURSOR_STALLED');
        for (const ack of page.acks) replies.set(ack.id, ack);
        seen.add(next); cursor = next; pages++;
    } while (page.hasMore);
    const active = new Set((answer.alerts || []).map(a => a.id));
    const previous = new Map((answer.acks || []).map(a => [a.id, a]));
    return { ...answer,
        // The completed family scan owns ack facts, including removal. Otherwise
        // an older active-warning snapshot could resurrect a deleted/stale plan.
        alerts: (answer.alerts || []).map(a => ownAlert(a.id) ? { ...a, ack: replies.get(a.id) || null } : a),
        acks: [...(answer.acks || []).filter(a => !ownAlert(a.id)), ...[...replies.values()].map(a => ({ ...previous.get(a.id), ...a, active: active.has(a.id) }))],
        alertReplySource: { mode: 'timehut-paginated', complete: true, pages } };
}
// Read both active AND cleared alerts' confirmations. Hank normally replies
// directly to the warning, so watching only the per-item comments loses work.
function collectUpdates(checkpoint = {}, { qaRead = remote, alertsRead = alertSnapshot } = {}) {
    const answer = alertsRead();
    const own = ownAlert;
    const alerts = (answer.alerts || []).filter(a => own(a.id));
    const byId = new Map(alerts.map(a => [a.id, a]));
    const acks = new Map((answer.acks || []).filter(a => own(a.id)).map(a => [a.id, a]));
    for (const a of alerts) if (a.ack && !acks.has(a.id)) acks.set(a.id, { id: a.id, ...a.ack, active: true });
    const responses = [], states = [];
    for (const [id, a] of acks) {
        const signature = crypto.createHash('sha256').update(JSON.stringify([a.at || 0, a.planAt || 0, a.plan || ''])).digest('hex');
        const previous = (checkpoint.alertReplies || {})[id];
        if (!previous || previous.signature !== signature) responses.push({ id, signature, kind: a.plan ? 'plan' : 'confirmation_only', at: a.at || null, planAt: a.planAt || null, plan: a.plan || null, active: byId.has(id), answered: a.answered === true });
        else if (previous.status === 'IN_PROGRESS') responses.push({ id, signature, kind: 'resume_processing', at: a.at || null, planAt: a.planAt || null, plan: a.plan || null, active: byId.has(id), answered: a.answered === true });
    }
    const known = Object.keys(checkpoint.alertStates || {}).filter(own);
    if (own(checkpoint.warningRef)) known.push(checkpoint.warningRef);
    for (const id of new Set([...byId.keys(), ...acks.keys(), ...known])) {
        const a = byId.get(id), ack = acks.get(id);
        const state = { id, active: !!a, state: (a && a.triage && a.triage.state) || (ack && ack.triage && ack.triage.state) || null, confirmed: !!ack, at: ack && ack.at || null, planAt: ack && ack.planAt || null };
        state.signature = crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
        state.changed = !checkpoint.alertStates || !checkpoint.alertStates[id] || checkpoint.alertStates[id].signature !== state.signature;
        states.push(state);
    }
    let cursor = String(checkpoint.lastFetchedCursor || '0'), page;
    const comments = [];
    do {
        // Deliberately unfiltered: the global cursor must cover archived batches
        // too, even when the checkpoint contains a selected batch for display.
        page = qaRead({ action: 'read', after: cursor, summary: true });
        comments.push(...page.comments);
        const next = String(page.nextCursor);
        if (page.hasMore && BigInt(next) <= BigInt(cursor)) throw new Error('QA_CURSOR_STALLED');
        cursor = next;
    } while (page.hasMore);
    // Reader never advances handled cursors or marks a plan answered. The agent
    // first saves the full private response, acts, then records the receipt.
    return { success: true, observedAt: new Date().toISOString(), alertResponses: responses, alertStates: states, comments, nextCursor: cursor, batchState: page.batch && page.batch.reviewState || 'active',
        ...(answer.alertReplySource ? { alertReplySource: answer.alertReplySource } : {}) };
}
async function main(argv = process.argv.slice(2)) {
    const [action, file, selectedBatch] = argv;
    if (action === 'read') return remote({ action, after: file || '0', ...(selectedBatch === undefined ? {} : { batch: batchId(selectedBatch) }) });
    if (action === 'read-items') {
        const batch = explicitBatch(file);
        const offset = selectedBatch === undefined ? '0' : selectedBatch;
        if (typeof offset !== 'string' || !/^(0|[1-9]\d*)$/.test(offset) || !Number.isSafeInteger(Number(offset))) throw new Error('QA_ITEMS_OFFSET');
        return remote({ action, batch, offset: Number(offset) });
    }
    if (action === 'updates') return collectUpdates(file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
    if (!['upload', 'publish', 'append', 'revise', 'result'].includes(action) || !file) throw new Error('Usage: qa.js upload FILES.json | publish BATCH.json | append ITEMS.json | revise FILE.json | read AFTER_ID [BATCH_ID] | read-items BATCH_ID [OFFSET] | updates [CHECKPOINT.json] | result RESULT.json');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (action === 'publish') return remote({ action, batch: value });
    if (action === 'append') return append(value);
    if (action === 'revise') return revise(value);
    if (action === 'result') return remote({ ...value, action });
    const receipts = [];
    for (const v of uploadEntries(value)) {
        const { batch } = v;
        const bytes = fs.readFileSync(v.path);
        if (!/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')) || bytes.length !== v.size || crypto.createHash('sha256').update(bytes).digest('hex') !== v.sha256) throw new Error('QA_LOCAL_CHANGED');
        const answer = remote({ action: 'prepare-media', batch, item: v.item, sha256: v.sha256, size: bytes.length });
        let url;
        try {
            url = new URL(answer.media.url);
        } catch (_) {
            throw new Error('QA_UPLOAD_ORIGIN');
        }
        if (url.protocol !== 'https:' || !url.hostname.endsWith('.r2.cloudflarestorage.com')
            || url.username || url.password || url.port) throw new Error('QA_UPLOAD_ORIGIN');
        let sent;
        try {
            sent = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/gif' }, body: bytes, redirect: 'error', signal: AbortSignal.timeout(60000) });
        } catch (_) {
            throw new Error('QA_UPLOAD_FAILED');
        }
        if (!sent.ok) throw new Error('QA_UPLOAD_HTTP_' + sent.status);
        receipts.push({ batch, item: v.item, sha256: v.sha256, bytes: bytes.length, uploaded: true });
        process.stderr.write('Uploaded GIF ' + v.item + '\n');
    }
    return { success: true, receipts, note: 'Upload only; publish verifies every cloud GIF against the declared original before exposing the review.' };
}
if (require.main === module) main().then(v => process.stdout.write(JSON.stringify(v) + '\n')).catch(e => { process.stderr.write(JSON.stringify({ success: false, error: /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'QA_OPERATOR_FAILED' }) + '\n'); process.exitCode = 1; });
module.exports = { main, remote, collectUpdates, alertSnapshot };
