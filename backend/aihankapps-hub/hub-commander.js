/* global document, window, fetch */
(function () {
  'use strict';

  // 總指揮席位區 (看板 #38): who sits in the commander seat, since when, recent handovers, the last 50
  // commands and their results, and the master switch (administrator session only — the server refuses
  // anyone else). Plain words only: no status codes or internal identity names on screen.
  const endpoint = '/api/aihankapps/hub';

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }
  const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
  const stamp = value => (typeof value === 'number' && value > 0 ? time.format(new Date(value)) : '時間未確認');
  const stateLabel = { queued: '排隊中', done: '完成', refused: '拒絕', failed: '失敗' };
  function person(id) {
    if (!id) return '未確認';
    if (id === 'admin') return '管理者';
    if (id === 'console') return '管理控制台';
    const match = /^muse-([1-9]\d?)$/.exec(id);
    return match ? 'Muse ' + match[1] + ' 號' : 'Claude';
  }
  // Extra tokens in 億, e.g. 1200000000 → 「12 億」.
  function extraLabel(value) {
    if (typeof value !== 'number') return '';
    const yi = value / 100000000;
    return '，額外符元剩 ' + (Number.isInteger(yi) ? yi : yi.toFixed(1)) + ' 億';
  }
  // Argument summary for audit, masked the same shapes the server masks.
  function argsSummary(args) {
    let text = '';
    try { text = JSON.stringify(args || {}); } catch (_) { text = ''; }
    text = text
      .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, 'Bearer [遮罩]')
      .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[遮罩]')
      .replace(/\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}\b/g, '[遮罩]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[遮罩]')
      .replace(/\bpassword\s*=\s*\S+/gi, 'password=[遮罩]')
      .replace(/\b(?:sk-|ghp_|github_pat_|wmcp_)[A-Za-z0-9_-]+/g, '[遮罩]')
      .replace(/[A-Za-z0-9_\-+/]{40,}={0,2}/g, '[遮罩]');
    return text.length > 160 ? text.slice(0, 160) + '…' : text;
  }

  async function api(path, body) {
    const response = await fetch(endpoint + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success !== true) throw new Error('讀取失敗，請重新整理');
    return data;
  }

  function mount(el) {
    const section = node('section', 'commander-seat');
    const heading = node('header', 'commander-head');
    heading.append(node('h2', '', '總指揮席位'));
    const status = node('p', 'commander-status', '正在讀取席位…');
    status.setAttribute('role', 'status');
    const history = node('ul', 'commander-history');
    const list = node('ol', 'commander-commands');
    const more = node('button', 'btn commander-more', '看更多指令');
    more.type = 'button';
    more.hidden = true;
    section.append(heading, status, history, list, more);
    el.prepend(section);
    let disposed = false;
    let expanded = false;

    function commandItem(command) {
      const item = node('li', 'commander-command is-' + command.state);
      const head = node('div', 'commander-command-head');
      head.append(
        node('strong', '', '#' + command.id + ' ' + command.verb),
        node('span', 'commander-state', stateLabel[command.state] || '未確認'),
        node('span', 'commander-meta', person(command.by) + '・' + stamp(command.createdAt)),
      );
      item.append(head, node('p', 'commander-args', argsSummary(command.args)));
      if (command.output) item.append(node('pre', 'commander-output', command.output));
      return item;
    }

    async function render() {
      try {
        const [{ seat }, { commands }] = await Promise.all([api('/seat'), api('/commands?recent=50')]);
        if (disposed) return;
        const who = seat.holder
          ? '現任：總指揮 ' + person(seat.holder) + '，自 ' + stamp(seat.since) + '，由 ' + person(seat.by) + ' 交班'
          : '席位空著，由 Claude 代行';
        const usage = seat.usage ? '；每週剩 ' + seat.usage.leftPct + '%' + extraLabel(seat.usage.extraLeft) : '';
        status.textContent = who + usage + '。指令佇列：' + (seat.commandsEnabled ? '開' : '關（指令會被拒絕）');
        const toggle = node('button', 'btn commander-switch', seat.commandsEnabled ? '關閉指令佇列' : '開啟指令佇列');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
          // Opening the queue lets the seat holder drive the Mac executor — confirm first.
          if (!seat.commandsEnabled && !window.confirm('確定要開啟指令佇列？現任總指揮的指令會開始被執行。')) return;
          toggle.disabled = true;
          try { await api('/seat/switch', { enabled: !seat.commandsEnabled }); await render(); }
          catch (_) { status.textContent = '總開關切換失敗（只有管理者能切）'; toggle.disabled = false; }
        });
        heading.replaceChildren(node('h2', '', '總指揮席位'), toggle);
        history.replaceChildren(...(seat.history || []).map(entry => node('li', 'commander-history-item',
          stamp(entry.at) + '：' + person(entry.from) + ' → ' + person(entry.to) +
          '（' + person(entry.by) + ' 交班' + (entry.note ? '，' + entry.note : '') + '）')));
        const shown = expanded ? commands : commands.slice(0, 5);
        list.replaceChildren(...shown.map(commandItem));
        if (!commands.length) list.append(node('li', 'commander-empty', '還沒有指令紀錄。'));
        more.hidden = expanded || commands.length <= 5;
        more.textContent = '看更多指令（共 ' + commands.length + ' 筆）';
      } catch (_) {
        if (!disposed) status.textContent = '總指揮席位讀取失敗，請重新整理';
      }
    }
    more.addEventListener('click', () => { expanded = true; render(); });
    render();
    return () => { disposed = true; section.remove(); };
  }

  window.HubCommander = { mount };
})();
