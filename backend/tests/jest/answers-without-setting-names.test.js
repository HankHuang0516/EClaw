'use strict';

// An answer says that a feature is off, not which server setting would turn it on.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const SKIP = /^(node_modules|tests|public|scripts|workers|migrations|data|coverage)$/;
// The person's own machine or account, not this server; and a start-up stop that no caller can see.
const OWN = /^(OPENCLAW_|SETUP_|ZEABUR_)/;
const STARTUP = "throw new Error('JWT_SECRET environment variable is required')";

function sources(dir = ROOT, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.test(entry.name) || entry.isSymbolicLink()) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) sources(file, found);
        else if (/\.js$/.test(entry.name) && !/^(test|stress|monitor|run)[-_]/.test(entry.name)) found.push(file);
    }
    return found;
}

/** Texts that go into an answer or an error, on lines that are not log lines. */
function textsOf(line) {
    const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/\s\/\/.*$/, '')
        .replace(/\[[^\]]*\]\.(?:every|some|filter)\(/g, ''); // names being looked up, not said
    if (/^\s*(?:console\.|serverLog\(|\w*Log\()/.test(code)) return [];
    if (!/\b(?:error|message|errorMessage|warning|reason|hint|details?|missing|note)['"]?\s*:|\bError\(|\b(?:msg|message|\w*[rR]eason)\s*=|\.push\(|\.(?:json|send)\(|\bfail\(|envVariable/.test(code)) return [];
    return (code.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g) || []).map(text => text.replace(/\$\{[^}]*\}/g, ''));
}

test('no answer names a setting of this server', () => {
    const files = sources();
    const code = files.map(file => [path.relative(ROOT, file), fs.readFileSync(file, 'utf8')]);
    const settings = new Set(code.flatMap(([, text]) => [...text.matchAll(/\benv(?:\.|\[['"])([A-Z][A-Z0-9]*_[A-Z0-9_]+)/g)].map(m => m[1])).filter(name => !OWN.test(name)));
    expect(settings.has('ANTHROPIC_API_KEY')).toBe(true);
    const naming = text => (text.match(/[A-Z][A-Z0-9]*_[A-Z0-9_]+/g) || []).some(word => settings.has(word));
    const found = code.flatMap(([file, text]) => text.split('\n').flatMap((line, i) =>
        !line.includes(STARTUP) && textsOf(line).some(naming) ? [`${file}:${i + 1}: ${line.trim().slice(0, 160)}`] : []));
    expect(found).toEqual([]);
    // The check itself has to notice one, however it is written.
    expect(textsOf("return res.status(503).json({ error: 'AI unavailable (ANTHROPIC_API_KEY not set)' });").some(naming)).toBe(true);
    for (const line of ["msg = 'renew it in ANTHROPIC_API_KEY';", "missing.push('ANTHROPIC_API_KEY');", "res.send('set ANTHROPIC_API_KEY');", "fail(503, 'no ANTHROPIC_API_KEY');"]) expect(textsOf(line).some(naming)).toBe(true);
    expect(textsOf("console.warn('no ANTHROPIC_API_KEY');")).toEqual([]);
});
