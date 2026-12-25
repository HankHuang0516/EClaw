import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebhookHandler } from '../src/webhook-handler.js';
import { eclawChannel } from '../src/channel.js';
import { setPluginRuntime } from '../src/runtime.js';
import { setClient } from '../src/outbound.js';

describe('createWebhookHandler', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS;
    delete process.env.ECLAW_SKIP_KANBAN_NOTIFICATIONS;
    delete process.env.ECLAW_SUPPRESS_BACKGROUND_EVENTS;
  });

  it('acks healthcheck messages without dispatching agent work', async () => {
    vi.useFakeTimers();
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn();
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext: vi.fn(),
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    const promise = handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 0,
        text: 'ECLAW_HEALTHCHECK abc_123-XYZ',
      },
    }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ ok: true }));
    expect(client.sendMessage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(client.sendMessage).toHaveBeenCalledWith('ACK abc_123-XYZ', 'IDLE');
    expect(dispatchReplyWithBufferedBlockDispatcher).not.toHaveBeenCalled();
  });

  it.each([
    ['deviceId is missing', { entityId: 2, text: 'hi' }],
    ['entityId is missing', { deviceId: 'device-1', text: 'hi' }],
    ['entityId is null', { deviceId: 'device-1', entityId: null, text: 'hi' }],
    ['the body is empty', undefined],
  ])('acks but does not dispatch when %s', async (_label, body) => {
    const finalizeInboundContext = vi.fn();
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn();
    setPluginRuntime({
      channel: { reply: { finalizeInboundContext, dispatchReplyWithBufferedBlockDispatcher } },
    });
    const client = { sendMessage: vi.fn().mockResolvedValue({ success: true }) };
    setClient('default', client as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const handler = createWebhookHandler('token', 'default', {});
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await handler({ method: 'POST', body }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(finalizeInboundContext).not.toHaveBeenCalled();
    expect(dispatchReplyWithBufferedBlockDispatcher).not.toHaveBeenCalled();
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Rejected webhook: missing deviceId or entityId'));
    warn.mockRestore();
  });

  it('still handles entity 0 (falsy but valid)', async () => {
    vi.useFakeTimers();
    const client = { sendMessage: vi.fn().mockResolvedValue({ success: true }) };
    setClient('default', client as any);
    setPluginRuntime({ channel: { reply: { finalizeInboundContext: vi.fn(), dispatchReplyWithBufferedBlockDispatcher: vi.fn() } } });
    const handler = createWebhookHandler('token', 'default', {});
    const promise = handler({ method: 'POST', body: { deviceId: 'device-1', entityId: 0, text: 'ECLAW_HEALTHCHECK n0' } }, { writeHead: vi.fn(), end: vi.fn() });
    await vi.advanceTimersByTimeAsync(3000);
    await promise;
    expect(client.sendMessage).toHaveBeenCalledWith('ACK n0', 'IDLE');
  });

  it('can ack kanban notifications without occupying the model reply path', async () => {
    process.env.ECLAW_SUPPRESS_KANBAN_NOTIFICATIONS = '1';
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn();
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext: vi.fn(),
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    await handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 1,
        event: 'kanban_notification',
        from: 'kanban',
        text: '📋 New task assigned: 🔥 [P0] Fix the bug\nStatus: TODO',
      },
    }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ ok: true }));
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(dispatchReplyWithBufferedBlockDispatcher).not.toHaveBeenCalled();
  });

  it('can ack org_forward background events without occupying the model reply path', async () => {
    process.env.ECLAW_SUPPRESS_BACKGROUND_EVENTS = '1';
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn();
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext: vi.fn(),
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    await handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 1,
        event: 'org_forward',
        from: 'entity:4',
        text: 'Forwarded org update from another entity',
      },
    }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ ok: true }));
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(dispatchReplyWithBufferedBlockDispatcher).not.toHaveBeenCalled();
  });

  it('keeps kanban notifications model-routed when generic background suppression is enabled', async () => {
    process.env.ECLAW_SUPPRESS_BACKGROUND_EVENTS = '1';
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn().mockResolvedValue(undefined);
    const finalizeInboundContext = vi.fn((ctx) => ctx);
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext,
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    await handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 1,
        event: 'kanban_notification',
        from: 'kanban',
        text: '📋 New task assigned: 🔥 [P0] Fix the bug\nStatus: TODO',
      },
    }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ ok: true }));
    expect(finalizeInboundContext).toHaveBeenCalled();
    expect(dispatchReplyWithBufferedBlockDispatcher).toHaveBeenCalled();
  });

  it('uses a stable E-Claw conversation id as the reply target instead of the webhook source label', async () => {
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn().mockResolvedValue(undefined);
    const finalizeInboundContext = vi.fn((ctx) => ctx);
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext,
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    await handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 1,
        event: 'message',
        from: 'targeted-doctor-model-health-1',
        text: 'hello',
      },
    }, res);

    expect(finalizeInboundContext).toHaveBeenCalled();
    expect(finalizeInboundContext.mock.calls[0]?.[0]).toMatchObject({
      From: 'device-1:1',
      To: 'device-1:1',
      OriginatingTo: 'device-1:1',
      SenderName: 'targeted-doctor-model-health-1',
      SessionKey: 'device-1:1',
    });
  });

  it('declares an E-Claw target resolver for source labels and conversation ids', () => {
    expect(eclawChannel.messaging.targetResolver.looksLikeId('targeted-doctor-model-health-1')).toBe(true);
    expect(eclawChannel.messaging.targetResolver.looksLikeId('device-1:1')).toBe(true);
    expect(eclawChannel.messaging.normalizeTarget('  device-1:1  ')).toBe('device-1:1');
  });

  it('continues dispatching kanban notifications when suppression is disabled', async () => {
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn().mockResolvedValue(undefined);
    const finalizeInboundContext = vi.fn((ctx) => ctx);
    setPluginRuntime({
      channel: {
        reply: {
          finalizeInboundContext,
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    });

    const client = {
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
    };
    setClient('default', client as any);

    const handler = createWebhookHandler('token', 'default', {});
    const res = {
      writeHead: vi.fn(),
      end: vi.fn(),
    };

    await handler({
      method: 'POST',
      body: {
        deviceId: 'device-1',
        entityId: 1,
        event: 'kanban_notification',
        from: 'kanban',
        text: '📋 New task assigned: 🔥 [P0] Fix the bug\nStatus: TODO',
      },
    }, res);

    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ ok: true }));
    expect(finalizeInboundContext).toHaveBeenCalled();
    expect(dispatchReplyWithBufferedBlockDispatcher).toHaveBeenCalled();
  });
});
