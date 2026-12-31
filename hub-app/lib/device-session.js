'use strict';
// 記住裝置設計（看板卡 1420）：純邏輯模組，接線等看板卡 1418 與 1422–1425 換版後進 backend。
// 原則：憑證只存在裝置端（HttpOnly cookie / OS 安全儲存）；伺服器只存 SHA-256 雜湊，
// 不存明文、不寫進紀錄檔；每次打開自動延長，單次效期上限約 400 天（瀏覽器 cookie 上限）；
// 我的裝置清單可登出單台或全部；換通行碼（passcodeEpoch 變更）全部失效。
const crypto = require('crypto');
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // 約 400 天

function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

// 逐身分隔離：每台裝置綁一個 identity，清單/登出全部只動自己身分；登出同步撤銷這台。
class DeviceSessionStore {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.byHash = new Map(); // hash -> {id,label,createdAt,lastSeenAt,expiresAt,passcodeEpoch,revokedAt}
    this.passcodeEpoch = 1;
  }
  issue(label, identity = 'admin') {
    const token = crypto.randomBytes(32).toString('base64url');
    const t = this.now();
    const rec = { id: crypto.randomUUID(), identity: String(identity || 'admin'), label: String(label || '裝置'), createdAt: t, lastSeenAt: t, expiresAt: t + MAX_AGE_MS, passcodeEpoch: this.passcodeEpoch, revokedAt: null };
    this.byHash.set(hashToken(token), rec);
    return { token, device: { ...rec } }; // token 只回裝置端一次，伺服器不留明文
  }
  // 每次打開驗證並自動延長（滑動續期，上限 400 天）；失效回 null。
  touch(token) {
    const rec = this.byHash.get(hashToken(token || ''));
    if (!rec || rec.revokedAt || rec.passcodeEpoch !== this.passcodeEpoch) return null;
    const t = this.now();
    if (t >= rec.expiresAt) return null;
    rec.lastSeenAt = t;
    rec.expiresAt = t + MAX_AGE_MS;
    return { ...rec };
  }
  list(identity) {
    return [...this.byHash.values()]
      .filter((r) => !r.revokedAt && r.passcodeEpoch === this.passcodeEpoch
        && (identity == null || r.identity === identity))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map(({ id, identity, label, createdAt, lastSeenAt, expiresAt }) => ({ id, identity, label, createdAt, lastSeenAt, expiresAt }));
  }
  revokeOne(id) {
    for (const rec of this.byHash.values()) if (rec.id === id && !rec.revokedAt) { rec.revokedAt = this.now(); return true; }
    return false;
  }
  revokeAll(identity) { let n = 0; for (const rec of this.byHash.values()) {
    if (!rec.revokedAt && (identity == null || rec.identity === identity)) { rec.revokedAt = this.now(); n++; } } return n; }
  // 登出同步撤銷：撤銷這台瀏覽器帶的裝置憑證（不論目前登入身分）。
  revokeToken(token) { const rec = this.byHash.get(hashToken(token || ''));
    if (!rec || rec.revokedAt) return false; rec.revokedAt = this.now(); return true; }
  rotatePasscode() { this.passcodeEpoch += 1; return this.passcodeEpoch; } // 換通行碼全部失效
  // 給稽核/測試：確認伺服器端沒有明文 token
  dumpHashes() { return [...this.byHash.keys()]; }
}
module.exports = { DeviceSessionStore, hashToken, MAX_AGE_MS };
