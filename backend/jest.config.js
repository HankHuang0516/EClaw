/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: 'node',
    // Set required env vars before any test module loads.
    // date-offset-setup is a no-op unless DATE_OFFSET_DAYS is set; it shifts
    // the worker clock for +45/+400-day time-bomb runs (board 1584).
    setupFiles: ['./tests/jest/helpers/env-setup.js', './tests/jest/helpers/date-offset-setup.js'],
    testMatch: ['**/tests/jest/**/*.test.js'],
    // Constrain search to backend/ only — without this, testMatch globs into
    // parent-dir worktrees (6000+ stale files) despite testPathIgnorePatterns.
    roots: ['<rootDir>'],
    // Worktrees from concurrent claude sessions pollute the test scan and
    // crash on missing 'pg' from their stale node_modules; skip them.
    // Found 2026-06-10 02:57 TW via Run 9 of the perpetual E2E card (gap J1).
    testPathIgnorePatterns: ['/node_modules/', '/.claude/', '/.git/', '/.worktrees/'],
    testTimeout: 15000,
    // Recycle a worker once its heap passes 1GB. Over 100 suites load the whole
    // index.js, and with coverage on a reused worker grew to Node's ~2GB heap
    // limit and crashed (heap out of memory), failing random suites in CI.
    workerIdleMemoryLimit: '1GB',
    // Prevent open handles from keeping Jest alive
    forceExit: true,
    // Clear mocks between tests
    clearMocks: true,
    // Reset module registry between test files to avoid shared state
    restoreMocks: true,
    // Verbose output for CI readability
    verbose: true,
    // Coverage reporting
    collectCoverage: !!process.env.CI,
    coverageDirectory: 'coverage',
    coverageReporters: ['text-summary', 'lcov'],
};
