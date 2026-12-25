/**
 * The start command in railway.json caps glibc at two malloc arenas.
 *
 * Without the cap, glibc on Linux keeps freed memory in up to 8 × CPU-count arenas of 64 MB each,
 * and the server is billed for memory it no longer uses.
 */
const { execFileSync } = require('child_process');
const railway = require('../../../railway.json');

const command = railway.deploy.startCommand;

test('the start command still runs index.js', () => {
    expect(command).toMatch(/ node index\.js$/);
});

test('node starts with MALLOC_ARENA_MAX=2, with or without a shell around the command', () => {
    const show = command.replace(/index\.js$/, '-p process.env.MALLOC_ARENA_MAX');
    const env = { ...process.env };
    delete env.MALLOC_ARENA_MAX;
    const [file, ...args] = show.split(' ');
    expect(execFileSync(file, args, { env, encoding: 'utf8' }).trim()).toBe('2');
    expect(execFileSync('sh', ['-c', show], { env, encoding: 'utf8' }).trim()).toBe('2');
});
