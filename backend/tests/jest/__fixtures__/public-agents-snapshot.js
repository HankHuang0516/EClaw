/**
 * 公開版 Agent 動態的測試資料：形狀跟 Mac 上的收集程式給中樞的一樣，每個可以寫字的地方都塞了看起來像私人資料的字。
 * 全部是編的（帳號、主機名稱、IP 都是假的）。
 */
'use strict';

const NOW = Date.UTC(2026, 11, 15, 11, 30, 27, 123);
const MIN = 60000, HOUR = 3600000;
const SECRET = 'SYNTHETIC_PRIVATE_do_not_copy';
// Account-looking values a Muse's tab, profile or role could carry (all made up).
const ACCOUNTS = ['someone_gmail_muse-3', 'fake.person@example.test', '@fake_handle', 'Profile 7', 'fake_user_muse.ai'];

// A snapshot shaped like the Mac collector's, with private-looking text in every free-text place it has.
function rich() {
    const nodes = [
        { id: 'commander', kind: 'commander', label: '總指揮', role: 'Claude：派工、核對、merge ' + SECRET, status: 'working',
            usage: { leftPct: 41, resetAt: NOW + 3 * 24 * HOUR }, revive: { pct: 55, at: NOW + 3 * 24 * HOUR },
            meta: [['派工', '工作總站 ' + SECRET], ['最後動作', '19:20']] },
        { id: 'p-fb', kind: 'platform', label: 'FB', role: '主力 muse-1，備用 muse-4', status: 'ok', group: '上架平台', work: { done24h: 18, active: null, unit: '件', lastAt: NOW - HOUR }, meta: [['24 小時輪次', '9 輪']] },
        { id: 'p-threads', kind: 'platform', label: 'Threads', role: '主力 muse-2', status: 'ok', group: '上架平台', work: { done24h: 5, unit: '件' } },
        { id: 'p-dcard', kind: 'platform', label: 'Dcard', role: '主力 muse-3', status: 'idle', group: '上架平台' },
        { id: 'p-ruten', kind: 'platform', label: '露天', role: '主力 muse-5，備用 muse-6', status: 'ok', group: '上架平台' },
        { id: 'p-shopee', kind: 'platform', label: '蝦皮', role: '主力 muse-7', status: 'warn', group: '上架平台' },
        { id: 'p-carousell', kind: 'platform', label: '旋轉拍賣', role: '主力 muse-8', status: 'ok', group: '上架平台' },
        { id: 'p-new-market', kind: 'platform', label: ACCOUNTS[0], role: SECRET, status: 'ok', group: '上架平台' },
        { id: 'dot', kind: 'agent', label: 'Dot', role: 'WishlistAI 測試覆蓋率（PR 進 QA 分支）', status: 'working', group: 'Dot',
            work: { done24h: 3, active: 2, unit: '批', lastAt: NOW - 20 * MIN }, comm: { perHour: 1 }, meta: [['待審 PR', '2 個'], ['用量', '沒有上限']] },
        ...Array.from({ length: 14 }, (_, i) => ({
            id: 'muse-' + (i + 1), kind: 'agent', label: i === 2 ? ACCOUNTS[0] : 'muse-' + (i + 1), group: 'Muse',
            role: (i === 4 ? '露天 主力、派工 #31 ' : '待命 ') + ACCOUNTS[i % ACCOUNTS.length],
            status: ['working', 'idle', 'waiting', 'stuck', 'offline', 'standby', 'resting', 'unknown'][i % 8],
            usage: { leftPct: (i * 7) % 100, extraLeft: 6900000000, extraUsedPct: 12, perHour: 1.5, resetAt: NOW + 2 * 24 * HOUR, lowAt: NOW + 9 * HOUR },
            revive: { pct: 33, at: NOW + 2 * 24 * HOUR }, work: { done24h: 10 + i, active: 1, unit: '件', lastAt: NOW - 30 * MIN }, comm: { perHour: i % 5 },
            meta: [['方案', '免費方案'], ['手上的派工', '#3' + i + '（最後指示 19:0' + (i % 10) + '）'], ['用量讀於', '19:1' + (i % 10)], ['帳號', ACCOUNTS[i % ACCOUNTS.length]]],
        })),
        { id: 'console', kind: 'tool', label: 'Agent 工作總站', role: '替 Muse 按批准卡、看分頁、讀用量', status: 'ok', group: '工具', work: { done24h: 210, unit: '張', lastAt: NOW - MIN }, comm: { perHour: 12 }, meta: [['常駐程式', '運作中']] },
        { id: 'verifier', kind: 'tool', label: '上架核對', role: '每 5 分鐘看 state 分支 ' + SECRET, status: 'ok', group: '工具', work: { lastAt: NOW - 5 * MIN }, meta: [['上次核對', '19:25']] },
        { id: 'relay-watch', kind: 'tool', label: 'relay-watch on fake-host.example.test', role: SECRET, status: 'warn', group: '工具' },
    ];
    const muse = i => 'muse-' + i;
    const links = [
        ...Array.from({ length: 14 }, (_, i) => ({ from: 'commander', to: muse(i + 1), kind: 'dispatch', perHour: i % 4 })),
        { from: 'commander', to: 'dot', kind: 'dispatch', perHour: 1 }, { from: 'dot', to: 'commander', kind: 'report', label: 'PR #356' },
        { from: muse(1), to: 'p-fb', kind: 'assign', label: '主力' }, { from: muse(4), to: 'p-fb', kind: 'standby', label: '備用（準備中）' },
        { from: muse(2), to: 'p-threads', kind: 'assign', label: '主力' }, { from: muse(3), to: 'p-dcard', kind: 'assign', label: '主力' },
        { from: muse(5), to: 'p-ruten', kind: 'assign', label: '主力' }, { from: muse(6), to: 'p-ruten', kind: 'standby', label: '備用' },
        { from: muse(7), to: 'p-shopee', kind: 'assign', label: '主力' }, { from: muse(8), to: 'p-carousell', kind: 'assign', label: '主力' },
        ...Array.from({ length: 14 }, (_, i) => ({ from: 'console', to: muse(i + 1), kind: 'approve', perHour: i % 3 })),
        ...['p-fb', 'p-threads', 'p-dcard', 'p-ruten', 'p-shopee', 'p-carousell'].map(p => ({ from: 'verifier', to: p, kind: 'verify' })),
    ];
    const ev = (ago, node, kind, text) => ({ at: NOW - ago * MIN, node, kind, text });
    const events = [
        ev(1, 'p-ruten', 'listed', '露天 上架 10 件'),
        ev(2, 'p-fb', 'listed', 'FB 上架 18 件'),
        ev(3, 'p-carousell', 'skipped', '旋轉拍賣 這輪為了省用量跳過，沒有上架，不用處理'),
        ev(4, 'verifier', 'verified', '上架核對：新檢查 12 件，全部通過'),
        ev(5, 'verifier', 'failed', '上架核對：新檢查 9 件，2 件沒通過，要人工看'),
        ev(6, 'dot', 'merged', 'Dot PR #356 合併進 QA 分支'),
        ev(7, muse(7), 'dispatch', '總指揮派工 #23 給 muse-7'),
        ev(8, muse(4), 'dispatch', '總指揮放行 #22（muse-4）'),
        ev(9, muse(8), 'dispatch', '總指揮補充 #24 的做法給 muse-8'),
        ev(10, muse(5), 'report', 'muse-5 回報 #31 卡住，等總指揮處理'),
        ev(11, muse(5), 'report', 'muse-5 回報 #31 完成'),
        ev(12, muse(6), 'report', 'muse-6 收到 #33'),
        ev(13, muse(12), 'status', 'muse-12 開始入職（註冊、綁定中），完成前工作總站不碰它的分頁'),
        ev(14, muse(2), 'reconnect', 'muse-2 的分頁卡死 7 分鐘，總站關掉重開；對話不會丟，不用處理'),
        ev(15, muse(1), 'undelivered', '總站送給 muse-1 的訊息沒送到（畫面標「未確認送達」），已自動重送，不用處理'),
        ev(16, 'p-new-market', 'listed', ACCOUNTS[0] + ' 上架 4 件'),
        ev(17, 'p-shopee', 'listed', '蝦皮 上架 0 件'),
        ev(18, muse(3), 'note', SECRET),
        ev(19, muse(9), 'approval', SECRET + ' ' + ACCOUNTS[1]),
        ev(20, muse(10), 'handover', '交接 #40 ' + ACCOUNTS[2]),
        ev(21, 'console', 'listed', 'console 上架 99 件'),
        ev(22, muse(11), 'report', 'muse-11 ' + SECRET),
    ];
    return { v: 1, asOf: NOW, nodes, links, events };
}

module.exports = { NOW, MIN, HOUR, SECRET, ACCOUNTS, rich };
