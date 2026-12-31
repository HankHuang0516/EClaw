/**
 * gps-recommendations.js
 * GET /api/gps/recommendations?lat=&lng=
 * Currently returns no recommendations: the previous mock nearby data
 * (restaurants, parking, attractions with made-up names, addresses and
 * distances) was removed because the guide presented it as real,
 * instant nearby recommendations. The endpoint now answers clearly
 * that there are currently no nearby recommendations.
 *
 * Location lookup itself is untouched: POST /api/device/location/request,
 * POST /api/device/location and GET /api/device/location still work.
 *
 * Auth: deviceId + botSecret (or deviceSecret)
 */

'use strict';

const console_log = console.log.bind(console);
const _console_error = console.error.bind(console);

console_log('[GpsRec] Module loading');

// ---------------------------------------------------------------------------
// Module export
// ---------------------------------------------------------------------------
module.exports = function gpsRecommendations(app, { safeEqual, devices }) {
    console_log('[GpsRec] Registering GET /api/gps/recommendations');

    /**
     * GET /api/gps/recommendations
     * Query params:
     *   lat         {number} required — user latitude
     *   lng         {number} required — user longitude
     *   deviceId    {string} required — for auth
     *   botSecret   {string} required — bot authentication
     *   deviceSecret{string} optional — alternative auth
     *   limit       {number} optional — max items per category (default 3)
     *   categories  {string} optional — comma-separated: restaurant,parking,attraction (default: all)
     *
     * Response:
     * {
     *   success: true,
     *   userLocation: { lat, lng },
     *   results: {
     *     restaurants: [],
     *     parking: [],
     *     attractions: []
     *   },
     *   totalCount: 0,
     *   message: '目前沒有附近推薦',
     *   generatedAt: ISO timestamp
     * }
     */
    app.get('/api/gps/recommendations', (req, res) => {
        console_log('[GpsRec] GET /api/gps/recommendations called', {
            deviceId: req.query.deviceId,
            categories: req.query.categories,
            limit: req.query.limit,
        });

        // --- Auth ---
        const { deviceId, deviceSecret, botSecret } = req.query;

        if (!deviceId) {
            console_log('[GpsRec] Auth failed: missing deviceId');
            return res.status(400).json({ success: false, error: 'deviceId is required' });
        }

        const device = devices[deviceId];
        if (!device) {
            console_log('[GpsRec] Auth failed: device not found', { deviceId });
            return res.status(404).json({ success: false, error: 'Device not found' });
        }

        const secretOk = deviceSecret && device.deviceSecret && safeEqual(device.deviceSecret, deviceSecret);
        const botOk = botSecret && Object.values(device.entities || {}).some(
            e => e.botSecret && safeEqual(e.botSecret, botSecret)
        );

        if (!secretOk && !botOk) {
            console_log('[GpsRec] Auth failed: invalid credentials', { deviceId, hasDeviceSecret: !!deviceSecret, hasBotSecret: !!botSecret });
            return res.status(403).json({ success: false, error: 'Invalid credentials' });
        }

        // --- Validate lat/lng ---
        const lat = parseFloat(req.query.lat);
        const lng = parseFloat(req.query.lng);

        if (isNaN(lat) || isNaN(lng)) {
            console_log('[GpsRec] Validation failed: invalid lat/lng');
            return res.status(400).json({ success: false, error: 'lat and lng must be valid numbers' });
        }

        if (lat < -90 || lat > 90) {
            console_log('[GpsRec] Validation failed: lat out of range');
            return res.status(400).json({ success: false, error: 'lat must be between -90 and 90' });
        }

        if (lng < -180 || lng > 180) {
            console_log('[GpsRec] Validation failed: lng out of range');
            return res.status(400).json({ success: false, error: 'lng must be between -180 and 180' });
        }

        // --- Parse options ---
        const limit = Math.min(10, Math.max(1, parseInt(req.query.limit) || 3));
        const requestedCategories = req.query.categories
            ? req.query.categories.split(',').map(c => c.trim().toLowerCase())
            : ['restaurant', 'parking', 'attraction'];

        console_log('[GpsRec] No recommendations available', { limit, requestedCategories }); // never the position

        // --- Build results: no demo data anymore ---
        // The previous mock pools (restaurants, parking, attractions with
        // made-up names, addresses and distances) were removed. The endpoint
        // keeps its shape and auth so existing callers do not break, but it
        // returns empty results and says so plainly.
        const results = {};
        if (requestedCategories.includes('restaurant')) results.restaurants = [];
        if (requestedCategories.includes('parking')) results.parking = [];
        if (requestedCategories.includes('attraction')) results.attractions = [];

        const payload = {
            success: true,
            userLocation: { lat, lng },
            results,
            totalCount: 0,
            message: '目前沒有附近推薦',
            generatedAt: new Date().toISOString(),
        };

        console_log('[GpsRec] Response ready', { totalCount: 0, categories: Object.keys(results) });
        return res.json(payload);
    });

    console_log('[GpsRec] GET /api/gps/recommendations registered successfully');
};
