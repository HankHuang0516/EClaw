/**
 * Regression test for issue #2022:
 *
 * Test + setup scripts previously inlined GATEWAY_TOKEN, SETUP_PASSWORD,
 * BROADCAST_TEST_DEVICE_ID, and BROADCAST_TEST_DEVICE_SECRET as literals.
 * The tokens are the real production gateway credentials for the Railway
 * template bot and the broadcast test device — committing them to the repo
 * leaks valid long-lived secrets to anyone with read access to git history.
 *
 * This test statically scans the affected files and fails if the known
 * leaked literals reappear, OR if the `process.env.<NAME>` read for each
 * required secret disappears. It also verifies the scripts exit non-zero
 * (refuse to proceed) when a required env var is missing.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.join(__dirname, '..', '..');

// SHA-256 of values that must stay in the environment. Only the digest is kept
// here, so this file never contains a usable value.
const ENV_ONLY_SHA256 = new Set([
    '19a94cf1ed3d573d59145cc2da71b0d8787cab97b694f4acc5f205fb0ac38b0f', // GATEWAY_TOKEN
    '6047e8b03144243018497b5578a09511f72c237030ecc24f73ffa5118a72428c', // BROADCAST_TEST_DEVICE_ID
    '3343b14b742d7da6d6233d2c061cf80c52d54edc843ae572f161365ec6d6aeb7', // BROADCAST_TEST_DEVICE_SECRET
]);

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const tokensOf = (body) => body.match(/[A-Za-z0-9_-]{16,}/g) || [];
const envOnlyHits = (body) => tokensOf(body).filter((tok) => ENV_ONLY_SHA256.has(sha256(tok))).length;
// NAME = 'literal' / NAME: 'literal' / process.env.NAME || 'literal'
const INLINE_ENV_LITERAL =
    /\b(?:GATEWAY_TOKEN|SETUP_PASSWORD|BROADCAST_TEST_DEVICE_SECRET)\b['"]?\s*(?:=|:|\|\|)\s*['"][^'"\n]+['"]/;

const FILES_UNDER_TEST = [
    'tests/test-ws-auth.js',
    'scripts/setup_broadcast_webhook.js',
    'scripts/setup_test_bot.js',
];

describe('Issue #2022 — no hardcoded credentials in test/setup scripts', () => {
    test.each(FILES_UNDER_TEST)('%s contains no environment-only value', (rel) => {
        const body = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        expect(envOnlyHits(body)).toBe(0);
        expect(INLINE_ENV_LITERAL.test(body)).toBe(false);
    });

    test.each(FILES_UNDER_TEST)('%s reads GATEWAY_TOKEN and SETUP_PASSWORD from process.env', (rel) => {
        const body = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        expect(body).toMatch(/process\.env\.GATEWAY_TOKEN|process\.env\[['"]GATEWAY_TOKEN['"]\]|requireEnv\(['"]GATEWAY_TOKEN['"]\)/);
        expect(body).toMatch(/process\.env\.SETUP_PASSWORD|process\.env\[['"]SETUP_PASSWORD['"]\]|requireEnv\(['"]SETUP_PASSWORD['"]\)/);
    });

    test('setup_broadcast_webhook.js reads BROADCAST_TEST_DEVICE_ID/SECRET from process.env', () => {
        const body = fs.readFileSync(
            path.join(REPO_ROOT, 'scripts/setup_broadcast_webhook.js'), 'utf8');
        expect(body).toMatch(/BROADCAST_TEST_DEVICE_ID/);
        expect(body).toMatch(/BROADCAST_TEST_DEVICE_SECRET/);
        // Must be read through env, not inlined.
        expect(body).toMatch(/requireEnv\(['"]BROADCAST_TEST_DEVICE_ID['"]\)|process\.env\.BROADCAST_TEST_DEVICE_ID/);
        expect(body).toMatch(/requireEnv\(['"]BROADCAST_TEST_DEVICE_SECRET['"]\)|process\.env\.BROADCAST_TEST_DEVICE_SECRET/);
    });
});

describe('Issue #2022 — scripts refuse to run without required env vars', () => {
    // Each script should exit non-zero with a clear error, not silently proceed
    // with undefined credentials or fall back to the removed hardcoded ones.
    const scripts = [
        'tests/test-ws-auth.js',
        'scripts/setup_broadcast_webhook.js',
        'scripts/setup_test_bot.js',
    ];

    test.each(scripts)('%s exits non-zero when GATEWAY_TOKEN/SETUP_PASSWORD missing', (rel) => {
        const cleanEnv = { ...process.env };
        delete cleanEnv.GATEWAY_TOKEN;
        delete cleanEnv.SETUP_PASSWORD;
        delete cleanEnv.BROADCAST_TEST_DEVICE_ID;
        delete cleanEnv.BROADCAST_TEST_DEVICE_SECRET;
        // Point dotenv at a path that doesn't exist so it can't rehydrate env.
        cleanEnv.DOTENV_CONFIG_PATH = '/tmp/nonexistent-' + Date.now() + '.env';

        const result = spawnSync('node', [path.join(REPO_ROOT, rel)], {
            env: cleanEnv,
            cwd: REPO_ROOT,
            timeout: 10000,
            encoding: 'utf8',
        });

        expect(result.status).not.toBe(0);
        const combined = (result.stdout || '') + (result.stderr || '');
        expect(combined).toMatch(/Missing env var/i);
    }, 15000);
});

describe('Guides and helper scripts use example values', () => {
    const TOP = path.join(REPO_ROOT, '..');
    const ROOTS = ['docs', 'openclaw-channel-eclaw', 'backend/scripts', 'backend/tests/jest', '.agent',
        'AGENTS.md', 'CLAUDE.md', 'MEMORY.md', 'README.md'];
    const TEXT = /\.(md|txt|m?js|cjs|ts|json|ya?ml|sh|py)$/i;
    // Shapes of real credentials. Example values ("example-device-secret") never match.
    const SHAPES = {
        'channel key': /\bec[ks]_[0-9a-f]{64}\b/,
        'bot secret': /\bbot_?secret["'`]?\s*[:=]\s*["'`]?[0-9a-f]{32}\b/i,
    };

    const OBVIOUS_SAMPLE = /(.)\1{7}|01234567|12345678|abcdef01/i;

    function* walk(target) {
        if (!fs.existsSync(target)) return;
        if (!fs.statSync(target).isDirectory()) { yield target; return; }
        for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === 'dist') continue;
            const full = path.join(target, entry.name);
            if (entry.isDirectory()) yield* walk(full);
            else if (entry.isFile() && TEXT.test(entry.name)) yield full;
        }
    }

    // Report file and line only, so a failing run never prints the value itself.
    function findings(body, label) {
        const out = [];
        body.split('\n').forEach((line, i) => {
            for (const [kind, re] of Object.entries(SHAPES)) {
                const m = line.match(re);
                if (m && !OBVIOUS_SAMPLE.test(m[0])) out.push(`${label}:${i + 1} ${kind}`);
            }
            if (envOnlyHits(line)) out.push(`${label}:${i + 1} environment-only value`);
        });
        return out;
    }

    test('no real credential in docs, guides or helper scripts', () => {
        const found = [];
        for (const root of ROOTS) {
            for (const file of walk(path.join(TOP, root))) {
                found.push(...findings(fs.readFileSync(file, 'utf8'), path.relative(TOP, file)));
            }
        }
        expect(found).toEqual([]);
    });

    test('the check recognises real shapes and accepts example values', () => {
        const hex = sha256('sample');
        expect(findings(`key eck_${hex}`, 'x')).toHaveLength(1);
        expect(findings(`botSecret: '${hex.slice(0, 32)}'`, 'x')).toHaveLength(1);
        expect(findings("deviceSecret: 'example-device-secret', botSecret: 'example-bot-secret'", 'x')).toEqual([]);
    });
});
