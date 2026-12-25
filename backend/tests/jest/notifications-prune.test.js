'use strict';
// How long a notification is kept.
const { newDb } = require('pg-mem');
const notifications = require('../../notifications');

test('30 days, and 7 for one that repeats an answer of the AI assistant', async () => {
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg();
    const pool = new Pool();
    await notifications.initNotificationTables(pool);
    const day = 86_400_000;
    for (const [category, age] of [['bot_reply', 8], ['bot_reply', 31], ['ai_helper', 6], ['ai_helper', 8]]) {
        await pool.query('INSERT INTO notifications (device_id, type, category, title, body, created_at) VALUES ($1, $2, $2, $3, $3, $4)',
            ['phone', category, category + age, Date.now() - age * day]);
    }
    jest.spyOn(console, 'log').mockImplementation(() => {});
    await notifications.pruneOldNotifications();
    expect((await pool.query('SELECT title FROM notifications ORDER BY title')).rows.map(r => r.title)).toEqual(['ai_helper6', 'bot_reply8']);
});
