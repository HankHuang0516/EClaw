// AI 助理問答流程（看板 #1048）：照 Android／網頁的 submit + poll。
export interface AiChatImage { data: string; mimeType: string }
export interface SubmitPayload {
  requestId: string;
  message: string;
  history: { role: string; content: string }[];
  page: 'ios_app';
  images: AiChatImage[];
}

export function newRequestId(random: () => number = Math.random): string {
  const hex = (n: number) => Math.floor(random() * 16 ** n).toString(16).padStart(n, '0');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(random() * 4)]}${hex(3)}-${hex(12)}`;
}

/** data URI 或純 base64 → 後台要的 { data, mimeType }（data 不含 data: 開頭）。 */
export function toAiChatImage(uri: string): AiChatImage {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(uri);
  return m ? { data: m[2], mimeType: m[1] } : { data: uri, mimeType: 'image/jpeg' };
}

export function buildSubmitPayload(
  requestId: string,
  message: string,
  history: { role: string; content: string }[],
  imageUris: string[] = [],
): SubmitPayload {
  return {
    requestId, message, history, page: 'ios_app',
    images: imageUris.map(toAiChatImage),
  };
}

export type PollOutcome =
  | { kind: 'completed'; response: string }
  | { kind: 'busy' }
  | { kind: 'failed' }
  | { kind: 'expired' }
  | { kind: 'waiting'; progressText?: string };

export function interpretPoll(data: any): PollOutcome {
  if (!data || typeof data !== 'object') return { kind: 'waiting' };
  switch (data.status) {
    case 'completed':
      if (data.busy) return { kind: 'busy' };
      return { kind: 'completed', response: String(data.response ?? '') };
    case 'failed': return { kind: 'failed' };
    case 'expired': return { kind: 'expired' };
    default: {
      const p = data.progress;
      const progressText = p?.event === 'tool_use' && p.tool
        ? String(p.tool)
        : p?.text ? String(p.text) : undefined;
      return { kind: 'waiting', progressText };
    }
  }
}

export interface PollDeps {
  poll: (requestId: string) => Promise<any>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  isCancelled: () => boolean;
  onProgress?: (text: string) => void;
}

export type PollResult = PollOutcome | { kind: 'timeout' } | { kind: 'cancelled' };

/** 每 3 秒查一次，最多 150 秒；查一次失敗（斷網）不算失敗，繼續查。 */
export async function pollUntilDone(requestId: string, deps: PollDeps): Promise<PollResult> {
  const started = deps.now();
  for (;;) {
    if (deps.isCancelled()) return { kind: 'cancelled' };
    if (deps.now() - started > 150_000) return { kind: 'timeout' };
    try {
      const outcome = interpretPoll(await deps.poll(requestId));
      if (outcome.kind === 'waiting') {
        if (outcome.progressText) deps.onProgress?.(outcome.progressText);
      } else {
        return outcome;
      }
    } catch {
      // 網路斷一下：下一次繼續
    }
    await deps.sleep(3000);
  }
}

/** 回答文字切段：[文字](https://…) 連結與 **粗體**，只開 https。 */
export type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'link'; text: string; url: string };

export function parseAnswerSegments(content: string): TextSegment[] {
  const out: TextSegment[] = [];
  const re = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (let m = re.exec(content); m; m = re.exec(content)) {
    if (m.index > last) out.push({ kind: 'text', text: content.slice(last, m.index) });
    if (m[2]) out.push({ kind: 'link', text: m[1], url: m[2] });
    else out.push({ kind: 'bold', text: m[3] });
    last = m.index + m[0].length;
  }
  if (last < content.length) out.push({ kind: 'text', text: content.slice(last) });
  return out;
}
