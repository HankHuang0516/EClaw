'use strict';

// Delivery runs inside the game's own container (`railway ssh`), using the game's own mail
// code, database connection and configuration. This tool never reads a game's secrets or
// database URL; it only receives the one-line JSON result the script prints.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RESULT_MARK = 'GIFT_RESULT ';
// Node cuts a child's output at 1 MiB unless told otherwise. The hub's list of alert notes grew past that on 2026-12-31 and
// every read of it failed.
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

// Wraps a Node script so it runs from the game's application directory. GIFT_APP_DIR lets a
// rehearsal point at a local copy of the game server.
function shellFor(nodeScript, appDirs) {
  if (appDirs.some(dir => !/^\/[\w./-]*$/.test(dir))) throw new Error('invalid_app_dir');
  return [
    'set -e',
    `for d in "\${GIFT_APP_DIR:-}" ${appDirs.join(' ')}; do`,
    '  if [ -n "$d" ] && [ -d "$d" ]; then cd "$d"; break; fi',
    'done',
    // A remote shell may not have the image's Node on PATH; borrow it from the running server.
    'if ! command -v node >/dev/null 2>&1; then',
    '  for exe in /proc/[0-9]*/exe; do',
    '    target=$(readlink "$exe" 2>/dev/null || true)',
    '    case "$target" in */node) PATH="$PATH:${target%/node}"; break ;; esac',
    '  done',
    'fi',
    "node --input-type=commonjs - <<'GIFT_NODE_SCRIPT'",
    nodeScript,
    'GIFT_NODE_SCRIPT',
    ''
  ].join('\n');
}

// base64 keeps the script intact through the remote shell, whatever quotes it contains.
function encode(script) {
  return `echo ${Buffer.from(script, 'utf8').toString('base64')} | base64 -d | sh`;
}

function finish(result) {
  const stdout = result.stdout || '';
  const line = stdout.split(/\r?\n/).filter(text => text.startsWith(RESULT_MARK)).pop();
  let value = null;
  if (line) {
    try { value = JSON.parse(line.slice(RESULT_MARK.length)); } catch (_error) { value = null; }
  }
  if (value) return { value, exitCode: result.status, detail: null, problem: null };
  // Only when no result line came back, to explain why. The reason goes first: a long half-printed answer must not push it out.
  const tooLong = !!result.error && result.error.code === 'ENOBUFS';
  const why = [result.error ? String(result.error.message) : '', String(result.stderr || '').trim().slice(-300)].filter(Boolean).join('\n');
  return { value: null, exitCode: result.status, problem: tooLong ? 'OUTPUT_TOO_LONG' : 'NO_RESULT', detail: [why, stdout.trim().slice(-200)].filter(Boolean).join('\n').slice(0, 600) };
}

// Some services sleep when idle (Railway "Sleep when idle", turned on for the game servers on 2026-12-04 to cut cost),
// and a sleeping service refuses `railway ssh`. A target with `wakeUrl` (the service's public health check) is woken
// first with plain GETs until it answers; if the shell still finds it asleep, it is woken again and tried once more.
const SLEEPING = /serverless \(sleeping\)|scaled to zero|application is not running or in a unexpected state/i;
const WAKE_UA = 'aihankapps-wake';
const pauseMs = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function wake(url, { spawn = spawnSync, pause = pauseMs, tries = 6 } = {}) {
  if (!/^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(url)) throw new Error('invalid_wake_url');
  for (let i = 0; i < tries; i += 1) {
    if (i) pause(5000);
    const done = spawn('curl', ['-fsS', '-m', '30', '-o', '/dev/null', '-A', WAKE_UA, url], { encoding: 'utf8', timeout: 35000 });
    if (done.status === 0) return true;
  }
  return false;
}

// A back-end that has moved off Railway is reached over SSH instead. Which ones have moved, and how to reach them, is in a
// file on the operator's Mac (never in this repository); without the file, or for a service it does not list, nothing
// changes. {"ssh": ["-F", "/path/to/ssh_config", "host-alias"], "services": {"<projectId>/<service>": "<app>"}}
// The far end takes only an app's name and runs the script it reads from standard input inside that app's container.
// Callers whose service has definitely moved (gift delivery: both games, confirmed 2026-12-31) pass
// requireHostMapping, so a missing entry stops with an error instead of quietly running on the old Railway service,
// which may be stopped or deleted and would take the mail to the wrong place. Callers still on Railway do not pass it.
const HOSTS_FILE = path.join(os.homedir(), '.config', 'aihankapps', 'hosts.json');
function sshRoute(target, file = process.env.AIHANKAPPS_HOSTS_FILE || HOSTS_FILE) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const hosts = JSON.parse(text);
  const app = (hosts.services || {})[`${target.projectId}/${target.service}`];
  if (app === undefined) return null;
  if (!/^[a-z]+$/.test(app) || !Array.isArray(hosts.ssh) || !hosts.ssh.length || hosts.ssh.some(arg => typeof arg !== 'string')) throw new Error('invalid_hosts_file');
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...hosts.ssh, app];
}

function runRailway(target, script, { spawn = spawnSync, timeoutMs = 180000, pause = pauseMs, hostsFile, requireHostMapping = false } = {}) {
  const route = sshRoute(target, hostsFile);
  if (route) return finish(spawn('ssh', route, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, input: script }));
  if (requireHostMapping) throw new Error(`host_mapping_missing:${target.service}`);
  const ssh = () => finish(spawn('railway', ['ssh', '-p', target.projectId, '-e', target.environment, '-s', target.service, encode(script)],
    { encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES }));
  if (!target.wakeUrl) return ssh();
  wake(target.wakeUrl, { spawn, pause });
  const first = ssh();
  if (first.value || !SLEEPING.test(first.detail || '')) return first;
  pause(10000);
  wake(target.wakeUrl, { spawn, pause });
  return ssh();
}

function runLocal(script, { env = {}, spawn = spawnSync, timeoutMs = 180000 } = {}) {
  return finish(spawn('sh', ['-c', script], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, env: { ...process.env, ...env } }));
}

module.exports = { RESULT_MARK, MAX_OUTPUT_BYTES, SLEEPING, WAKE_UA, shellFor, encode, finish, wake, sshRoute, runRailway, runLocal };
