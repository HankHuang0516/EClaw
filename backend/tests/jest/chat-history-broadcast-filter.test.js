/**
 * Regression: /api/chat/history bot-auth filter must surface broadcast rows
 * to every recipient, not just the first.
 *
 * Pre-fix: `m.source LIKE '%->${id}%'` only matched the FIRST recipient of a
 * multi-target broadcast like `entity:3:LOBSTER->1,2,4,5`. Recipients 2/4/5
 * got empty chat history.
 *
 * Post-fix: `m.source ~ '(->|,)${id}(,|$)'` anchors the id between either
 * `->` or `,` on the left, and `,` or end-of-string on the right.
 */

const fs = require('fs');
const { agentHistory } = require('../../chat-visibility');

describe('/api/chat/history bot-auth filter (broadcast recipients)', () => {
    const src = fs.readFileSync(require.resolve('../../index'), 'utf8');

    // Anchor on the Bot-auth comment inside the chat-history handler so an
    // unrelated use elsewhere in the file can't satisfy the assertions.
    const anchorIdx = src.indexOf('Bot auth: only show messages involving this entity');
    expect(anchorIdx).toBeGreaterThan(-1);
    const block = src.slice(anchorIdx, anchorIdx + 500);
    const { sql, values } = agentHistory('dev', 4, 'mycode', 2, 'm.');

    it('the history asks for the part of the agent whose secret it got', () => {
        expect(block).toContain("agentHistory(deviceId, botEntityId, device.entities[botEntityId].publicCode, params.length + 1, 'm.')");
        expect(block).toContain("query += ' AND ' + own.sql;");
        expect(block).toContain('params.push(...own.values);');
    });

    it('keeps the rows of the agent itself, and looks for it among the recipients with a pattern, not LIKE', () => {
        expect(sql).toContain('(m.entity_id = $2 OR m.source ~ $3) AND ');
        expect(values.slice(0, 2)).toEqual([4, '(->|,)4(,|$)']);
        const sentTo = new RegExp(values[1]);
        expect(['entity:3:LOBSTER->1,2,4,5', 'entity:3:LOBSTER->4', 'entity:3:LOBSTER->4,5', 'entity:3:LOBSTER->1,4'].every(source => sentTo.test(source))).toBe(true);
        expect(['entity:4:LOBSTER->1', 'entity:3:LOBSTER->14,40', 'web_chat'].some(source => sentTo.test(source))).toBe(false);
    });
});
