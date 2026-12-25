import {
  buildSubmitPayload, interpretPoll, newRequestId, parseAnswerSegments,
  pollUntilDone, toAiChatImage,
} from '../aiChatFlow';

describe('#1048 送出欄位', () => {
  it('requestId 是 UUID、page=ios_app、圖片 {data,mimeType} 無 data: 開頭', () => {
    const id = newRequestId(() => 0.5);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const p = buildSubmitPayload(id, '怎麼綁定機器人？', [], ['data:image/png;base64,AAA']);
    expect(p).toEqual({
      requestId: id, message: '怎麼綁定機器人？', history: [],
      page: 'ios_app', images: [{ data: 'AAA', mimeType: 'image/png' }],
    });
    expect(toAiChatImage('BBB')).toEqual({ data: 'BBB', mimeType: 'image/jpeg' });
  });
});

describe('#1048 poll 狀態', () => {
  it('completed 讀 response、busy、failed、expired、progress', () => {
    expect(interpretPoll({ status: 'completed', response: '好' }))
      .toEqual({ kind: 'completed', response: '好' });
    expect(interpretPoll({ status: 'completed', busy: true })).toEqual({ kind: 'busy' });
    expect(interpretPoll({ status: 'failed' })).toEqual({ kind: 'failed' });
    expect(interpretPoll({ status: 'expired' })).toEqual({ kind: 'expired' });
    expect(interpretPoll({ status: 'processing', progress: { event: 'tool_use', tool: '查資料中' } }))
      .toEqual({ kind: 'waiting', progressText: '查資料中' });
  });

  it('斷網一次繼續查、取消就停、超過 150 秒 timeout', async () => {
    let calls = 0; let t = 0;
    const deps = {
      poll: async () => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return { status: 'completed', response: 'ok' };
      },
      sleep: async (ms: number) => { t += ms; },
      now: () => t,
      isCancelled: () => false,
    };
    await expect(pollUntilDone('id', deps)).resolves.toEqual({ kind: 'completed', response: 'ok' });

    await expect(pollUntilDone('id', { ...deps, isCancelled: () => true }))
      .resolves.toEqual({ kind: 'cancelled' });

    t = 0;
    await expect(pollUntilDone('id', {
      ...deps, poll: async () => ({ status: 'pending' }),
    })).resolves.toEqual({ kind: 'timeout' });
  });
});

describe('#1048 回答文字', () => {
  it('連結與粗體切段、非 https 不當連結', () => {
    expect(parseAnswerSegments('看 [說明](https://eclawbot.com/x) 和 **重點** [壞](http://x)'))
      .toEqual([
        { kind: 'text', text: '看 ' },
        { kind: 'link', text: '說明', url: 'https://eclawbot.com/x' },
        { kind: 'text', text: ' 和 ' },
        { kind: 'bold', text: '重點' },
        { kind: 'text', text: ' [壞](http://x)' },
      ]);
  });
});
