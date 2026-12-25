#!/usr/bin/env node
'use strict';
// Compares the Cloudflare addresses written down in lib/visitor-address.js with the published ones. Runs once a month in
// .github/workflows/cloudflare-ranges.yml; it is no part of the checks of a pull request.
const { RANGES, RANGES_AS_OF } = require('../lib/visitor-address');

async function published() {
    const lists = await Promise.all(['ips-v4', 'ips-v6'].map(async name => {
        const response = await fetch(`https://www.cloudflare.com/${name}`, { signal: AbortSignal.timeout(20_000) });
        const lines = (await response.text()).split(/\s+/).filter(Boolean);
        if (!response.ok || !lines.length || !lines.every(line => /^[\da-f.:]+\/\d+$/i.test(line))) throw new Error(`${name}: HTTP ${response.status}, not a list of addresses`);
        return lines;
    }));
    return lists.flat();
}
(async () => {
    const now = await published();
    const added = now.filter(range => !RANGES.includes(range)), gone = RANGES.filter(range => !now.includes(range));
    if (added.length || gone.length) {
        console.error(`RANGES in backend/lib/visitor-address.js (as of ${RANGES_AS_OF}) are out of date.\nadd: ${added.join(', ') || '-'}\nremove: ${gone.join(', ') || '-'}`);
        process.exitCode = 1;
    } else console.log(`${RANGES.length} ranges, the same as published.`);
})().catch(error => { console.error('Could not compare:', error.message); process.exitCode = 1; });
