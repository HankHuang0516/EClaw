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
