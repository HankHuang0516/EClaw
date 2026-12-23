/* global describe, test, expect */
'use strict';

// #881 排程統一管理：排程區由 routine 旗標推導、默認收合、可移除單個並通知單位。
// 前端為瀏覽器 IIFE 無法直接 require，以原始碼契約 + 分區邏輯重算驗證；
// 正式站行為另由 Playwright E2E（fixture 實走移除）證明，證據在看板 #881。
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.css'), 'utf8');

describe('#881 schedule unified management', () => {
    test('schedule section derives from routine flag, no hardcoded list', () => {
        expect(src).toContain('const isRoutineOpen=t=>t.routine===true');
        expect(src).not.toContain('const SCHEDULE=[[');
        expect(src).not.toContain('無常駐卡');
        expect(src).toContain('tasks.filter(isRoutineOpen)');
    });

    test('one-off board excludes routine-open cards (no duplicates)', () => {
        expect(src).toContain('if(isRoutineOpen(t)) return false;');
        const isRoutineOpen = t => t.routine === true && !['accepted', 'cancelled'].includes(t.status);
        const tasks = [
            { id: 1, status: 'claimed', routine: true },
            { id: 2, status: 'claimed', routine: false },
            { id: 3, status: 'accepted', routine: true },
            { id: 4, status: 'blocked', routine: true },
            { id: 5, status: 'open', routine: false },
        ];
        const open = tasks.filter(t => !['accepted', 'cancelled'].includes(t.status));
        const sched = open.filter(isRoutineOpen);
        const oneOff = open.filter(t => !isRoutineOpen(t));
        expect(sched.map(t => t.id)).toEqual([1, 4]);
        expect(oneOff.map(t => t.id)).toEqual([2, 5]);
        expect(sched.length + oneOff.length).toBe(open.length);
    });

    test('schedule section is collapsed by default with count and toggle', () => {
        expect(src).toContain('let schedCollapsed=true');
        expect(src).toContain('schedBody.hidden=true');
        expect(src).toContain("schedToggle.setAttribute('aria-expanded','false')");
        expect(src).toContain("schedCount.textContent='共 '+items.length+' 張'");
        expect(css).toContain('.task-schedule-body[hidden]{display:none}');
    });

    test('remove single schedule: confirm dialog, PATCH routine false, then notify unit', () => {
        expect(src).toContain("button('移除排程'");
        expect(src).toContain('if(e.target===schedConfirm) schedConfirm.close()');
        expect(src).toContain("{routine:false,reason:'任務頁移除排程（#881）'}");
        expect(src).toContain('【移出排程任務】');
        expect(src).toContain("method:'PATCH'");
        // PATCH must come before the notification note in the confirm handler.
        expect(src.indexOf('apiPatch(')).toBeLessThan(src.indexOf('【移出排程任務】'));
    });
});
