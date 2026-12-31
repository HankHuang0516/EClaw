'use strict';
// 角標狀態機（看板卡 1420）：待裁決件數只用中樞那一份 needsHank 算法（B 段接線），
// 本檔不再複製計數規則，只管角標顯示狀態：未知/斷線保留最後確認值不跳 0；
// 晚到舊 push 不倒退；真 0 才清除。
class BadgeState {
  constructor() { this.count = null; this.generatedAt = null; }
  apply({ count, generatedAt }) {
    if (!Number.isFinite(count) || count < 0) return this.snapshot();
    if (this.generatedAt !== null && generatedAt != null && generatedAt < this.generatedAt) return this.snapshot();
    this.count = count; if (generatedAt != null) this.generatedAt = generatedAt;
    return this.snapshot();
  }
  snapshot() { return { count: this.count, generatedAt: this.generatedAt, showBadge: this.count !== null && this.count > 0 }; }
}
module.exports = { BadgeState };
