'use strict';

// Guard (2026-12-31, board card 1482): the four retired Railway hosts must not come back in the
// files that were moved to the formal eclawbot.com addresses. History under docs/ and this test
// itself are the only places the old names may still appear.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const OLD_HOSTS = [
    'api-production-8bc1.up.railway.app',
    'rebound-api-production-801c.up.railway.app',
    'summit-battle-api-production.up.railway.app',
    'leaderboard-api-production-3ec9.up.railway.app',
];
const FILES = [
    'backend/public/AiHankApps/stray-map/app.js',
    'backend/public/AiHankApps/stray-map/marks.js',
    'backend/public/AiHankApps/stray-map/index.html',
    'backend/lib/stray-map-api.js',
    'tools/stray-map-photo-worker/worker.cjs',
    'backend/aihankapps-hub-store.js',
    'tools/aihankapps-hub/backends.js',
    'tools/aihankapps-gifts/games.json',
    'tools/aihankapps-gifts/campaigns/rebound-autumn-welcome-2026.json',
    'backend/public/AiHankApps/gift-campaigns.js',
    'backend/tests/stray-map-web/ui.test.cjs',
    'backend/tests/stray-map-web/report.test.cjs',
    'backend/tests/stray-map-web/text-cases.json',
];

test('no retired Railway host remains in the moved files', () => {
    const found = [];
    for (const file of FILES) {
        const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const host of OLD_HOSTS) if (text.includes(host)) found.push(`${file}: ${host}`);
    }
    expect(found).toEqual([]);
});
