/**
 * 公開版 Agent 動態 (Hank 2026-12-15「把APP作品集內的dot專案進度移除 然後把Agent動態移到APP作品集的層級並公開展示，不洩漏任何私密信息」
 * 「公開版 Agent 動態上，平台名稱要照實寫」): the public answer is rebuilt from a whitelist, never the hub's snapshot with
 * fields taken out. Synthetic data only; every private-looking value here is made up.
 * 看板 #197: the answer also carries the task flow, masked server-side (maskTask): no real card number, title,
 * note or PR link survives; the masked strings keep only length, spaces and the broad kind of each character.
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('supertest');
const pub = require('../../aihankapps-public-agents');
const { validateAgents, MAX_AGENTS, MAX_EVENTS, LARGEST } = require('../../aihankapps-hub-agents');
const collector = require('../../../tools/aihankapps-hub/agents');

const { NOW, MIN, HOUR, SECRET, ACCOUNTS, rich } = require('./__fixtures__/public-agents-snapshot');
const SECRET_TASK_TITLE = 'SECRET_TASK_TITLE_do_not_copy';
// Compact tasks shaped like hubTasks.loadCompact returns them, with private-looking content everywhere.
// Titles carry the real 【指定 muse-N】 prefix, as board-created tasks do (compactTask derives
// assigned from it; the renderer strips it for the flow rows).
function tasks() {
    return [
        { id: 197, title: '【指定 muse-2】Agent 動態兩處 100% 同圖，公開頁工作流卡資訊亂碼遮蔽（Hank #159，#131 後續）', status: 'coding',
            assigned: 'muse-2', claimedBy: 'muse-2', coder: 'muse-2', reviewer: 'muse-10', priority: 'P1',
            updatedAt: NOW - 5 * MIN, lastEventAt: NOW - MIN,
            events: [
                { actor: 'muse-2', from: 'claimed', to: 'coding', note: '收到，開始做。PR 見 https://github.com/HankHuang0516/EClaw/pull/999 ，不要外洩 ' + SECRET, at: NOW - MIN },
                { actor: 'admin', from: null, to: 'claimed', note: '指派給 muse-2：' + SECRET, at: NOW - 5 * MIN },
            ] },
        { id: 131, title: '【指定 muse-5】' + SECRET_TASK_TITLE, status: 'reviewing', assigned: 'muse-5', claimedBy: 'muse-5', coder: 'dot',
            reviewer: 'muse-2', priority: 'P2', updatedAt: NOW - HOUR, lastEventAt: NOW - 30 * MIN, events: [] },
        { id: 42, title: '【指定 muse-9】修復 ' + ACCOUNTS[0] + ' 的登入', status: 'awaiting_acceptance', assigned: 'muse-9', claimedBy: 'muse-9',
            coder: 'muse-9', reviewer: 'muse-10', priority: 'P0', updatedAt: NOW - 2 * HOUR, lastEventAt: NOW - 2 * HOUR,
            events: [{ actor: 'muse-9', from: 'verifying', to: 'awaiting_acceptance', note: 'E2E 通過，見 PR #123', at: NOW - 2 * HOUR }] },
    ];
}
// The same tasks as the database returns them to loadCompact (snake_case columns, no assigned).
function taskRows() {
    return tasks().map(t => ({ id: t.id, title: t.title, status: t.status, claimed_by: t.claimedBy, coder: t.coder,
        reviewer: t.reviewer, priority: t.priority, updated_at: t.updatedAt, last_event_at: t.lastEventAt,
        events: (t.events || []).map(e => ({ actor: e.actor, from_status: e.from, to_status: e.to, note: e.note, at: e.at })) }));
}

// Every string in a value, with the key it sits under.
function strings(value, key = '', out = []) {
    if (typeof value === 'string') out.push([key, value]);
    else if (Array.isArray(value)) value.forEach(v => strings(v, key, out));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, k, out);
    return out;
}
const PUBLIC_ID = /^(?:commander|dot|muse-[1-9]\d?|agent-[1-9]\d?|p-(?:fb|threads|fb-threads|dcard|ruten|shopee|carousell)|platform-[1-9]\d?|t-(?:console|verifier)|tool-[1-9]\d?)$/;
const NAMES = new Set(['總指揮', 'Dot', 'Agent', 'FB', 'Threads', 'FB＋Threads', 'Dcard', '露天', '蝦皮', '旋轉拍賣', '上架平台', '工作總站', '上架核對', '工具']);
const NAME = '(?:總指揮|Dot|Agent|Muse [1-9]\\d?|FB|Threads|FB＋Threads|Dcard|露天|蝦皮|旋轉拍賣|上架平台|工作總站|上架核對|工具)';
// The only sentences an event may say (zh-TW, with a space between Chinese and Latin letters or digits).
const SENTENCES = [
    `${NAME} 在 ?${NAME} ?上架了 \\d+ 件`, `${NAME} ?上架了 \\d+ 件`, `${NAME} ?這輪跳過`, `${NAME} ?檢查了 \\d+ 件，全部通過`,
    `${NAME} ?檢查了 \\d+ 件，\\d+ 件待複查`, `${NAME} ?合併了 \\d+ 個 PR`, `${NAME} ?派工給 ?${NAME}`, `${NAME} ?回報完成`,
    `${NAME} ?回報卡住`, `${NAME} ?收到派工`, `${NAME} ?開始入職`, `${NAME} ?的分頁已自動修復`,
].map(s => new RegExp('^' + s + '$'));
const ENUMS = new Set([...pub.KINDS, ...pub.STATUSES, ...pub.LINK_KINDS, ...pub.EVENT_KINDS]);

// Every string the public answer holds is one of: a fixed word, a public id, a fixed name, a fixed sentence,
// a task status/priority, a public code name, or a masked string (mask glyphs and spaces only).
const MASKED = v => pub.MASKED_RE.test(v);
const IDENTITY = /^(?:commander|dot|muse-[1-9]\d?)$/;
function freeText(out) {
    return strings(out).filter(([key, s]) => {
        if (key === 'kind' || key === 'status') return !ENUMS.has(s) && !pub.TASK_STATUSES.includes(s);
        if (key === 'id') return !PUBLIC_ID.test(s) && !MASKED(s);
        if (key === 'from' || key === 'to') return !PUBLIC_ID.test(s) && !pub.TASK_STATUSES.includes(s);
        if (key === 'who' || key === 'holder') return !PUBLIC_ID.test(s);
        if (key === 'name') return !NAMES.has(s) && !/^Muse [1-9]\d?$/.test(s);
        if (key === 'text') return !SENTENCES.some(re => re.test(s));
        if (key === 'title' || key === 'note') return !MASKED(s);
        if (key === 'actor' || key === 'assigned' || key === 'claimedBy' || key === 'coder' || key === 'reviewer') return !IDENTITY.test(s) && !MASKED(s);
        if (key === 'priority') return !['P0', 'P1', 'P2', 'P3'].includes(s);
        return true;
    });
}

describe('public answer is rebuilt from a whitelist', () => {
    test('only kind, name, status, links and per-hour counts; nothing else of the snapshot', () => {
        const snap = rich();
        expect(validateAgents(snap, NOW)).toEqual(snap); // the hub would take this snapshot as it is
        const out = pub.publicAgents(snap, undefined, undefined, tasks());
        expect(Object.keys(out).sort()).toEqual(['asOf', 'battery', 'events', 'holder', 'links', 'nodes', 'overview', 'tasks', 'v']);
        expect(Object.keys(out.overview).sort()).toEqual(['agents', 'stuck', 'unknown', 'waiting', 'working']); // one agent of this snapshot is unread
        // 總電量（看板 #199）：只有彙總 % 與計數，個別用量與 token 總量都不在裡面
        expect(Object.keys(out.battery).sort()).toEqual(['counted', 'extraMissing', 'history', 'missing', 'muses', 'pct']);
        for (const n of out.nodes) expect(['id', 'kind', 'name', 'status', 'perHour', 'donePerHour', 'tier']).toEqual(expect.arrayContaining(Object.keys(n)));
        for (const l of out.links) expect(['from', 'to', 'kind', 'perHour']).toEqual(expect.arrayContaining(Object.keys(l)));
        for (const e of out.events) expect(['at', 'kind', 'who', 'to', 'n', 'm', 'text']).toEqual(expect.arrayContaining(Object.keys(e)));
        expect(Object.keys(out.tasks).sort()).toEqual(['items', 'visible']);
        expect(out.tasks.visible).toBe(true);
        expect(out.tasks.items).toHaveLength(3);
        for (const t of out.tasks.items) expect(Object.keys(t).sort()).toEqual(['assigned', 'claimedBy', 'coder', 'events', 'id', 'lastEventAt', 'priority', 'reviewer', 'status', 'title', 'updatedAt']);
        for (const t of out.tasks.items) for (const e of t.events) expect(Object.keys(e).sort()).toEqual(['actor', 'at', 'from', 'note', 'to']);
        const text = JSON.stringify(out);
        for (const word of ['usage', 'leftPct', 'extra', 'revive', 'meta', 'role', 'label', 'group', 'work', 'done24h', 'comm', 'lastAt', 'resetAt'])
            expect([word, text.includes('"' + word + '"')]).toEqual([word, false]);
    });

    test('no free text from the snapshot reaches it: every string is a fixed word, a public id, a fixed name or a fixed sentence', () => {
        const out = pub.publicAgents(rich(), undefined, undefined, tasks());
        expect(freeText(out)).toEqual([]);
        const text = JSON.stringify(out);
        expect(text).not.toContain(SECRET);
        for (const leak of ['#', '免費方案', '19:2', 'QA 分支', 'example.test', 'fake-host', '備用（準備中）', '主力', '沒有上限', '"console"', '"verifier"', 'relay-watch', 'p-new-market',
            SECRET_TASK_TITLE, 'Hank #159', '#131', 'github.com', 'pull/999', 'EClaw', 'PR #123', '指派給', '不要外洩', '收到，開始做', 'E2E 通過'])
            expect([leak, text.includes(leak)]).toEqual([leak, false]);
    });

    test('no Muse account, mail address, handle or profile name, in any form', () => {
        const text = JSON.stringify(pub.publicAgents(rich(), undefined, undefined, tasks()));
        for (const account of ACCOUNTS) expect([account, text.includes(account)]).toEqual([account, false]);
        expect(text).not.toMatch(/@/);
        // (no underscore check here: task statuses such as awaiting_acceptance carry one; freeText above
        // already holds every string to a fixed word, a code name or a mask)
        expect(text).not.toMatch(/gmail|yahoo|outlook|hotmail|icloud|proton|muse\.ai|Profile/i);
        // a Muse is its number only, whatever its label says; its size bucket comes from its 24h count (12 → 中)
        const m3 = pub.publicAgents(rich()).nodes.find(n => n.id === 'muse-3');
        expect(m3).toEqual({ id: 'muse-3', kind: 'agent', name: 'Muse 3', status: 'waiting', perHour: 2, tier: 1 });
    });

    test('names: 總指揮, Dot, Muse N; platforms as they are; tools from the table, anything else 工具 / 上架平台', () => {
        const by = Object.fromEntries(pub.publicAgents(rich()).nodes.map(n => [n.id, n.name]));
        expect(by).toMatchObject({ commander: '總指揮', dot: 'Dot', 'muse-1': 'Muse 1', 'muse-14': 'Muse 14',
            'p-fb': 'FB', 'p-threads': 'Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣',
            'platform-1': '上架平台', 't-console': '工作總站', 't-verifier': '上架核對', 'tool-1': '工具' });
        expect(pub.PLATFORMS).toEqual({ 'p-fb': 'FB', 'p-threads': 'Threads', 'p-fb-threads': 'FB＋Threads', 'p-dcard': 'Dcard', 'p-ruten': '露天', 'p-shopee': '蝦皮', 'p-carousell': '旋轉拍賣' });
        expect(pub.TOOLS).toEqual({ console: { id: 't-console', name: '工作總站' }, verifier: { id: 't-verifier', name: '上架核對' } });
        // an agent that is neither Dot nor a numbered Muse is 「Agent」; a second commander is not shown
        const odd = rich();
        odd.nodes.push({ id: 'muse-x', kind: 'agent', label: ACCOUNTS[1], status: 'ok' }, { id: 'cmd-2', kind: 'commander', label: SECRET, status: 'ok' }, { id: 'muse-05', kind: 'agent', label: 'muse-05', status: 'idle' });
        const out = pub.publicAgents(odd);
        expect(out.nodes.filter(n => n.kind === 'commander')).toHaveLength(1);
        expect(out.nodes.find(n => n.id === 'agent-1')).toEqual({ id: 'agent-1', kind: 'agent', name: 'Agent', status: 'ok' });
        expect(out.nodes.filter(n => n.id === 'muse-5')).toHaveLength(1); // muse-05 is the same Muse 5: shown once
        expect(freeText(out)).toEqual([]);
    });

    test('donePerHour is the rounded integer count and tier is the done24h size bucket (#289)', () => {
        const s = { v: 1, asOf: NOW, nodes: [
            { id: 'muse-1', kind: 'agent', label: 'muse-1', status: 'working', work: { done24h: 62, donePerHour: 2.6 } },
            { id: 'muse-2', kind: 'agent', label: 'muse-2', status: 'idle', work: { done24h: 10, donePerHour: 0.4 } },
            { id: 'muse-3', kind: 'agent', label: 'muse-3', status: 'idle', work: { done24h: 0, donePerHour: null } },
            { id: 'muse-4', kind: 'agent', label: 'muse-4', status: 'idle', work: { done24h: 1 } },
            { id: 'muse-5', kind: 'agent', label: 'muse-5', status: 'idle', work: { done24h: 29, donePerHour: 1.2 } },
            { id: 'muse-6', kind: 'agent', label: 'muse-6', status: 'idle', work: { done24h: 30, donePerHour: 1.3 } },
            { id: 'muse-7', kind: 'agent', label: 'muse-7', status: 'idle' },
            { id: 'muse-8', kind: 'agent', label: 'muse-8', status: 'idle', work: { lastAt: NOW } },
            { id: 'dot', kind: 'agent', label: 'Dot', status: 'working', work: { done24h: 3, donePerHour: 0.1 } },
            { id: 'p-fb', kind: 'platform', label: 'FB', status: 'ok', work: { done24h: 18, donePerHour: 2.6 } },
            { id: 'console', kind: 'tool', label: '工作總站', status: 'ok', work: { done24h: 210, donePerHour: 5.5 } },
        ], links: [], events: [] };
        const out = pub.publicAgents(s);
        const by = Object.fromEntries(out.nodes.map(n => [n.id, n]));
        expect(by['muse-1']).toEqual({ id: 'muse-1', kind: 'agent', name: 'Muse 1', status: 'working', donePerHour: 3, tier: 2 });
        expect(by['muse-2']).toEqual({ id: 'muse-2', kind: 'agent', name: 'Muse 2', status: 'idle', donePerHour: 0, tier: 1 });
        expect(by['muse-3']).toEqual({ id: 'muse-3', kind: 'agent', name: 'Muse 3', status: 'idle', tier: 0 });
        expect(by['muse-4']).toEqual({ id: 'muse-4', kind: 'agent', name: 'Muse 4', status: 'idle', tier: 1 });
        expect(by['muse-5']).toEqual({ id: 'muse-5', kind: 'agent', name: 'Muse 5', status: 'idle', donePerHour: 1, tier: 1 });
        expect(by['muse-6']).toEqual({ id: 'muse-6', kind: 'agent', name: 'Muse 6', status: 'idle', donePerHour: 1, tier: 2 });
        expect(by['muse-7']).toEqual({ id: 'muse-7', kind: 'agent', name: 'Muse 7', status: 'idle' });
        expect(by['muse-8']).toEqual({ id: 'muse-8', kind: 'agent', name: 'Muse 8', status: 'idle' });
        expect(by.dot).toEqual({ id: 'dot', kind: 'agent', name: 'Dot', status: 'working', donePerHour: 0, tier: 1 });
        // tier 只給 Agent 節點（球體大小是 Agent 的概念）：平台／工具有 done24h 也不帶 tier
        expect(by['p-fb']).toEqual({ id: 'p-fb', kind: 'platform', name: 'FB', status: 'ok', donePerHour: 3 });
        expect(by['t-console']).toEqual({ id: 't-console', kind: 'tool', name: '工作總站', status: 'ok', donePerHour: 6 });
        // the 1-decimal value and done24h itself never leave: only the rounded integer and the 3-bucket tier
        const text = JSON.stringify(out);
        expect(text).not.toContain('"done24h"');
        expect(text).not.toContain('2.6');
        for (const n of out.nodes) if (n.donePerHour !== undefined) expect(Number.isInteger(n.donePerHour)).toBe(true);
    });

    test('statuses, link kinds and counts come from fixed lists and numbers only', () => {
        const s = rich();
        s.nodes[9].status = 'secret-status';
        s.links[0].perHour = 2.6;
        s.links[1].perHour = 'many';
        const out = pub.publicAgents(s);
        expect(out.nodes.find(n => n.id === 'muse-1').status).toBe('unknown');
        expect(out.links[0]).toEqual({ from: 'commander', to: 'muse-1', kind: 'dispatch', perHour: 3 });
        expect(out.links[1]).toEqual({ from: 'commander', to: 'muse-2', kind: 'dispatch' });
        expect(out.links.find(l => l.kind === 'report')).toEqual({ from: 'dot', to: 'commander', kind: 'report' });
        expect(out.links.filter(l => l.from === 'tool-1' || l.to === 'tool-1')).toEqual([]);
    });
});

describe('tasks are masked before they leave the backend (#197)', () => {
    test('no real card number, title, note or PR link survives; masked ids are unique and keep their length', () => {
        const out = pub.publicAgents(rich(), undefined, undefined, tasks());
        const masked = out.tasks.items;
        expect(masked.map(t => t.id)).toHaveLength(3);
        // same digit count, different gibberish: #197 and #131 must not collide, #42 is shorter
        expect(masked.map(t => t.id.length)).toEqual([3, 3, 2]);
        expect(new Set(masked.map(t => t.id)).size).toBe(3);
        for (const t of masked) expect(pub.MASKED_RE.test(t.id)).toBe(true);
        // titles keep their length (so the layout does not move) and nothing else
        const real = tasks();
        masked.forEach((t, i) => {
            expect([...t.title].length).toBe([...real[i].title].length);
            expect(pub.MASKED_RE.test(t.title)).toBe(true);
        });
        // code names stay (they are already on the map); any other actor is masked, never copied
        expect(masked[0].claimedBy).toBe('muse-2');
        expect(masked[0].coder).toBe('muse-2');
        expect(masked[0].reviewer).toBe('muse-10');
        expect(masked[1].coder).toBe('dot');
        expect(masked[0].events[0].actor).toBe('muse-2');
        expect(masked[0].events[1].actor).toBe('×××××');
        expect(masked[0].events[0].from).toBe('claimed');
        expect(masked[0].events[0].to).toBe('coding');
        // the PR link inside the note is masked with the rest of the note, same length
        expect(masked[0].events[0].note).toBe(pub.maskText(tasks()[0].events[0].note));
        expect(masked[2].events[0].note).toBe(pub.maskText('E2E 通過，見 PR #123'));
        // status, priority and times are not work content: they stay
        expect(masked.map(t => [t.status, t.priority])).toEqual([['coding', 'P1'], ['reviewing', 'P2'], ['awaiting_acceptance', 'P0']]);
        expect(masked[0].updatedAt % MIN).toBe(0);
        expect(masked[0].lastEventAt).toBe(NOW - MIN - NOW % MIN);
        expect(freeText(out)).toEqual([]);
    });

    test('a note is masked to its first line, at most 120 characters, like the hub detail shows', () => {
        const long = '第一行' + '字'.repeat(150) + '\n第二行 ' + SECRET;
        const one = pub.maskTask({ id: 7, title: 't', status: 'open', events: [{ actor: 'muse-1', from: null, to: 'open', note: long, at: NOW }] });
        expect(one.events[0].note.length).toBe(120);
        expect(one.events[0].note).not.toContain(SECRET);
        expect(pub.MASKED_RE.test(one.events[0].note)).toBe(true);
        expect(pub.maskTask({ id: 7, title: '', status: 'secret-status', priority: 'P9', events: [{ actor: 'hank', from: 'nope', to: 'coding', note: null, at: 'soon' }] }))
            .toMatchObject({ status: 'open', priority: 'P2', events: [{ actor: '××××', from: null, to: 'coding', note: null, at: null }] });
    });

    test('no tasks, or a failed task read, still answers the map (the task block alone says so)', () => {
        expect(pub.publicAgents(rich()).tasks).toEqual({ visible: true, items: [] });
        expect(pub.publicAgents(rich(), undefined, undefined, null).tasks).toEqual({ visible: true, items: [] });
        expect(pub.publicAgents(rich(), undefined, undefined, { error: true }).tasks).toEqual({ visible: true, error: true, items: [] });
        expect(pub.publicAgents(rich(), undefined, undefined, 'nope').tasks).toEqual({ visible: true, items: [] });
    });

    test('the task list has its own byte budget: over it the oldest-updated tasks go, never the map', () => {
        const many = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, title: '標題'.repeat(20), status: 'coding',
            updatedAt: NOW - i * MIN, lastEventAt: NOW - i * MIN,
            events: [{ actor: 'muse-1', from: null, to: 'coding', note: '說明'.repeat(60), at: NOW - i * MIN }] }));
        const small = { nodes: 40, links: 80, events: 20, bytes: 16 * 1024, tasks: 100, taskBytes: 2000 };
        const out = pub.publicAgents(rich(), small, undefined, many);
        expect(Buffer.byteLength(JSON.stringify(out.tasks))).toBeLessThanOrEqual(2000);
        expect(out.nodes.length).toBeGreaterThan(0);
        expect(out.tasks.items.length).toBeGreaterThan(0);
        expect(out.tasks.items.length).toBeLessThan(100);
        // the survivors are the most recently updated (the tail of the list went first)
        expect(out.tasks.items[0].title).toBe(pub.maskText('標題'.repeat(20)));
        const full = pub.publicAgents(rich(), undefined, undefined, many);
        expect(Buffer.byteLength(JSON.stringify(full.tasks))).toBeLessThanOrEqual(pub.LIMITS.taskBytes);
        expect(full.tasks.items).toHaveLength(100);
        expect(pub.LIMITS).toEqual({ nodes: 40, links: 80, events: 20, bytes: 16 * 1024, perAgent: { nodes: 1, links: 4, bytes: 512 }, tasks: 100, taskBytes: 128 * 1024 });
    });

    test('看板 #197：超過任務位元組上限時先丟最舊的已結案卡，未結案卡全數保留，closedTotal 是輸入的已結案總數', () => {
        const open = Array.from({ length: 10 }, (_, i) => ({ id: 200 + i, title: '標題'.repeat(20), status: 'coding',
            updatedAt: NOW - i * MIN, lastEventAt: NOW - i * MIN,
            events: [{ actor: 'muse-1', from: null, to: 'coding', note: '說明'.repeat(60), at: NOW - i * MIN }] }));
        const closed = Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, title: '標題'.repeat(20), status: 'accepted',
            updatedAt: NOW - (10 + i) * MIN, lastEventAt: NOW - (10 + i) * MIN,
            events: [{ actor: 'muse-1', from: null, to: 'accepted', note: '說明'.repeat(60), at: NOW - (10 + i) * MIN }] }));
        const small = { nodes: 40, links: 80, events: 20, bytes: 16 * 1024, tasks: 100, taskBytes: 9000 };
        const out = pub.publicAgents(rich(), small, undefined, [...open, ...closed]);
        expect(Buffer.byteLength(JSON.stringify(out.tasks))).toBeLessThanOrEqual(9000);
        // 10 張未結案全數保留（最舊的未結卡 #119 類也不先丟），被丟的只會是已結案卡
        expect(out.tasks.items.filter(t => t.status !== 'accepted')).toHaveLength(10);
        expect(out.tasks.items.length).toBeLessThan(20);
        expect(out.tasks.closedTotal).toBe(10);
        // 沒有已結案卡時不附 closedTotal，空答案形狀不變
        expect(pub.publicAgents(rich(), small, undefined, open).tasks.closedTotal).toBeUndefined();
    });
});

describe('events are fixed sentences: numbers and the names above only', () => {
    test('each kind of event the collector writes becomes its sentence; anything else is dropped', () => {
        const out = pub.publicAgents(rich());
        expect(out.events.map(e => [e.kind, e.text])).toEqual([
            ['listed', 'Muse 5 在露天上架了 10 件'],
            ['listed', 'Muse 1 在 FB 上架了 18 件'],
            ['skipped', '旋轉拍賣這輪跳過'],
            ['verified', '上架核對檢查了 12 件，全部通過'],
            ['failed', '上架核對檢查了 9 件，2 件待複查'],
            ['merged', 'Dot 合併了 1 個 PR'],
            ['dispatch', '總指揮派工給 Muse 7'],
            ['stuck', 'Muse 5 回報卡住'],
            ['done', 'Muse 5 回報完成'],
            ['ack', 'Muse 6 收到派工'],
            ['joined', 'Muse 12 開始入職'],
            ['repaired', 'Muse 2 的分頁已自動修復'],
            ['listed', '上架平台上架了 4 件'],
        ]);
        // the numbers are in fields too, so a page can say them in another language; who and to are public ids
        expect(out.events[0]).toEqual({ at: NOW - NOW % MIN - MIN, kind: 'listed', who: 'muse-5', to: 'p-ruten', n: 10, text: 'Muse 5 在露天上架了 10 件' });
        expect(out.events[4]).toMatchObject({ kind: 'failed', who: 't-verifier', n: 9, m: 2 });
        expect(out.events[6]).toMatchObject({ kind: 'dispatch', who: 'commander', to: 'muse-7' });
        for (const e of out.events) expect(SENTENCES.some(re => re.test(e.text))).toBe(true);
    });

    test('a sentence never takes words from the event text, even when the text is shaped like one', () => {
        const s = rich();
        s.events = [
            { at: NOW, node: 'p-ruten', kind: 'listed', text: ACCOUNTS[1] + ' 上架 3 件 ' + SECRET },
            { at: NOW, node: 'muse-5', kind: 'report', text: 'muse-5 完成 ' + ACCOUNTS[0] },
            { at: NOW, node: 'dot', kind: 'merged', text: 'Dot PR #9999 合併進 ' + SECRET },
            { at: NOW, node: 'p-ruten', kind: 'listed', text: '露天 上架 1234567 件' },
            { at: NOW, node: 'muse-7', kind: 'dispatch', text: '總指揮派工 #23 給 ' + ACCOUNTS[2] },
        ];
        const out = pub.publicAgents(s);
        expect(out.events.map(e => e.text)).toEqual(['Muse 5 在露天上架了 3 件', 'Muse 5 回報完成', 'Dot 合併了 1 個 PR', '總指揮派工給 Muse 7']);
        expect(freeText(out)).toEqual([]);
    });

    test('a real collector snapshot maps the same way and copies nothing private', () => {
        const NOW2 = Date.UTC(2026, 11, 13, 2, 0, 0);
        const consoleState = {
            updatedAt: new Date(NOW2 - MIN).toISOString(),
            tabs: [{ label: 'muse-1', agent: 'someone_gmail_muse-1', alive: true, cards: 0, undelivered: [], stuckAllow: 0, recent: [{ role: 'muse', text: SECRET }] },
                { label: 'muse-2', agent: 'other_yahoo_muse-2', alive: true, cards: 2, undelivered: [], stuckAllow: 0, recent: [] }],
            dot: { state: 'READY', busy: true, waiting: false, needsHank: 0, selfText: SECRET },
            usage: { 'muse-1': { left: 23, hasExtra: true, extraLeft: 7000000000, plan: '免費方案', at: new Date(NOW2 - HOUR).toISOString() } },
        };
        const lines = [{ at: new Date(NOW2 - 7 * MIN).toISOString(), ev: 'send', by: 'cli', muse: 'muse-2', text: '【派工 #23】' + SECRET },
            { at: new Date(NOW2 - 25 * MIN).toISOString(), ev: 'tab-hung-reopen', muse: 'muse-2', detail: '分頁卡死 4 分鐘 ' + SECRET }].map(e => JSON.stringify(e));
        const roster = { platforms: { 'fb+threads': { primary: 'muse-1', standby: null }, ruten: { primary: 'muse-2', standby: null } } };
        const platformWork = { 'fb+threads': { done24h: 5, rounds24h: 2, skipped24h: 0, lastAt: NOW2 - HOUR, parts: { FB: 3, Threads: 2 }, runs: [{ at: NOW2 - HOUR, n: 3, skipped: false, part: 'Threads' }] },
            ruten: { done24h: 0, rounds24h: 1, skipped24h: 1, lastAt: NOW2 - 2 * HOUR, parts: {}, runs: [{ at: NOW2 - 2 * HOUR, n: 0, skipped: true, part: null }] } };
        const dot = { state: consoleState.dot, work: collector.dotWork([{ number: 356, state: 'MERGED', mergedAt: new Date(NOW2 - 30 * MIN).toISOString(), createdAt: new Date(NOW2 - HOUR).toISOString() }], NOW2) };
        const snap = collector.buildSnapshot({ now: NOW2, consoleState, logLines: lines, roster, platformWork, dot,
            verifier: { status: 'ok', lastAt: NOW2 - HOUR, meta: [], events: [{ at: NOW2 - 40 * MIN, node: 'verifier', kind: 'verified', text: '上架核對：新檢查 3 件，全部通過' }] }, claude: null, commanderActiveAt: NOW2 - MIN });
        expect(validateAgents(snap, NOW2)).toEqual(snap);
        const out = pub.publicAgents(snap);
        expect(out.events.map(e => e.text)).toEqual(['總指揮派工給 Muse 2', 'Muse 2 的分頁已自動修復', 'Dot 合併了 1 個 PR', '上架核對檢查了 3 件，全部通過', 'Muse 1 在 FB＋Threads 上架了 3 件', '露天這輪跳過']);
        expect(out.nodes.map(n => n.name)).toEqual(['總指揮', 'FB＋Threads', '露天', 'Muse 1', 'Muse 2', 'Dot', '工作總站', '上架核對']);
        expect(freeText(out)).toEqual([]);
        expect(JSON.stringify(out)).not.toMatch(/SYNTHETIC|gmail|yahoo|免費方案|#/);
    });

    test('times are to the minute, newest first, and not later than an hour after the snapshot', () => {
        const s = rich();
        s.events.push({ at: NOW + 2 * HOUR, node: 'p-ruten', kind: 'listed', text: '露天 上架 5 件' });
        const out = pub.publicAgents(s);
        expect(out.asOf % MIN).toBe(0);
        expect(out.asOf).toBe(NOW - NOW % MIN);
        for (const e of out.events) { expect(e.at % MIN).toBe(0); expect(e.at).toBeLessThanOrEqual(out.asOf + HOUR); }
        expect(out.events.map(e => e.at)).toEqual([...out.events.map(e => e.at)].sort((a, b) => b - a));
    });
});

describe('size', () => {
    // The largest snapshot the hub takes with `museCount` Muses: Dot, every platform, both tools, two lines per Muse and
    // every platform's lines, the most events, the longest numbers. 29 Muses are the 40 nodes and 80 links that used to be
    // the most the hub took (2026-12-23: its limits grow with the agents now, and so do this answer's).
    function largest(museCount = 29) {
        const nodes = [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }, { id: 'dot', kind: 'agent', label: 'Dot', status: 'working', comm: { perHour: 9999 } },
            ...Object.keys(pub.PLATFORMS).map(id => ({ id, kind: 'platform', label: id, status: 'warn' })),
            { id: 'console', kind: 'tool', label: 'c', status: 'ok', comm: { perHour: 9999 } }, { id: 'verifier', kind: 'tool', label: 'v', status: 'ok' }];
        for (let i = 1; i <= museCount; i++) nodes.push({ id: 'muse-' + (i + 9), kind: 'agent', label: 'muse-' + (i + 9), status: 'standby', comm: { perHour: 9999 } });
        const muses = nodes.filter(n => /^muse-/.test(n.id)), plats = Object.keys(pub.PLATFORMS);
        const links = [...muses.map(n => ({ from: 'commander', to: n.id, kind: 'dispatch', perHour: 9999 })), ...muses.map(n => ({ from: 'console', to: n.id, kind: 'approve', perHour: 9999 })),
            ...plats.map(p => ({ from: 'verifier', to: p, kind: 'verify' })), ...plats.map((p, i) => ({ from: muses[i].id, to: p, kind: 'assign', label: '主力' })),
            ...plats.map((p, i) => ({ from: muses[i + 7].id, to: p, kind: 'standby', label: '備用' })), { from: 'commander', to: 'dot', kind: 'dispatch', perHour: 9999 }];
        if (museCount === 29) expect([nodes.length, links.length]).toEqual([40, 80]);
        const events = Array.from({ length: MAX_EVENTS }, (_, i) => ({ at: NOW - i * MIN, node: 'p-carousell', kind: 'failed', text: '上架核對：新檢查 999999 件，999999 件沒通過' }))
            .map((e, i) => (i % 2 ? { ...e, node: 'verifier' } : { ...e, kind: 'listed', text: '旋轉拍賣 上架 999999 件' }));
        return { v: 1, asOf: NOW, nodes, links, events };
    }

    test('the largest snapshot the hub accepts fits in the public limit as it is, however many agents it has', () => {
        // 29 Muses (the old most), the 40 on 12/23, far more, and the most the hub keeps at all (Dot is the last agent)
        for (const count of [29, 40, 120, MAX_AGENTS - 1]) {
            const snap = largest(count);
            expect(validateAgents(snap, NOW)).toEqual(snap);
            const out = pub.publicAgents(snap);
            expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(pub.limitsAt(pub.LIMITS, count + 1).bytes);
            expect(out.nodes).toHaveLength(snap.nodes.length);
            expect(out.links).toHaveLength(snap.links.length);
            expect(out.events).toHaveLength(pub.LIMITS.events);
            expect(out.overview.agents).toBe(count + 1);
            expect(out.nodes.map(n => n.id)).toEqual(expect.arrayContaining(['dot', 't-console', 't-verifier', 'muse-' + (count + 9)]));
        }
        // in the collector's order (Muses first, then Dot and the tools) the last nodes stay too: with the old fixed 40
        // read, 40 Muses would have pushed Dot and both tools off this page
        const late = largest(40);
        late.nodes = [late.nodes[0], ...late.nodes.slice(11), ...late.nodes.slice(1, 11)];
        expect(late.nodes.slice(-3).map(n => n.id)).toEqual(['p-carousell', 'console', 'verifier']);
        expect(validateAgents(late, NOW)).toEqual(late);
        expect(pub.publicAgents(late).nodes.slice(-3).map(n => n.id)).toEqual(['p-carousell', 't-console', 't-verifier']);
        // the stored row is read as far as the hub can fill it
        expect(pub.READ).toEqual({ nodes: LARGEST.nodes, links: LARGEST.links, events: LARGEST.events });
        const snap = largest();
        const out = pub.publicAgents(snap);
        expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(pub.LIMITS.bytes);
        expect(pub.LIMITS).toEqual({ nodes: 40, links: 80, events: 20, bytes: 16 * 1024, perAgent: { nodes: 1, links: 4, bytes: 512 }, tasks: 100, taskBytes: 128 * 1024 });
    });

    test('over its own limit it drops old events, then idle links, then the last nodes, and still says nothing free', () => {
        const limits = { nodes: 30, links: 50, events: 10, bytes: 3000, tasks: 100, taskBytes: 128 * 1024 };
        const out = pub.publicAgents(largest(), limits, undefined, tasks());
        // the battery history rides outside the map's byte budget like the tasks (its own point caps
        // keep it small), so the map is measured without it; a full history stays under ~3.5KB on its own
        const { tasks: taskBlock, battery: { history, ...battery }, ...map } = out;
        expect(Buffer.byteLength(JSON.stringify({ ...map, battery }))).toBeLessThanOrEqual(3000);
        expect(Buffer.byteLength(JSON.stringify(taskBlock))).toBeLessThanOrEqual(128 * 1024);
        expect(out.nodes.length).toBeLessThanOrEqual(30);
        expect(out.nodes[0].id).toBe('commander');
        const ids = new Set(out.nodes.map(n => n.id));
        for (const l of out.links) { expect(ids.has(l.from)).toBe(true); expect(ids.has(l.to)).toBe(true); }
        for (const e of out.events) { if (e.who) expect(ids.has(e.who)).toBe(true); if (e.to) expect(ids.has(e.to)).toBe(true); }
        expect(freeText(out)).toEqual([]);
        // a huge stored value cannot make it bigger: anything beyond the hub's own counts is not read
        const huge = largest();
        huge.nodes = huge.nodes.concat(Array.from({ length: 500 }, (_, i) => ({ id: 'muse-' + (i % 99 + 1), kind: 'agent', label: 'x', status: 'ok' })));
        huge.events = Array.from({ length: 5000 }, () => huge.events[0]);
        const big = pub.publicAgents(huge);
        expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThanOrEqual(pub.limitsAt(pub.LIMITS, big.overview.agents).bytes);
        expect(new Set(big.nodes.map(n => n.id)).size).toBe(big.nodes.length);
        expect(big.events.length).toBeLessThanOrEqual(pub.LIMITS.events);
    });
});

describe('endpoint', () => {
    // A pool the hub's read-only helper can use: BEGIN READ ONLY, SET LOCAL, the SELECT, COMMIT.
    // pool.query answers the compact task read (the default loadTasks path); reads counts only the
    // agents-row SELECT, taskReads only the task SELECT.
    function fakePool(answer, taskRows = []) {
        const pool = { reads: 0, taskReads: 0, sql: [] };
        pool.connect = async () => ({
            query: async (sql, values) => {
                pool.sql.push(sql);
                if (/^SELECT/i.test(sql)) {
                    if (/FROM aihankapps_hub_sources/i.test(sql)) pool.reads += 1;
                    return answer(sql, values);
                }
                return { rows: [] };
            },
            release() {},
        });
        pool.query = async (sql, values) => {
            pool.sql.push(sql);
            if (/FROM aihankapps_hub_tasks/i.test(sql)) { pool.taskReads += 1; return { rows: taskRows }; }
            return { rows: [] };
        };
        return pool;
    }
    const appWith = (pool, opts = {}) => { const app = express(); app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} }, ...opts })); return app; };

    test('answers without sign-in, from the one stored row, with a public one-minute cache header', async () => {
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }), taskRows());
        const res = await request(appWith(pool)).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=60');
        expect(res.body).toEqual({ success: true, ...pub.publicAgents(rich(), undefined, undefined, tasks()) });
        expect(pool.sql.find(s => /^SELECT/i.test(s))).toMatch(/FROM aihankapps_hub_sources WHERE id = 'agents'/);
        expect(pool.sql[0]).toBe('BEGIN READ ONLY');
        expect(pool.taskReads).toBe(1);
        expect(freeText(res.body).filter(([k]) => k !== 'success')).toEqual([]);
    });

    test('the default task reader is the hub board compact reader, masked before it leaves', async () => {
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }), taskRows());
        const res = await request(appWith(pool)).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.body.tasks.items).toHaveLength(3);
        expect(res.body.tasks.items.map(t => t.id.length)).toEqual([3, 3, 2]);
        const text = JSON.stringify(res.body.tasks);
        for (const leak of [SECRET_TASK_TITLE, 'Hank #159', 'github.com', 'pull/999', SECRET]) expect(text).not.toContain(leak);
    });

    test('a failed task read only breaks the task block, never the map', async () => {
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }));
        const app = express();
        app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} }, loadTasks: async () => { throw new Error('tasks down'); } }));
        const res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.body.nodes.length).toBeGreaterThan(0);
        expect(res.body.tasks).toEqual({ visible: true, error: true, items: [] });
    });

    test('no snapshot yet (no row, an empty row, or no table yet) is an empty but valid answer', async () => {
        const empty = { success: true, v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, battery: { pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0, history: null }, nodes: [], links: [], events: [], tasks: { visible: true, items: [] } };
        for (const answer of [() => ({ rows: [] }), () => ({ rows: [{ agents: null }] }), () => { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }]) {
            const res = await request(appWith(fakePool(answer))).get('/api/aihankapps/agents/public');
            expect(res.status).toBe(200);
            expect(res.body).toEqual(empty);
        }
        expect(pub.publicAgents({ v: 1, nodes: 'nope' })).toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, battery: { pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0, history: null }, nodes: [], links: [], events: [], tasks: { visible: true, items: [] } });
        expect(pub.publicAgents(undefined)).toEqual({ v: 1, asOf: null, holder: null, overview: { agents: 0, working: 0, waiting: 0, stuck: 0 }, battery: { pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0, history: null }, nodes: [], links: [], events: [], tasks: { visible: true, items: [] } });
    });

    test('keeps the answer in memory for 60 seconds; readers at the same moment share one read', async () => {
        let t = NOW;
        const pool = fakePool(() => ({ rows: [{ agents: rich() }] }), taskRows());
        const app = appWith(pool, { now: () => t });
        await Promise.all(Array.from({ length: 5 }, () => request(app).get('/api/aihankapps/agents/public')));
        expect(pool.reads).toBe(1);
        expect(pool.taskReads).toBe(1);
        t += 59 * 1000;
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(1);
        expect(pool.taskReads).toBe(1);
        t += 2 * 1000;
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(2);
        expect(pool.taskReads).toBe(2);
        expect(pub.TTL_MS).toBe(60000);
    });

    test('a failed read says unavailable without detail, keeps the last good answer, and is not retried for a minute', async () => {
        let t = NOW, fail = true;
        const pool = fakePool(() => { if (fail) throw new Error('connect ECONNREFUSED fake-db.example.test ' + SECRET); return { rows: [{ agents: rich() }] }; });
        const app = appWith(pool, { now: () => t });
        let res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(503);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ success: false, errorCode: 'AGENTS_UNAVAILABLE' });
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(1);
        fail = false; t += 61 * 1000;
        res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        fail = true; t += 61 * 1000;
        res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.body.nodes.length).toBeGreaterThan(0);
    });

    test('read-only: other methods are not answered', async () => {
        const app = appWith(fakePool(() => ({ rows: [] })));
        expect((await request(app).post('/api/aihankapps/agents/public').send({})).status).toBe(404);
        expect((await request(app).get('/api/aihankapps/agents/private')).status).toBe(404);
    });
});

describe('portfolio: Dot 專案進度 is gone, Agent 動態 takes its place', () => {
    const backend = path.join(__dirname, '../..');
    const read = file => fs.readFileSync(path.join(backend, file), 'utf8');
    const redirectApp = () => { const app = express(); app.use(pub.redirectDotProgress); app.use((_req, res) => res.json({ untouched: true })); return app; };

    test.each(['/AiHankApps/dot-progress', '/AiHankApps/dot-progress/', '/AiHankApps/dot-progress/index.html', '/AiHankApps/dot-progress/?lang=en',
        '/AiHankApps/Dot-Progress/', '/AiHankApps/dot%2Dprogress/', '/AiHankApps/x/../dot-progress/', '/AiHankApps//dot-progress/'])('the old page %s goes back to the portfolio home', async url => {
        for (const method of ['get', 'head']) {
            const res = await request(redirectApp())[method](url);
            expect(res.status).toBe(302);
            expect(res.headers.location).toBe('/AiHankApps/');
            expect(res.headers['cache-control']).toBe('no-store');
        }
    });

    test.each(['/api/dot-progress/public', '/api/dot-progress/session', '/AiHankApps/', '/AiHankApps/agents/', '/AiHankApps/dot-progress-other/'])('%s is untouched', async url => {
        expect((await request(redirectApp()).get(url)).body).toEqual({ untouched: true });
    });

    test('the redirect and the public endpoint are mounted, the redirect before the portfolio\'s static files', () => {
        const s = read('index.js');
        const redirect = s.indexOf('app.use(aihankappsPublicAgents.redirectDotProgress)');
        expect(redirect).toBeGreaterThan(0);
        expect(redirect).toBeLessThan(s.indexOf("app.use('/AiHankApps', express.static"));
        expect(s).toMatch(/app\.use\('\/api\/aihankapps\/agents', aihankappsPublicAgents\.createRouter\(\{ getPool: \(\) => chatPool \}\)\)/);
        expect(s).toMatch(/app\.use\('\/api\/dot-progress', require\('\.\/dot-progress'\)/);
    });

    test('the portfolio home links Agent 動態 where Dot 專案進度 was, and no longer links the old page', () => {
        const html = read('public/AiHankApps/index.html');
        expect(html).not.toMatch(/href="dot-progress\/"/);
        expect(html).not.toContain('dot_progress_entry');
        expect(html).toMatch(/<a href="agents\/" data-i18n="agents_public_entry"[^>]*>Agent 動態<\/a>/);
    });

    test('the entry\'s words are in every language the old entry had', () => {
        const noop = () => {};
        const scope = { localStorage: { getItem: noop, setItem: noop }, navigator: { language: 'en' }, window: { location: { search: '' } }, setTimeout: noop,
            document: { querySelectorAll: () => [], documentElement: { lang: 'en' }, addEventListener: noop, getElementById: () => null }, console: { log: noop, warn: noop, error: noop } };
        vm.runInNewContext(read('public/shared/i18n.js') + '\n;this._t = TRANSLATIONS;', scope);
        const withOld = Object.keys(scope._t).filter(lang => scope._t[lang].dot_progress_entry);
        expect(withOld.sort()).toEqual(['ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'ja', 'ko', 'ms', 'th', 'vi', 'zh', 'zh-CN']);
        for (const lang of withOld) expect([lang, typeof scope._t[lang].agents_public_entry]).toEqual([lang, 'string']);
    });
});

describe('fleet battery aggregate (#199)', () => {
    const muse = (id, usage) => ({ id, kind: 'agent', label: id, status: 'working', group: 'Muse', ...(usage ? { usage } : {}) });

    test('formula: weekly quota weighted by the median extra pool, extra by its real size', () => {
        // muse-1: weekly 50%, extra 800 left of a 1000 pool (20% used). muse-2: weekly 100%, extra 500/500.
        // weeklyUnit = median(1000, 500) = 750. pct = 100*(0.5*750+800 + 1*750+500) / (750+1000 + 750+500) = 80.8
        const nodes = [muse('muse-1', { leftPct: 50, extraLeft: 800, extraUsedPct: 20 }),
            muse('muse-2', { leftPct: 100, extraLeft: 500, extraUsedPct: 0 }),
            muse('muse-3', null), // usage not read yet: not counted, never invented
            { id: 'dot', kind: 'agent', label: 'Dot', status: 'idle', usage: { leftPct: 100, extraLeft: 999999999 } },
            { id: 'commander', kind: 'commander', label: '總指揮', status: 'working', usage: { leftPct: 100 } }];
        expect(pub.batteryOf(nodes)).toEqual({ pct: 80.8, muses: 3, counted: 2, missing: 1, extraMissing: 0 });
    });

    test('smart adjustment: adding a muse, a reset, and missing extra data all recompute', () => {
        const one = [muse('muse-1', { leftPct: 0, extraLeft: 100, extraUsedPct: 50 })]; // cap 200, W 200
        expect(pub.batteryOf(one).pct).toBe(25); // (0 + 100) / (200 + 200)
        const reset = [muse('muse-1', { leftPct: 100, extraLeft: 100, extraUsedPct: 50 })];
        expect(pub.batteryOf(reset).pct).toBe(75); // weekly reset refills its half
        const two = [...one, muse('muse-2', { leftPct: 100 })]; // new muse, no extra pool
        expect(pub.batteryOf(two)).toMatchObject({ muses: 2, counted: 2, missing: 0 });
        expect(pub.batteryOf(two).pct).toBe(50); // (0+100 + 200+0) / (200+200 + 200+0)
        const unread = [muse('muse-1', { leftPct: 40, extraLeft: null }),
            muse('muse-2', { leftPct: 80, extraLeft: 0, extraUsedPct: 100 })];
        // extra unread / exhausted: extra counts on neither side; no known pool -> weekly average
        expect(pub.batteryOf(unread)).toEqual({ pct: 60, muses: 2, counted: 2, missing: 0, extraMissing: 2 });
    });

    test('no extra pools at all: the battery is the weekly average; nothing read: pct null', () => {
        expect(pub.batteryOf([muse('muse-1', { leftPct: 40 }), muse('muse-2', { leftPct: 80 })]).pct).toBe(60);
        expect(pub.batteryOf([])).toEqual({ pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0 });
        expect(pub.batteryOf([muse('muse-1', null)]).pct).toBeNull();
        expect(pub.publicAgents(null).battery).toEqual({ pct: null, muses: 0, counted: 0, missing: 0, extraMissing: 0, history: null });
    });

    test('only the aggregate leaves: no per-muse usage or token totals in the public answer', () => {
        const out = pub.publicAgents(rich(), undefined, undefined, tasks());
        expect(Object.keys(out.battery).sort()).toEqual(['counted', 'extraMissing', 'history', 'missing', 'muses', 'pct']);
        const text = JSON.stringify(out);
        expect(text).not.toContain('6900000000'); // a muse's extraLeft never appears
        expect(text).not.toContain('"extraLeft"');
        expect(text).not.toContain('"leftPct"');
    });
});

describe('battery history (board 229)', () => {
    // An in-memory stand-in for the history table: rows are { at: Date, pct } (pg returns NUMERIC as
    // a string and TIMESTAMPTZ as a Date, so the read path hands those shapes back on purpose).
    function historyPool(snap, seed = []) {
        const rows = seed.map(r => ({ at: new Date(r.at), pct: r.pct }));
        const calls = { create: 0, insert: 0, del: 0 };
        const client = {
            query: async (sql, values) => {
                if (/FROM aihankapps_hub_sources/i.test(sql)) return { rows: [{ agents: snap }] };
                if (/^INSERT INTO aihankapps_hub_battery_history/i.test(sql)) {
                    calls.insert++;
                    const at = new Date(values[0]);
                    if (!rows.some(r => r.at.getTime() === at.getTime())) rows.push({ at, pct: values[1] });
                    return { rows: [] };
                }
                if (/^DELETE FROM aihankapps_hub_battery_history/i.test(sql)) {
                    calls.del++;
                    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].at.getTime() < values[0]) rows.splice(i, 1);
                    return { rows: [] };
                }
                if (/^SELECT at, pct FROM aihankapps_hub_battery_history/i.test(sql)) {
                    return { rows: rows.filter(r => r.at.getTime() >= values[0]).map(r => ({ at: r.at, pct: String(r.pct) })) };
                }
                return { rows: [] };
            },
            release() {},
        };
        const pool = { rows, calls, connect: async () => client,
            query: async sql => {
                if (/CREATE TABLE IF NOT EXISTS aihankapps_hub_battery_history/i.test(sql)) { calls.create++; return { rows: [] }; }
                return { rows: [] };
            } };
        return pool;
    }
    const snapAt = asOf => ({ v: 1, asOf, nodes: [
        { id: 'commander', kind: 'commander', label: '總指揮', status: 'working' },
        { id: 'muse-1', kind: 'agent', label: 'Muse 1', status: 'working', group: 'Muse', usage: { leftPct: 80, extraLeft: 1000, extraUsedPct: 0 } },
        { id: 'muse-2', kind: 'agent', label: 'Muse 2', status: 'working', group: 'Muse', usage: { leftPct: 60, extraLeft: 1000, extraUsedPct: 0 } },
    ], links: [], events: [] });
    // weeklyUnit = median(1000,1000) = 1000; pct = 100*((0.8+0.6)*1000 + 2000) / (2*1000 + 2000) = 85
    const PCT = 85;
    const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)); };

    test('buildBatteryHistory: sorts, dedupes, drops invalid and future points, splits 24h/7d', () => {
        expect(pub.batteryOf(snapAt(NOW).nodes).pct).toBe(PCT);
        const rows = [
            { at: new Date(NOW - 2 * HOUR), pct: '80' },
            { at: new Date(NOW - 26 * HOUR), pct: 70 },
            { at: new Date(NOW - 2 * HOUR), pct: 80 }, // duplicate time: kept once
            { at: new Date(NOW - HOUR), pct: 90.25 },
            { at: new Date(NOW + HOUR), pct: 99 }, // future: never shown as if it happened
            { at: 'not-a-date', pct: 50 },
            { at: new Date(NOW - 3 * HOUR), pct: 101 },
            { at: new Date(NOW - 3 * HOUR), pct: 'xx' },
            { at: new Date(NOW - 8 * 24 * HOUR), pct: 10 }, // older than 7 days: out of both ranges
        ];
        const h = pub.buildBatteryHistory(rows, NOW);
        expect(h.firstAt).toBe(NOW - 26 * HOUR);
        expect(h.points24h).toEqual([[NOW - 2 * HOUR, 80], [NOW - HOUR, 90.3]]);
        expect(h.points7d).toEqual([[NOW - 26 * HOUR, 70], [NOW - 2 * HOUR, 80], [NOW - HOUR, 90.3]]);
        expect(pub.buildBatteryHistory([], NOW)).toBeNull();
        expect(pub.buildBatteryHistory([{ at: new Date(NOW), pct: 101 }], NOW)).toBeNull();
    });

    test('downsampleHistory: keeps first and last, caps the points', () => {
        const pts = Array.from({ length: 200 }, (_, i) => ({ at: NOW - (199 - i) * MIN, pct: 50 + (i % 10) }));
        const day = pub.downsampleHistory(pts, 48);
        expect(day).toHaveLength(48);
        expect(day[0]).toEqual([pts[0].at, pts[0].pct]);
        expect(day[47]).toEqual([pts[199].at, pts[199].pct]);
        expect(pub.downsampleHistory(pts.slice(0, 10), 48)).toHaveLength(10);
        const week = pub.buildBatteryHistory(pts.map(p => ({ at: new Date(p.at), pct: p.pct })), NOW);
        expect(week.points7d).toHaveLength(96);
        expect(week.points24h).toHaveLength(48);
    });

    test('recordBatteryPoint: one row per snapshot version, prune older than 7 days, nothing invented', async () => {
        const pool = historyPool(snapAt(NOW));
        const first = await pub.recordBatteryPoint(pool, () => NOW);
        expect(first).toEqual({ recorded: true, at: NOW, pct: PCT });
        expect(pool.calls.create).toBe(1);
        expect(pool.rows).toHaveLength(1);
        // the same snapshot again: ON CONFLICT, no duplicate row
        await pub.recordBatteryPoint(pool, () => NOW + 15 * MIN);
        expect(pool.rows).toHaveLength(1);
        expect(pool.calls.insert).toBe(2);
        // a newer snapshot (usage moved): a second point
        const moved = snapAt(NOW + HOUR);
        moved.nodes[1].usage.leftPct = 40;
        const pool2 = historyPool(moved, [{ at: NOW, pct: PCT }]);
        const second = await pub.recordBatteryPoint(pool2, () => NOW + HOUR);
        expect(second.recorded).toBe(true);
        expect(pool2.rows).toHaveLength(2);
        // an 8-day-old point is pruned on the next tick
        const pool3 = historyPool(snapAt(NOW), [{ at: NOW - 8 * 24 * HOUR, pct: 50 }]);
        await pub.recordBatteryPoint(pool3, () => NOW);
        expect(pool3.rows).toHaveLength(1);
        expect(pool3.rows[0].pct).toBe(PCT);
        expect(pool3.calls.del).toBe(1);
        // nothing readable records nothing and is not an error
        const noBattery = { v: 1, asOf: NOW, nodes: [{ id: 'commander', kind: 'commander', label: '總指揮', status: 'working' }], links: [], events: [] };
        expect(await pub.recordBatteryPoint(historyPool(noBattery), () => NOW)).toEqual({ recorded: false, reason: 'no-battery' });
        expect(await pub.recordBatteryPoint(historyPool(null), () => NOW)).toEqual({ recorded: false, reason: 'no-battery' });
        const noAsOf = snapAt(NOW); delete noAsOf.asOf;
        expect(await pub.recordBatteryPoint(historyPool(noAsOf), () => NOW)).toEqual({ recorded: false, reason: 'no-asof' });
    });

    test('readBatteryHistory: the served shape from pg-shaped rows; a missing table is null, not a throw', async () => {
        const pool = historyPool(snapAt(NOW), [
            { at: NOW - 2 * HOUR, pct: 80 }, { at: NOW - HOUR, pct: 85 }]);
        const h = await pub.readBatteryHistory(pool, () => NOW);
        expect(h).toEqual({ firstAt: NOW - 2 * HOUR, points24h: [[NOW - 2 * HOUR, 80], [NOW - HOUR, 85]], points7d: [[NOW - 2 * HOUR, 80], [NOW - HOUR, 85]] });
        const missing = { connect: async () => ({ query: async () => { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }, release() {} }) };
        expect(await pub.readBatteryHistory(missing, () => NOW)).toBeNull();
        const broken = { connect: async () => { throw new Error('connect ECONNREFUSED'); } };
        expect(await pub.readBatteryHistory(broken, () => NOW)).toBeNull();
        expect(await pub.readBatteryHistory(null, () => NOW)).toBeNull();
    });

    test('publicAgents: history rides the answer, survives the byte-limit trim, stays small and aggregate-only', () => {
        const history = { firstAt: NOW - 7 * 24 * HOUR,
            points24h: Array.from({ length: 48 }, (_, i) => [NOW - (47 - i) * 30 * MIN, 80]),
            points7d: Array.from({ length: 96 }, (_, i) => [NOW - (95 - i) * 105 * MIN, 80]) };
        const out = pub.publicAgents(rich(), undefined, undefined, tasks(), history);
        expect(out.battery.history).toEqual(history);
        // a huge map trims nodes/links/events but the history is still there, whole
        const limits = { nodes: 30, links: 50, events: 10, bytes: 3000, tasks: 100, taskBytes: 128 * 1024 };
        const trimmed = pub.publicAgents(rich(), limits, undefined, tasks(), history);
        expect(trimmed.battery.history).toEqual(history);
        expect(Buffer.byteLength(JSON.stringify(history))).toBeLessThanOrEqual(4096);
        expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(pub.LIMITS.bytes + 4096);
        // points are [time, %] pairs only: no per-muse key can hide in them
        expect(JSON.stringify(out.battery.history)).not.toContain('leftPct');
        expect(JSON.stringify(out.battery.history)).not.toContain('extraLeft');
        expect(out.battery.history.points24h.every(p => p.length === 2 && p.every(Number.isFinite))).toBe(true);
        expect(pub.publicAgents(rich()).battery.history).toBeNull();
    });

    test('endpoint: the history rides the public answer; a failed history read only clears history', async () => {
        const historyRows = [{ at: new Date(NOW - 2 * HOUR), pct: '80' }, { at: new Date(NOW - HOUR), pct: '85' }];
        const pool = { reads: 0, taskReads: 0, sql: [] };
        pool.connect = async () => ({
            query: async sql => {
                pool.sql.push(sql);
                if (/^SELECT/i.test(sql)) {
                    if (/FROM aihankapps_hub_battery_history/i.test(sql)) return { rows: historyRows };
                    if (/FROM aihankapps_hub_sources/i.test(sql)) { pool.reads += 1; return { rows: [{ agents: snapAt(NOW) }] }; }
                    return { rows: [] };
                }
                return { rows: [] };
            },
            release() {},
        });
        pool.query = async sql => {
            pool.sql.push(sql);
            if (/FROM aihankapps_hub_tasks/i.test(sql)) { pool.taskReads += 1; return { rows: [] }; }
            return { rows: [] };
        };
        const app = express();
        app.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => pool, log: { error() {} }, now: () => NOW }));
        const res = await request(app).get('/api/aihankapps/agents/public');
        expect(res.status).toBe(200);
        expect(res.body.battery.pct).toBe(PCT);
        expect(res.body.battery.history).toEqual({ firstAt: NOW - 2 * HOUR,
            points24h: [[NOW - 2 * HOUR, 80], [NOW - HOUR, 85]], points7d: [[NOW - 2 * HOUR, 80], [NOW - HOUR, 85]] });
        expect(JSON.stringify(res.body.battery.history)).not.toContain('leftPct');
        // the history read shares the one-minute cache: no second read within the minute
        await request(app).get('/api/aihankapps/agents/public');
        expect(pool.reads).toBe(1);

        const failing = { connect: async () => ({
            query: async sql => {
                if (/FROM aihankapps_hub_battery_history/i.test(sql)) { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }
                if (/^SELECT/i.test(sql)) return { rows: [{ agents: snapAt(NOW) }] };
                return { rows: [] };
            },
            release() {},
        }), query: async () => ({ rows: [] }) };
        const app2 = express();
        app2.use('/api/aihankapps/agents', pub.createRouter({ getPool: () => failing, log: { error() {} }, now: () => NOW }));
        const res2 = await request(app2).get('/api/aihankapps/agents/public');
        expect(res2.status).toBe(200);
        expect(res2.body.battery.history).toBeNull();
        expect(res2.body.nodes.length).toBeGreaterThan(0);
    });

    test('startBatteryHistoryRecorder: one tick on start, every 15 minutes, stops cleanly, never re-enters', async () => {
        const pool = historyPool(snapAt(NOW));
        let cb = null, cleared = false;
        const stop = pub.startBatteryHistoryRecorder(() => pool, { now: () => NOW,
            setIntervalImpl: (fn, ms) => { cb = fn; expect(ms).toBe(pub.HISTORY_INTERVAL_MS); return 'timer-1'; },
            clearIntervalImpl: id => { expect(id).toBe('timer-1'); cleared = true; },
            log: { error() {} } });
        await flush();
        expect(pool.rows).toHaveLength(1); // the tick on start already recorded
        cb(); await flush();
        expect(pool.rows).toHaveLength(1); // same snapshot: no duplicate
        stop();
        expect(cleared).toBe(true);

        // a slow tick is not re-entered
        let release;
        const gate = new Promise(r => { release = r; });
        const slow = { connects: 0,
            connect: async () => { slow.connects++; await gate; return { query: async () => ({ rows: [] }), release() {} }; },
            query: async () => ({ rows: [] }) };
        let cb2 = null;
        pub.startBatteryHistoryRecorder(() => slow, { now: () => NOW,
            setIntervalImpl: (fn, ms) => { cb2 = fn; return 'timer-2'; },
            clearIntervalImpl: () => {}, log: { error() {} } });
        await flush();
        expect(slow.connects).toBe(1);
        cb2(); await flush();
        expect(slow.connects).toBe(1); // still the first tick: no second record started
        release(); await flush();
    });
});
