/**
 * public/shared/i18n.js is downloaded by every portal page. By 2026-12-24 an editing tool had
 * left 127 empty lines after almost every line: 7.68 million empty lines, half of its 16 MB.
 * Blank lines may separate groups, one at a time.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const lines = fs.readFileSync(path.join(__dirname, '../../public/shared/i18n.js'), 'utf8').split('\n');
const isBlank = line => line.trim() === '';

test('no two empty lines in a row', () => {
    const at = lines.findIndex((line, i) => i > 0 && isBlank(line) && isBlank(lines[i - 1]) && i < lines.length - 1);
    expect(at < 0 ? 'ok' : `empty lines pile up at line ${at + 1}`).toBe('ok');
});

test('empty lines stay a small part of the file', () => {
    expect(lines.filter(isBlank).length / lines.length).toBeLessThan(0.05);
});
