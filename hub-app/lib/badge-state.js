'use strict';
// 角標狀態機（看板卡 1420）：待裁決件數只用中樞那一份 needsHank 算法（B 段接線），
// 本檔不再複製計數規則，只管角標顯示狀態：未知/斷線保留最後確認值不跳 0；
// 晚到舊 push 不倒退（generatedAt）；真 0 清除；登出/失權 clear()；換帳號重置基準。
// PWA worker（sw.js）與 Android（BadgeNotifier.applyCount）同一套判斷。
class BadgeState {
  constructor() { this.count = null; this.generatedAt = null; this.identity = null; }
  apply({ count, generatedAt, identity }) {
    const switched = identity != null && this.identity != null && identity !== this.identity;
    if (!Number.isFinite(count) || count < 0) return this.snapshot();
    if (!switched && this.generatedAt !== null && generatedAt != null && generatedAt < this.generatedAt) return this.snapshot();
    this.count = count;
    if (generatedAt != null) this.generatedAt = generatedAt;
    else if (switched) this.generatedAt = null;
    if (identity != null) this.identity = identity;
    return this.snapshot();
  }
  clear() { this.count = 0; this.generatedAt = null; this.identity = null; return this.snapshot(); }
  snapshot() { return { count: this.count, generatedAt: this.generatedAt, identity: this.identity, showBadge: this.count !== null && this.count > 0 }; }
}
module.exports = { BadgeState };
