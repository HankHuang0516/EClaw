'use strict';
// 看板 #498：中樞總覽返回捲動未還原。
// hashchange 以前一律 window.scrollTo(0, 0)，總覽捲到 1200、去看板再返回就跳回頂部。
// 修法：離開 view 前保存 scrollY（APP 頁以 app id 區分），進入 view 後還原該位置，
// 沒去過的 view 從 0 開始。實際捲動數字由假資料 E2E 三尺寸量測（卡上證據）。
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.resolve(__dirname, '../../aihankapps-hub/hub-app.js'), 'utf8');
const handler = app.slice(app.indexOf("window.addEventListener('hashchange'"));

describe('hub view scroll restore (board #498)', () => {
    test('saves the leaving view scroll position before parsing the new hash', () => {
        expect(app).toContain('const viewScroll = {}');
        expect(app).toContain("const viewKey = () => S.view === 'app' ? 'app-' + S.app : S.view");
        const saveAt = handler.indexOf('viewScroll[viewKey()] = window.scrollY');
        const parseAt = handler.indexOf('parseHash()');
        expect(saveAt).toBeGreaterThan(-1);
        expect(parseAt).toBeGreaterThan(saveAt);
    });

    test('restores the entered view position after render instead of always scrolling to top', () => {
        const renderAt = handler.indexOf('render()');
        const restoreAt = handler.indexOf('const y = viewScroll[viewKey()] || 0');
        expect(restoreAt).toBeGreaterThan(renderAt);
        expect(handler).toContain('window.scrollTo(0, y)');
        expect(handler).not.toContain('window.scrollTo(0, 0)');
    });

    test('retries once on the next frame when async mounting clamped the restore', () => {
        expect(handler).toContain('requestAnimationFrame');
        expect(handler).toContain('if (window.scrollY < y) window.scrollTo(0, y)');
    });
});
