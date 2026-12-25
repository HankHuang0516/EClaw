'use strict';
/**
 * AI Support — error text is not an answer (card_747b9500, and 2026-12-25).
 *
 * 2026-07-02 and again 2026-12-25 the text of an account error was shown to people as if it were the assistant's reply.
 */
const { usableAnswer, isUpstreamErrorText } = require('../../ai-support-sanitize');
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

test.each([
    'Failed to authenticate. API Error: 401 Invalid authentication credentials',
    'Failed to authenticate. API Error: 401 Invalid bearer token',
    'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    'OAuth token has expired. Please run /login to re-authenticate.',
    'API Error: 529 Overloaded',
    'Your organization has disabled Claude subscription access for Claude Code \u00b7 Use an Anthropic API key instead, or ask your admin to enable access',
    'This organization has been disabled.',
    'Claude AI usage limit reached|1798200000',
    "You've hit your limit \u00b7 resets 3pm",
    '5-hour limit reached \u00b7 resets 9pm',
    'Credit balance is too low',
    'Invalid API key \u00b7 Please run /login',
    "There's an issue with the selected model (some-model). It may not exist.",
    "You're out of extra usage \u00b7 resets 3pm",
    'Overloaded',
    'Connection error.',
    '**Connection error.**',
    '\u274c Connection error.',
    '\u23bf API Error: 500',
    'Execution error',
    'Prompt is too long',
    'connect ECONNREFUSED',
    JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result_text: 'half an answer' }),
    JSON.stringify({ type: 'result', subtype: 'error_max_turns' }),
    JSON.stringify({ type: 'result', subtype: 'success', result_text: 'API Error: 500 Internal server error' }),
    JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    '', '   ', null, undefined, { text: 'x' },
])('not an answer: %j', raw => { expect(usableAnswer(raw)).toBeNull(); });
test('a run reported as failed has no answer, whatever it says', () => { expect(usableAnswer('anything at all', true)).toBeNull(); });

test.each([
    'To fix webhook authentication, re-read your gateway token and retry the register call.',
    'Your device is bound correctly. Try restarting the app and the wallpaper will reload.',
    'Claude Code Channel uses your own claude.ai subscription, so there is no extra API fee.',
    'HTTP 401 means the gateway token is wrong. Make a new key in Settings and try again.',
    '每分鐘的次數用完了就等一下再試，或到「設定」換一把金鑰。',
    'If the screen says "Connection error.", check the bot\u2019s address first.',
    'Connection error means the bot\u2019s webhook address cannot be reached from outside.',
    'You\u2019re out of slots? A new slot is added when you need one.',
    'Overloaded servers can slow replies down. Try again in a minute.',
    'Connection error 代表機器人的網址連不到，請確認是公開的網址。',
    '畫面出現「Connection error」時，請先檢查機器人的網址。',
    '看到「Invalid API key」時，請到「設定」換一把金鑰。',
    '如果出現 Request timed out，請過一分鐘再試。',
    '「Overloaded」と表示されたら、1分ほど待ってからもう一度お試しください。',
    '{"type" is the first field you need}',
])('an answer stays as it is: %s', text => { expect(usableAnswer(text)).toBe(text); });
test('the text inside a finished session is the answer', () => {
    expect(usableAnswer(JSON.stringify({ type: 'result', subtype: 'success', result_text: 'Here is the answer.' }))).toBe('Here is the answer.');
});
test('isUpstreamErrorText leaves normal answers and nothing alone', () => {
    for (const text of ['Everything looks healthy: 7/7 endpoints returned 200.', '', null]) expect(isUpstreamErrorText(text)).toBe(false);
});
