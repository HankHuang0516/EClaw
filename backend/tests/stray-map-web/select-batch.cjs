'use strict';
// Record one random selection from an explicitly supplied 50-receipt batch.
// No network, App identity, production writes or automatic replacement.
const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const [input, output] = process.argv.slice(2);
try {
    if (process.argv.length !== 4 || !path.isAbsolute(input) || !path.isAbsolute(output)) throw Error('Provide absolute input and new output paths');
    const batch = JSON.parse(fs.readFileSync(input, 'utf8'));
    if (!batch || typeof batch.batchLabel !== 'string' || !batch.batchLabel.trim() || batch.batchLabel.length > 120 ||
        !Array.isArray(batch.receiptIds) || batch.receiptIds.length !== 50 ||
        !batch.receiptIds.every(x => typeof x === 'string' && /^photo_[a-f0-9]{32}$/.test(x)) ||
        new Set(batch.receiptIds).size !== 50) throw Error('Expected batchLabel and exactly 50 distinct public photo receipt IDs');
    if ((fs.statSync(path.dirname(output)).mode & 0o077) !== 0) throw Error('Output parent directory must be private (0700)');
    const shuffled = batch.receiptIds.slice();
    for (let i = 0; i < 5; i++) {
        const j = randomInt(i, shuffled.length);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const result = { schema: 'stray-map-batch-selection-v1', batchLabel: batch.batchLabel,
        selectedAt: new Date().toISOString(), batchReceiptIds: batch.receiptIds,
        selectedReceiptIds: shuffled.slice(0, 5), batchProvenanceAndVisibilityVerified: false };
    const fd = fs.openSync(output, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(result, null, 2) + '\n'); } finally { fs.closeSync(fd); }
    console.log('Private selection recorded; verify batch provenance and current visibility before UI acceptance.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
