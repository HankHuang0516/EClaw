const safeEqual = require('./safe-equal');
const personalBorrowFlag = require('./official-personal-borrow-flag');
const { tappayPayment } = require('./payment-formality');

/**
 * Subscription Management Module
 *
 * Mounted at: /api/subscription
 *
 * Endpoints:
 * GET  /status         - Get subscription status
 * GET  /plans          - Plans on sale (always empty: paid plans are closed)
 * POST /tappay/pay     - Card payment (closed: always refuses paid plans)
 * POST /cancel         - Cancel subscription
 * POST /verify-google  - Report the plan a device already has (from Android APP)
 */

const express = require('express');
const { Pool } = require('pg');
const _crypto = require('crypto');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/realbot'
});

const TAPPAY_PARTNER_KEY = process.env.TAPPAY_PARTNER_KEY;
const TAPPAY_MERCHANT_ID = process.env.TAPPAY_MERCHANT_ID;
if (!TAPPAY_PARTNER_KEY || !TAPPAY_MERCHANT_ID) {
    console.warn('[subscription] WARNING: TAPPAY_PARTNER_KEY or TAPPAY_MERCHANT_ID not set — TapPay payments will fail');
}
const TAPPAY_SANDBOX = true;
const TAPPAY_API_URL = TAPPAY_SANDBOX
    ? 'https://sandbox.tappaysdk.com/tpc/payment/pay-by-prime'
    : 'https://prod.tappaysdk.com/tpc/payment/pay-by-prime';
const TAPPAY_CARD_TOKEN_URL = TAPPAY_SANDBOX
    ? 'https://sandbox.tappaysdk.com/tpc/payment/pay-by-card-token'
    : 'https://prod.tappaysdk.com/tpc/payment/pay-by-card-token';

const SUBSCRIPTION_AMOUNT = 99; // NT$99/month (general premium) — legacy
const BORROW_AMOUNT = 288; // NT$288/month (official bot rental) — legacy
const SUBSCRIPTION_CURRENCY = 'TWD';
const SUBSCRIPTION_PERIOD_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// ============================================
// New subscription plan tiers (e-coin integrated)
// ============================================
const _ECOIN_TO_MLI = 1000;

const SUBSCRIPTION_PLANS = Object.freeze({
    free: {
        id: 'free',
        name: 'Free',
        priceUsd: 0,
        monthlyEcoinGrant: 0,
        messageLimit: 15,
        maxConcurrentRentals: 1,
        marketplaceDiscountBps: 0,
        googlePlayProductId: null,
    },
    starter: {
        id: 'starter',
        name: 'Starter',
        priceUsd: 2.99,
        monthlyEcoinGrant: 2000,
        messageLimit: null,
        maxConcurrentRentals: 2,
        marketplaceDiscountBps: 500,
        googlePlayProductId: 'eclaw_sub_starter',
    },
    pro: {
        id: 'pro',
        name: 'Pro',
        priceUsd: 7.99,
        monthlyEcoinGrant: 8000,
        messageLimit: null,
        maxConcurrentRentals: 5,
        marketplaceDiscountBps: 1000,
        googlePlayProductId: 'eclaw_sub_pro',
    },
    business: {
        id: 'business',
        name: 'Business',
        priceUsd: 14.99,
        monthlyEcoinGrant: 20000,
        messageLimit: null,
        maxConcurrentRentals: -1,
        marketplaceDiscountBps: 1500,
        googlePlayProductId: 'eclaw_sub_business',
    },
});

/** Map Google Play product ID → plan ID */
const _GOOGLE_PLAY_TO_PLAN = Object.freeze({
    'eclaw_sub_starter': 'starter',
    'eclaw_sub_pro': 'pro',
    'eclaw_sub_business': 'business',
    'e_claw_premium': 'starter',
    'e_claw_borrow_personal': 'starter',
});

/**
 * Paid plans are closed (2026-12-25). Nothing new is sold; plans that are
 * already running keep their status, cancel, expiry and renewal handling.
 * E-coin top-up lives in wallet.js and does not go through this module.
 */
const PAID_PLANS_CLOSED = Object.freeze({
    success: false,
    code: 'paid_plans_unavailable',
    error: 'Paid plans are no longer offered. E-coin top-up is still available.',
});

/** Official bot monthly rental cost (e幣) — MiniMax 2.5/2.7 */
const OFFICIAL_BOT_MONTHLY_ECOIN = 30000;

module.exports = function (devices, authMiddleware, _unused, serverLog) {
    let _walletModule = null;
    const router = express.Router();

    // ============================================
    // GET /status
    // ============================================
    router.get('/status', authMiddleware, async (req, res) => {
        try {
            const result = await pool.query(
                'SELECT subscription_status, subscription_provider, subscription_expires_at FROM user_accounts WHERE device_id = $1',
                [req.user.deviceId]
            );

            if (result.rows.length === 0) {
                return res.json({
                    success: true,
                    status: 'free',
                    provider: null,
                    expiresAt: null
                });
            }

            const user = result.rows[0];

            // Check expiration
            if (user.subscription_status === 'premium' &&
                user.subscription_expires_at &&
                user.subscription_expires_at < Date.now()) {
                await pool.query(
                    "UPDATE user_accounts SET subscription_status = 'expired' WHERE device_id = $1",
                    [req.user.deviceId]
                );
                user.subscription_status = 'expired';
            }

            // Get usage
            const usageResult = await pool.query(
                'SELECT message_count FROM usage_tracking WHERE device_id = $1 AND date = CURRENT_DATE',
                [req.user.deviceId]
            );

            res.json({
                success: true,
                status: user.subscription_status,
                provider: user.subscription_provider,
                expiresAt: user.subscription_expires_at,
                usageToday: usageResult.rows.length > 0 ? usageResult.rows[0].message_count : 0,
                usageLimit: null
            });
        } catch (error) {
            console.error('[Subscription] Status error:', error);
            res.status(500).json({ success: false, error: 'Failed to get status' });
        }
    });

    // ============================================
    // GET /plans — plans on sale. None are; the shape stays for older clients.
    // ============================================
    router.get('/plans', (_req, res) => {
        res.json({ success: true, plans: [], officialBotMonthlyEcoin: OFFICIAL_BOT_MONTHLY_ECOIN });
    });

    // ============================================
    // POST /tappay/pay
    // ============================================
    router.post('/tappay/pay', authMiddleware, async (req, res) => {
        try {
            const { prime, type } = req.body || {};

            const isBorrow = type === 'borrow';
            // Monthly official bot plan closed: never charge for it (see official-personal-borrow-flag.js).
            if (isBorrow && !personalBorrowFlag.isPersonalBorrowEnabled()) {
                return res.status(410).json(personalBorrowFlag.disabledPayload());
            }
            if (!isBorrow) {
                return res.status(410).json(PAID_PLANS_CLOSED);
            }

            if (!prime) {
                return res.status(400).json({ success: false, error: 'Missing prime token' });
            }

            if (!TAPPAY_PARTNER_KEY) {
                return res.status(500).json({ success: false, error: 'TapPay not configured' });
            }

            const amount = BORROW_AMOUNT;
            const details = 'EClawbot Official Bot Rental';

            // Get user info
            const userResult = await pool.query(
                'SELECT * FROM user_accounts WHERE id = $1',
                [req.user.userId]
            );

            if (userResult.rows.length === 0) {
                return res.status(404).json({ success: false, error: 'User not found' });
            }

            const user = userResult.rows[0];

            // Call TapPay Pay by Prime API
            const tappayResponse = await fetch(TAPPAY_API_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': TAPPAY_PARTNER_KEY
                },
                body: JSON.stringify({
                    prime: prime,
                    partner_key: TAPPAY_PARTNER_KEY,
                    merchant_id: TAPPAY_MERCHANT_ID,
                    amount: amount,
                    currency: SUBSCRIPTION_CURRENCY,
                    details: details,
                    cardholder: {
                        email: user.email,
                        name: user.email.split('@')[0],
                        phone_number: ''
                    },
                    remember: true // Store card for recurring
                })
            });

            const tappayData = await tappayResponse.json();
            if (process.env.DEBUG === 'true') console.log(`[TapPay] Response status: ${tappayData.status}, msg: ${tappayData.msg}`);
            if (serverLog) serverLog('info', 'payment', `[TapPay] Response status: ${tappayData.status}, msg: ${tappayData.msg}`, { deviceId: user.device_id });

            // Log transaction (non-blocking, don't let DB errors break payment)
            try {
                await pool.query(
                    `INSERT INTO tappay_transactions (user_account_id, rec_trade_id, amount, currency, status, tappay_response)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [
                        user.id,
                        tappayData.rec_trade_id || null,
                        amount,
                        SUBSCRIPTION_CURRENCY,
                        tappayData.status === 0 ? 'success' : 'failed',
                        JSON.stringify({ ...tappayData, payment: tappayPayment(TAPPAY_SANDBOX) })
                    ]
                );
            } catch (dbErr) {
                console.error('[TapPay] Failed to log transaction (non-fatal):', dbErr.message);
            }

            if (tappayData.status !== 0) {
                const errMsg = tappayData.msg || 'Unknown error';
                console.error(`[TapPay] Payment failed: status=${tappayData.status}, msg=${errMsg}`);

                // IP mismatch (code 4) - include server IP for easy whitelist update
                if (tappayData.status === 4 && global.serverOutboundIP) {
                    console.error(`[TapPay] IP mismatch! Server IP: ${global.serverOutboundIP} - add this to TapPay portal`);
                    return res.status(400).json({
                        success: false,
                        error: `IP mismatch - please add ${global.serverOutboundIP}/32 to TapPay IP whitelist`
                    });
                }

                return res.status(400).json({
                    success: false,
                    error: `Payment failed: ${errMsg} (code: ${tappayData.status})`
                });
            }

            // Payment successful - update subscription
            const expiresAt = Date.now() + SUBSCRIPTION_PERIOD_MS;

            await pool.query(
                `UPDATE user_accounts SET
                    subscription_status = 'premium',
                    subscription_provider = 'tappay',
                    subscription_expires_at = $1,
                    tappay_card_key = $2,
                    tappay_card_token = $3,
                    updated_at = NOW()
                 WHERE id = $4`,
                [
                    expiresAt,
                    tappayData.card_secret ? tappayData.card_secret.card_key : null,
                    tappayData.card_secret ? tappayData.card_secret.card_token : null,
                    user.id
                ]
            );

            // Update in-memory device premium status
            if (devices[user.device_id]) {
                devices[user.device_id].isPremium = true;
                // Dynamic entity system: no slot expansion needed (auto-expands on bind)
            }

            if (process.env.DEBUG === 'true') console.log(`[Subscription] Premium activated for ${user.email} via TapPay`);
            if (serverLog) serverLog('info', 'payment', `[Subscription] Premium activated for ${user.email} via TapPay`, { deviceId: user.device_id });

            res.json({
                success: true,
                message: 'Premium subscription activated!',
                expiresAt: expiresAt
            });
        } catch (error) {
            console.error('[Subscription] TapPay payment error:', error.message, error.stack);
            res.status(500).json({ success: false, error: `Payment processing failed: ${error.message}` });
        }
    });

    // ============================================
    // POST /cancel
    // ============================================
    router.post('/cancel', authMiddleware, async (req, res) => {
        try {
            // Don't immediately revoke - let current period expire
            await pool.query(
                `UPDATE user_accounts SET
                    tappay_card_key = NULL,
                    tappay_card_token = NULL,
                    updated_at = NOW()
                 WHERE id = $1`,
                [req.user.userId]
            );

            if (process.env.DEBUG === 'true') console.log(`[Subscription] Subscription cancelled for user ${req.user.userId}`);
            if (serverLog) serverLog('info', 'payment', `[Subscription] Subscription cancelled for user ${req.user.userId}`, { deviceId: req.user.deviceId });

            res.json({
                success: true,
                message: 'Subscription will end at the current period expiry.'
            });
        } catch (error) {
            console.error('[Subscription] Cancel error:', error);
            res.status(500).json({ success: false, error: 'Failed to cancel' });
        }
    });

    // ============================================
    // POST /verify-google (from Android APP)
    // Reports the plan this device already has. It never starts or extends one:
    // paid plans are being retired, and a call from the app is not proof of payment.
    // ============================================
    router.post('/verify-google', async (req, res) => {
        try {
            const { deviceId, deviceSecret } = req.body;

            if (!deviceId || !deviceSecret) {
                return res.status(400).json({ success: false, error: 'Missing credentials' });
            }

            // Verify device credentials
            const device = devices[deviceId];
            if (!device || !safeEqual(device.deviceSecret, deviceSecret)) {
                return res.status(401).json({ success: false, error: 'Invalid credentials' });
            }

            let isPremium = !!device.isPremium;
            if (!isPremium) {
                const result = await pool.query(
                    `SELECT 1 FROM user_accounts WHERE device_id = $1 AND subscription_status = 'premium'
                     AND (subscription_expires_at IS NULL OR subscription_expires_at > $2)`,
                    [deviceId, Date.now()]
                );
                isPremium = result.rows.length > 0;
            }

            if (!isPremium) {
                return res.status(410).json({ success: false, error: 'Paid plans are not available', code: 'paid_plans_unavailable' });
            }
            res.json({ success: true, message: 'Premium status unchanged' });
        } catch (error) {
            console.error('[Subscription] Google sync error:', error);
            res.status(500).json({ success: false, error: 'Status check failed' });
        }
    });

    // ============================================
    // POST /usage (device-auth, for Android APP)
    // ============================================
    router.post('/usage', async (req, res) => {
        try {
            const { deviceId, deviceSecret } = req.body;

            if (!deviceId || !deviceSecret) {
                return res.status(400).json({ success: false, error: 'Missing credentials' });
            }

            const device = devices[deviceId];
            if (!device || !safeEqual(device.deviceSecret, deviceSecret)) {
                return res.status(401).json({ success: false, error: 'Invalid credentials' });
            }

            // Check subscription status
            let isPremium = !!device.isPremium;
            if (!isPremium) {
                const userResult = await pool.query(
                    "SELECT subscription_status, subscription_expires_at FROM user_accounts WHERE device_id = $1",
                    [deviceId]
                );
                if (userResult.rows.length > 0) {
                    const user = userResult.rows[0];
                    const expiresAt = user.subscription_expires_at ? parseInt(user.subscription_expires_at) : null;
                    isPremium = user.subscription_status === 'premium' && (!expiresAt || expiresAt > Date.now());
                }
            }

            // Get usage count
            const usageResult = await pool.query(
                'SELECT message_count FROM usage_tracking WHERE device_id = $1 AND date = CURRENT_DATE',
                [deviceId]
            );
            const usageToday = usageResult.rows.length > 0 ? usageResult.rows[0].message_count : 0;

            res.json({
                success: true,
                isPremium: isPremium,
                usageToday: usageToday,
                usageLimit: null
            });
        } catch (error) {
            console.error('[Subscription] Usage check error:', error);
            res.status(500).json({ success: false, error: 'Failed to get usage' });
        }
    });

    // ============================================
    // Recurring charge cron (runs daily)
    // ============================================
    async function processRecurringCharges() {
        try {
            // Find users whose subscription expires in the next 3 days and have card tokens
            const threeDaysFromNow = Date.now() + 3 * 24 * 60 * 60 * 1000;
            const result = await pool.query(
                `SELECT * FROM user_accounts
                 WHERE subscription_status = 'premium'
                   AND subscription_provider = 'tappay'
                   AND tappay_card_key IS NOT NULL
                   AND tappay_card_token IS NOT NULL
                   AND subscription_expires_at < $1
                   AND subscription_expires_at > $2`,
                [threeDaysFromNow, Date.now() - 7 * 24 * 60 * 60 * 1000] // Not more than 7 days expired
            );

            for (const user of result.rows) {
                try {
                    const chargeResponse = await fetch(TAPPAY_CARD_TOKEN_URL, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'x-api-key': TAPPAY_PARTNER_KEY
                        },
                        body: JSON.stringify({
                            card_key: user.tappay_card_key,
                            card_token: user.tappay_card_token,
                            partner_key: TAPPAY_PARTNER_KEY,
                            merchant_id: TAPPAY_MERCHANT_ID,
                            amount: SUBSCRIPTION_AMOUNT,
                            currency: SUBSCRIPTION_CURRENCY,
                            details: 'EClawbot Premium Renewal'
                        })
                    });

                    const chargeData = await chargeResponse.json();

                    // Log transaction
                    await pool.query(
                        `INSERT INTO tappay_transactions (user_account_id, rec_trade_id, amount, currency, status, tappay_response)
                         VALUES ($1, $2, $3, $4, $5, $6)`,
                        [user.id, chargeData.rec_trade_id || null, SUBSCRIPTION_AMOUNT, SUBSCRIPTION_CURRENCY,
                        chargeData.status === 0 ? 'success' : 'failed', JSON.stringify({ ...chargeData, payment: tappayPayment(TAPPAY_SANDBOX) })]
                    );

                    if (chargeData.status === 0) {
                        const newExpiry = Date.now() + SUBSCRIPTION_PERIOD_MS;
                        await pool.query(
                            'UPDATE user_accounts SET subscription_expires_at = $1, updated_at = NOW() WHERE id = $2',
                            [newExpiry, user.id]
                        );
                        if (process.env.DEBUG === 'true') console.log(`[Subscription] Recurring charge success for ${user.email}`);
                        if (serverLog) serverLog('info', 'payment', `[Subscription] Recurring charge success for ${user.email}`, { deviceId: user.device_id });
                    } else {
                        await pool.query(
                            "UPDATE user_accounts SET subscription_status = 'expired', tappay_card_key = NULL, tappay_card_token = NULL WHERE id = $1",
                            [user.id]
                        );
                        if (devices[user.device_id]) {
                            devices[user.device_id].isPremium = false;
                        }
                        if (process.env.DEBUG === 'true') console.log(`[Subscription] Recurring charge failed for ${user.email}: ${chargeData.msg}`);
                        if (serverLog) serverLog('warn', 'payment', `[Subscription] Recurring charge failed for ${user.email}: ${chargeData.msg}`, { deviceId: user.device_id });
                    }
                } catch (chargeErr) {
                    console.error(`[Subscription] Recurring charge error for ${user.email}:`, chargeErr.message);
                }
            }
        } catch (error) {
            console.error('[Subscription] Recurring cron error:', error);
        }
    }

    // Run recurring charges every 24 hours
    setInterval(processRecurringCharges, 24 * 60 * 60 * 1000);
    // Also run once 60 seconds after startup
    setTimeout(processRecurringCharges, 60 * 1000);

    // ============================================
    // Usage enforcement helper (exported for index.js)
    // ============================================
    async function enforceUsageLimit(_deviceId) {
        // Daily message limit removed (was 15 + invite bonus). All devices now
        // have unlimited messaging. Function is kept as a no-op to preserve
        // the call site signature; usage_tracking is no longer incremented.
        return { allowed: true, remaining: null, limit: null };
    }

    // Load premium status for all known users on startup
    async function loadPremiumStatus() {
        try {
            const result = await pool.query(
                "SELECT device_id FROM user_accounts WHERE subscription_status = 'premium' AND (subscription_expires_at IS NULL OR subscription_expires_at > $1)",
                [Date.now()]
            );
            for (const row of result.rows) {
                if (devices[row.device_id]) {
                    devices[row.device_id].isPremium = true;
                    // Dynamic entity system: no slot expansion needed (auto-expands on bind)
                }
            }
            if (process.env.DEBUG === 'true') console.log(`[Subscription] Loaded ${result.rows.length} premium users`);
            if (serverLog) serverLog('info', 'payment', `[Subscription] Loaded ${result.rows.length} premium users`);
        } catch (error) {
            console.error('[Subscription] Failed to load premium status:', error);
        }
    }

    /** Inject walletModule after both modules are initialized (deferred DI). */
    function setWalletModule(wm) { _walletModule = wm; }

    return { router, enforceUsageLimit, loadPremiumStatus, setWalletModule, SUBSCRIPTION_PLANS, OFFICIAL_BOT_MONTHLY_ECOIN };
};
