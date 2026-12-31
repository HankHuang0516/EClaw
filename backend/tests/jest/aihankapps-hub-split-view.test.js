'use strict';
// 看板 #132：管理中樞頁雙頁模式開關。
// 沿用網頁板設定（portal/settings.html）的頁面模式契約：
// 同一個 localStorage 鍵 'eclaw-view-mode'（single/split）、僅限桌面版 ≥1200px、
// 窄螢幕藏開關；雙頁為兩個 pane 並排（網頁板 workspace.html 的 iframe 做法）。
const fs = require('fs');
const path = require('path');

const read = rel => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const html = read('../../aihankapps-hub/index.html');
const css = read('../../aihankapps-hub/hub.css');
const app = read('../../aihankapps-hub/hub-app.js');
const hub = read('../../aihankapps-hub.js');

describe('hub split view toggle (board #132)', () => {
    test('screen-plus icon button sits right after the theme button with pressed state', () => {
        const themeAt = html.indexOf('id="theme-btn"');
        const splitAt = html.indexOf('id="split-btn"');
        expect(themeAt).toBeGreaterThan(-1);
        expect(splitAt).toBeGreaterThan(themeAt);
        // 深淺色 icon 旁邊：兩顆按鈕之間沒有其他按鈕
        expect(html.slice(html.indexOf('</button>', themeAt), html.lastIndexOf('<button', splitAt))).not.toContain('<button');
        expect(html).toContain('data-act="split-toggle"');
        expect(html).toContain('aria-pressed="false"');
        expect(html).toContain('aria-label="啟用雙頁面"');
        expect(html).toContain('僅限桌面版 ≥1200px');
        // 電腦螢幕中間一個 + 號
        expect(html).toContain('<symbol id="i-screen-plus"');
        expect(html).toContain('href="#i-screen-plus"');
    });

    test('reuses the portal view-mode key and the >=1200px desktop gate', () => {
        expect(app).toContain("const SPLIT_KEY = 'eclaw-view-mode'");
        expect(app).toContain("localStorage.getItem(SPLIT_KEY) === 'split'");
        expect(app).toContain("splitWanted ? 'split' : 'single'");
        expect(app).toContain('window.innerWidth >= 1200');
        // <1200px 藏開關（照 settings displayCard），偏好保留、放大自動恢復
        expect(css).toContain('@media (max-width:1199px){#split-btn{display:none}}');
        expect(app).toContain('splitEligible() !== lastSplitEligible');
    });

    test('second pane is a same-origin hub iframe that cannot recurse', () => {
        expect(app).toContain("pane.src = location.pathname + '?hubPane=split' + (storedPaneHash() || location.hash)");
        expect(app).toContain("get('hubPane') === 'split'");
        expect(app).toContain('!splitEmbedded && window.innerWidth >= 1200');
        expect(css).toContain('body.hub-embedded #split-btn{display:none}');
        expect(css).toContain('body.hub-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)');
        expect(css).toContain('.hub-split-pane{position:sticky');
        // CSP 要放行同源 iframe，否則 default-src 'none' 會擋掉第二頁
        expect(hub).toContain("\"frame-src 'self'\"");
        expect(hub).toContain("\"frame-ancestors 'self'\"");
    });

    test('toggling preserves scroll, draft and focus by not re-rendering', () => {
        expect(app).toContain("'split-toggle': toggleSplit");
        expect(app).toContain('applySplit(true)');
        expect(app).toContain('.commander-chat-list');
        expect(app).toContain('window.scrollTo(0, y)');
        const toggle = app.slice(app.indexOf('function toggleSplit()'), app.indexOf("window.addEventListener('storage'"));
        expect(toggle).not.toContain('render(');
        expect(toggle).toContain('if (!splitEligible()) return;');
    });

    test('mode and theme stay in sync across panes via storage events', () => {
        expect(app).toContain("window.addEventListener('storage'");
        expect(app).toContain('e.key === SPLIT_KEY');
        expect(app).toContain("e.key === 'hub.theme'");
    });

    // 看板 #1331（Hank #631）：右格又帶一條頂部列、半格放不下的標籤藏在看不見的捲動裡。
    // 版面由 tests/browser/aihankapps-hub-layout.cjs 用真的瀏覽器量；這裡擋最明顯的改回去。
    test('the pane shares the outer header and no tab is hidden behind a scroll', () => {
        expect(app).toContain('const inPane = splitEmbedded && window.parent !== window');
        expect(app).toContain("document.body.classList.add('hub-in-pane')");
        expect(css).toContain('body.hub-in-pane .top{display:none}');
        const nav = css.match(/body\.hub-split \.nav\{[^}]*\}/)[0];
        expect(nav).toContain('flex-wrap:wrap');
        expect(nav).not.toContain('overflow-x:auto');
        // 黏在頂部的東西都跟著頂部列高度走，右格沒有頂部列時不會空一條
        expect(css).not.toMatch(/top:calc\(env\(safe-area-inset-top,0px\) \+ 52px\)/);
    });

    // 看板卡 1453：分割畫面重新整理／自動更新要維持之前的頁面。
    // 右格選的頁存瀏覽器儲存，建右格優先還原；以前用左格 hash，
    // 重新整理右格就跳回左格那頁／默認畫面。
    test('the pane page is remembered and restored across reloads', () => {
        expect(app).toContain("const PANE_HASH_KEY = 'hub.splitPaneHash'");
        // 右格換頁回報父頁，父頁只存形狀合法的 hash
        expect(app).toContain("{ hubPane: 'hash', hash: location.hash }");
        expect(app).toContain("e.data.hubPane === 'hash') rememberPaneHash(e.data.hash)");
        expect(app).toContain("window.addEventListener('hashchange', reportPaneHash)");
        // 建右格先還原存的頁，沒有存的才跟左格同頁（第一次開雙頁的舊行為）
        expect(app).toContain('(storedPaneHash() || location.hash)');
        // 右格載入完成也記一次，涵蓋右格內點連結換頁後直接重新整理的情況
        expect(app).toContain('rememberPaneHash(pane.contentWindow.location.hash)');
        // 切完右格頁馬上重新整理：離開前直接讀右格當下的頁記下來
        expect(app).toContain("window.addEventListener('beforeunload', rememberPaneNow)");
        expect(app).toContain("window.addEventListener('pagehide', rememberPaneNow)");
    });

    test('an invalid saved pane page falls back instead of breaking the pane', () => {
        const m = app.match(/const validPaneHash = h => \(typeof h === 'string' && (\/[^/]+\/)\\.test\(h\) \? h : ''\);/);
        expect(m).not.toBeNull();
        const validPaneHash = h => (typeof h === 'string' && eval(m[1]).test(h) ? h : '');
        expect(validPaneHash('#alerts')).toBe('#alerts');
        expect(validPaneHash('#tasks-1453')).toBe('#tasks-1453');
        expect(validPaneHash('#app-abc_1')).toBe('#app-abc_1');
        expect(validPaneHash('')).toBe('');
        expect(validPaneHash(null)).toBe('');
        expect(validPaneHash('#<script>')).toBe('');
        expect(validPaneHash('javascript:alert(1)')).toBe('');
        expect(validPaneHash('#' + 'a'.repeat(65))).toBe('');
        // 形狀合法但頁面不存在：parseHash 退回總覽，不白畫面
        expect(app).toContain("else { S.view = 'overview'; S.app = null; }");
    });

    test('auto update redraws data without recreating the pane or resetting its page', () => {
        // pane.src 只在建右格時設一次；自動更新的計時器不碰它
        expect(app.match(/pane\.src =/g)).toHaveLength(1);
        const timers = app.split('\n').filter(l => l.includes('setInterval(')).join('\n');
        expect(timers).not.toContain('applySplit');
        expect(timers).not.toContain('pane.src');
        expect(timers).not.toContain('location.hash =');
    });

    test('pause and search still work in the pane without its own header', () => {
        expect(app).toContain("{ hubPane: 'live', on: S.live }");
        expect(app).toContain("e.source === window.parent && e.data.hubPane === 'live'");
        expect(app).toContain('在這一格搜尋 APP、指標、功能');
    });
});
