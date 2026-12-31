'use strict';
const assert = require('assert');
const { DeviceSessionStore, MAX_AGE_MS } = require('../lib/device-session');
const { BadgeState } = require('../lib/badge-state');
let passed = 0; const ok = (name, fn) => { fn(); passed++; console.log('ok -', name); };

let clock = 1_700_000_000_000;
const store = new DeviceSessionStore({ now: () => clock });
const a = store.issue('手機'); const b = store.issue('平板');
ok('伺服器只存雜湊、無明文 token', () => {
  const dump = JSON.stringify(store.dumpHashes()) + JSON.stringify(store.list());
  assert(!dump.includes(a.token) && !dump.includes(b.token));
  assert(store.dumpHashes().every((h) => /^[0-9a-f]{64}$/.test(h)));
});
ok('單次效期約 400 天上限', () => assert.strictEqual(a.device.expiresAt - a.device.createdAt, MAX_AGE_MS));
ok('隔天打開不用重新登入且自動延長', () => {
  clock += 24 * 3600 * 1000;
  const rec = store.touch(a.token);
  assert(rec && rec.expiresAt === clock + MAX_AGE_MS);
});
ok('我的裝置清單看到每台', () => assert.strictEqual(store.list().length, 2));
ok('登出單台後那台要重新登入、另一台不受影響', () => {
  assert(store.revokeOne(a.device.id));
  assert.strictEqual(store.touch(a.token), null);
  assert(store.touch(b.token));
  assert.strictEqual(store.list().length, 1);
});
ok('登出全部', () => { store.revokeAll(); assert.strictEqual(store.touch(b.token), null); assert.strictEqual(store.list().length, 0); });
ok('換通行碼全部失效', () => {
  const c = store.issue('手機2'); assert(store.touch(c.token));
  store.rotatePasscode(); assert.strictEqual(store.touch(c.token), null); assert.strictEqual(store.list().length, 0);
});
ok('過期拒絕', () => {
  const d = store.issue('舊裝置'); clock += MAX_AGE_MS + 1; assert.strictEqual(store.touch(d.token), null);
});
ok('角標 0→3→2→0、未知保留、晚到不倒退', () => {
  const s = new BadgeState();
  const g = { identity: 'admin:u1', generation: 'gen-a' };
  assert.strictEqual(s.apply({ count: 9, generatedAt: 1, ...g }).count, null); // 未建立世代不套用
  s.establish(g);
  assert.strictEqual(s.apply({ count: 0, generatedAt: 1, ...g }).showBadge, false);
  assert.strictEqual(s.apply({ count: 3, generatedAt: 2, ...g }).count, 3);
  assert.strictEqual(s.apply({ count: null, generatedAt: 3, ...g }).count, 3);
  assert.strictEqual(s.apply({ count: 2, generatedAt: 4, ...g }).count, 2);
  assert.strictEqual(s.apply({ count: 3, generatedAt: 3, ...g }).count, 2);
  const z = s.apply({ count: 0, generatedAt: 5, ...g });
  assert.strictEqual(z.count, 0); assert.strictEqual(z.showBadge, false);
});
const fs = require('fs'); const path = require('path');
const mainKt = fs.readFileSync(path.join(__dirname, '../android/app/src/main/java/com/hank/hub/MainActivity.kt'), 'utf8');
ok('MainActivity 不收 hub_url、只收警示頁旗標', () => {
  assert(!mainKt.includes('getStringExtra("hub_url")'));
  assert(mainKt.includes('EXTRA_OPEN_ALERTS'));
});
ok('shouldOverrideUrlLoading 只放行中樞路徑、非 https 不開', () => {
  assert(mainKt.includes('startsWith("/AiHankApps/hub/")'));
  assert(mainKt.includes('if (u.scheme == "https")'));
});
ok('角標登出清除、換帳號重置 generatedAt 基準、舊世代延遲更新不套用', () => {
  const s = new BadgeState();
  s.establish({ identity: 'admin:u1', generation: 'gen-u1' });
  s.apply({ count: 5, generatedAt: 50, identity: 'admin:u1', generation: 'gen-u1' });
  assert.strictEqual(s.clear().showBadge, false);
  // 登出後在途/延遲的舊世代更新一律不套用
  assert.strictEqual(s.apply({ count: 7, generatedAt: 999, identity: 'admin:u1', generation: 'gen-u1' }).count, 0);
  // 換帳號建立新世代：舊世代不套用，新世代 generatedAt 較小也套用
  s.establish({ identity: 'admin:u2', generation: 'gen-u2' });
  assert.strictEqual(s.apply({ count: 7, generatedAt: 999, identity: 'admin:u1', generation: 'gen-u1' }).count, null);
  assert.strictEqual(s.apply({ count: 1, generatedAt: 55, identity: 'admin:u2', generation: 'gen-u2' }).count, 1);
  // 撤銷清除後延遲更新不套用
  s.clear();
  assert.strictEqual(s.apply({ count: 4, generatedAt: 1000, identity: 'admin:u2', generation: 'gen-u2' }).count, 0);
});
ok('裝置逐身分隔離、登出撤銷這台', () => {
  const store = new DeviceSessionStore({ now: () => clock });
  const a = store.issue('手機', 'admin:u1'); const b = store.issue('平板', 'admin:u2');
  assert.strictEqual(store.list('admin:u1').length, 1);
  assert.strictEqual(store.revokeAll('admin:u1'), 1);
  assert.strictEqual(store.touch(a.token), null);
  assert(store.touch(b.token));
  assert(store.revokeToken(b.token));
  assert.strictEqual(store.touch(b.token), null);
});
ok('Dot剩兩項2 跨登入清除/更新隔離、退休世代不覆蓋新世代', () => {
  const s = new BadgeState();
  const a = { identity: 'admin:u1', generation: 'gen-a' };
  const b = { identity: 'admin:u1', generation: 'gen-b' };
  s.establish(a); assert.strictEqual(s.apply({ count: 3, generatedAt: 100, ...a }).count, 3);
  s.clear(a); s.establish(b);
  assert.strictEqual(s.apply({ count: 5, generatedAt: 200, ...b }).count, 5);
  assert.strictEqual(s.clear(a).count, 5); // 舊世代清除不動新世代
  assert.strictEqual(s.establish(a).generation, 'gen-b'); // 舊分頁 establish 不覆蓋
  assert.strictEqual(s.clear(b).count, 0);
  assert.strictEqual(s.establish(b).generation, null); // 未核實不復活
  s.establish({ ...b, verified: true });
  assert.strictEqual(s.apply({ count: 2, generatedAt: 500, ...b }).count, 2);
});
ok('Dot event47089-3/event47352-3 HubNativeBadge 三方法有 @JavascriptInterface（真 WebView 才呼叫得到）', () => {
  // 只斷言標註存在；真 WebView 實際呼叫與角標顯示留 Mac+Hank 實機驗證，不假驗。
  for (const m of ['establish', 'apply', 'clear'])
    assert(new RegExp('@JavascriptInterface\\s*\\n\\s*fun ' + m + '\\(').test(mainKt), m);
  assert(mainKt.includes('真 WebView 實際呼叫與角標顯示留 Mac+Hank 實機驗證，不假驗'));
});
console.log(`PASS ${passed} tests`);
