import { io, Socket } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import { STORAGE_KEYS, actionRequestApi } from './api';

const SOCKET_URL = 'https://eclawbot.com';

// Socket event types (matching Android SocketManager)
export type SocketEvent =
  | 'entity:update'
  | 'chat:message'
  | 'notification'
  | 'action_request:changed'
  | 'screen:request'
  | 'control:command';

export interface ChatMessage {
  id: string;
  entityId: string;
  sender: 'user' | 'bot';
  content: string;
  timestamp: number;
  mediaUrl?: string;
  mediaType?: 'image' | 'audio' | 'video';
}

export interface EntityUpdate {
  entityId: string;
  name?: string;
  character?: string;
  state?: string;
  message?: string;
  // Passive health-check flag toggling on/off (drives avatar pulse + 健檢中 label).
  healthChecking?: boolean;
  healthCheckingAt?: number;
}

type EventCallback<T = unknown> = (data: T) => void;

class SocketService {
  private socket: Socket | null = null;
  private listeners: Map<string, Set<EventCallback>> = new Map();
  private reconnectAttempts = 0;
  private connection = 0; // a connect() overtaken by disconnect() must not open a socket
  private readonly MAX_RECONNECT = 5;
  private readonly SECRET_RETRY_MS = 5000;

  async connect(): Promise<void> {
    if (this.socket?.connected) return;
    const connection = ++this.connection;

    const deviceId = await SecureStore.getItemAsync(STORAGE_KEYS.DEVICE_ID);
    const deviceSecret = await SecureStore.getItemAsync(STORAGE_KEYS.DEVICE_SECRET);

    if (!deviceId || !deviceSecret) {
      console.warn('[SOCKET] Cannot connect: missing credentials');
      return;
    }

    if (connection !== this.connection) return;

    // Read at every (re)connect: the device secret can change while the app runs.
    let sentSecret: string | null = null;
    const storedSecret = () => SecureStore.getItemAsync(STORAGE_KEYS.DEVICE_SECRET);
    const socket = io(SOCKET_URL, {
      auth: (send) => {
        storedSecret().then((secret) => {
          sentSecret = secret;
          send({ deviceId, deviceSecret: secret });
        }).catch(() => send({ deviceId }));
      },
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: this.MAX_RECONNECT,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    this.socket = socket;

    this.socket.on('connect', () => {
      console.log('[SOCKET] Connected:', this.socket?.id);
      this.reconnectAttempts = 0;
    });

    this.socket.on('disconnect', (reason) => {
      console.log('[SOCKET] Disconnected:', reason);
    });

    this.socket.on('connect_error', (error) => {
      console.error('[SOCKET] Connection error:', error.message);
      this.reconnectAttempts++;
      // Refused, so socket.io does not retry by itself. Try again once the secret has changed.
      if (error.message !== 'Authentication failed') return;
      // Same login over HTTP: a marked answer there renews or ends it (loginKeeper).
      actionRequestApi.getPendingCount().catch(() => {});
      setTimeout(async () => {
        if (this.socket !== socket || socket.connected) return;
        const secret = await storedSecret().catch(() => null);
        if (secret && secret !== sentSecret) socket.connect();
      }, this.SECRET_RETRY_MS);
    });

    // Forward all domain events to registered listeners
    const domainEvents: SocketEvent[] = [
      'entity:update',
      'chat:message',
      'notification',
      'action_request:changed',
    ];

    domainEvents.forEach((event) => {
      this.socket!.on(event, (data: unknown) => {
        this.emit(event, data);
      });
    });
  }

  disconnect(): void {
    this.connection++;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }

  isConnected(): boolean {
    return this.socket?.connected ?? false;
  }

  /** Register a listener for a socket event */
  on<T = unknown>(event: SocketEvent, callback: EventCallback<T>): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback as EventCallback);

    // Return unsubscribe function
    return () => {
      this.listeners.get(event)?.delete(callback as EventCallback);
    };
  }

  /** Emit event to local listeners (used internally) */
  private emit(event: string, data: unknown): void {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      callbacks.forEach((cb) => cb(data));
    }
  }

}

// Singleton instance
export const socketService = new SocketService();
export default socketService;
