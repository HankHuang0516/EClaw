// ── What may be shown of the older assistant's answer ─────────────────────────────
// Extracted from ai-support.js so it is unit-testable (card_747b9500).
//
// It sometimes "answers" with the raw session JSON of its command line, or with the plain text of an account or
// service error. Neither is an answer: usableAnswer() gives null for both, and the caller asks somebody else or says
// in the person's language that there is no answer right now. Error text never reaches a person, not even in part.

// Kept narrow: the wording of tools and providers, not sentences that merely mention "authentication".
const UPSTREAM_ERROR_PATTERNS = [
    /failed to authenticate\b/i,
    /\bAPI Error:\s*\d{3}\b/i,
    /invalid authentication credentials/i,
    /invalid bearer token/i,
    /invalid x-api-key/i,
    /oauth token (?:has )?(?:expired|been revoked)/i,
    /\b(?:authentication|permission|rate_limit|overloaded|invalid_request|billing)_error\b/i, // provider error types
    /please run \/login\b/i,
    /\byour organi[sz]ation (?:has (?:disabled|been disabled)|does not have access|is not allowed)/i,
    /\bdisabled Claude\b/i,
    /\bask your admin(?:istrator)? to (?:enable|restore)\b/i,
    /\bcredit balance is too low\b/i,
    /\bexceeded your current quota\b/i,
    /\bissue with the selected model\b/i,
    /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/,
];
// Phrases an answer may contain, but does not start with. Only signs may come before them: \W would also skip Chinese.
const UPSTREAM_ERROR_STARTS = /^[^\p{L}\p{N}]*(?:API Error\b|Execution error\b|Error:|Invalid API key\b|Not logged in\b|Credit balance\b|Prompt is too long\b|Request timed out\b|fetch failed\b|Internal server error\b|Claude (?:AI |Code )?(?:usage |rate )?limit\b|You(?:'|\u2019)ve (?:hit|reached) your\b|(?:\S+ )?(?:usage |session |weekly |rate )?limit reached\b|You(?:'|\u2019)re out of (?:\w+ )?(?:usage|credits?|tokens|quota)\b|(?:Overloaded|Connection error)[^\p{L}\p{N}]*$|This organi[sz]ation\b)/iu;

function isUpstreamErrorText(text) {
    if (!text || typeof text !== 'string') return false;
    return UPSTREAM_ERROR_STARTS.test(text) || UPSTREAM_ERROR_PATTERNS.some((re) => re.test(text));
}

/** The text to show, or null when this is no answer. isError: the run itself was reported as failed. */
function usableAnswer(answer, isError = false) {
    if (isError || typeof answer !== 'string' || !answer.trim()) return null;
    let text = answer;
    if (text.trim().startsWith('{') && text.includes('"type"')) {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not a session: an answer that starts with a brace */ }
        if (parsed && (parsed.type === 'result' || parsed.type === 'error' || parsed.subtype || parsed.session_id)) {
            text = parsed.is_error !== true && typeof parsed.result_text === 'string' ? parsed.result_text : '';
        }
    }
    if (!text.trim() || isUpstreamErrorText(text.trim())) {
        console.error(`[AI Chat] Not an answer, never shown: ${answer.trim().slice(0, 120)}`);
        return null;
    }
    return text;
}

module.exports = { usableAnswer, isUpstreamErrorText };
