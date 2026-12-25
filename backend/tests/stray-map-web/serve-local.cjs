'use strict';
// Local-only preview, not the production server. --live performs only public GETs.
// --app-api <address> also mounts the marking bridge, pointed at a Stray Map App API on this machine (never production),
// so marking an animal can be tried end to end against a local database.
const path = require('node:path');
const express = require('express');
const { createRouter } = require('../../aihankapps-stray-map-web');
const app = express();
const live = process.argv.includes('--live');
const port = Number(process.env.STRAY_WEB_PORT || 43127);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
const appApiAt = process.argv.indexOf('--app-api');
if (appApiAt > 0) {
    const upstream = new URL(process.argv[appApiAt + 1] || 'invalid:');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(upstream.hostname)) throw Error('--app-api must be an App API on this machine');
    app.use('/api/aihankapps/stray-map/app', express.json({ limit: '64kb' }), require('../../aihankapps-stray-map-app').createRouter({
        upstream: upstream.origin, visitorPerMinute: 0, origins: new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]) }));
}
const fixtures = { fetchImpl: async () => new Response(JSON.stringify({ success: true, cards: [], nextCursor: null }), { headers: { 'content-type': 'application/json' } }) };
app.use('/api/aihankapps/stray-map', createRouter(live ? {} : fixtures));
app.use('/AiHankApps/stray-map', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map')));
app.use('/AiHankApps/stray-map-settings', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map-settings')));
app.use('/AiHankApps/stray-map-i18n', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map-i18n')));
app.listen(port, '127.0.0.1', () => console.log(`Local ${live ? 'public read-only API' : 'empty synthetic fixture'}${appApiAt > 0 ? ' with marking' : ''}: http://127.0.0.1:${port}/AiHankApps/stray-map/`));
