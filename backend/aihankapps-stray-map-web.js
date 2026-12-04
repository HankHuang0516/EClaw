'use strict';

// Public, read-only bridge for the fixed Stray Map endpoint. Never forward
// cookies, authorization, arbitrary URLs or redirects to the upstream.
const express = require('express');
const UPSTREAM = 'https://api-production-8bc1.up.railway.app/external-intake/v1/photo-cards';
const FACILITY_UPSTREAM = 'https://api-production-8bc1.up.railway.app/external-intake/v1/facility-map';
const ID = /^photo_[a-f0-9]{32}$/;
const DECIMAL = /^-?(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/;
const MAX_BYTES = 2 * 1024 * 1024;
const PAGE_LIMIT = 200;

function createRouter({ fetchImpl = globalThis.fetch } = {}) {
    const router = express.Router();
    router.get('/facility-map', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const q = req.query, allowed = new Set(['west', 'south', 'east', 'north', 'limit', 'cursor']);
        if (Object.keys(q).some(key => !allowed.has(key) || typeof q[key] !== 'string') ||
            !['west', 'south', 'east', 'north'].every(key => typeof q[key] === 'string' && DECIMAL.test(q[key])) ||
            (q.limit !== undefined && (!/^[1-9][0-9]{0,2}$/.test(q.limit) || Number(q.limit) > 100)) ||
            (q.cursor !== undefined && !ID.test(q.cursor))) return res.status(400).json({ error: 'invalid_query' });
        const [west,south,east,north] = ['west','south','east','north'].map(k => Number(q[k]));
        if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north ||
            east - west > 4 || north - south > 4) return res.status(400).json({ error: 'invalid_query' });
        try {
            const url = new URL(FACILITY_UPSTREAM);
            for (const key of ['west','south','east','north','limit','cursor']) if (q[key] !== undefined) url.searchParams.set(key,q[key]);
            const upstream = await fetchImpl(url.href, { method:'GET', headers:{ Accept:'application/json' },
                redirect:'error', signal:AbortSignal.timeout(8000) });
            if (!upstream.ok || !/^application\/json\b/i.test(upstream.headers.get('content-type') || '') || !upstream.body) throw Error('upstream');
            let size = 0; const chunks = [];
            for await (const chunk of upstream.body) { size += chunk.length; if (size > 131072) throw Error('size'); chunks.push(Buffer.from(chunk)); }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!['CHECKED_SUBSET','OUTSIDE_FACILITY'].includes(body?.coverage) || !Array.isArray(body.reports) ||
                body.reports.length > Number(q.limit || 50) || !(body.nextCursor === null || (typeof body.nextCursor === 'string' && ID.test(body.nextCursor)))) throw Error('shape');
            const f = body.facility;
            if (f !== null && (!f || f.id !== 'KING_COUNTY_PET_ADOPTION_CENTER' ||
                f.semantics !== 'CURRENT_PUBLIC_FACILITY_NOT_SIGHTING_OR_FOUND_LOCATION' ||
                f.location?.precision !== 'APPROXIMATE_FACILITY' || f.location?.latitude !== 47.4084 || f.location?.longitude !== -122.2548)) throw Error('facility');
            if ((body.reports.length > 0) !== (f !== null) || (body.coverage === 'OUTSIDE_FACILITY' && body.reports.length)) throw Error('shape');
            const reports = body.reports.map(row => {
                if (!ID.test(row?.id || '') || !['DOG','CAT'].includes(row.animalKind) ||
                    row.photo?.url !== `/external-intake/v1/facility-map/photo/${row.id}` ||
                    !['latestFacilityCheckAt','visibleUntil','facilityValidUntil'].every(k => typeof row[k] === 'string' && Number.isFinite(Date.parse(row[k])))) throw Error('report');
                return { id:row.id, animalKind:row.animalKind, latestFacilityCheckAt:row.latestFacilityCheckAt,
                    visibleUntil:row.visibleUntil, facilityValidUntil:row.facilityValidUntil, photo:{ url:row.photo.url } };
            });
            const facility = f && { id:f.id, semantics:f.semantics, location:{ latitude:f.location.latitude,
                longitude:f.location.longitude, precision:f.location.precision } };
            return res.json({ coverage:body.coverage, facility, reports, nextCursor:body.nextCursor });
        } catch (_) { return res.status(503).json({ error:'facility_unavailable' }); }
    });
    router.get('/cards', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const keys = Object.keys(req.query);
        if (keys.some(key => key !== 'cursor') || (req.query.cursor !== undefined &&
            (typeof req.query.cursor !== 'string' || !ID.test(req.query.cursor)))) {
            return res.status(400).json({ success: false, error: 'INVALID_CURSOR' });
        }
        try {
            for (let limit = PAGE_LIMIT; limit >= 1; limit = Math.floor(limit / 2)) {
                const url = new URL(UPSTREAM);
                if (req.query.cursor) url.searchParams.set('cursor', req.query.cursor);
                url.searchParams.set('limit', String(limit));
                const upstream = await fetchImpl(url.href, {
                    method: 'GET', headers: { Accept: 'application/json' }, redirect: 'error',
                    signal: AbortSignal.timeout(8000),
                });
                if (!upstream.ok || !/^application\/json\b/i.test(upstream.headers.get('content-type') || '')) throw Error('upstream');
                const chunks = []; let size = 0; let tooLarge = false;
                for await (const chunk of upstream.body) {
                    size += chunk.length;
                    if (size > MAX_BYTES) { tooLarge = true; break; }
                    chunks.push(Buffer.from(chunk));
                }
                // A single valid card that exceeds the bound is an error, not an empty page.
                if (tooLarge) { if (limit === 1) throw Error('size'); continue; }
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (body?.success !== true || !Array.isArray(body.cards) || body.cards.length > limit ||
                    !(body.nextCursor === null || (typeof body.nextCursor === 'string' && ID.test(body.nextCursor)))) throw Error('shape');
                return res.json({ success: true, cards: body.cards, nextCursor: body.nextCursor });
            }
            throw Error('size');
        } catch (_) {
            return res.status(503).json({ success: false, error: 'SOURCE_UNAVAILABLE' });
        }
    });
    return router;
}
module.exports = { createRouter, UPSTREAM, FACILITY_UPSTREAM };
