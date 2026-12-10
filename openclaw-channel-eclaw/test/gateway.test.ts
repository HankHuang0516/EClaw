import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAccount } from '../src/gateway.js';

interface FakeEClawOptions {
  /** How long DELETE /register takes to reach the server. */
  deleteDelayMs?: number;
  /** How many POST /register calls fail with a network error first. */
  failPosts?: number;
}

/**
 * Minimal stand-in for the E-Claw channel API. DELETE /register clears the
 * callback unconditionally, like servers before the token check, so the
 * tests prove the plugin is safe on its own.
 */
function fakeEClaw({ deleteDelayMs = 0, failPosts = 0 }: FakeEClawOptions = {}) {
  const state = {
    callbackUrl: null as string | null,
    events: [] as string[],
    posts: [] as Record<string, unknown>[],
    deletes: [] as Record<string, unknown>[],
  };
  let remainingFailures = failPosts;
  const ok = (body: unknown) => ({ status: 200, ok: true, json: async () => body }) as unknown as Response;

  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    if (path === '/api/channel/register' && init.method === 'DELETE') {
      state.deletes.push(body);
      await new Promise((resolve) => setTimeout(resolve, deleteDelayMs));
      state.callbackUrl = null;
      state.events.push('delete');
      return ok({ success: true });
    }
    if (path === '/api/channel/register' && init.method === 'POST') {
      if (remainingFailures > 0) {
        remainingFailures--;
        throw new TypeError('fetch failed');
      }
      state.posts.push(body);
      state.callbackUrl = String(body.callback_url);
      state.events.push(`post ${state.callbackUrl}`);
      return ok({ success: true, deviceId: 'device-1', entities: [{ entityId: 4, isBound: true, character: 'LOBSTER' }] });
    }
    if (path === '/api/channel/bind') {
      return ok({ success: true, deviceId: 'device-1', entityId: 4, botSecret: 'bot-secret', publicCode: 'abc123' });
    }
    return ok({ success: true });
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
    expect(server.callbackUrl).toBe('https://first.invalid/eclaw-webhook');

    // OpenClaw restarts the channel, e.g. after the host wakes from sleep.
    first.controller.abort();
    await firstRun;
    const second = account('key-restart', 'https://second.invalid');
    const secondRun = startAccount(second.ctx);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(server.events).toEqual([
      'post https://first.invalid/eclaw-webhook',
      'delete',
      'post https://second.invalid/eclaw-webhook',
    ]);
    expect(server.callbackUrl).toBe('https://second.invalid/eclaw-webhook');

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

    expect(server.events).toEqual(['post https://first.invalid/eclaw-webhook', 'delete']);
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

  it('re-registers a callback that was cleared on the server', async () => {
    const server = fakeEClaw();
    const run = account('key-heal', 'https://heal.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.posts).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(20_000); // post-start check
    expect(server.posts).toHaveLength(2);

    server.callbackUrl = null; // cleared by something else
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(server.callbackUrl).toBe('https://heal.invalid/eclaw-webhook');

    run.controller.abort();
    await promise;
    const postsAfterShutdown = server.posts.length;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(server.posts).toHaveLength(postsAfterShutdown);
  });

  it('retries setup when E-Claw is unreachable at start', async () => {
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

  it('stops retrying once the account is shut down', async () => {
    const server = fakeEClaw({ failPosts: Number.POSITIVE_INFINITY });
    const run = account('key-abort', 'https://abort.invalid');
    const promise = startAccount(run.ctx);
    await vi.advanceTimersByTimeAsync(100);
    run.controller.abort();
    await expect(promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(server.posts).toHaveLength(0);
  });
});
