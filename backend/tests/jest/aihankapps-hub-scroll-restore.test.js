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
        const restoreAt = handler.indexOf('const y = S.jump ? jumpY : viewScroll[viewKey()] || 0');
        expect(restoreAt).toBeGreaterThan(renderAt);
        expect(handler).toContain('window.scrollTo(0, S.jump ? jumpY() : y)');
        expect(handler).not.toContain('window.scrollTo(0, 0)');
    });

    // 看板卡 1364：1280 總覽 600 返回變 866（+266）。總覽外掛區塊（Mac 小卡
    // 250+16）返回露出時被瀏覽器捲動錨定在下一幀推走，只還原一次不夠。
    test('settles the restore for a second against scroll anchoring (board 1364)', () => {
        expect(handler).toContain('settleViewScroll(y)');
        expect(app).toContain('const settleViewScroll = y => {');
        expect(app).toContain('if (pendingViewScroll !== y) return;');
        expect(app).toContain('for (const ms of [50, 150, 300, 600, 1000])');
        expect(app).toContain('window.requestAnimationFrame(fix)');
    });

    test('user scrolling cancels the settle so it never fights the user', () => {
        expect(app).toContain("for (const ev of ['wheel', 'touchstart', 'mousedown', 'keydown']) window.addEventListener(ev, () => { pendingViewScroll = null; }, { passive: true });");
    });

    // Mac 12/30：手機底部「對話」「動態」都開到總覽。每個連結都要有對應的頁。
    // 看板卡 1359 五分區後舊底部導覽已藏起來，#commander／#board 深連結仍開看板，
    // #alerts／#agents 在 PAGES 裡；五分區每個入口也都要有對應的頁。
    test('every bottom-nav link opens a real view', () => {
        const nav = require('fs').readFileSync(require('path').join(__dirname, '../../aihankapps-hub/hub-ux293.js'), 'utf8');
        const links = [...nav.slice(nav.indexOf('function bottomNav')).matchAll(/\['[^']+', '#([a-z]+)'\]/g)].map(m => m[1]);
        expect(links).toEqual(['commander', 'board', 'alerts', 'agents']);
        const pages = app.slice(app.indexOf('const PAGES'), app.indexOf('const TILE_KEYS'));
        for (const l of links) expect(pages.includes(`${l}:`) || app.includes(`h === '${l}'`)).toBe(true);
        for (const z of ['overview', 'work', 'monitor', 'more']) expect(pages.includes(`${z}:`)).toBe(true);
        expect(pages.includes("'apps-zone':")).toBe(true);
    });
});
