import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAccount } from '../src/gateway.js';

interface FakeEClawOptions {
  /** How long DELETE /register takes to reach the server. */
  deleteDelayMs?: number;
  /** How long POST /register takes; a function can vary it per request. */
  postDelayMs?: number | ((body: Record<string, unknown>) => number);
  /** How many POST /register calls fail with a network error first. */
  failPosts?: number;
  /** HTTP status for POST /api/channel/bind (200 = success). */
  bindStatus?: number;
  /**
   * true: behave like the current server (DELETE and refresh only touch this
   * session's callback). false: like servers before the token check, which
   * clear and overwrite unconditionally, to prove the plugin is safe alone.
   */
  tokenAware?: boolean;
}

function fakeEClaw({ deleteDelayMs = 0, postDelayMs = 0, failPosts = 0, bindStatus = 200, tokenAware = false }: FakeEClawOptions = {}) {
  const state = {
    callbackUrl: null as string | null,
    callbackToken: null as string | null,
    events: [] as string[],
    postAttempts: 0,
    posts: [] as Record<string, unknown>[],
    deletes: [] as Record<string, unknown>[],
    binds: 0,
    /** POST /register calls still to fail with a network error; tests may raise it. */
    failNextPosts: failPosts,
  };
  const reply = (status: number, body: unknown) =>
    ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    if (path === '/api/channel/register' && init.method === 'DELETE') {
      state.deletes.push(body);
      await sleep(deleteDelayMs);
      const mine = !tokenAware || body.callback_token === state.callbackToken;
      if (mine) {
        state.callbackUrl = null;
        state.callbackToken = null;
      }
      state.events.push(mine ? 'delete' : 'delete ignored');
      return reply(200, { success: true, cleared: mine });
    }
    if (path === '/api/channel/register' && init.method === 'POST') {
      state.postAttempts++;
      if (state.failNextPosts > 0) {
        state.failNextPosts--;
        throw new TypeError('fetch failed');
      }
      await sleep(typeof postDelayMs === 'function' ? postDelayMs(body) : postDelayMs);
      state.posts.push(body);
      const kind = body.refresh ? 'refresh' : 'post';
      if (tokenAware && body.refresh && state.callbackUrl !== null && state.callbackToken !== body.callback_token) {
        state.events.push(`${kind} ignored ${String(body.callback_url)}`);
        return reply(200, { success: true, registered: false, reason: 'claimed_by_other_session', deviceId: 'device-1' });
      }
      state.callbackUrl = String(body.callback_url);
      state.callbackToken = String(body.callback_token);
      state.events.push(`${kind} ${state.callbackUrl}`);
      return reply(200, { success: true, registered: true, deviceId: 'device-1', entities: [{ entityId: 4, isBound: true, character: 'LOBSTER' }] });
    }
    if (path === '/api/channel/bind') {
      state.binds++;
      if (bindStatus !== 200) return reply(bindStatus, { success: false, message: `bind refused (${bindStatus})` });
      return reply(200, { success: true, deviceId: 'device-1', entityId: 4, botSecret: 'bot-secret', publicCode: 'abc123' });
    }
    return reply(200, { success: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return state;
}

function account(apiKey: string, webhookUrl: string) {
  const controller = new AbortController();
  const ctx = {
    accountId: 'default',
    abortSignal: controller.signal,
    account: { apiKey, apiBase: 'https://eclaw.invalid', entityId: 4, webhookUrl },
  };
  return { controller, ctx };
}

const FIRST = 'https://first.invalid/eclaw-webhook';
const SECOND = 'https://second.invalid/eclaw-webhook';

describe('gateway callback lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for the previous session to unregister before registering again', async () => {
    const server = fakeEClaw({ deleteDelayMs: 2_500 });
    const first = account('key-restart', 'https://first.invalid');
    const firstRun = startAccount(first.ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.callbackUrl).toBe(FIRST);

    // OpenClaw restarts the channel, e.g. after the host wakes from sleep.
    first.controller.abort();
    await firstRun;
    const second = account('key-restart', 'https://second.invalid');
    const secondRun = startAccount(second.ctx);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(server.events).toEqual([`post ${FIRST}`, 'delete', `post ${SECOND}`]);
    expect(server.callbackUrl).toBe(SECOND);

    second.controller.abort();
    await secondRun;
  });

  it('lets an in-flight refresh land before its own DELETE and the next session', async () => {
    // Slow refresh POSTs; plain registrations are fast. Old server semantics.
    const server = fakeEClaw({ postDelayMs: (body) => (body.refresh ? 3_000 : 0) });
    const first = account('key-stale-refresh', 'https://first.invalid');
    const firstRun = startAccount(first.ctx);
    await vi.advanceTimersByTimeAsync(20_500); // post-start refresh now in flight

    first.controller.abort();
    await firstRun;
    const second = account('key-stale-refresh', 'https://second.invalid');
    const secondRun = startAccount(second.ctx);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(server.events).toEqual([`post ${FIRST}`, `refresh ${FIRST}`, 'delete', `post ${SECOND}`]);
    expect(server.callbackUrl).toBe(SECOND);

    second.controller.abort();
    await secondRun;
  });

  it('does not register if shut down while waiting for the previous unregister', async () => {
    const server = fakeEClaw({ deleteDelayMs: 2_500 });
    const first = account('key-wait-abort', 'https://first.invalid');
    const firstRun = startAccount(first.ctx);
    await vi.advanceTimersByTimeAsync(100);
    first.controller.abort();
    await firstRun;

    const second = account('key-wait-abort', 'https://second.invalid');
    const secondRun = startAccount(second.ctx);
    await vi.advanceTimersByTimeAsync(500);
    second.controller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(secondRun).resolves.toBeUndefined();

    expect(server.events).toEqual([`post ${FIRST}`, 'delete']);
  });

  it('sends the session token with DELETE /register', async () => {
    const server = fakeEClaw();
    const run = account('key-token', 'https://token.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    run.controller.abort();
    await promise;
    await vi.advanceTimersByTimeAsync(100);

    expect(server.deletes).toHaveLength(1);
    expect(server.deletes[0].callback_token).toBe(server.posts[0].callback_token);
    expect(String(server.deletes[0].callback_token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('re-registers a callback that was cleared on the server, using refresh mode', async () => {
    const server = fakeEClaw({ tokenAware: true });
    const run = account('key-heal', 'https://heal.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0].refresh).toBeUndefined();

    await vi.advanceTimersByTimeAsync(20_000); // post-start check
    expect(server.posts).toHaveLength(2);
    expect(server.posts[1].refresh).toBe(true);

    server.callbackUrl = null; // cleared by something else
    server.callbackToken = null;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(server.callbackUrl).toBe('https://heal.invalid/eclaw-webhook');

    run.controller.abort();
    await promise;
    const postsAfterShutdown = server.postAttempts;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(server.postAttempts).toBe(postsAfterShutdown);
  });

  it('does not take the callback back from another session on the same key', async () => {
    const server = fakeEClaw({ tokenAware: true });
    const run = account('key-shared', 'https://mine.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);

    // A second bridge registers with the same key.
    server.callbackUrl = 'https://other.invalid/eclaw-webhook';
    server.callbackToken = 'other-session-token';
    await vi.advanceTimersByTimeAsync(20_000 + 2 * 15 * 60_000);

    expect(server.callbackUrl).toBe('https://other.invalid/eclaw-webhook');
    const warnings = vi.mocked(console.warn).mock.calls.filter(([msg]) => String(msg).includes('held by another session'));
    expect(warnings).toHaveLength(1); // logged once, not on every refresh

    run.controller.abort();
    await promise;
  });

  it('finishes setup cleanup when aborted while registering', async () => {
    const server = fakeEClaw({ postDelayMs: 30_000 });
    const run = account('key-abort-inflight', 'https://inflight.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    run.controller.abort();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(promise).resolves.toBeUndefined();

    expect(server.binds).toBe(0);
    expect(server.events).toEqual(['post https://inflight.invalid/eclaw-webhook', 'delete']);
    expect(server.callbackUrl).toBeNull();
  });

  it('gives up on a permanent bind error and removes its callback', async () => {
    const server = fakeEClaw({ bindStatus: 409 });
    const run = account('key-bind-409', 'https://bind.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(server.binds).toBe(1);
    expect(server.postAttempts).toBe(1);
    expect(server.deletes).toHaveLength(1);
    expect(server.deletes[0].callback_token).toBe(server.posts[0].callback_token);
    expect(server.callbackUrl).toBeNull();
  });

  it('retries setup when E-Claw is unreachable or failing', async () => {
    const server = fakeEClaw({ failPosts: 2 });
    const run = account('key-retry', 'https://retry.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.callbackUrl).toBeNull();

    await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 100); // two backoff waits
    expect(server.callbackUrl).toBe('https://retry.invalid/eclaw-webhook');

    run.controller.abort();
    await promise;
  });

  it('retries a 5xx bind failure without registering again', async () => {
    const server = fakeEClaw({ bindStatus: 503 });
    const run = account('key-bind-503', 'https://bind503.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 100);
    expect(server.binds).toBe(3);
    expect(server.postAttempts).toBe(1);

    run.controller.abort();
    await promise;
  });

  it('a session stopped while its first POST is pending cannot win against its successor', async () => {
    // Old server semantics, slow first registration.
    const server = fakeEClaw({ postDelayMs: (body) => (String(body.callback_url).includes('first') ? 10_000 : 0) });
    const first = account('key-slow-first', 'https://first.invalid');
    const firstRun = startAccount(first.ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    first.controller.abort();
    await expect(firstRun).resolves.toBeUndefined(); // returns at once, cleanup continues

    const second = account('key-slow-first', 'https://second.invalid');
    const secondRun = startAccount(second.ctx);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(server.events).toEqual([`post ${FIRST}`, 'delete', `post ${SECOND}`]);
    expect(server.callbackUrl).toBe(SECOND);
    expect(server.binds).toBe(1); // only the second session bound

    second.controller.abort();
    await secondRun;
  });

  it('never has two refreshes in flight', async () => {
    const server = fakeEClaw({ postDelayMs: (body) => (body.refresh ? 20 * 60_000 : 0) });
    const run = account('key-refresh-overlap', 'https://overlap.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(20_000 + 15 * 60_000 + 100); // post-start + one periodic tick
    expect(server.postAttempts).toBe(2); // initial + post-start; the periodic one was skipped

    run.controller.abort();
    await promise;
  });

  it('warns once per takeover even if a refresh fails in between', async () => {
    const server = fakeEClaw({ tokenAware: true });
    const run = account('key-claim-flaky', 'https://mine.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    server.callbackUrl = 'https://other.invalid/eclaw-webhook';
    server.callbackToken = 'other-session-token';

    await vi.advanceTimersByTimeAsync(20_000); // claimed
    server.failNextPosts = 1;
    await vi.advanceTimersByTimeAsync(15 * 60_000); // refresh fails
    await vi.advanceTimersByTimeAsync(15 * 60_000); // claimed again

    const warnings = vi.mocked(console.warn).mock.calls.filter(([msg]) => String(msg).includes('held by another session'));
    expect(warnings).toHaveLength(1);

    run.controller.abort();
    await promise;
  });

  it('stops retrying once the account is shut down', async () => {
    const server = fakeEClaw({ failPosts: Number.POSITIVE_INFINITY });
    const run = account('key-abort', 'https://abort.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.postAttempts).toBe(1);
    run.controller.abort();
    await expect(promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(server.postAttempts).toBe(1);
  });
});
