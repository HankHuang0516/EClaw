'use strict';

// Public, read-only bridge for the fixed Stray Map endpoint. Never forward
// cookies, authorization, arbitrary URLs or redirects to the upstream.
const express = require('express');
const UPSTREAM = 'https://api-production-8bc1.up.railway.app/external-intake/v1/photo-cards';
const ID = /^photo_[a-f0-9]{32}$/;
const MAX_BYTES = 256 * 1024;

function createRouter({ fetchImpl = globalThis.fetch } = {}) {
    const router = express.Router();
    router.get('/cards', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const keys = Object.keys(req.query);
        if (keys.some(key => key !== 'cursor') || (req.query.cursor !== undefined &&
            (typeof req.query.cursor !== 'string' || !ID.test(req.query.cursor)))) {
            return res.status(400).json({ success: false, error: 'INVALID_CURSOR' });
        }
        const url = new URL(UPSTREAM);
        if (req.query.cursor) url.searchParams.set('cursor', req.query.cursor);
        try {
            const upstream = await fetchImpl(url.href, {
                method: 'GET', headers: { Accept: 'application/json' }, redirect: 'error',
                signal: AbortSignal.timeout(8000),
            });
            if (!upstream.ok || !/^application\/json\b/i.test(upstream.headers.get('content-type') || '')) throw Error('upstream');
            const chunks = [];
            let size = 0;
            for await (const chunk of upstream.body) {
                size += chunk.length;
                if (size > MAX_BYTES) throw Error('size');
                chunks.push(Buffer.from(chunk));
            }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (body?.success !== true || !Array.isArray(body.cards) || body.cards.length > 10 ||
                !(body.nextCursor === null || (typeof body.nextCursor === 'string' && ID.test(body.nextCursor)))) throw Error('shape');
            return res.json({ success: true, cards: body.cards, nextCursor: body.nextCursor });
        } catch (_) {
            return res.status(503).json({ success: false, error: 'SOURCE_UNAVAILABLE' });
        }
    });
    return router;
}
module.exports = { createRouter, UPSTREAM };
