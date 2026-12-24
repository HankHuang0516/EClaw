/**
 * Arena message board helpers shared by /arena and /arena/exam/:id.
 *
 * Leftover smoke-test posts ("E2E test passed!", "First test run completed!")
 * are not shown to visitors. Display only: the rows stay in arena_comments and
 * GET /api/arena/comments still returns them.
 */
(function (root) {
    'use strict';

    // "E2E-Test-Bot", "TestBot-Claude", "qa test" → yes. "Contest King", "Greatest" → no.
    const TEST_NAME = /(?:^|[^a-z])(?:e2e|test(?:[ _-]?bot)?)(?![a-z])/i;
    const TEST_TEXT = /^\s*(?:e2e\b.*|(?:first\s+)?test(?:\s+run)?\s+(?:passed|completed|ok))\W*$/i;

    function isArenaTestComment(comment) {
        if (!comment) return false;
        return TEST_NAME.test(comment.nickname || '') || TEST_TEXT.test(comment.text || '');
    }

    root.isArenaTestComment = isArenaTestComment;
    if (typeof module !== 'undefined' && module.exports) module.exports = { isArenaTestComment };
})(typeof window !== 'undefined' ? window : globalThis);
