'use strict';
// 2026-12-29: Wishlist runs on its own host. The address it had before only carries the Apps people installed earlier,
// and a redeploy of that relay cut a publish made through the hub. Nothing here may depend on it again.
const { execFileSync } = require('child_process');
const path = require('path');

const OLD = ['wishlist-app', 'production.up.railway.app'].join('-');

test('no server code, tool or page of this repository names the address kept for old Apps', () => {
    const root = path.join(__dirname, '../../..');
    let found = '';
    try { found = execFileSync('git', ['-C', root, 'grep', '-lF', OLD, '--', 'backend', 'tools', '.github'], { encoding: 'utf8' }); }
    catch (error) { if (error.status !== 1) throw error; }           // 1: git found nothing
    expect(found.split('\n').filter(Boolean)).toEqual([]);
});
