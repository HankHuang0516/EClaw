/* global document, window, fetch */
(function () {
  'use strict';

  // 總指揮席位區 (看板 #38): who sits in the commander seat, since when, the last 50 queued commands and
  // their results, and the master switch (administrator session only — the server refuses anyone else).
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

  async function api(path, body) {
    const response = await fetch(endpoint + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success !== true) throw new Error((data && data.error) || ('HTTP ' + response.status));
    return data;
  }

  function mount(el) {
    const section = node('section', 'commander-seat');
    const heading = node('header', 'commander-head');
    heading.append(node('h2', '', '總指揮席位'));
    const status = node('p', 'commander-status', '正在讀取席位…');
    status.setAttribute('role', 'status');
    const list = node('ol', 'commander-commands');
    section.append(heading, status, list);
    el.prepend(section);
    let disposed = false;

    async function render() {
      try {
        const [{ seat }, { commands }] = await Promise.all([api('/seat'), api('/commands?recent=50')]);
        if (disposed) return;
        const who = seat.holder ? '現任：總指揮（' + seat.holder + '），自 ' + stamp(seat.since) + '，由 ' + (seat.by || '未確認') + ' 交班'
          : '席位空著，由 Claude（commander）代行';
        const usage = seat.usage ? '；每週剩 ' + seat.usage.leftPct + '%' +
          (seat.usage.extraLeft != null ? '，額外符元剩 ' + seat.usage.extraLeft.toLocaleString('zh-TW') : '') : '';
        status.textContent = who + usage + '。指令佇列總開關：' + (seat.commandsEnabled ? '開' : '關（指令一律拒絕 423）');
        const toggle = node('button', 'btn commander-switch', seat.commandsEnabled ? '關閉指令佇列' : '開啟指令佇列');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
          toggle.disabled = true;
          try { await api('/seat/switch', { enabled: !seat.commandsEnabled }); await render(); }
          catch (error) { status.textContent = '總開關切換失敗：' + error.message + '（只有管理者能切）'; toggle.disabled = false; }
        });
        heading.replaceChildren(node('h2', '', '總指揮席位'), toggle);
        list.replaceChildren(...commands.map(command => {
          const item = node('li', 'commander-command is-' + command.state);
          const head = node('div', 'commander-command-head');
          head.append(
            node('strong', '', '#' + command.id + ' ' + command.verb),
            node('span', 'commander-state', stateLabel[command.state] || command.state),
            node('span', 'commander-meta', command.requestedBy + '・' + stamp(command.createdAt)),
          );
          item.append(head);
          if (command.output) item.append(node('pre', 'commander-output', command.output));
          return item;
        }));
        if (!commands.length) list.append(node('li', 'commander-empty', '還沒有指令紀錄。'));
      } catch (error) {
        if (!disposed) status.textContent = '總指揮席位讀取失敗：' + error.message;
      }
    }
    render();
    return () => { disposed = true; section.remove(); };
  }

  window.HubCommander = { mount };
})();
