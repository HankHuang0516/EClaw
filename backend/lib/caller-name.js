'use strict';

/**
 * Short, identifier-free label for the program behind a request (its User-Agent),
 * so a client that keeps sending bad requests can be found and fixed.
 * Addresses, long ids and digit runs are removed before the label is cut to 40 characters.
 */
function callerName(userAgent) {
    const name = String(userAgent || '')
        .replace(/[^\x20-\x7e]/g, ' ')
        .replace(/\S*@\S*/g, '')
        .replace(/https?:\/\/\S*/gi, '')
        .replace(/\b[0-9a-f-]{16,}\b/gi, '')
        .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '')
        .replace(/\d{4,}/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
        .trim();
    return name || 'unknown';
}

/** Returns a function that says yes once per key per interval, and remembers at most `max` keys. */
function oncePer(intervalMs, max = 100) {
    const seen = new Map();
    return (key, now = Date.now()) => {
        const last = seen.get(key);
        if (last !== undefined && now - last < intervalMs) return false;
        if (last === undefined && seen.size >= max) {
            for (const [k, t] of seen) if (now - t >= intervalMs) seen.delete(k);
            if (seen.size >= max) return false;
        }
        seen.set(key, now);
        return true;
    };
}

module.exports = { callerName, oncePer };
