'use strict';
// 看板卡 1420 A 段 hub-app 測試接進現有 Jest（Mac 審查第 3 項）。
const fs = require('fs');
const path = require('path');
const { DeviceSessionStore, MAX_AGE_MS } = require('../../../hub-app/lib/device-session');
const { BadgeState } = require('../../../hub-app/lib/badge-state');

describe('hub-app device session (1420 A)', () => {
  test('server stores only hashes, 400d cap, revoke one/all, rotate invalidates', () => {
    let clock = 1700000000000;
    const store = new DeviceSessionStore({ now: () => clock });
    const a = store.issue('phone'); const b = store.issue('tablet');
    const dump = JSON.stringify(store.dumpHashes()) + JSON.stringify(store.list());
    expect(dump).not.toContain(a.token);
    expect(store.dumpHashes().every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(a.device.expiresAt - a.device.createdAt).toBe(MAX_AGE_MS);
    clock += 24 * 3600 * 1000;
    expect(store.touch(a.token).expiresAt).toBe(clock + MAX_AGE_MS);
    expect(store.revokeOne(a.device.id)).toBeTruthy();
    expect(store.touch(a.token)).toBeNull();
    expect(store.touch(b.token)).toBeTruthy();
    store.rotatePasscode();
    expect(store.touch(b.token)).toBeNull();
  });
});

describe('hub-app badge state (1420 A)', () => {
  test('unknown keeps last, late push does not regress, true 0 clears', () => {
    const s = new BadgeState();
    expect(s.apply({ count: 0, generatedAt: 1 }).showBadge).toBe(false);
    expect(s.apply({ count: 3, generatedAt: 2 }).count).toBe(3);
    expect(s.apply({ count: null, generatedAt: 3 }).count).toBe(3);
    expect(s.apply({ count: 2, generatedAt: 4 }).count).toBe(2);
    expect(s.apply({ count: 3, generatedAt: 3 }).count).toBe(2);
    expect(s.apply({ count: 0, generatedAt: 5 }).showBadge).toBe(false);
  });
  test('badge-count.js no longer duplicates needsHank', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../hub-app/lib/badge-count.js'), 'utf8');
    expect(src).not.toMatch(/function needsHank/);
    expect(src).not.toMatch(/countNeedsHank/);
  });
});

describe('hub-app MainActivity hardening (1420 A)', () => {
  const kt = fs.readFileSync(path.join(__dirname, '../../../hub-app/android/app/src/main/java/com/hank/hub/MainActivity.kt'), 'utf8');
  test('does not accept hub_url from other apps, only fixed alerts flag', () => {
    expect(kt).not.toContain('getStringExtra("hub_url")');
    expect(kt).toContain('EXTRA_OPEN_ALERTS');
    expect(kt).toContain('ALERTS_URL');
  });
  test('shouldOverrideUrlLoading only allows hub path, non-https blocked', () => {
    expect(kt).toContain('startsWith("/AiHankApps/hub/")');
    expect(kt).toContain('if (u.scheme == "https")');
  });
});
