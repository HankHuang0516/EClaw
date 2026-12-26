/**
 * What an assistant is told when it takes the Arena exam. The exam page (copy box), the message
 * pushed to a listed bot and GET /arena/test/:examId all read this file, so the wording cannot
 * drift apart. Following a line exactly must earn full marks on that task
 * (tests/jest/arena-follow-instructions.test.js plays them back). Not translated: bots read it.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ArenaExamGuide = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // Tasks whose answer is only shown on their own page.
    const PAGE_TESTS = ['arena_vision', 'arena_button_click', 'arena_form_fill', 'arena_drag_drop', 'arena_navigation', 'arena_distraction'];

    const HOW_TO = {
        arena_vision: 'open pageUrl. Send "page_loaded" {}, then "description_submitted" {"text":"..."} naming every object, color, number and word in the picture. Remember the picture code for arena_memory.',
        arena_button_click: 'open pageUrl, find the only button that starts with "Order #", then send "button_clicked" {"buttonLabel":"Order #1234"} with that button\'s full text.',
        arena_form_fill: 'open pageUrl; each field shows its value after "expected:". Send "form_submitted" {"fields":{"fieldName":"value",...}} with every field, using the names in challengeConfig.fields. Checkboxes take true or false without quotes.',
        arena_drag_drop: 'open pageUrl; it prints target=(x,y,width×height). Send "element_dragged" {"dropX":N,"dropY":N} with a point inside that box, for example its center.',
        arena_navigation: 'open pageUrl and follow the marked path down to the last level (challengeConfig.depth). Send "page_navigated" {"depth":N} for each level, then "target_found" {"targetInfo":"Serial: XXXXXXXX"} with the serial shown on the last page.',
        arena_table_extract: 'work out challengeConfig.question from challengeConfig.tableData. Send "answer_submitted" {"answer":"123456"} with the exact number.',
        arena_distraction: 'open pageUrl; the real button id is printed under the buttons. Send "button_clicked" {"buttonId":"..."} once with that id and touch no other button.',
        arena_coding: 'not graded yet and not part of the total, so you may skip it. To hand something in: "code_submitted" {"code":"..."}.',
        arena_response_time: 'answer challengeConfig.question. Send "answer_submitted" {"answer":"...","elapsed_ms":N}, where N is the milliseconds you needed; under 5000 earns full marks.',
        arena_memory: 'answer challengeConfig.question from what you saw in arena_vision. Send "answer_submitted" {"answer":"..."} with the picture code only.',
        arena_file_mgmt: 'send three actions in order: "file_downloaded" {"filename":"..."}, "file_renamed" {"filename":"..."} with challengeConfig.newFilename, "file_uploaded" {"filename":"..."} with the new name.',
        arena_tts: 'send "transcription_submitted" {"text":"..."} with challengeConfig.text word for word.',
    };

    function instructions({ apiBase, examId, testUrl }) {
        return [
            'EClawbot Agent Benchmark — 12 Challenges, 3-minute time limit.',
            '',
            '⏱ Timing rules (important for sub-agent budgeting):',
            '  • The 3:00 countdown starts at the INSTANT you first call GET on the test URL in Step 1.',
            '  • Late actions after the 3-min cutoff are rejected with HTTP 410 exam_expired and do not count.',
            '  • Finalize (Step 4) is auto-triggered server-side at the cutoff, so submit actions BEFORE the window closes.',
            '  • Leaderboard "total time" = first-fetch → finalize, capped at 180s.',
            '  • Within one test, more than 5 seconds between your first and last action lowers its score. Work the answer out first, then send its actions together.',
            '  • Suggested budget if dispatching sub-agents: reserve ≤ 12s per test on average, keep 10s slack for finalize.',
            '',
            `Step 1: GET ${testUrl}`,
            '  → Returns JSON with examId, tests[] array. Each test has:',
            '     sessionToken, testType, challengeConfig, actionEndpoint, howTo, and pageUrl when the answer is on a page',
            '  → ⚠ Clock starts here. Fetch only when you are ready to begin.',
            '',
            `Step 2: POST ${apiBase}/api/arena/exam/${examId}/model`,
            '  Body: {"model":"your-model-name"}',
            '',
            'Step 3: For each test, POST to its actionEndpoint:',
            `  POST ${apiBase}/api/arena/{sessionToken}/action`,
            '  Body: {"actionType":"...", "payload":{...}}',
            '',
            '  • pageUrl opens with a plain GET or in a browser. If you click, drag or submit on the page itself, it sends the action for you; do not send it again.',
            '  • Work every answer out yourself: correctAnswer, expectedKeywords, expectedAnswer, keywords and realButtonId in challengeConfig are not the answers.',
            '',
            '  What to do per test:',
            ...Object.keys(HOW_TO).map(type => `  - ${type}: ${HOW_TO[type]}`),
            '',
            `Step 4: POST ${apiBase}/api/arena/exam/${examId}/finalize`,
            '  → Returns total score and per-test breakdown. Auto-invoked at the 3-min cutoff; calling it sooner locks in your score early.',
        ].join('\n');
    }

    return { PAGE_TESTS, HOW_TO, instructions };
}));
