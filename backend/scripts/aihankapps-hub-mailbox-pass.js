'use strict';
// Operator-only: print one hub mailbox identity's passcode, run inside the EClaw container (`railway ssh`) where
// JWT_SECRET already lives. The passcode is derived, never stored; this prints it to the screen and writes no file.
//   node scripts/aihankapps-hub-mailbox-pass.js <id>     id: muse-1…muse-10, dot, commander, console, duet-ro
// See aihankapps-hub-mailbox.js for the derivation and the version/disabled variables.
const { IDENTITIES, passcode, versionOf } = require('../aihankapps-hub-mailbox');

function main(argv = process.argv.slice(2), env = process.env, out = process.stdout) {
    const id = argv[0];
    if (argv.length !== 1 || !IDENTITIES.includes(id)) {
        throw Object.assign(new Error('usage: node scripts/aihankapps-hub-mailbox-pass.js <' + IDENTITIES.join('|') + '>'), { code: 'MAILBOX_PASS_USAGE' });
    }
    const code = passcode(env.JWT_SECRET, id, versionOf(env));
    if (!code) throw Object.assign(new Error('JWT_SECRET is missing or too short in this environment'), { code: 'MAILBOX_NOT_CONNECTED' });
    out.write(code + '\n');
}

if (require.main === module) {
    try { main(); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { main };
