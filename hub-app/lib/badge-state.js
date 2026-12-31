'use strict';
// 角標狀態機（看板卡 1420）：待裁決件數只用中樞那一份 needsHank 算法（B 段接線），
// 本檔不再複製計數規則，只管角標顯示狀態。
// Dot 剩兩項2（2026-12-31）：登入世代建立/清除由同一權威狀態管理——
// 本狀態機是唯一權威：每次建立/清除都經這裡、revision 單調遞增，被取代或
// 清除的世代進退休清單（retired），舊分頁/在途回覆的 establish 不得覆蓋
// 新世代；清除類事件與普通更新同樣核實世代，舊世代清除不套用；清除後
// 同世代要復活必須經伺服器核實為當前世代（verified，sw.js 以 /app/me 核實）。
// 同世代內未知/斷線保留最後確認值不跳 0、晚到舊 push 不倒退（generatedAt）、
// 真 0 清除。PWA worker（sw.js，私人狀態存 IndexedDB）與 Android
// （BadgeNotifier）同一套判斷。
const MAX_RETIRED = 8;
class BadgeState {
  constructor() {
    this.count = null; this.generatedAt = null; this.identity = null; this.generation = null;
    this.revision = 0; this.retired = []; // [{identity, generation}] 最近被取代/清除的世代
  }
  _retire(identity, generation) {
    if (!identity || !generation) return;
    this.retired = this.retired.filter(r => !(r.identity === identity && r.generation === generation));
    this.retired.push({ identity, generation });
    if (this.retired.length > MAX_RETIRED) this.retired = this.retired.slice(-MAX_RETIRED);
  }
  _isRetired(identity, generation) {
    return this.retired.some(r => r.identity === identity && r.generation === generation);
  }
  establish({ identity, generation, verified = false } = {}) {
    if (!identity || !generation) return this.snapshot();
    if (this.identity === identity && this.generation === generation) return this.snapshot();
    // 舊世代（已退休）未經伺服器核實為當前世代，不得覆蓋新世代/復活。
    if (!verified && this._isRetired(identity, generation)) return this.snapshot();
    if (this.generation) this._retire(this.identity, this.generation);
    this.retired = this.retired.filter(r => !(r.identity === identity && r.generation === generation));
    this.count = null; this.generatedAt = null; this.identity = identity; this.generation = generation;
    this.revision++;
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
  // 清除與普通更新同樣核實世代：帶 identity+generation 的清除只清該世代，
  // 當前已是新世代時舊清除不套用。無參數＝本機權威清除（登出頁面等）。
  clear(target) {
    if (target && (target.identity || target.generation)) {
      if (this.generation && (target.identity !== this.identity || target.generation !== this.generation)) {
        return this.snapshot(); // 舊世代清除不動新世代
      }
      this._retire(target.identity || this.identity, target.generation || this.generation);
    } else if (this.generation) {
      this._retire(this.identity, this.generation);
    }
    if (this.generation || this.count !== 0) this.revision++;
    this.count = 0; this.generatedAt = null; this.identity = null; this.generation = null;
    return this.snapshot();
  }
  snapshot() { return { count: this.count, generatedAt: this.generatedAt, identity: this.identity,
    generation: this.generation, revision: this.revision,
    showBadge: this.count !== null && this.count > 0 }; }
}
module.exports = { BadgeState };
