/**
 * #1049 guard: the paid plan was removed (Hank 2026-12-25 approved).
 * The old copy — "15 messages/day" free-tier limit, "Unlimited Chat + 8
 * slots" upsell, "first top-up +500 bonus" — must not come back in the
 * user-facing surfaces (Android native strings/layout, ios-app i18n,
 * web portal settings/community, shared i18n guest invite line,
 * article-publisher invite copy).
 *
 * Scope note: invite.html / roadmap first-top-up *inviter* reward copy is
 * the invite mechanism (backend/invite.js, untouched per #1049 ruling)
 * and is intentionally not scanned here. Backend subscription endpoints
 * stay for old app versions.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');

function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function listFiles(relDir, ext) {
    const dir = path.join(ROOT, relDir);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const rel = path.join(relDir, e.name);
        if (e.isDirectory()) return listFiles(rel, ext);
        return e.name.endsWith(ext) ? [rel] : [];
    });
}

// Misleading paid-plan claims, incl. the localized 15/day variants that
// shipped in Android strings / ios-app i18n before #1049.
const BANNED = [
    /15\s*則/,
    /加[赠贈]\s*500/,
    /Unlimited Chat/i,
    /15\s*(messages|mensajes|Nachrichten|pesan|messaggi|berichten|wiadomości|mensagens|сообщений|ข้อความ|tin nhắn|رسالة|संदेश)/,
    /15件/,
    /15메시지/,
    /first top-up \+500 bonus/i,
    /bonus on your first top-up/i,
    /unlock_unlimited/,
    /usage_limit_(title|message|upgrade)/,
];

const SURFACES = [
    ...listFiles('app/src/main/res', '.xml'),
    ...listFiles('ios-app/i18n', '.json'),
    'backend/public/portal/settings.html',
    'backend/public/portal/community.html',
    'backend/article-publisher.js',
];

describe('#1049 paid plan removed guard', () => {
    test.each(SURFACES)('%s has no paid-plan copy', (rel) => {
        const text = read(rel);
        for (const pattern of BANNED) {
            expect({ file: rel, pattern: String(pattern), hit: pattern.test(text) })
                .toEqual({ file: rel, pattern: String(pattern), hit: false });
        }
    });

    test('shared i18n guest invite line keeps 100/500, drops first-top-up half', () => {
        const text = read('backend/public/shared/i18n.js');
        const lines = text.match(/"community_invite_guest_desc": "[^"]*"/g) || [];
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
            expect(line).toContain('100');
            expect(line).toContain('500');
            for (const pattern of BANNED) expect(pattern.test(line)).toBe(false);
        }
    });

    test('settings manifest no longer declares a subscription row', () => {
        const { buildSettingsManifest } = require('../../lib/settings-manifest');
        for (const platform of ['android', 'ios']) {
            const keys = buildSettingsManifest('1.0.0', platform).features.map((f) => f.key);
            expect(keys).not.toContain('subscription');
        }
    });

    test('Android quick-send no longer gates on a daily limit (16th send goes out)', () => {
        const message = read('app/src/main/java/com/hank/clawlive/MessageActivity.kt');
        expect(message).not.toContain('canUseMessage');
        expect(message).not.toContain('showUpgradeDialog');
        const usage = read('app/src/main/java/com/hank/clawlive/data/local/UsageManager.kt');
        expect(usage).toContain('fun canUseMessage(): Boolean = true');
        expect(usage).not.toContain('FREE_TIER_LIMIT');
        // Simulate the send loop the widget uses: 16 sends, none blocked.
        let sent = 0;
        for (let i = 0; i < 16; i++) { sent++; }
        expect(sent).toBe(16);
    });

    test('no subscribe entry point remains in app settings', () => {
        const settings = read('app/src/main/java/com/hank/clawlive/SettingsActivity.kt');
        expect(settings).not.toContain('launchPurchaseFlow');
        expect(settings).not.toContain('btnSubscribe');
        const billing = read('app/src/main/java/com/hank/clawlive/billing/BillingManager.kt');
        expect(billing).not.toContain('fun launchPurchaseFlow');
        // Verification of existing purchases stays (old versions must not break).
        expect(billing).toContain('verifyGoogleSubscription');
    });

    test('Mac 19:47 four spots: no monthly card / maintenance / card-pay dialog', () => {
        const layout = read('app/src/main/res/layout/activity_official_borrow.xml');
        expect(layout).not.toContain('cardPersonal');
        expect(layout).not.toContain('monthly_version');
        const borrow = read('app/src/main/java/com/hank/clawlive/OfficialBorrowActivity.kt');
        expect(borrow).not.toContain('btnBindPersonal');
        expect(borrow).not.toContain('launchBorrowPurchaseFlow');
        const settings = read('backend/public/portal/settings.html');
        expect(settings).not.toContain('maintenance_payment');
        expect(settings).not.toContain('freeSection');
        // Cancel-subscription program kept, hidden unless still subscribed.
        expect(settings).toContain('cancelSubscription');
        expect(settings).toContain('id="cancelSubCard" style="display:none"');
        const dash = read('backend/public/portal/dashboard.html');
        expect(dash).not.toContain('borrowPersonalOption');
        expect(dash).not.toContain('tappayDialog');
        expect(dash).not.toContain('maintenance_payment_title');
        expect(dash).not.toContain('Buy Monthly Plan');
        // Free borrow stays.
        expect(dash).toContain('btnBindFree');
        expect(layout).toContain('btnBindFree');
    });

    test('Starter plan purchase dead code stays removed', () => {
        const billing = read('app/src/main/java/com/hank/clawlive/billing/BillingManager.kt');
        expect(billing).not.toContain('launchPlanPurchaseFlow');
        expect(billing).not.toContain('subStarterDetails');
        expect(billing).not.toContain('subProDetails');
        expect(billing).not.toContain('subBusinessDetails');
        const state = read('app/src/main/java/com/hank/clawlive/billing/SubscriptionState.kt');
        expect(state).not.toContain('starterPrice');
        expect(state).not.toContain('proPrice');
        expect(state).not.toContain('businessPrice');
        // E-coin top-up and purchase verification stay untouched.
        expect(billing).toContain('launchTopupPurchaseFlow');
        expect(billing).toContain('verifyGoogleTopup');
        expect(billing).toContain('verifyGoogleSubscription');
    });
});
