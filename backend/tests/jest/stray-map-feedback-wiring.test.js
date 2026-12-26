'use strict';

const fs = require('fs');
const path = require('path');

test('anonymous feedback is bounded before the shared parser and uses the existing Hub pool', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    const entry = source.indexOf("app.use('/api/aihankapps/stray-map/feedback'");
    const sharedParser = source.indexOf('app.use(express.json({');
    const slot = source.indexOf('strayMapFeedbackSlot.intake = strayMapFeedbackModule.createRouter');
    expect(entry).toBeGreaterThan(-1);
    expect(sharedParser).toBeGreaterThan(entry);
    expect(slot).toBeGreaterThan(sharedParser);
    expect(source.slice(slot, slot + 220)).toContain('getPool: () => chatPool, isReady: () => persistenceReady');
    expect(source).toContain("stray_map_web: ['stray map', 'stray-map', '浪浪地圖'");
    expect(source).toContain('/api/aihankapps/stray-map/cards');
    expect(source).toContain('/api/aihankapps/stray-map/feedback');
});

test('the card bridge is mounted ahead of the shared /api limit and follows the test switch for limits', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    const bridge = source.indexOf("app.use('/api/aihankapps/stray-map', require('./aihankapps-stray-map-web').createRouter(");
    const shared = source.indexOf("app.use('/api', globalApiLimiter);");
    expect(bridge).toBeGreaterThan(-1);
    expect(shared).toBeGreaterThan(bridge);
    expect(source.slice(bridge, shared)).toContain('visitorPerMinute: rateLimitDisabled() ? 0 : undefined');
    expect(source.indexOf('const rateLimitDisabled')).toBeLessThan(bridge);
});

test('marking from the web is mounted ahead of the card bridge and the shared /api limit, and follows the test switch for limits', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
    const app = source.indexOf("const strayMapApp = require('./aihankapps-stray-map-app').createRouter("), mounted = source.indexOf("app.use('/api/aihankapps/stray-map/app', strayMapApp);");
    const cards = source.indexOf("app.use('/api/aihankapps/stray-map', require('./aihankapps-stray-map-web').createRouter(");
    const shared = source.indexOf("app.use('/api', globalApiLimiter);");
    // The card bridge counts every request under its path, so the marking bridge must answer first.
    expect(app).toBeGreaterThan(-1);
    expect(mounted).toBeGreaterThan(app);
    expect(cards).toBeGreaterThan(mounted);
    // The page of one animal reads through the same router, so both share what it keeps.
    expect(source).toContain('find: id => strayMapApp.animal(id)');
    expect(shared).toBeGreaterThan(cards);
    expect(source.slice(app, cards)).toContain('visitorPerMinute: rateLimitDisabled() ? 0 : undefined');
    expect(source.indexOf('const rateLimitDisabled')).toBeLessThan(app);
    expect(source).toContain('/api/aihankapps/stray-map/app/animals');
});
