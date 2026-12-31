'use strict';
// 角標狀態機（看板卡 1420）：待裁決件數只用中樞那一份 needsHank 算法（B 段接線），
// 本檔不再複製計數規則，只管角標顯示狀態。Dot 三項2：以當前已驗證登入世代
// （generation，establish 建立）為準，舊世代更新（登出後在途、換帳號前、撤銷後
// 延遲）一律不套用；同世代內未知/斷線保留最後確認值不跳 0、晚到舊 push 不
// 倒退（generatedAt）、真 0 清除；登出/失權 clear() 清世代。
// PWA worker（sw.js，私人狀態存 IndexedDB）與 Android（BadgeNotifier）同一套判斷。
class BadgeState {
  constructor() { this.count = null; this.generatedAt = null; this.identity = null; this.generation = null; }
  establish({ identity, generation }) {
    if (!identity || !generation) return this.snapshot();
    if (this.identity === identity && this.generation === generation) return this.snapshot();
    this.count = null; this.generatedAt = null; this.identity = identity; this.generation = generation;
    return this.snapshot();
  }
  apply({ count, generatedAt, identity, generation }) {
    if (!this.generation || generation !== this.generation || identity !== this.identity) return this.snapshot();
    if (!Number.isFinite(count) || count < 0) return this.snapshot();
    if (this.generatedAt !== null && generatedAt != null && generatedAt < this.generatedAt) return this.snapshot();
    this.count = count;
    if (generatedAt != null) this.generatedAt = generatedAt;
    return this.snapshot();
  }
  clear() { this.count = 0; this.generatedAt = null; this.identity = null; this.generation = null; return this.snapshot(); }
  snapshot() { return { count: this.count, generatedAt: this.generatedAt, identity: this.identity,
    generation: this.generation, showBadge: this.count !== null && this.count > 0 }; }
}
module.exports = { BadgeState };
