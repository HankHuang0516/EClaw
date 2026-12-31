'use strict';

// 驗收第一關（副指揮試行，2026-12-28）：程式先確認，過了才給人看。Read-only, no credentials, and only two kinds of address are ever
// opened: a pull request the card itself names (GitHub's public API) and pages on our own hosts. Evidence text is written by many
// people, so nothing else in it is fetched.
const OWN_HOSTS = /^(?:eclawbot\.com|[a-z0-9-]+\.github\.io)$/i;
const PR = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,7})(?:[/?#].*)?$/;
const LINKS = 5, PRS = 5, WAIT = 6000;
const PASSED = ['success', 'neutral', 'skipped'];

async function open(fetcher, url, options = {}) {
    try { return await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(WAIT), headers: { 'User-Agent': 'hub-desk-checks', ...options.headers } }); }
    catch (_) { return null; }
}
async function github(fetcher, path) {
    const answer = await open(fetcher, 'https://api.github.com/repos/' + path, { headers: { Accept: 'application/vnd.github+json' } });
    if (!answer || !answer.ok) return null; // private, rate limited or down: not known, never "fine"
    try { return await answer.json(); } catch (_) { return null; }
}
// → 'merged' (and every check green) | 'open' | 'red' | 'unknown'
async function pullRequest(fetcher, url) {
    const match = PR.exec(url);
    if (!match) return 'unknown';
    const repo = match[1] + '/' + match[2], pull = await github(fetcher, repo + '/pulls/' + match[3]);
    if (!pull) return 'unknown';
    if (!pull.merged) return 'open';
    const runs = await github(fetcher, repo + '/commits/' + (pull.head && pull.head.sha) + '/check-runs?per_page=100');
    if (!runs || !Array.isArray(runs.check_runs) || runs.total_count > runs.check_runs.length) return 'unknown';
    return runs.check_runs.every(run => run.status === 'completed' && PASSED.includes(run.conclusion)) ? 'merged' : 'red';
}
function linksIn(text) {
    const found = [...new Set(String(text || '').match(/https:\/\/[^\s<>"'`，。、；：（）()「」【】]+/g) || [])];
    const own = found.filter(link => {
        try { const at = new URL(link); return OWN_HOSTS.test(at.hostname) && !at.port && !at.username && !at.pathname.startsWith('/api/'); } catch (_) { return false; }
    });
    return { own: own.slice(0, LINKS), others: found.length - Math.min(own.length, LINKS) };
}
// { prs: { [url]: state }, dead: [links that answer 404/410], notOpened }
async function look({ prUrls = [], text = '' }, fetcher = globalThis.fetch) {
    const { own, others } = linksIn(text), prs = {};
    const [states, answers] = await Promise.all([
        Promise.all(prUrls.slice(0, PRS).map(url => pullRequest(fetcher, url))), Promise.all(own.map(link => open(fetcher, link)))]);
    prUrls.forEach((url, i) => { prs[url] = states[i] || 'unknown'; });
    return { prs, dead: own.filter((_, i) => answers[i] && [404, 410].includes(answers[i].status)),
        notOpened: others + answers.filter(answer => !answer || answer.status >= 500).length };
}

module.exports = { look };
