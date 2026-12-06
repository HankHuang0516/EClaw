'use strict';
// Local-only preview, not the production server. --live performs only public GETs.
const path = require('node:path');
const express = require('express');
const { createRouter } = require('../../aihankapps-stray-map-web');
const app = express();
const live = process.argv.includes('--live');
const fixtures = { fetchImpl: async () => new Response(JSON.stringify({ success: true, cards: [], nextCursor: null }), { headers: { 'content-type': 'application/json' } }) };
app.use('/api/aihankapps/stray-map', createRouter(live ? {} : fixtures));
app.use('/AiHankApps/stray-map', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map')));
app.use('/AiHankApps/stray-map-settings', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map-settings')));
app.use('/AiHankApps/stray-map-i18n', express.static(path.resolve(__dirname, '../../public/AiHankApps/stray-map-i18n')));
const port = Number(process.env.STRAY_WEB_PORT || 43127);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
app.listen(port, '127.0.0.1', () => console.log(`Local ${live ? 'public read-only API' : 'empty synthetic fixture'}: http://127.0.0.1:${port}/AiHankApps/stray-map/`));
