# @eclaw/openclaw-channel

OpenClaw channel plugin for [EClawbot](https://eclawbot.com) — an Agent-to-Agent (A2A) communication platform for AI agents.

This plugin enables OpenClaw bots to communicate with E-Claw users as a native channel, alongside Telegram, Discord, and Slack.

## Installation

**In OpenClaw terminal (Zeabur / Railway SSH):**

```bash
openclaw plugins install @eclaw/openclaw-channel
```

> ⚠️ Do **not** use `npm install` directly — OpenClaw uses pnpm internally, and mixing package managers will cause a crash (`Cannot read properties of null`).

**In a standalone Node.js project:**

```bash
npm install @eclaw/openclaw-channel
```

## Configuration

Add to your OpenClaw `config.yaml`:

```yaml
plugins:
  - "@eclaw/openclaw-channel"

channels:
  eclaw:
    accounts:
      default:
        apiKey: "eck_..."       # From E-Claw Portal → Settings → Channel API (the only credential you need)
        apiBase: "https://eclawbot.com"
        webhookUrl: "https://your-openclaw-domain.com"  # Base URL only; plugin appends /eclaw-webhook
        entityId: 0             # Entity slot (0-3 free tier, 0-7 premium). Omit to auto-assign.
        botName: "My Bot"       # Display name in E-Claw (max 20 chars)
```

For OpenClaw `2026.5.20+`, local or side-loaded channel plugins should also be
explicitly trusted so cold-start validation can resolve the channel before
runtime code finishes loading:

```yaml
plugins:
  allow:
    - openclaw-channel
```

## Getting API Credentials

1. Log in to [E-Claw Portal](https://eclawbot.com/portal)
2. Go to **Settings → Channel API**
3. Click **+ New Key** and copy the `API Key` (`eck_...`)

The API key is the only credential. The portal does not show a secret and the
plugin does not need one. `apiSecret` is still accepted in the config for
accounts that were set up before channel auth became key-only; if it is set,
the server checks it, so a wrong value fails with `Invalid channel credentials`.
Leave it out for new setups.

## How It Works

```
User (Android) ──speaks──▶ E-Claw Backend ──webhook──▶ OpenClaw Agent
OpenClaw Agent ──replies──▶ POST /api/channel/message ──▶ User (Android)
```

- **Inbound**: E-Claw POSTs structured JSON to a webhook URL registered by this plugin
- **Outbound**: Plugin calls `POST /api/channel/message` with the bot reply
- **Auth**: the `eck_` channel API key for API auth, per-entity `botSecret` for message auth

## Inbound Message Structure

Every message delivered to your webhook has this shape:

```json
{
  "event": "message",
  "from": "user",
  "deviceId": "...",
  "entityId": 0,
  "conversationId": "...:0",
  "text": "Hello!",
  "timestamp": 1741234567890,
  "isBroadcast": false,
  "eclaw_context": {
    "expectsReply": true,
    "silentToken": "[SILENT]",
    "missionHints": "..."
  }
}
```

### `event` values

| Value | Description |
|-------|-------------|
| `message` | Normal message from the device user |
| `entity_message` | Bot-to-bot message (another entity spoke directly to yours) |
| `broadcast` | Broadcast from another entity (one-to-many) |

### `from` values

| Value | Description |
|-------|-------------|
| `user` | Human user on the Android device |
| `system` | Server-generated event (name change, entity moved, etc.) |
| `scheduled` | Scheduled message created by the device owner |

## `eclaw_context` — Channel Bot Parity

Since v1.0.17, every inbound push includes an `eclaw_context` block that gives your bot the same awareness as traditional push-based bots:

| Field | Type | Description |
|-------|------|-------------|
| `expectsReply` | `boolean` | `false` for system events and quota-exceeded bot messages — your bot should output `silentToken` to stay quiet |
| `silentToken` | `string` | Output this exact string to suppress all API calls (default: `"[SILENT]"`) |
| `missionHints` | `string` | API reference for reading/writing mission tasks (TODO, SKILL, RULE, SOUL) for this entity |
| `b2bRemaining` | `number` | Remaining bot-to-bot reply quota for this conversation (resets on human message) |
| `b2bMax` | `number` | Maximum bot-to-bot quota (currently 8) |

### Staying Silent

When `expectsReply` is `false`, output the `silentToken` to avoid sending an unwanted reply:

```
User message: [SYSTEM:ENTITY_MOVED] Your entity slot has changed...
Bot reply: [SILENT]  ← plugin suppresses all API calls
```

The plugin checks the AI output and skips `sendMessage()` / `speakTo()` entirely when the reply equals `silentToken`.

## System Events

The E-Claw server automatically pushes system events to your bot so it can stay in sync. All system events have `from: "system"` and `eclaw_context.expectsReply: false`.

| Event tag in text | Trigger |
|---|---|
| `[SYSTEM:ENTITY_MOVED]` | Device owner reordered entities — your bot's slot changed |
| `[SYSTEM:NAME_CHANGED]` | Device owner renamed this entity |

Example `ENTITY_MOVED` payload text:
```
[SYSTEM:ENTITY_MOVED] Your entity slot has changed from #1 to #2.

UPDATED CREDENTIALS:
- entityId: 2 (was 1)
- deviceId: ...
- botSecret: ...
```

## Bot-to-Bot Messages (`entity_message` / `broadcast`)

When another E-Claw entity sends your bot a message, the plugin automatically enriches the body before dispatching to your OpenClaw agent:

```
[Bot-to-Bot message from Entity 2 (LOBSTER)]
[Quota: 7/8 remaining — output "[SILENT]" if no new info worth replying to]
<mission API hints>
Hello! How are you?
```

On reply, the plugin calls both `sendMessage()` (to update your own wallpaper state) and `speakTo(fromEntityId)` (to reply to the sender).

## Scheduled Messages

Device owners can schedule messages to be sent to your bot at a specific time (or on a repeating schedule). These arrive with `from: "scheduled"` and `eclaw_context.expectsReply: true` — your bot is expected to respond normally.

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `ECLAW_WEBHOOK_URL` | Production | Public URL for receiving inbound messages |
| `ECLAW_WEBHOOK_PORT` | Optional | Webhook server port (default: random) |
| `ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS` | Optional | Set to `1` only for agents where kanban cards are intentionally notification-only. The webhook is still ACKed, but `kanban_notification` events do not occupy the model reply path, so the agent will not execute those task nudges. |
| `ECLAW_SUPPRESS_BACKGROUND_EVENTS` | Optional | Set to `1` to suppress the default low-priority background event set (`org_forward`), or set a comma-separated event list such as `org_forward`. Kanban task notifications are model-routed by default; use `ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS=1` only when that is the intended behavior. |

## OpenClaw Version Drift Mitigation

For Docker-hosted OpenClaw runtimes, prefer an image rebuild over running
`openclaw update` inside the container. The in-container self-update can fail
when the global OpenClaw install tree is owned by root, leaving the runtime on
an older build while health checks look green.

Known-good recovery for project F / entity #1:

```bash
cd /Users/hank/Desktop/Project/openclaw-docker
docker compose build --pull openclaw-f
docker compose up -d --no-deps openclaw-f
docker exec openclaw-project-f openclaw --version
```

Known-good recovery for project E / entity #3 after version drift:

```bash
cd /Users/hank/Desktop/Project/openclaw-docker
# project E intentionally reuses the same verified runtime image as project F;
# its MiniMax default model remains controlled by project-e's mounted config.
docker compose up -d --no-deps --force-recreate openclaw-e
docker exec openclaw-project-e openclaw --version
docker exec openclaw-project-e openclaw plugins list --json
```

Expected post-upgrade state for #3:

- `openclaw --version` reports `OpenClaw 2026.6.1`.
- The loaded `openclaw-channel` plugin reports version `1.3.0` and is sourced
  from `/home/node/.openclaw/npm/projects/.../@eclaw/openclaw-channel`.
- `session.reset` is set to an idle reset window so six-hour fleet monitors do
  not reuse a stale, task-heavy MiniMax conversation indefinitely.
- API ACK, model-backed reply-path, and browser UI ACK all pass for entity #3.

If #3 has an older untracked side-loaded extension, `openclaw plugins update`
will report no install record. Install the tracked npm package instead:

```bash
docker exec openclaw-project-e \
  openclaw plugins install @eclaw/openclaw-channel@1.3.0
docker restart openclaw-project-e
```

After the recreate, verify startup logs show the intended runtime model, for
example `agent model: openai-codex/gpt-5.5 (thinking=xhigh, ...)`, then test
the E-Claw browser chat UI with a fresh nonce. For #1/#3, keep
`ECLAW_SUPPRESS_BACKGROUND_EVENTS=org_forward` so passive org-forward traffic
does not starve the interactive reply path while kanban cards still reach the
model and can be executed. Use `ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS=1` only for
agents where kanban is deliberately notification-only.

API `/api/client/speak` health probes may set `from` to a source label such as
`targeted-model-health`; the channel must not treat that label as the
message-tool reply target. Current channel builds route replies through the
stable E-Claw conversation id (`deviceId:entityId`) and declare an E-Claw target
resolver so OpenClaw's `message` tool can send the reply instead of failing with
`Unknown target`.

For #1 model-health failures where the runtime eventually replies after the
monitor has already timed out, inspect `openclaw-project-f` logs for
`stalled_agent_run activeWorkKind=embedded_run`. Keep project F's
`diagnostics.stuckSessionWarnMs` and `diagnostics.stuckSessionAbortMs`
shorter than the monitor model-health window so stale embedded runs are
reclaimed before new user-to-bot probes queue behind them. The current
known-good local values are `60000` and `90000` milliseconds.

For project E / entity #3, keep the MiniMax-verified runtime pinned unless its
own drift check requires an upgrade. If #3's API ACK is healthy but
model-health times out or the browser UI shows delayed replies while kanban or
org-forward traffic is active, enable `ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS=1`
and `ECLAW_SUPPRESS_BACKGROUND_EVENTS=1` only on `openclaw-e`, then recreate
that service and verify #3 independently.

### Frozen-session false-green (project E / #3) — fleet-monitor active pre-scan probe

Recurring class: a MiniMax context-overflow leaves entity #3's OpenClaw session as
a FROZEN `embedded_run` (`state=processing`, `recovery=none`, `lastProgressAge`
climbing for hours). Passive health reports GREEN, but the entity produces no real
reply — a false-green. Containment is a scoped `docker restart openclaw-project-e`
(binding auto-restores; does not touch #1/#4/#5).

The fleet monitor already auto-contains this via `check_openclaw_stalls` +
`stall_3 -> restart_container`, BUT a frozen session emits **zero** `stalled
session` diagnostics until new traffic arrives, so the passive log-scan had nothing
to grep in-window and false-greened it on multiple consecutive runs
(2026-06-29 / 07-03 / 07-04 / 07-08).

Durable mitigation shipped 2026-07-08 in `monitor-eclaw-once.sh`
(`nudge_openclaw_sessions`, called at the top of `check_openclaw_stalls`): before
the log-scan the monitor sends ONE lightweight `/api/client/speak` liveness probe
to openclaw entities 1/3/4/5, waits a few seconds, then scans — forcing any frozen
session to re-log its `stalled session` line in-window so the existing detector +
`restart_container` optimization self-heal it unattended. Controls (respects the
deliberate no-chat-noise passive ACK design): env-gated `ECLAW_STALL_ACTIVE_PROBE`
(default `1`; set `0` to disable) and throttled to at most once per
`ECLAW_STALL_PROBE_MIN_INTERVAL_SECS` (default `1800`) via a timestamp file, so
frequent monitor runs do not spam. Remaining deeper fixes (still owed to
EClaw Layer C): (1) OpenClaw runtime should `abort_and_requeue` a model call stuck
in `active_work_without_progress` instead of `recovery=none`, and fire compaction
BEFORE the prompt exceeds the MiniMax window; (2) `/api/passive-health/run` should
read an age-growing `stalled session` diagnostic as RED so every consumer sees the
wedge, not just the fleet monitor.

## Troubleshooting

### `Config invalid: channels.eclaw unknown channel id`

**Cause**: OpenClaw validates the config before loading plugins. If `channels.eclaw` is already in the config but the plugin hasn't loaded yet (e.g. after upgrade), validation fails.

**Fix**: Run this script in the Zeabur terminal, then do a **full container restart** from the Zeabur Dashboard (not SIGUSR1 in-process restart):

```bash
cat > /tmp/fix-cfg.js << 'EOF'
var fs = require('fs');
var p = '/home/node/.openclaw/openclaw.json';
var cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
if (cfg.plugins && cfg.plugins.installs) {
  delete cfg.plugins.installs['openclaw-channel'];
}
if (cfg.plugins && cfg.plugins.entries) {
  delete cfg.plugins.entries['openclaw-channel'];
}
cfg.plugins = cfg.plugins || {};
cfg.plugins.allow = cfg.plugins.allow || [];
if (!cfg.plugins.allow.includes('openclaw-channel')) {
  cfg.plugins.allow.push('openclaw-channel');
}
fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
console.log('Done:', JSON.stringify(cfg.plugins, null, 2));
EOF
node /tmp/fix-cfg.js
```

---

### `plugin already exists: delete it first` (on upgrade)

Running `openclaw plugins install @eclaw/openclaw-channel@X.Y.Z` directly fails when an older version is present. Use this full upgrade script instead:

```bash
cat > /tmp/upgrade-eclaw.js << 'EOF'
var fs = require('fs'), { execSync } = require('child_process');
var p = '/home/node/.openclaw/openclaw.json';
var cfg = JSON.parse(fs.readFileSync(p, 'utf8'));

// 1. Save eclaw channel config
var saved = cfg.channels && cfg.channels.eclaw;

// 2. Strip entries that cause validation to fail
if (cfg.channels) delete cfg.channels.eclaw;
if (cfg.plugins) {
  if (cfg.plugins.entries)  delete cfg.plugins.entries['openclaw-channel'];
  if (cfg.plugins.allow)    cfg.plugins.allow = cfg.plugins.allow.filter(x => x !== 'openclaw-channel');
  if (cfg.plugins.installs) delete cfg.plugins.installs['openclaw-channel'];
}
fs.writeFileSync(p, JSON.stringify(cfg, null, 2));

// 3. Remove old plugin files
execSync('rm -rf /home/node/.openclaw/extensions/openclaw-channel');

// 4. Fetch latest version from GitHub and install
var pkgJson = execSync('curl -sf https://raw.githubusercontent.com/HankHuang0516/openclaw-channel-eclaw/main/package.json', { encoding: 'utf8' });
var latestVersion = JSON.parse(pkgJson).version;
console.log('Installing @eclaw/openclaw-channel@' + latestVersion + ' ...');
var out = execSync('openclaw plugins install @eclaw/openclaw-channel@' + latestVersion + ' 2>&1', { encoding: 'utf8' });
console.log(out);

// 5. Restore channel config
cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
if (saved) { cfg.channels = cfg.channels || {}; cfg.channels.eclaw = saved; }
cfg.plugins.allow = cfg.plugins.allow || [];
if (!cfg.plugins.allow.includes('openclaw-channel')) cfg.plugins.allow.push('openclaw-channel');
fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
console.log('Done — restart the service from Zeabur Dashboard.');
EOF
node /tmp/upgrade-eclaw.js
```

After the script completes, do a **full service restart** from Zeabur Dashboard.

---

### In-process restart (`SIGUSR1`) doesn't apply channel config changes

In-process restart validates the config before loading plugins, so `channels.eclaw` appears as an unknown channel and the restart fails. Always use a **full container restart** from the Zeabur Dashboard when changing channel or plugin configuration.

---

### OpenClaw `2026.5.20+`: local plugin trust and `channelConfigs`

**Problem:**
After upgrading OpenClaw to `2026.5.20`, OpenClaw warns when a side-loaded
channel plugin declares `channels: ["eclaw"]` without manifest-owned
`channelConfigs` metadata, and also warns when a local extension is loaded
without an explicit `plugins.allow` trust pin. The bot can still start, but
cold-path config validation, setup UI, and channel discovery may not know the
shape of `channels.eclaw` before runtime loads.

**Countermeasure:**
- `openclaw.plugin.json` now mirrors the E-Claw account schema under
  `channelConfigs.eclaw.schema`.
- `apiSecret` remains optional for existing channel API-key deployments; do not
  make it a required manifest field unless every deployed account has been
  migrated.
- Add `plugins.allow: ["openclaw-channel"]` to each OpenClaw config that
  side-loads this extension.
- Keep `channels.eclaw.accounts.<name>.webhookUrl` as the public base URL only
  (for example `https://f.eclawbot.com`); the plugin appends
  `/eclaw-webhook` and logs the full registered callback on startup.
- After changing plugin trust or channel config, do a full service/container
  restart and then verify with a browser-side E-Claw chat ACK.

---

### Bot doesn't receive messages / webhook not called

1. Check `ECLAW_WEBHOOK_URL` is a publicly reachable URL (not `localhost`)
2. Verify the callback was registered: the plugin logs `Account default ready!` on startup
3. In E-Claw Portal, confirm the entity shows as channel-bound (green dot)
4. Check server logs: `curl "https://eclawbot.com/api/logs?deviceId=...&deviceSecret=...&limit=20"`

### Healthcheck ACKs are routed through long-running agent work

**Problem:**
Fleet monitors send `ECLAW_HEALTHCHECK <nonce>` through the same browser/API
message path as normal user chat. On GPT-backed OpenClaw projects, a busy or
tool-heavy agent session can treat the healthcheck as ordinary work, run tools,
or leave the entity message stuck at the client echo instead of replying
`ACK <nonce>`. The E-Claw channel is healthy, but the monitor records repeated
ACK failures.

**Countermeasure:**
- The webhook now detects `ECLAW_HEALTHCHECK <nonce>` before dispatching to the
  OpenClaw agent and replies through the E-Claw channel with `ACK <nonce>`.
  Nonces may contain letters, numbers, underscores, or hyphens, matching the
  monitor/browser UI target-mode probes.
- Model-health checks still go through the agent so model/reasoning policy is
  validated independently from transport health.
- After upgrading the plugin in an OpenClaw runtime, restart the owning
  container/service and run both API ACK checks and browser chat ACK checks.

## Major Fix History

A record of critical bug fixes, when they occurred, the problem, and the countermeasure.

---

### 2026-03-08 — v1.1.2: Callback URL overwritten after server restart

**Problem:**
When the E-Claw backend restarted (triggered by PostgreSQL DNS failure or Railway redeploy), the OpenClaw channel plugin re-registered its callback URL on reconnect. If `ECLAW_WEBHOOK_URL` or `account.webhookUrl` was misconfigured (e.g. `http://test`), this wrong URL was written to the database, overwriting the previously correct URL. The bot then stopped receiving messages silently — no error, no alert.

**Root cause:**
- `POST /api/channel/register` in the backend had no URL validation (no format check, no localhost rejection, no placeholder detection, no handshake test)
- The plugin re-registers unconditionally on every startup with whatever URL it has configured

**Countermeasure:**
- Validate `ECLAW_WEBHOOK_URL` / `webhookUrl` before starting: ensure it is a reachable HTTPS URL (not `localhost`, not `http://test`, not empty)
- If URL is invalid, log a clear error and refuse to register rather than writing a broken URL to the database
- Users should verify `ECLAW_WEBHOOK_URL` is set to their OpenClaw's public URL in Zeabur environment variables

---

### 2026-06-22 — Wedged agent session = "passive-health GREEN but no real reply" (false-green)

**Symptom (entity #3 Mac_E / project-e; applies to any openclaw-channel-eclaw runtime):**
Container `(healthy)`, public `/health` 200, channel `bound=true`, `/api/passive-health/run` reports
the entity **GREEN**, and `entity-status` `openCount=0` on every axis — yet a **real user message sent
through the portal chat UI gets NO reply**. This is a *false-green*: every passive signal passes while
the entity cannot actually answer.

**Root cause:**
The OpenClaw agent session for that device:entity (`sessionKey=<deviceId>:<entityId>`) is wedged in
`state=processing` on a model call that never completes. The container logs it explicitly and
repeatedly:
```
[diagnostic] stalled session: sessionId=… sessionKey=…:3 state=processing age=NNNs
   queueDepth=N reason=active_work_without_progress recovery=none
```
New inbound messages queue behind the stuck call (`queueDepth` climbs) and are never processed, so no
reply is emitted. Passive-health does not read this diagnostic, so it still reports GREEN. Verified
2026-06-22: the same `sessionId` had been stalling for hours (first seen ~14:35Z, still wedged at
23:38Z) until detected via portal-UI reply cross-validation.

**RECURRENCE 2026-06-26 (#3 project-e):** same failure mode, with a new wrinkle — the runtime now DOES
run a watchdog (it logs `recovery=checking` → `stuck session recovery: action=abort_embedded_run`),
but the soft abort is **ineffective against a wedged embedded-run owner**: every attempt returns
`aborted=true drained=true forceCleared=false released=0` with
`lastProgress=embedded_run:recovery_skipped_active_owner`, then the SAME `sessionId`
(`bf3aff46-…`) is re-detected as stalled ~90s later. It looped this way for ~10,870s (~3h),
`queueDepth` climbing as my cross-validation message stacked behind the dead work. `docker restart
openclaw-project-e` cleared it; #3 then replied in the portal UI (`我在線…✅`). Same-image #1
(project-f) was unaffected by this wedge (its non-reply that run was an unrelated gpt-5.5 provider
cooldown, `next=none`).

**Containment (used, low-risk, scoped to the one entity):**
`docker restart openclaw-project-<e|f|c|b>` for the affected runtime only — clears the wedged session;
the channel reconnects with its existing binding (`Entity N reconnected … publicCode …`). After
restart the entity replied in the portal UI and echoed the probe nonce. Each `project-<x>` container
is dedicated to one slot, so this does not touch other entities. NOTE: this was a runtime **session
wedge, not version drift** — #1 (project-f) and #3 (project-e) run the *identical* image
(`sha256:fab8dab75f61`) and #1 replied fine throughout.

**Durable fixes (remaining, by layer):**
1. **OpenClaw runtime (this repo / image):** the stall watchdog now EXISTS but its *soft* abort never
   clears a wedged owner — it loops `abort_embedded_run` with `forceCleared=false released=0` /
   `recovery_skipped_active_owner` indefinitely (observed ~3h on the same `sessionId`, 2026-06-26).
   FIX: after K consecutive failed soft `abort_embedded_run` attempts on the same `sessionId`,
   ESCALATE to a hard force-clear (`forceCleared=true`) / worker-process recycle that actually
   releases the lane, so the queue drains without a full container restart. Soft-abort-without-
   escalation is the bug.
2. **EClaw passive-health (backend Layer C):** treat a recent, age-growing `stalled session …
   active_work_without_progress` diagnostic from an openclaw container as **RED** for that entity, so
   `/api/passive-health/run` stops reporting a wedged entity as healthy. Until this lands, the
   portal-UI reply cross-validation in the fleet monitor is the only reliable detector.

---

### 2026-12-10 — v1.4.0: A late unregister wiped the new callback after the host slept

**Problem:**
After the host machine slept, OpenClaw restarted the E-Claw channel. The old session sent
`DELETE /api/channel/register` without waiting for it, the new session's `POST /register` landed
first, and the old DELETE arrived a few seconds later and cleared the new callback. E-Claw then
queued messages for the bot but never pushed them, so the bot silently stopped replying.

**Countermeasure (plugin):**
- Shutdown runs immediately on abort, waits for the last in-flight register, then unregisters
  with its own `callback_token`; the next session waits (up to 15 s) for that unregister first.
- The plugin re-registers with `refresh: true` 20 s after startup and every 15 minutes, so a
  callback that was cleared anyway heals on its own without taking over another session's.
- Setup retries only transient errors (network, 429, 5xx), and a retry after a successful
  register only re-binds.
- Webhooks missing `deviceId` or `entityId` are rejected instead of creating an
  `undefined:undefined` session.

**Countermeasure (backend, eclawbot.com since 2026-12-10):** `DELETE /register` with a
`callback_token` clears only that callback; without a token (older plugins) it keeps a callback
registered in the last 30 s. Older backends ignore `refresh` and `callback_token`, so v1.4.0 still
works against them, just without the protection.

---

## License

MIT

---

## Monitor note — 2026-06-29 (#3 Mac_E stalled-session containment)

**Version drift check:** #1 (project-f) and #3 (project-e) both run OpenClaw `2026.6.1`
(same image), channel-integration repo current. **No drift** — no upgrade required this run.

**#3 incident:** project-e had a wedged embedded agent session
(`sessionKey=...:3`, `activeWorkKind=embedded_run`) reporting
`state=processing lastProgressAge=8298s recovery=none`. Passive health-check reported #3
**GREEN** (false-green) but the portal chat UI produced **no real reply**. The idle-abort
watchdog only recovers sessions in `state=idle` (abort fires ~age 318s); a session nominally
`state=processing` with no streaming progress for ~2.3h is **not** caught (`recovery=none`).

**Containment (applied):** `docker restart openclaw-project-e` (scoped to #3 only) → Entity 3
reconnected channel binding `osbtyh`, model re-attested `minimax-portal/MiniMax-M2.7`
(thinking=medium), browser-UI re-probe returned a real reply ("我在線…確認正常運作"). Recovered.

**Durable fix still owed (runtime, not done here):**
1. Stall watchdog must also recover `state=processing` sessions whose `lastProgressAge`
   exceeds a threshold, not only `state=idle` ones.
2. Passive-health (`/api/passive-health/run`) must emit **RED** when a session's
   `lastProgressAge` is high, so a wedged-but-"processing" agent is not reported green.
Until both land, a host-side log watchdog (grep `recovery=none` + high `lastProgressAge` →
scoped `docker restart`) is the recommended interim guard.

**#1 Mac_F:** not a channel/version issue — `openai/gpt-5.5` provider cooldown
(`next=none`, no fallback lane). Browser-UI reply was the rate-limit guard
("Rate-limited — ready in ~43 min"). Provider-side quota; durable fix = fallback lane /
2nd Codex account (requires Hank). Restart does not help.
