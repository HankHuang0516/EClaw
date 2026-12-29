'use strict';
// 2026-12-29: Wishlist runs on its own host. The address it had before only carries the Apps people installed earlier,
// and a redeploy of that relay cut a publish made through the hub. Nothing here may depend on it again.
const { execFileSync } = require('child_process');
const path = require('path');

// Still naming it, for now: the portfolio catalog, whose fingerprint is part of the published daily report
// (reports/release.json, catalogHash), so its links change in a pull request of their own. Take these out with it.
const LATER = ['app-catalog.js', 'app-catalog.json', 'index.html', 'portfolio-coverage.json'].map(file => `backend/public/AiHankApps/${file}`)
    .concat('backend/tests/jest/aihankapps-web-links.test.js');

const OLD = ['wishlist-app', 'production.up.railway.app'].join('-');

test('no server code, tool or page of this repository names the address kept for old Apps', () => {
    const root = path.join(__dirname, '../../..');
    let found = '';
    try { found = execFileSync('git', ['-C', root, 'grep', '-lF', OLD, '--', 'backend', 'tools', '.github'], { encoding: 'utf8' }); }
    catch (error) { if (error.status !== 1) throw error; }           // 1: git found nothing
    const files = found.split('\n').filter(file => file && !LATER.includes(file));
    expect(files).toEqual([]);
});
