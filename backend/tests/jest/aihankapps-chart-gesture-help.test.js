/** 圖表的操作說明要跟裝置一致：手機沒有滾輪也沒有「移過」，寫手指真的做得到的。 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { gestureHelp } = require('../../public/AiHankApps/ops/ops-view.js');
const MOUSE = /滾輪|滑鼠|移過|方向鍵|Enter|Escape/;

describe('圖表操作說明依裝置寫', () => {
    test('營運數據：手機寫手指，電腦寫滑鼠；圖的說明不綁哪一種裝置', () => {
        expect(gestureHelp(true)).toMatch(/兩指/);
        expect(gestureHelp(true)).not.toMatch(MOUSE);
        expect(gestureHelp(false)).toMatch(/滾輪/);
        expect(gestureHelp(false)).not.toMatch(/兩指|長按/);
        const page = read('public/AiHankApps/ops/index.html');
        expect(page).not.toMatch(/滾輪/);
        expect(page).toContain('ops-view.js?v=20261226-touch-help'); // 靜態檔有快取，換字要換版本
    });
    test('APP 趨勢：手機看到和讀出來的說明都只有手指做法', () => {
        const view = read('public/AiHankApps/reports/report-view.js');
        const touch = view.match(/if \(touch\) \{([\s\S]*?)\n {4}\}/)[1];
        expect(touch.match(/'[^']*[\u4e00-\u9fff][^']*'/g)).toHaveLength(2);
        expect(touch).not.toMatch(MOUSE);
        expect(view.match(/\$\{touch \? '([^']+)'/)[1]).not.toMatch(MOUSE);
    });
    test('管理中樞的 Wishlist 圖表：手機用另一句，五種語言都有', () => {
        const [, touch, mouse] = read('aihankapps-hub/hub-wishlist-ops.js').match(/pointer: coarse\)'\)\.matches \? '([^']+)' : '([^']+)'/);
        expect(touch).not.toMatch(MOUSE);
        const rows = read('aihankapps-hub/hub-wishlist-i18n.js').split('\n');
        for (const key of [touch, mouse]) expect(rows.find(row => row.startsWith(`    ['${key}'`)).match(/'[^']+'/g)).toHaveLength(5);
        expect(rows.find(row => row.includes(touch))).not.toMatch(/wheel|滚轮|ホイール|휠|click/i);
    });
});
