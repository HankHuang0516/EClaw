'use strict';
const fs = require('node:fs');
const path = require('node:path');
const loggedTexts = require('./helpers/logged-text');

const ROOT = path.join(__dirname, '../..');
// Not part of the server: tests, tools run by hand, files of the web pages.
const SKIP_DIR = new Set(['tests', 'public', 'node_modules', 'scripts', 'tools', 'agent-improvement']);
const SKIP_FILE = /^(?:test[_-].*|stress-test|monitor_messages|run_all_tests)\.js$|\.test\.js$/;
// Words of the server itself, or the answer of a gateway that refused a connection.
const KNOWN = {
    'ai-support.js': ['message'],
    'aihankapps-stray-map-web.js': ['text'],
    'index.js': ['levelMsg', 'text', 'loggedReply', 'expectsReply', 'message', 'responseText', 'tokenPreview'],
    'kanban.js': ['preview'],
};
// How often `index.js` may use those names; one more is a new line to look at.
// 14 since #6580: the two lines of `log` for dream-buddy-inference.js, whose texts are fixed sentences and names of rules.
const LIMIT = { 'ai-support.js': 1, 'aihankapps-stray-map-web.js': 1, 'index.js': 14, 'kanban.js': 2 };

function serverFiles(dir = ROOT) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
        if (item.isDirectory()) return SKIP_DIR.has(item.name) ? [] : serverFiles(path.join(dir, item.name));
        return /\.[cm]?js$/.test(item.name) && !SKIP_FILE.test(item.name) ? [path.join(dir, item.name)] : [];
    });
}

test('no log line of the server gives the text of a message, a note, a task or a search', () => {
    const files = serverFiles();
    expect(files.length).toBeGreaterThan(150);
    const found = [];
    for (const file of files) {
        const name = path.relative(ROOT, file);
        const hits = loggedTexts(fs.readFileSync(file, 'utf8'));
        const known = hits.filter(hit => hit.names.every(n => (KNOWN[name] || []).includes(n)));
        found.push(...hits.filter(hit => !known.includes(hit)).map(hit => `${name}:${hit.line} ${hit.names}`));
        if (known.length > (LIMIT[name] || 0)) found.push(`${name}: ${known.map(hit => `${hit.line} ${hit.names}`).join(', ')}`);
    }
    expect(found).toEqual([]);
});

test('the scan sees the usual ways to log a text, and accepts its length', () => {
    const seen = code => loggedTexts(code).length;
    for (const code of ['console.log(`x ${text}`)', 'console.log("x " + msg.text.slice(0, 40))', 'serverLog("info", "a", `${card.title}`, {})',
        'serverLog("info", "a", "b", { metadata: { preview: message.substring(0, 9) } })', 'console.log("x", JSON.stringify(parsedBody))', 'this.serverLog("info", query)']) expect([code, seen(code)]).toEqual([code, 1]);
    for (const code of ['console.log(`x ${text.length}`)', 'console.error("x", err.message)', 'console.log(text ? "yes" : "no")', 'console.log(!!message)', 'save(text)']) expect([code, seen(code)]).toEqual([code, 0]);
});
