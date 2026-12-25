/** E-Claw account configuration from OpenClaw config.yaml */
export interface EClawAccountConfig {
  enabled: boolean;
  apiKey: string;
  apiSecret?: string;
  apiBase: string;
  entityId?: number;
  botName?: string;
  webhookUrl?: string;
}

/** Context block injected by E-Claw server for Channel Bot parity with Traditional Bot */
export interface EClawContext {
  b2bRemaining?: number;   // Remaining bot-to-bot quota for receiving entity
  b2bMax?: number;         // Max quota (currently 8)
  expectsReply?: boolean;  // Whether sender expects a reply
  missionHints?: string;   // Output of getMissionApiHints() for receiving entity
  silentToken?: string;    // AI outputs this exact string to stay silent (e.g. "[SILENT]")
}

/** Inbound message from E-Claw callback webhook */
export interface EClawInboundMessage {
  event: 'message' | 'entity_message' | 'broadcast' | 'cross_device_message' | 'kanban_notification';
  deviceId: string;
  entityId: number;
  conversationId: string;
  from: string;
  /** Prompt body. Already fully materialised when `contextInlined` is true. */
  text: string;
  mediaType?: 'photo' | 'voice' | 'video' | 'file' | null;
  mediaUrl?: string | null;
  backupUrl?: string | null;
  timestamp: number;
  isBroadcast: boolean;
  broadcastRecipients?: number[] | null;
  fromEntityId?: number;
  fromCharacter?: string;
  fromPublicCode?: string;
  eclaw_context?: EClawContext;
  /**
   * When true, the plugin must NOT re-merge any fields from `eclaw_context`
   * into `text` (avoid double-rendering). Raw `eclaw_context` is still
   * preserved on the wire for advanced consumers.
   */
  contextInlined?: boolean;
}

/** Entity info returned by channel register */
export interface EClawEntityInfo {
  entityId: number;
  isBound: boolean;
  name: string | null;
  character: string;
  bindingType: string | null;
}

/** Response from POST /api/channel/register */
export interface RegisterResponse {
  success: boolean;
  /** false when a refresh found the callback held by another session (absent on older servers) */
  registered?: boolean;
  reason?: string;
  deviceId: string;
  entities: EClawEntityInfo[];
  maxEntities: number;
}

/** Response from POST /api/channel/bind */
export interface BindResponse {
  success: boolean;
  deviceId: string;
  entityId: number;  // Assigned slot (may differ from requested if auto-selected)
  botSecret: string;
  publicCode: string;
  bindingType: string;
}

/** Error response when all entity slots are full */
export interface SlotsFullError {
  success: false;
  message: string;
  entities: EClawEntityInfo[];
  hint: string;
}

/** Response from POST /api/channel/message */
export interface MessageResponse {
  success: boolean;
  currentState?: {
    name: string;
    state: string;
    message: string;
    xp: number;
    level: number;
  };
}

/** Response from POST /api/entity/heartbeat */
export interface HeartbeatResponse {
  success: boolean;
  entityId: number;
  daemonConnected: boolean;
  lastSeen: string | null;
  stale: boolean;
}
