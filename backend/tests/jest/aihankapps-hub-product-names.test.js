'use strict';
// #1321 (2026-12-30): a list with the product name 「SK-II」 was refused as TASK_SECRET three rounds in a row.
const fs = require('fs');
const path = require('path');
const FILES = ['tasks', 'commander', 'deputy'].map(n => path.join(__dirname, `../../aihankapps-hub-${n}.js`));
describe('hub text guard: product names versus keys', () => {
    test.each(FILES)('%s', file => {
        const m = /\/\(\?:\\bsk-.*?\/i/.exec(fs.readFileSync(file, 'utf8'));
        expect(m).toBeTruthy();
        const re = new RegExp(m[0].slice(1, -2), 'i');
        for (const name of ['SK-II 肌源賦能煥顏活膚霜 100g', 'sk-ii', 'SK-7 重低音']) expect(re.test(name)).toBe(false);
        for (const key of ['token sk-ABCDEFGHIJKLMNOP', 'sk-ant-api03-synthetic', 'ghp_syntheticValue']) expect(re.test(key)).toBe(true);
    });
});
