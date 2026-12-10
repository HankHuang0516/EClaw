import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { resolveAccount } from './config.js';
import type { EClawAccountConfig } from './types.js';
import { EClawClient } from './client.js';
import { setClient } from './outbound.js';
import { createWebhookHandler } from './webhook-handler.js';
import { registerWebhookToken, unregisterWebhookToken } from './webhook-registry.js';

const ENTITY_HEARTBEAT_INTERVAL_MS = 60_000;
// Re-register the callback shortly after start and then periodically, so a
// callback that was cleared or replaced on the E-Claw side comes back without
// restarting OpenClaw.
const CALLBACK_SETTLE_RECHECK_MS = 20_000;
const CALLBACK_REFRESH_INTERVAL_MS = 15 * 60_000;
// How long a restarting account waits for the previous session's
// DELETE /register to finish before it registers again.
const UNREGISTER_WAIT_MS = 15_000;
// Setup failures (E-Claw unreachable, server restarting) are retried with
// exponential backoff up to this delay instead of leaving the account dead.
const SETUP_RETRY_BASE_MS = 5_000;
const SETUP_RETRY_MAX_MS = 5 * 60_000;

// Shutdown DELETE /register requests still in flight, per channel API key.
// When OpenClaw restarts a channel (for example after the host wakes from
// sleep), the old session's DELETE can otherwise reach E-Claw after the new
// session's POST /register and clear the fresh callback.
const pendingUnregisters = new Map<string, Promise<void>>();

function unrefTimer(timer: unknown): void {
  (timer as { unref?: () => void }).unref?.();
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolve after `ms`, or as soon as `signal` aborts. */
function waitOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

function normalizeEntityId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

/**
 * Resolve account from ctx.
 *
 * OpenClaw may pass a pre-resolved account object in ctx.account,
 * or an empty config. Fall back to reading openclaw.json from disk.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resolveAccountFromCtx(ctx: any): EClawAccountConfig {
  // Preferred: OpenClaw passes the resolved account in ctx.account
  if (ctx.account?.apiKey) {
    return {
      enabled: ctx.account.enabled ?? true,
      apiKey: ctx.account.apiKey,
      apiSecret: ctx.account.apiSecret,
      apiBase: (ctx.account.apiBase ?? 'https://eclawbot.com').replace(/\/$/, ''),
      entityId: normalizeEntityId(ctx.account.entityId),
      botName: ctx.account.botName,
      webhookUrl: ctx.account.webhookUrl,
    };
  }

  // Fallback: read config from disk (OpenClaw passes empty config object)
  const configPath = process.env.OPENCLAW_CONFIG_PATH
    || join(homedir(), '.openclaw', 'openclaw.json');
  let fullConfig: unknown = {};
  try {
    fullConfig = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch { /* ignore */ }
  return resolveAccount(fullConfig, ctx.accountId ?? ctx.account?.accountId);
}

/**
 * Gateway lifecycle: start an E-Claw account.
 *
 * 1. Resolve credentials from ctx.account or disk
 * 2. Register a per-session handler in the webhook-registry (served by the
 *    main OpenClaw gateway HTTP server at /eclaw-webhook — no separate port)
 * 3. Register callback URL with E-Claw backend
 * 4. Auto-bind entity if not already bound
 * 5. Keep the promise alive until abort signal fires
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function startAccount(ctx: any): Promise<void> {
  const accountId: string = ctx.accountId ?? ctx.account?.accountId ?? 'default';
  const account = resolveAccountFromCtx(ctx);

  if (!account.enabled || !account.apiKey) {
    console.log(`[E-Claw] Account ${accountId} disabled or missing credentials, skipping`);
    return;
  }

  // Initialize HTTP client
  const client = new EClawClient(account);
  setClient(accountId, client);
  const signal: AbortSignal | undefined = ctx.abortSignal;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  const stopTimers = (): void => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (settleTimer) clearTimeout(settleTimer);
    if (refreshTimer) clearInterval(refreshTimer);
  };

  // Generate per-session callback token
  const callbackToken = randomBytes(32).toString('hex');

  // Webhook URL: account config > env var > warn
  let publicUrl = account.webhookUrl?.replace(/\/$/, '')
    || process.env.ECLAW_WEBHOOK_URL?.replace(/\/$/, '');

  // Auto-upgrade HTTP to HTTPS for non-localhost URLs to avoid
  // 301/302 redirects that convert POST→GET and lose the request body
  if (publicUrl && publicUrl.startsWith('http://') && !publicUrl.includes('localhost') && !publicUrl.includes('127.0.0.1')) {
    publicUrl = publicUrl.replace('http://', 'https://');
  }

  if (!publicUrl) {
    console.warn(
      '[E-Claw] Webhook URL not configured. ' +
      'Run "openclaw configure" and enter your OpenClaw public URL, ' +
      'or set ECLAW_WEBHOOK_URL env var. ' +
      'Example: https://your-openclaw-domain.com'
    );
  }

  // The callback URL points to /eclaw-webhook on the main gateway HTTP server
  const callbackUrl = `${publicUrl || 'http://localhost'}/eclaw-webhook`;

  // Register handler in the per-token registry
  // Pass ctx.cfg so the handler can dispatch to the correct OpenClaw agent
  const handler = createWebhookHandler(callbackToken, accountId, ctx.cfg);
  registerWebhookToken(callbackToken, accountId, handler);
  console.log(`[E-Claw] Webhook registered at: ${callbackUrl}`);

  // If this account is restarting, let the previous session's
  // DELETE /register land first so it cannot clear the new registration.
  const previousUnregister = pendingUnregisters.get(account.apiKey);
  if (previousUnregister) {
    await Promise.race([previousUnregister, waitOrAbort(UNREGISTER_WAIT_MS, signal)]);
    if (signal?.aborted) {
      unregisterWebhookToken(callbackToken);
      return;
    }
  }

  let refreshFailing = false;
  const refreshCallback = (reason: string): void => {
    client.registerCallback(callbackUrl, callbackToken).then(() => {
      if (refreshFailing) console.log(`[E-Claw] Callback re-registered for account ${accountId} (${reason})`);
      refreshFailing = false;
    }).catch((err) => {
      refreshFailing = true;
      console.warn(`[E-Claw] Callback refresh failed for account ${accountId} (${reason}): ${errorMessage(err)}`);
    });
  };

  for (let attempt = 0; ; attempt++) {
    try {
      // Register callback with E-Claw backend
      const regData = await client.registerCallback(callbackUrl, callbackToken);
      console.log(`[E-Claw] Registered with E-Claw. Device: ${regData.deviceId}, Entities: ${regData.entities.length}`);

      // Debug: log entity slot status
      for (const e of regData.entities) {
        console.log(`[E-Claw]   slot ${e.entityId}: ${e.character}${e.name ? ` "${e.name}"` : ''} bound=${e.isBound} bindingType=${e.bindingType ?? 'none'}`);
      }

      // Bind entity via channel API. When account.entityId is configured, pin
      // this account to that slot so reconnects cannot drift into the first
      // free entity after a backend restart or device-state restore.
      const bindData = await client.bindEntity(account.entityId, account.botName);
      const assignedEntityId = bindData.entityId;
      const entityInfo = regData.entities.find(e => e.entityId === assignedEntityId);
      const wasAlreadyBound = entityInfo?.isBound ?? false;
      console.log(
        wasAlreadyBound
          ? `[E-Claw] Entity ${assignedEntityId} reconnected (existing channel binding), publicCode: ${bindData.publicCode}`
          : `[E-Claw] Entity ${assignedEntityId} bound, publicCode: ${bindData.publicCode}`
      );

      const sendHeartbeat = (): void => {
        client.sendHeartbeat().catch((err) => {
          console.warn(`[E-Claw] Heartbeat failed for account ${accountId}: ${errorMessage(err)}`);
        });
      };
      sendHeartbeat();
      heartbeatTimer = setInterval(sendHeartbeat, ENTITY_HEARTBEAT_INTERVAL_MS);
      unrefTimer(heartbeatTimer);

      // Re-register shortly after start (beats a late DELETE from a session
      // that did not wait) and then periodically, so a cleared callback heals.
      settleTimer = setTimeout(() => refreshCallback('post-start check'), CALLBACK_SETTLE_RECHECK_MS);
      unrefTimer(settleTimer);
      refreshTimer = setInterval(() => refreshCallback('periodic'), CALLBACK_REFRESH_INTERVAL_MS);
      unrefTimer(refreshTimer);

      console.log(`[E-Claw] Account ${accountId} ready!`);
      break;
    } catch (err) {
      console.error(`[E-Claw] Setup failed for account ${accountId}:`, err);
      if (!signal || signal.aborted) {
        unregisterWebhookToken(callbackToken);
        return;
      }
      const delay = Math.min(SETUP_RETRY_BASE_MS * 2 ** attempt, SETUP_RETRY_MAX_MS);
      console.warn(`[E-Claw] Retrying setup for account ${accountId} in ${Math.round(delay / 1000)}s`);
      await waitOrAbort(delay, signal);
      if (signal.aborted) {
        unregisterWebhookToken(callbackToken);
        return;
      }
    }
  }

  const shutdown = (): void => {
    console.log(`[E-Claw] Shutting down account ${accountId}`);
    stopTimers();
    // Send this session's token so E-Claw ignores the request if a newer
    // session has registered since, and remember it so a restart can wait.
    const unregister = client.unregisterCallback(callbackToken).catch(() => {});
    pendingUnregisters.set(account.apiKey, unregister);
    void unregister.then(() => {
      if (pendingUnregisters.get(account.apiKey) === unregister) pendingUnregisters.delete(account.apiKey);
    });
    unregisterWebhookToken(callbackToken);
  };

  // Keep the promise alive until abort signal fires
  return new Promise<void>((resolve) => {
    if (!signal) {
      stopTimers();
      resolve();
      return;
    }
    if (signal.aborted) {
      shutdown();
      resolve();
      return;
    }
    signal.addEventListener('abort', () => {
      shutdown();
      resolve();
    }, { once: true });
  });
}
