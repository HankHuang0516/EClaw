// 看板卡 1431：額度重設後電池不可以還顯示舊的剩餘 %。
// 直接抽 hub-app.js 的 quotaView／syncQuota／quotaPopHtml 三個函式來跑，守實際入口。
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8');
const seg = SRC.slice(SRC.indexOf('const QUOTA_STALE'), SRC.indexOf('function syncLiveUi'));

const NOW = Date.UTC(2026, 11, 30, 15, 5); // 台北 12/30 23:05
const RESET = Date.UTC(2026, 11, 30, 14, 0); // 台北 12/30 22:00

function run({ windows, at = NOW - 3600000, noQuota = false }) {
  const els = {
    '#quota': { hidden: true, className: '', title: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
    '#quota-fill': { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
    '#quota-text': { textContent: '' },
  };
  const D = { quota: () => (noQuota ? null : { plan: null, windows, at }), hubAt: NOW };
  const $ = s => els[s];
  const esc = s => String(s);
  const fns = new Function('D', '$', 'esc', seg + '\nreturn { quotaView, syncQuota, quotaPopHtml };')(D, $, esc);
  fns.syncQuota();
  return { els, pop: fns.quotaPopHtml(), view: fns.quotaView() };
}
const week = (usedPct, resetsAt) => ({ id: 'week', label: '本週', usedPct, resetsAt });

describe('看板卡 1431 額度重設', () => {
  test('過了重設時間：電池顯示已重設、中性不紅、不顯示舊 %', () => {
    const { els, pop } = run({ windows: [week(94, RESET)] });
    expect(els['#quota-text'].textContent).toBe('已重設');
    expect(els['#quota'].className).toContain('is-reset');
    expect(els['#quota'].className).not.toContain('is-crit');
    expect(els['#quota'].attrs['aria-label']).toContain('已重設');
    expect(els['#quota'].attrs['aria-label']).not.toContain('6%');
    expect(els['#quota'].title).toContain('已重設');
    expect(pop).toContain('額度 12/30 22:00 已重設，等下一次讀數');
    expect(pop).not.toContain('已用 94%');
    expect(pop).not.toContain('還剩 <b>6%</b>');
  });

  test('剛好等於重設時間：算已重設', () => {
    const { els } = run({ windows: [week(94, NOW)] });
    expect(els['#quota-text'].textContent).toBe('已重設');
  });

  test('還沒到重設時間：行為不變，正常顯示剩餘 %', () => {
    const { els, pop } = run({ windows: [week(2, NOW + 86400000)] });
    expect(els['#quota-text'].textContent).toBe('98%');
    expect(els['#quota'].className).toContain('is-ok');
    expect(pop).toContain('本週還剩 <b>98%</b>');
    expect(pop).toContain('已用 2%');
  });

  test('沒有 resetsAt：行為不變', () => {
    const { els, pop } = run({ windows: [week(94, null)] });
    expect(els['#quota-text'].textContent).toBe('6%');
    expect(els['#quota'].className).toContain('is-crit');
    expect(pop).toContain('已用 94%');
  });

  test('超過 3 小時沒更新且已過重設：仍顯示已重設並標 stale', () => {
    const { els, pop } = run({ windows: [week(94, RESET)], at: NOW - 4 * 3600000 });
    expect(els['#quota-text'].textContent).toBe('已重設');
    expect(els['#quota'].className).toContain('is-stale');
    expect(pop).toContain('已經 4 小時沒更新');
    expect(pop).not.toContain('已用 94%');
  });

  test('各視窗各自判斷：只有過重設的那列不寫舊已用 %', () => {
    const { els, pop } = run({
      windows: [
        { id: 'session', label: '5 小時', usedPct: 80, resetsAt: RESET },
        week(2, NOW + 86400000),
      ],
    });
    expect(els['#quota-text'].textContent).toBe('98%');
    expect(pop).not.toContain('已用 80%');
    expect(pop).toContain('已用 2%');
  });
});

// 看板卡 1484：讀數過期要看得出來，說明文字要寫對。
describe('看板卡 1484 讀數過期', () => {
  const fresh = [week(26, NOW + 86400000)]; // 還剩 74%

  test('剛更新（1 小時前）：只顯示百分比，不標小時前', () => {
    const { els, pop } = run({ windows: fresh, at: NOW - 3600000 });
    expect(els['#quota'].hidden).toBe(false);
    expect(els['#quota-text'].textContent).toBe('74%');
    expect(pop).toContain('由 Mac 送來，約每小時更新一次');
    expect(pop).not.toContain('Claude CLI 本機指令');
  });

  test('剛好 2 小時：還不算超過，不標小時前', () => {
    const { els } = run({ windows: fresh, at: NOW - 2 * 3600000 });
    expect(els['#quota-text'].textContent).toBe('74%');
  });

  test('3 小時前：電池旁直接顯示 N 小時前', () => {
    const { els, pop } = run({ windows: fresh, at: NOW - 3 * 3600000 });
    expect(els['#quota-text'].textContent).toContain('74%');
    expect(els['#quota-text'].textContent).toContain('3 小時前');
    expect(els['#quota'].className).toContain('is-stale');
    expect(els['#quota'].attrs['aria-label']).toContain('3 小時前');
    expect(pop).toContain('已經 3 小時沒更新');
    expect(pop).toContain('由 Mac 送來，約每小時更新一次');
  });

  test('剛好 24 小時：還顯示百分比＋24 小時前', () => {
    const { els } = run({ windows: fresh, at: NOW - 24 * 3600000 });
    expect(els['#quota-text'].textContent).toContain('74%');
    expect(els['#quota-text'].textContent).toContain('24 小時前');
  });

  test('26 小時前：不顯示百分比，改顯示讀數太舊', () => {
    const { els, pop } = run({ windows: fresh, at: NOW - 26 * 3600000 });
    expect(els['#quota-text'].textContent).toBe('讀數太舊');
    expect(els['#quota-text'].textContent).not.toContain('%');
    expect(els['#quota-fill'].attrs.width).toBe('0');
    expect(els['#quota'].attrs['aria-label']).toContain('讀數太舊');
    expect(els['#quota'].attrs['aria-label']).toContain('26 小時前');
    expect(els['#quota'].attrs['aria-label']).not.toContain('74%');
    expect(pop).toContain('讀數太舊');
    expect(pop).not.toContain('還剩 <b>74%</b>');
    expect(pop).not.toContain('已用 26%');
  });

  test('沒有讀數：電池藏起來，不寫 0，說明寫還沒有讀數', () => {
    const { els, pop } = run({ windows: fresh, noQuota: true });
    expect(els['#quota'].hidden).toBe(true);
    expect(els['#quota-text'].textContent).not.toContain('0');
    expect(pop).toContain('還沒有讀數');
  });

  test('有數字但沒有更新時間：不假裝新鮮，顯示讀數太舊', () => {
    const { els, pop } = run({ windows: fresh, at: null });
    expect(els['#quota-text'].textContent).toBe('讀數太舊');
    expect(pop).not.toContain('還剩 <b>74%</b>');
  });
});
