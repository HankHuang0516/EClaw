import { afterEach, describe, expect, it, vi } from 'vitest';
import { EClawClient } from '../src/client.js';

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

async function boundClient(fetchMock: ReturnType<typeof vi.fn>): Promise<EClawClient> {
  const client = new EClawClient({
    apiBase: 'https://example.invalid',
    apiKey: 'test-channel-key',
  });
  fetchMock.mockResolvedValueOnce(jsonResponse(200, {
    success: true,
    deviceId: 'device-1',
    entityId: 4,
    botSecret: 'bot-secret',
  }));
  await client.bindEntity(4, 'Eclaw_Office');
  return client;
}

describe('EClawClient message delivery retries', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('retries transient channel message network failures', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = await boundClient(fetchMock);

    fetchMock
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce(jsonResponse(200, { success: true }));

    const promise = client.sendMessage('ACK HC4abc', 'IDLE');
    await vi.advanceTimersByTimeAsync(250);

    await expect(promise).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries transient server starting responses', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = await boundClient(fetchMock);

    fetchMock
      .mockResolvedValueOnce(jsonResponse(503, { success: false, message: 'Server starting up — please retry in a few seconds' }))
      .mockResolvedValueOnce(jsonResponse(200, { success: true }));

    const promise = client.sendMessage('MODEL_HEALTH MH4abc entity=#4', 'IDLE');
    await vi.advanceTimersByTimeAsync(250);

    await expect(promise).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('EClawClient.unregisterCallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the session callback token so E-Claw only clears its own registration', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { success: true, cleared: true }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await client.unregisterCallback('session-token');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.invalid/api/channel/register');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(init.body)).toEqual({ channel_api_key: 'test-channel-key', callback_token: 'session-token' });
  });

  it('omits callback_token when none is given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await client.unregisterCallback();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ channel_api_key: 'test-channel-key' });
  });
});

describe('EClawClient.registerCallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for refresh mode only when requested', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { success: true, registered: true, deviceId: 'device-1', entities: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await client.registerCallback('https://cb.invalid/eclaw-webhook', 'session-token');
    await client.registerCallback('https://cb.invalid/eclaw-webhook', 'session-token', { refresh: true });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).refresh).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).refresh).toBe(true);
  });

  it('marks 5xx failures transient and 4xx failures permanent', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(503, { success: false, message: 'Server starting up' }))
      .mockResolvedValueOnce(jsonResponse(403, { success: false, message: 'Invalid channel_api_key' }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await expect(client.registerCallback('https://cb.invalid', 't')).rejects.toMatchObject({ status: 503, transient: true });
    await expect(client.registerCallback('https://cb.invalid', 't')).rejects.toMatchObject({ status: 403, transient: false });
  });
});

describe('EClawClient error classification', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function htmlResponse(status: number): Response {
    return { status, ok: false, json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token <')) } as unknown as Response;
  }

  it('classifies a non-JSON reply by its HTTP status', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(htmlResponse(404)).mockResolvedValueOnce(htmlResponse(502));
    vi.stubGlobal('fetch', fetchMock);
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await expect(client.registerCallback('https://cb.invalid', 't')).rejects.toMatchObject({ status: 404, transient: false });
    await expect(client.bindEntity(4)).rejects.toMatchObject({ status: 502, transient: true });
  });

  it('reports a failed unregister instead of ignoring it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(500, { success: false })));
    const client = new EClawClient({ apiBase: 'https://example.invalid', apiKey: 'test-channel-key' });

    await expect(client.unregisterCallback('session-token')).rejects.toMatchObject({ status: 500 });
  });
});
