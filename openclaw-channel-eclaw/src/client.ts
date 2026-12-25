import type {
  EClawAccountConfig,
  RegisterResponse,
  BindResponse,
  MessageResponse,
  HeartbeatResponse,
} from './types.js';

const MESSAGE_RETRY_DELAYS_MS = [250, 750, 1500];
const REQUEST_TIMEOUT_MS = 30_000;
const UNREGISTER_TIMEOUT_MS = 10_000;

/** E-Claw answered with an error. `transient` is true when retrying may help. */
export class EClawHttpError extends Error {
  constructor(message: string, readonly status: number, readonly transient: boolean) {
    super(message);
    this.name = 'EClawHttpError';
  }
}

/** Parse a JSON reply; a non-JSON one (proxy error page) is classified by its status. */
async function readJson<T>(res: Response): Promise<T> {
  try {
    return await res.json() as T;
  } catch {
    throw new EClawHttpError(`HTTP ${res.status}: reply was not JSON`, res.status, res.status === 429 || res.status >= 500);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientMessageFailure(status: number, data: { success?: boolean; message?: string; error?: string }): boolean {
  if (status === 429 || status >= 500) return true;
  const reason = String(data.message || data.error || '').toLowerCase();
  return data.success === false && (
    reason.includes('server starting up')
    || reason.includes('retry')
    || reason.includes('timeout')
    || reason.includes('temporar')
  );
}

/**
 * HTTP client for E-Claw Channel API.
 * Handles all communication between the OpenClaw plugin and the E-Claw backend.
 */
export class EClawClient {
  private readonly apiBase: string;
  private readonly apiKey: string;

  private deviceId: string | null = null;
  private botSecret: string | null = null;
  private entityId: number | undefined;

  constructor(config: EClawAccountConfig) {
    this.apiBase = config.apiBase;
    this.apiKey = config.apiKey;
  }

  /**
   * Register callback URL with E-Claw backend.
   * With `refresh: true`, E-Claw only fills an empty callback or renews this
   * session's own (same token); `registered: false` in the reply means another
   * session holds the callback for this key.
   */
  async registerCallback(
    callbackUrl: string,
    callbackToken: string,
    opts: { refresh?: boolean } = {},
  ): Promise<RegisterResponse> {
    const res = await fetch(`${this.apiBase}/api/channel/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_api_key: this.apiKey,
        callback_url: callbackUrl,
        callback_token: callbackToken,
        ...(opts.refresh ? { refresh: true } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = await readJson<RegisterResponse & { message?: string }>(res);
    if (!data.success) {
      throw new EClawHttpError(
        data.message || `Registration failed (HTTP ${res.status})`,
        res.status,
        isTransientMessageFailure(res.status, data),
      );
    }

    this.deviceId = data.deviceId;
    return data;
  }

  /** Bind an entity via channel API (bypasses 6-digit code).
   *  If entityId is omitted, the backend auto-selects the first free slot.
   */
  async bindEntity(entityId?: number, name?: string): Promise<BindResponse> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: Record<string, any> = { channel_api_key: this.apiKey };
    if (entityId !== undefined) body.entityId = entityId;
    if (name) body.name = name;

    const res = await fetch(`${this.apiBase}/api/channel/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await readJson<BindResponse & { message?: string; entities?: any[] }>(res);
    if (!data.success) {
      // Build a detailed error message when all slots are full
      if (res.status === 409 && data.entities) {
        const list = data.entities
          .map((e: { entityId: number; character: string; name?: string | null }) =>
            `  slot ${e.entityId} (${e.character})${e.name ? ` "${e.name}"` : ''}`
          )
          .join('\n');
        throw new EClawHttpError(
          `${data.message}\nCurrent entities:\n${list}\n` +
          'Add entityId to your channel config to target a specific slot after unbinding it.',
          res.status,
          false,
        );
      }
      throw new EClawHttpError(
        data.message || `Bind failed (HTTP ${res.status})`,
        res.status,
        isTransientMessageFailure(res.status, data),
      );
    }

    this.botSecret = data.botSecret;
    this.deviceId = data.deviceId;
    this.entityId = data.entityId;  // Use server-assigned slot
    return data;
  }

  /**
   * Send bot message — unified endpoint for status update + optional delivery.
   *
   * @param message - Text message (also used as delivery content)
   * @param state - Entity state (IDLE, BUSY, etc.)
   * @param opts.mediaType - Optional media type
   * @param opts.mediaUrl - Optional media URL
   * @param opts.speakTo - Array of target identifiers (entityId or publicCode) to deliver message to
   * @param opts.broadcast - If true, deliver message to all other bound entities
   */
  async sendMessage(
    message: string,
    state: string = 'IDLE',
    opts?: {
      mediaType?: string;
      mediaUrl?: string;
      speakTo?: (string | number)[];
      broadcast?: boolean;
    }
  ): Promise<MessageResponse> {
    if (!this.deviceId || !this.botSecret) {
      throw new Error('Not bound — call bindEntity() first');
    }

    const body = {
      channel_api_key: this.apiKey,
      deviceId: this.deviceId,
      entityId: this.entityId,
      botSecret: this.botSecret,
      message,
      state,
      ...(opts?.mediaType && { mediaType: opts.mediaType }),
      ...(opts?.mediaUrl && { mediaUrl: opts.mediaUrl }),
      ...(opts?.speakTo && { speakTo: opts.speakTo.map(String) }),
      ...(opts?.broadcast && { broadcast: true }),
    };

    let lastNetworkError: unknown;
    for (let attempt = 0; attempt <= MESSAGE_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const res = await fetch(`${this.apiBase}/api/channel/message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        const data = await res.json() as MessageResponse & { message?: string; error?: string };
        if (
          attempt < MESSAGE_RETRY_DELAYS_MS.length
          && isTransientMessageFailure(res.status, data)
        ) {
          await sleep(MESSAGE_RETRY_DELAYS_MS[attempt]);
          continue;
        }
        return data;
      } catch (err) {
        lastNetworkError = err;
        if (attempt >= MESSAGE_RETRY_DELAYS_MS.length) break;
        await sleep(MESSAGE_RETRY_DELAYS_MS[attempt]);
      }
    }

    throw lastNetworkError instanceof Error ? lastNetworkError : new Error('message delivery failed');
  }

  /** Record this bound entity daemon as alive. */
  async sendHeartbeat(): Promise<HeartbeatResponse> {
    if (!this.deviceId || !this.botSecret || this.entityId === undefined) {
      throw new Error('Not bound — call bindEntity() first');
    }

    const res = await fetch(`${this.apiBase}/api/entity/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: this.deviceId,
        entityId: this.entityId,
        botSecret: this.botSecret,
      }),
    });

    const body = await res.json() as HeartbeatResponse;
    if (!res.ok || body.success === false) {
      const reason = (body as { message?: string }).message || `HTTP ${res.status}`;
      throw new Error(`heartbeat failed: ${reason}`);
    }
    return body;
  }

  /**
   * @deprecated Use sendMessage(text, state, { speakTo: [targetId] }) instead.
   * Kept for backward compatibility — calls sendMessage internally.
   */
  async speakTo(toEntityId: number, text: string, expectsReply: boolean = false): Promise<void> {
    await this.sendMessage(text, 'IDLE', { speakTo: [String(toEntityId)] });
  }

  /**
   * @deprecated Use sendMessage(text, state, { broadcast: true }) instead.
   * Kept for backward compatibility — calls sendMessage internally.
   */
  async broadcastToAll(text: string, expectsReply: boolean = false): Promise<void> {
    await this.sendMessage(text, 'IDLE', { broadcast: true });
  }

  /**
   * Unregister callback on shutdown.
   * Pass the token this session registered with: E-Claw then clears the
   * callback only if it is still this session's, so a late shutdown request
   * cannot wipe the registration of the session that replaced it.
   */
  async unregisterCallback(callbackToken?: string): Promise<void> {
    const res = await fetch(`${this.apiBase}/api/channel/register`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_api_key: this.apiKey,
        ...(callbackToken ? { callback_token: callbackToken } : {}),
      }),
      signal: AbortSignal.timeout(UNREGISTER_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new EClawHttpError(`Unregister failed (HTTP ${res.status})`, res.status, res.status === 429 || res.status >= 500);
    }
  }

  get currentDeviceId(): string | null { return this.deviceId; }
  get currentBotSecret(): string | null { return this.botSecret; }
  get currentEntityId(): number | undefined { return this.entityId; }
}
