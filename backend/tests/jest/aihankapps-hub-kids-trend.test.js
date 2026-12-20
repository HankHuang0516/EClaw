/**
 * 兒童 App 趨勢（#431）：hub-charts.js 的純函式 kidsMovingAverage／kidsTrend。
 * 不碰 DOM、不讀後端：vm 沙箱裡只載 hub-data.js（給 Viz 用的 D）與 hub-charts.js。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pageDir = path.join(__dirname, '..', '..', 'aihankapps-hub');

function loadViz() {
    const sandbox = { window: {}, console };
    vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-data.js'), 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.join(pageDir, 'hub-charts.js'), 'utf8'), sandbox);
    return sandbox.window.Viz;
}
const V = loadViz();

describe('kids trend helpers (#431)', () => {
    test('kidsMovingAverage: trailing window over available days only, never fills a gap with 0', () => {
        expect(V.kidsMovingAverage([10, 20, 30], 3)).toEqual([10, 15, 20]);
        expect(V.kidsMovingAverage([10, null, 30, 40], 3)).toEqual([10, 10, 20, 35]);
        expect(V.kidsMovingAverage([null, null, 5], 3)).toEqual([null, null, 5]);
        expect(V.kidsMovingAverage([null, null, null], 3)).toEqual([null, null, null]);
        expect(V.kidsMovingAverage([], 7)).toEqual([]);
        // 開頭不足 window 天：以現有日數平均，不拿還沒開始記錄的日子墊數
        expect(V.kidsMovingAverage([6, 9], 7)).toEqual([6, 7.5]);
        // 視窗滑出缺口後，平均只算視窗內的可用日
        expect(V.kidsMovingAverage([10, 20, null, null, 40], 3)).toEqual([10, 15, 15, 20, 40]);
    });

    test('kidsTrend: first vs last moving-average value, 5% is the flat band', () => {
        expect(V.kidsTrend([100, 110, 120])).toEqual({ dir: 1, first: 100, last: 120 });
        expect(V.kidsTrend([120, 110, 100])).toEqual({ dir: -1, first: 120, last: 100 });
        expect(V.kidsTrend([100, 102, 104])).toEqual({ dir: 0, first: 100, last: 104 });       // +4%: 持平
        expect(V.kidsTrend([100, 103, 105])).toEqual({ dir: 1, first: 100, last: 105 });       // +5%: 上升
        expect(V.kidsTrend([100, 97, 95])).toEqual({ dir: -1, first: 100, last: 95 });         // -5%: 下降
        expect(V.kidsTrend([100, 100, 100])).toEqual({ dir: 0, first: 100, last: 100 });
        expect(V.kidsTrend([null, 100, null, 110, null])).toEqual({ dir: 1, first: 100, last: 110 });
        expect(V.kidsTrend([null, 100, null])).toBeNull();                                     // 可用點不到兩個
        expect(V.kidsTrend([null, null])).toBeNull();
        expect(V.kidsTrend([])).toBeNull();
        expect(V.kidsTrend([0, 0, 5])).toEqual({ dir: 1, first: 0, last: 5 });                 // 首值 0 不除以零
        expect(V.kidsTrend([0, 0, 0])).toEqual({ dir: 0, first: 0, last: 0 });
    });
});
