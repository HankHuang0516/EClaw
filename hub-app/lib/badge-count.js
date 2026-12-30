'use strict';
// 待裁決件數：與中樞警示頁同一算法（hub-data.js needsHank），前後端共用同一份規則。
function needsHank(a, unpicked) {
  return !!a && !!a.triage && a.triage.state === 'human' && !a.triage.working && (!a.ack || !!(unpicked && unpicked(a)));
}
function countNeedsHank(list, unpicked) { return (list || []).filter((a) => needsHank(a, unpicked)).length; }
// 角標狀態機：未知/斷線保留最後確認值不跳 0；晚到舊 push 不倒退；真 0 才清除。
class BadgeState {
  constructor() { this.count = null; this.generatedAt = null; }
  apply({ count, generatedAt }) {
    if (!Number.isFinite(count) || count < 0) return this.snapshot(); // 未知：保留
    if (this.generatedAt !== null && generatedAt != null && generatedAt < this.generatedAt) return this.snapshot(); // 晚到：不倒退
    this.count = count; if (generatedAt != null) this.generatedAt = generatedAt;
    return this.snapshot();
  }
  snapshot() { return { count: this.count, generatedAt: this.generatedAt, showBadge: this.count !== null && this.count > 0 }; }
}
module.exports = { needsHank, countNeedsHank, BadgeState };
