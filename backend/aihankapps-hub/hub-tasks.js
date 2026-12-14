/* global document, window */
(function () {
  'use strict';

  const statuses = [
    ['open', '待接'], ['claimed', '已接手'], ['coding', '寫程式中'],
    ['reviewing', '審查中'], ['verifying', '驗證中'], ['awaiting_acceptance', '等驗收'],
    ['blocked', '卡住'], ['accepted', '已結案'], ['cancelled', '已取消']
  ];
  const endpoint = '/api/aihankapps/hub/tasks';

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function person(id, fallback) {
    if (!id) return fallback;
    if (id === 'commander') return '總指揮';
    if (id === 'console') return '管理控制台';
    if (id === 'admin') return '管理者';
    if (id === 'dot') return 'Dot';
    if (id === 'muse') return '一位 Muse 接手';
    const match = /^muse-(10|[1-9])$/.exec(id);
    return match ? 'Muse ' + match[1] + ' 號' : '未確認';
  }

  function elapsed(value, now) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '時間未確認';
    const minutes = Math.max(0, Math.floor((now - value) / 60000));
    if (minutes < 1) return '不到 1 分鐘';
    if (minutes < 60) return minutes + ' 分鐘';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' 小時' + (minutes % 60 ? ' ' + minutes % 60 + ' 分鐘' : '');
    return Math.floor(hours / 24) + ' 天' + (hours % 24 ? ' ' + hours % 24 + ' 小時' : '');
  }

  function reviewUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.host === 'github.com' && !url.username && !url.password &&
        /^\/[\w.-]+\/[\w.-]+\/pull\/[1-9][0-9]*\/?$/.test(url.pathname) ? url : null;
    } catch (_) {
      return null;
    }
  }

  function card(task, now) {
    const el = node('article', 'task-board-card' + (task.stale === true ? ' is-stale' : ''));
    el.append(node('h3', '', task.title || '未命名任務'));
    if (task.stale === true) el.append(node('span', 'task-board-badge', '超過 6 小時未更新'));
    const meta = node('dl', 'task-board-meta');
    const terminal = task.status === 'accepted' || task.status === 'cancelled';
    const entries = [
      ['接手', person(task.claimedBy, '還沒有人接手')],
      ['在等誰', terminal ? '不需再等' : person(task.waitingFor, '未確認')],
      [terminal ? '上次更新' : '已等', elapsed(task.lastEventAt, now)]
    ];
    for (const [label, value] of entries) meta.append(node('dt', '', label), node('dd', '', value));
    el.append(meta);
    const links = node('ul', 'task-board-links');
    for (const value of Array.isArray(task.prUrls) ? task.prUrls : []) {
      const url = reviewUrl(value);
      if (!url) continue;
      const li = node('li');
      const link = node('a', '', '看程式變更 #' + url.pathname.split('/')[4]);
      link.href = url.origin + url.pathname;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      li.append(link);
      links.append(li);
    }
    if (links.childElementCount) el.append(links);
    return el;
  }

  function paint(board, tasks) {
    const sections = document.createDocumentFragment();
    const now = Date.now();
    for (const [status, label] of statuses) {
      const list = tasks.filter(task => task && task.status === status);
      const col = node('section', 'task-board-column');
      col.dataset.status = status;
      const heading = node('h2', 'task-board-label', label);
      heading.id = 'task-status-' + status;
      heading.append(node('span', 'task-board-count', list.length + ' 件'));
      col.setAttribute('aria-labelledby', heading.id);
      col.append(heading);
      if (!list.length) col.append(node('p', 'task-board-empty', '目前沒有任務'));
      else for (const task of list) col.append(card(task, now));
      sections.append(col);
    }
    board.replaceChildren(sections);
  }

  function mount(el) {
    const controller = new AbortController();
    const section = node('section', 'task-board');
    const summary = node('header', 'task-board-summary');
    summary.append(node('h1', '', '任務看板'),
      node('p', '', '看看每件任務目前做到哪裡，以及下一步在等誰。這裡只能查看。'));
    const status = node('p', 'task-board-message', '正在讀取任務…');
    status.setAttribute('role', 'status');
    const board = node('div', 'task-board-grid');
    section.append(summary, status, board);
    el.replaceChildren(section);

    fetch(endpoint, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (response.status === 401) throw new Error('登入已過期，登入後就能查看任務。');
        if (response.status === 403) throw new Error('這個帳號沒有查看任務的權限。');
        if (!response.ok) throw new Error('目前讀不到任務。');
        const payload = await response.json();
        if (!payload || payload.success !== true || !Array.isArray(payload.tasks)) throw new Error('目前讀不到任務。');
        if (controller.signal.aborted) return;
        status.textContent = payload.tasks.length ? '目前共 ' + payload.tasks.length + ' 件任務' : '目前還沒有任務。';
        paint(board, payload.tasks);
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          const allowed = ['登入已過期，登入後就能查看任務。', '這個帳號沒有查看任務的權限。'];
          status.textContent = allowed.includes(error.message) ? error.message : '目前讀不到任務。';
        }
      });

    return () => controller.abort();
  }

  window.HubTasks = { mount };
})();
