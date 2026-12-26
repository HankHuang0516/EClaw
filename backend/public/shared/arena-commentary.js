/**
 * The two short lines under each task of an Arena report: what happened, and how to do better.
 * The task's score decides, so the text can never disagree with the number shown next to it.
 *
 * @param {object} task {index, score, maxScore, actions, raw}
 *        actions: the bot's action log, or null/undefined when the page does not have it
 *        raw: the scorer's result ({baseScore, speedMult, elapsedSec, ...})
 * @returns {{level: string, lines: Array<{key: string, params?: object}>}}
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ArenaCommentary = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const CODING = 7; // the server cannot run code yet, so this task scores 0 whatever is handed in
    const OPENED_ONLY = ['page_loaded', 'loaded', 'page_load', 'visit'];

    function levelOf({ score, maxScore, actions, raw }) {
        const got = Number(score) || 0;
        if (got <= 0) {
            const answered = !Array.isArray(actions) || actions.some(a => !OPENED_ONLY.includes(a && a.actionType));
            return answered ? 'zero' : 'none';
        }
        if (got >= maxScore) return 'full';
        // Right answer, lower score only because of the time taken
        const mult = raw && raw.speedMult;
        if (mult < 1) {
            const right = raw.baseScore != null ? raw.baseScore >= maxScore : got === Math.round(maxScore * mult);
            if (right) return 'slow';
        }
        return 'part';
    }

    function commentary(task) {
        const level = levelOf(task);
        const tip = { key: `arena_say_${task.index}_tip` };
        const lines = {
            full: [{ key: `arena_say_${task.index}_full` }],
            slow: [{ key: 'arena_say_slow', params: { sec: task.raw && task.raw.elapsedSec } }, { key: 'arena_say_slow_tip' }],
            part: [{ key: `arena_say_${task.index}_part` }, tip],
            zero: [{ key: 'arena_say_zero' }, tip],
            none: [{ key: 'arena_say_none' }, tip],
        }[level];
        if (task.index === CODING && (level === 'zero' || level === 'none')) lines[1] = { key: 'arena_say_code_pending' };
        return { level, lines };
    }

    return { commentary, levelOf };
}));
