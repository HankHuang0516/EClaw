/**
 * One way to count Arena scores, old and new, applied when a score is shown.
 * Writing code has no automatic grading, so it is in neither the total nor the maximum.
 * Exams stored before that rule (out of 147, code included) are converted here; nothing
 * in the database is rewritten. Every function gives the same result when applied twice.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ArenaScoring = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const UNGRADED = ['arena_coding'];
    const UNGRADED_INDEX = [7]; // the same task by its place in the exam
    const MAX_TOTAL = 132;
    const OLD_MAX_TOTAL = 147;

    const num = (v) => Number(v) || 0;
    const isGraded = (testType) => !UNGRADED.includes(testType);

    /**
     * @param {object} report {totalScore, maxScore, detail: [{testType, score, maxScore}]}
     * @param {{distractionUnanswered?: boolean}} [facts] true when the real button was never pressed:
     *        the old rule still gave 4 points for that
     */
    function currentReport(report, facts) {
        if (!report || typeof report !== 'object') return report;
        let total = num(report.totalScore);
        let max = num(report.maxScore) || MAX_TOTAL;
        if (!Array.isArray(report.detail)) {
            if (max === OLD_MAX_TOTAL) max = MAX_TOTAL;
            return { ...report, totalScore: Math.min(total, max), maxScore: max };
        }
        const detail = report.detail.map(d => {
            if (!isGraded(d.testType)) {
                total -= num(d.score);
                max -= num(d.maxScore);
                return { ...d, score: 0, maxScore: 0, graded: false };
            }
            if (d.testType === 'arena_distraction' && facts && facts.distractionUnanswered) {
                total -= num(d.score);
                return { ...d, score: 0 };
            }
            return d;
        });
        return { ...report, totalScore: Math.max(0, total), maxScore: max, detail };
    }

    /** Abilities to show: drops the ones that rest on an ungraded task alone. */
    function currentCapabilities(capabilities) {
        if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return capabilities;
        const shown = {};
        Object.keys(capabilities).forEach(key => {
            const probes = capabilities[key] && capabilities[key].probes;
            const ungradedOnly = Array.isArray(probes) && probes.length > 0 && probes.every(p => p && UNGRADED.includes(p.id));
            if (!ungradedOnly) shown[key] = capabilities[key];
        });
        return shown;
    }

    /** The score kept on a namecard. `capabilities` is the card's ability map, which holds the old code score. */
    function currentCardScore(score, capabilities) {
        if (!score || typeof score !== 'object' || Number(score.maxScore) !== OLD_MAX_TOTAL || !Number.isFinite(Number(score.score))) return score;
        const codeScore = Object.values(capabilities || {})
            .flatMap(c => (c && Array.isArray(c.probes) ? c.probes : []))
            .filter(p => p && UNGRADED.includes(p.id))
            .reduce((sum, p) => sum + num(p.score), 0);
        const now = Math.min(MAX_TOTAL, Math.max(0, num(score.score) - codeScore));
        return { ...score, score: now, maxScore: MAX_TOTAL, normalized: Math.round(now / MAX_TOTAL * 100) };
    }

    return { UNGRADED, UNGRADED_INDEX, MAX_TOTAL, OLD_MAX_TOTAL, isGraded, currentReport, currentCapabilities, currentCardScore };
}));
