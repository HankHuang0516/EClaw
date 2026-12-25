'use strict';

/**
 * Cards of a cleaned-up device stay stored, but the timed jobs must not keep
 * writing reminders and chat rows for a device that no longer exists.
 */

const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../../kanban.js'), 'utf8');

test.each(['checkStaleCards', 'checkScheduleTriggers', 'checkPendingDispatch'])('%s only picks cards of existing devices', (name) => {
    const body = source.slice(source.indexOf(`async function ${name}()`));
    const firstQuery = /pool\.query\(`([^`]+)`/.exec(body)[1];
    expect(firstQuery).toMatch(/FROM kanban_cards/);
    expect(firstQuery).toMatch(/AND EXISTS \(SELECT 1 FROM devices d WHERE d\.device_id = kanban_cards\.device_id\)/);
});
