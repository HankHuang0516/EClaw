/* global document, window, fetch, navigator, URL, sessionStorage */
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
  // #70 引用：沿用 EClaw 聊天 quoteToChat 的格式（📌 來源: 摘要），不貼全文；
  // 穩定 ID 讓 Claude 憑 ID 用 API 查全文。複製失敗時把引用字串顯示出來手動複製。
  const excerpt = text => { const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > 60 ? t.slice(0, 60) + '…' : t; };
  async function copyQuote(text, note) {
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      note.textContent = '已複製引用：' + text;
    } catch (_) { note.textContent = '沒辦法自動複製，請手動複製這串：' + text; }
  }
  // #83 任務卡引用：看板 #N／任務卡 #N 與裸 #N 都可點（對話最常見寫法）。
  // 裸 #N 靠前後文排除非任務卡：前面貼著英數字（如 cw#61）或 Hank/PR/訊息/留言/cw
  // 直接帶 # 時不算，後面接 % 或小數不算。有前綴的引用不受 guard 影響
  // （「Hank 看板 #83」是合法引用）。
  // 看板卡 1341 補件：給 Hank 的文字規定寫「看板卡 N」（沒有 #），所以
  // 「看板卡 N」「看板卡N」「看板 N」也要認，畫面文字照原樣不加 #；
  // 規則共用 hub-linkify.js 的 HubBoardRef（帶 # 和 3 位數以上的看板卡 N 只排除張件句、%、小數；看板 N
  // 後接量詞/日期/時間不算），不要在這裡另寫一份。
  // 連續寫「看板卡 1338、1344」「看板卡 1338/1344」兩個都要能點。
  function taskRefs(text) {
    const source = String(text || '');
    const refs = [];
    const shared = window.HubBoardRef;
    if (!shared) return refs;
    const pattern = new RegExp(shared.source + String.raw`|#([1-9]\d{0,5})(?![\d%])(?!\.\d)`, 'gi');
    let match;
    while ((match = pattern.exec(source)) !== null) {
      if (match[2] != null) {
        const before = source.slice(Math.max(0, match.index - 16), match.index);
        if (/[A-Za-z0-9]$/.test(before)) continue;
        if (/(?:中樞訊息|你的訊息|訊息|留言|指令編號|指令|escalate|review\.add|event|Hank|PR|cw)\s*$/i.test(before)) continue;
        refs.push({ id: Number(match[2]), index: match.index, length: match[0].length });
        continue;
      }
      refs.push({ id: Number(match[1]), index: match.index, length: match[0].length });
      // 連續寫法：後面接 、/／ 再一個編號（3 位數以上、同 guard），逐個收。
      const cont = shared.cont(match[0]);
      let at = match.index + match[0].length, next;
      while ((next = cont.exec(source.slice(at))) !== null) {
        const idAt = at + next[0].length - next[1].length;
        refs.push({ id: Number(next[1]), index: idAt, length: next[1].length });
        at += next[0].length;
      }
      pattern.lastIndex = at;
    }
    return refs;
  }
  // 看板 #1341: repo 名帶 #數字（如 EClaw#6760）是 GitHub 的 PR/issue，不是看板卡；
  // 只認已知 repo，連到 GitHub。裸 PR #N 不猜 repo、不做連結。
  const REPO_REFS = { EClaw: 'HankHuang0516/EClaw', 'chinesewords-web': 'HankHuang0516/chinesewords-web', 'qa-playbook': 'HankHuang0516/qa-playbook' };
  function repoRefs(text) {
    const source = String(text || '');
    const refs = [];
    const pattern = /\b(EClaw|chinesewords-web|qa-playbook)#([1-9]\d{0,8})(?![\d%])(?!\.\d)/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      refs.push({ repo: REPO_REFS[match[1]], id: Number(match[2]), index: match.index,
        length: match[0].length, href: 'https://github.com/' + REPO_REFS[match[1]] + '/issues/' + match[2] });
    }
    return refs;
  }
  // #70 草稿：身分隔離的分頁暫存（hub-drafts.js），驗證成功後才還原。
  const drafts = window.HubDrafts;
  const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' });
  const stamp = value => (typeof value === 'number' && value > 0 ? time.format(new Date(value)) : '時間未確認');
  // 看板卡 1354 Mac 退回：今天只寫時間，跨天才帶日期。
  const clockFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dayFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });
  const dayKey = value => dayFmt.format(new Date(value));
  const clock = value => (typeof value === 'number' && value > 0 ? clockFmt.format(new Date(value)) : '時間未確認');
  const clockOrDay = value => (typeof value === 'number' && value > 0
    ? (dayKey(value) === dayKey(Date.now()) ? clock(value) : dayKey(value) + ' ' + clock(value)) : '時間未確認');
  const TASK_STATUS = { open: '待接', claimed: '已接手', coding: '寫程式中', reviewing: '等合併',
    verifying: '驗證中', awaiting_acceptance: '等驗收', accepted: '已結案', blocked: '卡住', cancelled: '已取消' };
  const stateLabel = { queued: '排隊中', done: '完成', refused: '拒絕', failed: '失敗' };
  function person(id) {
    if (!id) return '空席（Claude 代行）';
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
  // Plain-language command summary for audit (masked first), never raw JSON.
  function maskText(text) {
    return String(text)
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[遮罩]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, 'Bearer [遮罩]')
      .replace(/\bBasic\s+[A-Za-z0-9+/]{12,}={0,2}/g, 'Basic [遮罩]')
      .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[遮罩]')
      .replace(/\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}\b/g, '[遮罩]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[遮罩]')
      .replace(/(["']?)([A-Za-z0-9_-]*?(?:password|token|secret|api_key|passcode))\1(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}\]]+)/gi,
        (match, quote, name, separator, value) => {
          // JSON spelling and prefixed names (access_token) mask too; a percentage is usage, not a secret.
          if (/^\d+(?:\.\d+)?%$/.test(value.replace(/^["']|["']$/g, ''))) return match;
          const masked = /^["']/.test(value) ? value[0] + '[遮罩]' + value[0] : '[遮罩]';
          return quote + name + quote + separator + masked;
        })
      .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, '[遮罩]')
      .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[遮罩]')
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|wmcp_)[A-Za-z0-9_-]+/g, '[遮罩]')
      .replace(/[A-Za-z0-9_\-+/]{40,}={0,2}/g, '[遮罩]');
  }
  const clip = text => { const t = maskText(text || ''); return t.length > 120 ? t.slice(0, 120) + '…' : t; };
  function argsSummary(command) {
    const args = command.args || {};
    switch (command.verb) {
      case 'muse.send': return '傳給 ' + person(args.to) + '：' + clip(args.text);
      case 'muse.wake': return '叫醒 ' + person(args.to);
      case 'muse.status': return '看 ' + person(args.to) + '的狀態';
      case 'dot.send': return '傳給 dot：' + clip(args.title);
      case 'dot.result': return '看 dot 的結果';
      case 'pace.report': return '看上架節奏報告';
      case 'pace.kick': return '推一下上架節奏';
      case 'verifier.latest': return '看最新核對摘要';
      case 'console.pending': return '看所有 Muse 在等什麼';
      case 'kids.deploy': return '部署兒童 App ' + (args.app || '');
      case 'pr.merge': return '合併 ' + String(args.repo || '').split('/').pop() + ' PR ' + args.number;
      case 'escalate': return '急件找 Claude：' + clip(args.text);
      default: return '指令';
    }
  }

  // 失權代號：401／對話 403 時遞增，作廢更早送出、晚到的舊請求（輪詢／送出／編輯），
  // 它們回 200 也不得把已清掉的訊息寫回畫面。
  let chatEpoch = 0;
  // 這個身分看不看得到席位、指令和值班對話（Hank、總指揮、工作總站、現任值班）。看不到的，伺服器送頁面時就寫在
  // <meta name="hub-commander-reader" content="no">，一開始就不問，不用先被拒絕一次（12/26 急件 5795）。
  // 開著頁面時換班：每分鐘那次每小時回報會帶「我是誰、現任是誰」，跟著改。重畫這一頁也記得，所以放在外層。
  const notReader = document.querySelector && document.querySelector('meta[name="hub-commander-reader"]');
  let chatReader = !(notReader && notReader.getAttribute('content') === 'no');
  const READERS_ONLY = '席位、指令和對話只有值班總指揮和管理者看得到。';
  // Hank #309 (看板 #445): the whole hub page redraws in the background
  // (data refresh / alert change), which remounts this chat. Remember the
  // reader's scroll across remounts at module level: a scrolled-up reader
  // gets their exact position back (plus the new-message pill if messages
  // arrived meanwhile); only a reader who was at the bottom follows.
  let savedChatScroll = null; // { top, nearBottom, maxId }

  // ---- 中樞改版後，開著的頁面自己重新整理（#482） ----
  // 頁面自己是哪一版：伺服器送 index.html 時寫在 <meta name="hub-page-version">。不能拿「第一次問到的伺服器版本」
  // 當自己的版本：改版時停在別的分頁、之後才點任務看板，就會一直停在舊版。沒寫的話才退回第一次問到的。
  let pageVersion = null;
  function ownVersion(serverVersion) {
    if (!pageVersion) {
      const meta = document.querySelector && document.querySelector('meta[name="hub-page-version"]');
      pageVersion = (meta && meta.getAttribute('content')) || serverVersion;
    }
    return pageVersion;
  }
  // 同一個目標版本 10 分鐘內只重新整理一次：換版時新舊伺服器會交替回答，不擋的話會連續重來。
  // 過 10 分鐘還是舊的才再試，免得那一次剛好落在舊伺服器就永遠停在舊版。
  // 記在分頁暫存（重新整理後還在）；雙頁面的右頁跟左頁共用暫存，所以分開記。存不了就不自己重新整理。
  const RELOAD_AGAIN_MS = 10 * 60 * 1000;
  function claimReload(target) {
    const pane = /[?&]hubPane=split(?:&|$)/.test((window.location && window.location.search) || '');
    const key = 'hub-reloaded' + (pane ? ':pane' : '');
    const now = Date.now(), recent = {};
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || '{}');
      for (const version of Object.keys(saved)) if (now - saved[version] < RELOAD_AGAIN_MS) recent[version] = saved[version];
    } catch (_) { /* 讀不懂就當沒有 */ }
    if (recent[target]) return false;
    recent[target] = now;
    try { sessionStorage.setItem(key, JSON.stringify(recent)); } catch (_) { return false; }
    return true;
  }
  // 現在重新整理會不會弄丟東西：會就先不要，下一輪（10 秒後）再試。
  let chatSending = 0; // 頁面在背景重畫會重新掛上對話，送出中的那一則要跨過去算
  let mountedChat = null; // 掛著的對話區自己的狀況：{ holding, text }
  // 游標停在輸入的地方：框裡有字就一直等；空的框或選單，5 分鐘內有按鍵、輸入或點擊才算正在用，
  // 不然游標留在那裡就會永遠停在舊版。
  const IN_USE_MS = 5 * 60 * 1000;
  let lastUsed = -IN_USE_MS;
  for (const type of ['keydown', 'input', 'pointerdown']) document.addEventListener(type, () => { lastUsed = Date.now(); }, true);
  function typing() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase(), editable = el.isContentEditable === true;
    if (!editable && tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false;
    const noText = tag === 'select' || (tag === 'input' && /^(?:checkbox|radio|file|button|submit|range|color)$/i.test(el.type || ''));
    if (!noText && String((editable ? el.textContent : el.value) || '').trim()) return true;
    return Date.now() - lastUsed < IN_USE_MS;
  }
  // 重畫這一頁就會不見的東西（草稿的字會自己填回去，不算）：背景重畫（hub-app.js）和重新整理都要等。
  function holding() {
    if (chatSending || (mountedChat && mountedChat.holding())) return true;
    return !!(window.HubTasks && window.HubTasks.hasPhotos && window.HubTasks.hasPhotos());
  }
  function busy() {
    if (holding() || (mountedChat && mountedChat.text()) || typing()) return true;
    if (window.HubApp && window.HubApp.hasUnsentReplies()) return true;
    if (!document.querySelector) return false;
    if (document.querySelector('dialog[open]')) return true;
    // 雙頁面：左頁重新整理會連右頁一起重來
    const pane = document.querySelector('#hub-split-pane');
    try { return !!pane && pane.contentWindow.HubCommander.busy(); } catch (_) { return false; } // 右頁還沒載入好
  }
  // 看板卡 1636：版本檢查不能只掛在看板頁的對話輪詢——App 停在總覽/其他分區、
  // 或從背景回前景時，舊頁面活著就不會更新（Hank 看不到月曆、要從作品集重進）。
  // 全域檢查：啟動、回前景、pageshow、focus、online 與每 60 秒（可見時）各問一次
  // 輕量端點；有新版且 busy() 為假才重載（未送出輸入/對話/照片/對話框先等下一輪），
  // claimReload 防同目標 10 分鐘內重複重載；檢查失敗照常可用、不重載、不白屏。
  let versionChecking = false;
  let versionCheckedAt = 0;
  async function checkAppVersion(force) {
    if (versionChecking) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (!force && now - versionCheckedAt < 15000) return;
    versionCheckedAt = now;
    versionChecking = true;
    try {
      const response = await fetch(endpoint + '/commander/app-version', {
        credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json().catch(() => null);
      if (data && data.appVersion && data.appVersion !== ownVersion(data.appVersion)
          && !busy() && claimReload(data.appVersion)) window.location.reload();
    } catch (_) { /* 查不到就照常用舊版，下一輪再問 */ }
    finally { versionChecking = false; }
  }
  document.addEventListener('visibilitychange', () => checkAppVersion(true));
  if (window.addEventListener) {
    window.addEventListener('pageshow', () => checkAppVersion(true));
    window.addEventListener('focus', () => checkAppVersion(false));
    window.addEventListener('online', () => checkAppVersion(true));
  }
  setInterval(() => checkAppVersion(false), 60000);
  checkAppVersion(true);

  async function api(path, body, method) {
    const response = await fetch(endpoint + path, {
      method: method || (body ? 'POST' : 'GET'), credentials: 'same-origin', cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => null);
    if (response.status === 401) { chatEpoch++; drafts.clear(); }
    else if (response.status === 403 && /^\/commander\/chat(\/|\?|$)/.test(path)) {
      chatEpoch++;
      if (!body && /^\/commander\/chat(\?|$)/.test(path)) drafts.forbidden('commander');
    }
    if (!response.ok || !data || data.success !== true) {
      const error = new Error('讀取失敗，請重新整理'); error.status = response.status; throw error;
    }
    return data;
  }

  async function apiRaw(path, file) {
    const response = await fetch(endpoint + path, { method: 'POST', credentials: 'same-origin',
      cache: 'no-store', headers: { 'Content-Type': file.type }, body: file });
    const data = await response.json().catch(() => null);
    if (response.status === 401) { chatEpoch++; drafts.clear(); }
    else if (response.status === 403) { chatEpoch++; document.dispatchEvent(new window.Event('hub-chat-forbidden')); }
    if (!response.ok || !data || data.success !== true) {
      const error = new Error('讀取失敗，請重新整理'); error.status = response.status; throw error;
    }
    return data;
  }

  // 在職總指揮每小時任務回報 (看板 #315, Hank #256; #473, Hank #321): the duty
  // holder updates the hourly field via POST /commander/hourly — it no longer
  // enters the commander chat. This block reads GET /commander/hourly (the stored
  // field; legacy chat report only as pre-first-write fallback). Two fixed
  // sections, order never swapped: Hank 交代事項 first,
  // then 要問 Hank (「要問 Hank：無」 when there is nothing to ask). A report
  // whose sections are reversed or missing is invalid and never rendered as if
  // it were fine. Older than one hour is marked stale, never shown as latest.
  function hourlyReport(messages, now) {
    const reports = (messages || []).filter(m => m && typeof m.body === 'string' &&
      m.body.trim().startsWith('【每小時回報】'));
    if (!reports.length) return null;
    const stampOf = m => (typeof m.updatedAt === 'number' ? m.updatedAt
      : typeof m.createdAt === 'number' ? m.createdAt : 0);
    const message = reports.reduce((a, b) => (stampOf(b) > stampOf(a)
      || (stampOf(b) === stampOf(a) && (b.id || 0) > (a.id || 0)) ? b : a));
    const lines = message.body.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const taskAt = lines.findIndex(line => /^Hank\s*交代(?:的)?事項\s*[：:]/.test(line));
    const askAt = lines.findIndex(line => /^要問\s*Hank(?:\s*的問題)?\s*[：:]/.test(line));
    if (taskAt < 0 || askAt < 0 || askAt < taskAt) return { message, valid: false };
    const bullets = (from, to) => {
      const items = [];
      for (const line of lines.slice(from, to)) {
        const text = line.replace(/^(?:Hank\s*交代(?:的)?事項|要問\s*Hank(?:\s*的問題)?)\s*[：:]\s*/, '');
        if (!text || text === '無') continue;
        const bullet = /^[-・•*]\s*(.+)$/.exec(text) || /^\d+[.、)]\s*(.+)$/.exec(text);
        if (bullet) items.push(bullet[1].trim());
        else if (items.length) items[items.length - 1] += text;
        else items.push(text);
      }
      return items;
    };
    const holderMatch = /在職總指揮\s*[：:]?\s*([^\s｜|]+)/.exec(lines[0] || '');
    // #473: staleness reads the field's updatedAt (chat fallback sets it too).
    const at = typeof message.updatedAt === 'number' ? message.updatedAt
      : typeof message.createdAt === 'number' ? message.createdAt : 0;
    return {
      message, valid: true, at,
      holder: holderMatch ? holderMatch[1] : person(message.author),
      tasks: bullets(taskAt, askAt),
      questions: bullets(askAt, lines.length),
      // #929 (Hank #423): whole-report character count against the 500 cap,
      // counted the same way the server counts it (code points, trimmed).
      length: [...message.body.trim()].length,
      stale: at > 0 && (now || Date.now()) - at > 60 * 60 * 1000,
    };
  }
  function mount(el) {
    const section = node('section', 'commander-seat commander-after');
    const heading = node('header', 'commander-head');
    heading.append(node('h2', '', '總指揮席位'));
    const status = node('p', 'commander-status', '正在讀取席位…');
    status.setAttribute('role', 'status');
    const history = node('ul', 'commander-history');
    const stale = node('p', 'commander-stale');
    const list = node('ol', 'commander-commands');
    const more = node('button', 'btn commander-more', '看更多指令');
    more.type = 'button';
    more.hidden = true;
    // 跟值班總指揮說 (#43): Hank talks to the duty muse here; Claude's notes are grey small text.
    // Everything renders through textContent — message text is never HTML.
    const chatBox = node('div', 'commander-chat');
    const chatHead = node('div', 'commander-chat-head');
    const chatAvatar = node('div', 'commander-chat-avatar', '指');
    chatAvatar.setAttribute('aria-hidden', 'true');
    const chatTitleWrap = node('div', 'commander-chat-titlewrap');
    const chatTitle = node('h3', 'commander-chat-title', '值班總指揮');
    const chatSub = node('div', 'commander-chat-sub');
    const chatDot = node('span', 'commander-chat-dot', '● ');
    const chatSubText = node('span', 'commander-chat-sub-text', '值班總指揮');
    chatSub.append(chatDot, chatSubText);
    chatTitleWrap.append(chatTitle, chatSub);
    const chatSearchBtn = node('button', 'commander-chat-iconbtn');
    chatSearchBtn.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>';
    chatSearchBtn.type = 'button'; chatSearchBtn.setAttribute('aria-label', '搜尋對話紀錄');
    const chatMoreBtn = node('button', 'commander-chat-iconbtn', '⋯');
    chatMoreBtn.type = 'button'; chatMoreBtn.setAttribute('aria-label', '更多操作');
    // Hank #104 (看板 #129): reset for the resizable chat box (handle below the list).
    const chatResetSize = node('button', 'commander-chat-reset-size', '回復預設大小');
    chatResetSize.type = 'button';
    chatHead.append(chatAvatar, chatTitleWrap, chatSearchBtn, chatMoreBtn);
    const chatList = node('div', 'commander-chat-list');
    chatList.setAttribute('aria-live', 'polite');
    // 看板卡 1354 After: search, category filters, bottom sheet, receipt.
    const chatSearchBox = node('div', 'commander-chat-searchbox'); chatSearchBox.hidden = true;
    const chatSearch = node('input', 'commander-chat-search');
    chatSearch.setAttribute('placeholder', '搜尋對話紀錄'); chatSearch.setAttribute('aria-label', '搜尋對話紀錄');
    chatSearchBox.append(chatSearch);
    const chatFilters = node('div', 'commander-chat-filters');
    let chatFilter = 'all'; let chatSearchText = '';
    const filterBtns = [['all','全部'],['decision','待我裁決'],['task','派工紀錄'],['attachment','附件']].map(([v,label]) => {
      const b = node('button', 'commander-chat-filter' + (v === 'all' ? ' is-active' : ''), label);
      b.type = 'button'; b.setAttribute('data-filter', v);
      b.addEventListener('click', () => { chatFilter = v;
        filterBtns.forEach(x => x.className = 'commander-chat-filter' + (x === b ? ' is-active' : ''));
        renderChat(); });
      chatFilters.append(b); return b;
    });
    chatSearchBtn.addEventListener('click', () => { chatSearchBox.hidden = !chatSearchBox.hidden;
      if (!chatSearchBox.hidden && chatSearch.focus) chatSearch.focus(); });
    chatSearch.addEventListener('input', () => { chatSearchText = chatSearch.value || ''; renderChat(); });
    const chatSheetWrap = node('div', 'commander-chat-sheet-wrap'); chatSheetWrap.hidden = true;
    const chatSheet = node('div', 'commander-chat-sheet'); chatSheet.hidden = true;
    const chatSheetTitle = node('div', 'commander-chat-sheet-title');
    const chatSheetBody = node('div', 'commander-chat-sheet-body');
    const chatSheetClose = node('button', 'commander-chat-sheet-close', '✕');
    chatSheetClose.type = 'button'; chatSheetClose.setAttribute('aria-label', '關閉');
    function closeSheet() { chatSheet.hidden = true; chatSheetWrap.hidden = true; }
    chatSheetClose.addEventListener('click', closeSheet);
    chatSheetWrap.addEventListener('click', event => { if (event.target === chatSheetWrap) closeSheet(); });
    const sheetHead = node('div', 'commander-chat-sheet-head');
    sheetHead.append(chatSheetTitle, chatSheetClose);
    chatSheet.append(sheetHead, chatSheetBody);
    chatSheetWrap.append(chatSheet);
    function openSheet(title, items) {
      chatSheetTitle.textContent = title;
      chatSheetBody.replaceChildren(...items.map(([label, fn]) => {
        const b = node('button', 'commander-chat-sheet-item', label); b.type = 'button';
        b.addEventListener('click', () => { closeSheet(); if (fn) fn(); });
        return b;
      }));
      chatSheet.hidden = false; chatSheetWrap.hidden = false;
    }
    const adminBox = node('div', 'commander-admin'); adminBox.hidden = true;
    const adminBack = node('button', 'commander-admin-back', '← 返回');
    adminBack.type = 'button'; adminBack.setAttribute('aria-label', '返回聊天室');
    const adminTitle = node('span', 'commander-admin-title');
    const adminHead = node('div', 'commander-admin-head');
    adminHead.append(adminBack, adminTitle);
    const adminNotice = node('p', 'commander-admin-notice', '這個身分看不到');
    adminNotice.hidden = true;
    const seatBox = node('div', 'commander-admin-seat');
    const queueBox = node('div', 'commander-admin-queue');
    const historyBox = node('div', 'commander-admin-history');
    const adminGroups = { seat: seatBox, queue: queueBox, history: historyBox };
    function closeAdmin() { adminBox.hidden = true; }
    adminBack.addEventListener('click', closeAdmin);
    function refreshAdminPermission() {
      adminNotice.hidden = chatReader;
      if (!chatReader) Object.values(adminGroups).forEach(box => { box.hidden = true; });
    }
    function openAdmin(kind, title) {
      adminTitle.textContent = title;
      Object.entries(adminGroups).forEach(([k, box]) => { box.hidden = !chatReader || k !== kind; });
      refreshAdminPermission();
      adminBox.hidden = false;
      if (chatReader) render();
    }
    const onOverlayKey = event => {
      if (!event || event.key !== 'Escape') return;
      if (typeof smartClose === 'function' && !smartFloat.hidden) { smartClose(true); return; }
      if (typeof closeExpand === 'function' && expandOpen()) closeExpand();
      else if (!chatSheetWrap.hidden) closeSheet();
      else if (!adminBox.hidden) closeAdmin();
    };
    document.addEventListener('keydown', onOverlayKey);
    chatMoreBtn.addEventListener('click', () => openSheet('更多操作', [
      ['總指揮席位', () => openAdmin('seat', '總指揮席位')],
      ['指令佇列', () => openAdmin('queue', '指令佇列')],
      ['訊息紀錄', () => openAdmin('history', '訊息紀錄')],
      ['回復預設大小', () => resetChatSize()],
    ]));
    const chatReceipt = node('div', 'commander-chat-receipt'); chatReceipt.hidden = true;
    chatReceipt.setAttribute('role', 'status');
    // Hank #102 (看板 #129): shown only when a new message arrives while the
    // reader is scrolled up; clicking it is what scrolls to the bottom.
    const chatNewBtn = node('button', 'commander-chat-new', '有新訊息 ↓');
    chatNewBtn.type = 'button';
    chatNewBtn.hidden = true;
    // Hank #104: drag handle for the chat box itself — vertical drag resizes
    // the message area height, the corner grip also resizes the box width.
    const chatResize = node('div', 'commander-chat-resize');
    chatResize.setAttribute('role', 'separator');
    chatResize.setAttribute('aria-label', '拖曳調整對話框大小（上下調高度，右下角可調寬度，雙擊回復預設）');
    chatResize.setAttribute('tabindex', '0');
    const chatResizeGrip = node('span', 'commander-chat-resize-grip', '⠿');
    chatResizeGrip.setAttribute('aria-hidden', 'true');
    const chatResizeCorner = node('span', 'commander-chat-resize-corner', '◢');
    chatResizeCorner.setAttribute('aria-hidden', 'true');
    chatResize.append(chatResizeGrip, chatResizeCorner);
    const chatNote = node('p', 'commander-chat-note');
    chatNote.setAttribute('role', 'status');
    const chatForm = node('div', 'commander-chat-form');
    const chatInput = node('textarea', 'commander-chat-input');
    chatInput.id = 'commander-chat-input';
    drafts.bind(chatInput, 'commander-chat');
    chatInput.setAttribute('rows', '1');
    chatInput.setAttribute('maxlength', '2000');
    chatInput.setAttribute('aria-label', '傳訊息給值班總指揮');
    chatInput.setAttribute('placeholder', '跟總指揮說…');
    const chatSend = node('button', 'btn commander-chat-send', '送出 ↑');
    chatSend.type = 'button'; chatSend.setAttribute('aria-label', '送出');
    const chatAttach = node('button', 'commander-chat-attach', '＋');
    chatAttach.type = 'button'; chatAttach.setAttribute('aria-label', '新增附件');
    // 看板卡 1418 After: editor card — line count + 展開 on top, attach/status/send
    // fixed at the bottom; the textarea grows upward with visual lines.
    const chatEditorHead = node('div', 'commander-chat-editor-head');
    const chatLineCount = node('span', 'commander-chat-linecount', '1 行');
    const chatExpandBtn = node('button', 'commander-chat-expand', '⤢ 展開');
    chatExpandBtn.type = 'button'; chatExpandBtn.setAttribute('aria-label', '展開編輯');
    chatEditorHead.append(chatLineCount, chatExpandBtn);
    const chatEditorActions = node('div', 'commander-chat-editor-actions');
    const chatDraftStatus = node('span', 'commander-chat-draft-status', '草稿已保留');
    chatEditorActions.append(chatAttach, chatDraftStatus, chatSend);
    chatForm.append(chatEditorHead, chatInput, chatEditorActions);
    // Near-fullscreen expand editor: same draft, cursor/scroll carried both ways;
    // quote/attachment context stays in the composer underneath, untouched.
    const chatExpand = node('div', 'commander-chat-expand-overlay'); chatExpand.hidden = true;
    chatExpand.setAttribute('role', 'dialog'); chatExpand.setAttribute('aria-label', '編輯訊息草稿');
    const chatExpandHead = node('div', 'commander-chat-expand-head');
    const chatExpandTitle = node('span', '', '編輯訊息草稿');
    const chatCollapseBtn = node('button', 'commander-chat-expand', '⤡ 收合');
    chatCollapseBtn.type = 'button'; chatCollapseBtn.setAttribute('aria-label', '收合編輯');
    chatExpandHead.append(chatExpandTitle, chatCollapseBtn);
    const chatExpandInput = node('textarea', 'commander-chat-expand-input');
    chatExpandInput.id = 'commander-chat-expand-input';
    chatExpandInput.setAttribute('maxlength', '2000');
    chatExpandInput.setAttribute('aria-label', '展開編輯訊息');
    const chatExpandFoot = node('div', 'commander-chat-expand-foot');
    const chatExpandCount = node('span', 'commander-chat-linecount', '1 行');
    const chatExpandSend = node('button', 'btn commander-chat-send', '送出 ↑');
    chatExpandSend.type = 'button'; chatExpandSend.setAttribute('aria-label', '送出');
    chatExpandFoot.append(chatExpandCount, chatExpandSend);
    chatExpand.append(chatExpandHead, chatExpandInput, chatExpandFoot);
    const expandOpen = () => !chatExpand.hidden;
    // Auto-grow by visual lines: reset then read scrollHeight (wrap included).
    // Min 44px; cap at ~54% of the chat box height, then internal scroll.
    function autoGrowChatInput() {
      if (!chatInput.style) chatInput.style = {};
      const boxH = chatBox.clientHeight || window.innerHeight || 800;
      const max = Math.max(44, Math.min(Math.floor(boxH * 0.54), boxH - 320)); // 矮視窗（手機鍵盤）再扣固定列，送出列不被擠出
      chatInput.style.height = 'auto';
      const natural = chatInput.scrollHeight || 44;
      const h = Math.max(44, Math.min(natural, max));
      chatInput.style.height = h + 'px';
      chatInput.style.overflowY = natural > max ? 'auto' : 'hidden';
      // 行數依實際視覺行高算（大字型 line-height 變大，不能硬除 24）：
      // scrollHeight 含上下 padding，扣掉再除 computed line-height。
      let lineH = 24, padV = 20;
      try {
        const cs = window.getComputedStyle && window.getComputedStyle(chatInput);
        if (cs) {
          const lh = parseFloat(cs.lineHeight);
          if (lh > 0) lineH = lh;
          const pt = parseFloat(cs.paddingTop), pb = parseFloat(cs.paddingBottom);
          if (pt >= 0 && pb >= 0) padV = pt + pb;
        }
      } catch (_) {}
      const lines = Math.max(1, Math.round((natural - padV) / lineH));
      const label = lines + ' 行' + (natural > max ? ' · 可展開' : '');
      chatLineCount.textContent = label;
      chatExpandCount.textContent = lines + ' 行 · 草稿同步保留';
      return { height: h, max, natural, lines };
    }
    function syncExpandToInput() {
      chatInput.value = chatExpandInput.value;
      drafts.set('commander-chat', chatExpandInput.value);
      autoGrowChatInput();
    }
    function openExpand() {
      chatExpandInput.value = chatInput.value;
      chatExpand.hidden = false;
      // 展開時隱藏底層送出列，overlay 下緣不露出綠色一截（muse-18 未解釋 1）
      if (chatEditorActions.style) chatEditorActions.style.visibility = 'hidden';
      autoGrowChatInput();
      if (chatExpandInput.focus) chatExpandInput.focus();
      const at = chatInput.selectionStart != null ? chatInput.selectionStart : chatInput.value.length;
      const end = chatInput.selectionEnd != null ? chatInput.selectionEnd : at;
      if (chatExpandInput.setSelectionRange) { try { chatExpandInput.setSelectionRange(at, end); } catch (_) {} }
      chatExpandInput.scrollTop = chatInput.scrollTop || 0;
    }
    function closeExpand() {
      if (chatExpand.hidden) return;
      syncExpandToInput();
      const at = chatExpandInput.selectionStart;
      const end = chatExpandInput.selectionEnd;
      const top = chatExpandInput.scrollTop;
      chatExpand.hidden = true;
      if (chatEditorActions.style) chatEditorActions.style.visibility = '';
      if (chatInput.focus) chatInput.focus();
      if (at != null && chatInput.setSelectionRange) { try { chatInput.setSelectionRange(at, end); } catch (_) {} }
      chatInput.scrollTop = top || 0;
    }
    chatExpandBtn.addEventListener('click', openExpand);
    chatCollapseBtn.addEventListener('click', closeExpand);
    chatExpandInput.addEventListener('input', syncExpandToInput);
    chatExpandInput.addEventListener('compositionend', syncExpandToInput);
    chatInput.addEventListener('input', autoGrowChatInput);
    chatInput.addEventListener('compositionend', autoGrowChatInput);
    chatInput.addEventListener('paste', () => { if (window.setTimeout) window.setTimeout(autoGrowChatInput, 0); });
    if (window.addEventListener) window.addEventListener('resize', autoGrowChatInput);
    if (typeof window.ResizeObserver === 'function') {
      try { new window.ResizeObserver(() => autoGrowChatInput()).observe(chatBox); } catch (_) {}
    }
    const chatQuick = node('div', 'commander-chat-quick');
    [['＋ 新增任務','新增任務：'],['查進度','請查詢任務進度：'],['待裁決',null],['引用卡片',null]].forEach(([label,prefix]) => {
      const b = node('button', 'commander-chat-quickbtn', label); b.type = 'button';
      b.addEventListener('click', () => {
        if (label === '待裁決') { if (filterBtns[1].click) filterBtns[1].click(); return; }
        if (label === '引用卡片') {
          const seen = new Set(); const recent = [];
          for (const m of [...chatMessages.values()].sort((a, b) => b.id - a.id)) {
            for (const r of taskRefs(m.body)) {
              if (seen.has(r.id)) continue;
              seen.add(r.id); recent.push(r.id);
              if (recent.length >= 5) break;
            }
            if (recent.length >= 5) break;
          }
          openSheet('引用卡片', recent.length ? recent.map(id => {
            const known = taskCardCache.get(id);
            return ['看板卡 ' + id + (known && known.title ? '｜' + known.title : ''), () => {
              chatInput.value = '引用看板卡 ' + id + '：' +
                chatInput.value.replace(/^引用看板卡\s*\d*：/, '');
              autoGrowChatInput();
              if (chatInput.focus) chatInput.focus();
            }];
          }) : [['最近對話沒有提到看板卡', null]]);
          return;
        }
        else chatInput.value = prefix + chatInput.value;
        autoGrowChatInput();
        if (chatInput.focus) chatInput.focus();
      });
      chatQuick.append(b);
    });
    // #442: structured quote — picking 引用 on a message arms quoteId for the
    // next send; the bar shows author + excerpt and can be cancelled.
    const chatQuoteBar = node('div', 'commander-chat-quote-bar');
    chatQuoteBar.hidden = true;
    const chatQuoteText = node('span', 'commander-chat-quote-bar-text');
    const chatQuoteCancel = node('button', 'commander-chat-quote-cancel', '取消引用');
    chatQuoteCancel.type = 'button';
    chatQuoteBar.append(chatQuoteText, chatQuoteCancel);
    let pendingQuote = null;
    function setPendingQuote(quote) {
      pendingQuote = quote;
      chatQuoteBar.hidden = !quote;
      if (quote) chatQuoteText.textContent = '引用 訊息 #' + quote.id + '・' +
        chatAuthorLabel(quote.author) + '：' + excerpt(quote.body);
    }
    chatQuoteCancel.addEventListener('click', () => setPendingQuote(null));
    // #243: shared add-photos picker (album/camera, file pick, drag-drop, paste).
    const chatPhoto = window.HubPhoto.create({ maxBytes: 2 * 1024 * 1024, maxCount: 10 });
    chatPhoto.bindPaste(chatInput);
    if (chatPhoto.el) chatPhoto.el.hidden = true;
    chatAttach.addEventListener('click', () => {
      if (chatPhoto.el) chatPhoto.el.hidden = !chatPhoto.el.hidden;
    });
    const chatComposer = node('div', 'commander-chat-composer');
    chatComposer.append(chatQuick, chatQuoteBar, chatPhoto.el, chatForm);
    chatBox.append(chatHead, chatSearchBox);
    // 在職總指揮每小時任務回報 (看板 #315): latest 【每小時回報】 chat message,
    // rendered with textContent only — no links, no task-ref buttons, nothing
    // for link enhancement to decorate.
    const hourly = node('div', 'commander-hourly');
    const hourlyTitle = node('h3', 'commander-hourly-title', '▤ 每小時回報');
    const hourlyMeta = node('p', 'commander-hourly-meta', '正在讀取每小時回報…');
    const hourlyBody = node('div', 'commander-hourly-body');
    const hourlyToggle = node('button', 'commander-hourly-toggle', '展開 ⌄');
    hourlyToggle.type = 'button'; hourlyToggle.setAttribute('aria-expanded', 'false');
    hourlyMeta.hidden = true; hourlyBody.hidden = true;
    hourlyToggle.addEventListener('click', () => {
      const open = hourlyBody.hidden;
      hourlyBody.hidden = !open; hourlyMeta.hidden = !open;
      hourlyToggle.textContent = open ? '收合 ⌃' : '展開 ⌄';
      hourlyToggle.setAttribute('aria-expanded', String(open));
    });
    const hourlyHead = node('div', 'commander-hourly-head');
    hourlyHead.append(hourlyTitle, hourlyToggle);
    hourly.append(hourlyHead, hourlyMeta, hourlyBody);
    // 看板卡 1423 智慧卡浮窗（照 Hank 確認原型）：只連 smartCards.items 明確
    // reference 的關鍵字；一般數字不猜、舊報告無卡照舊純文字。
    const smartFloat = node('div', 'commander-smart-float');
    smartFloat.hidden = true;
    smartFloat.setAttribute('role', 'dialog');
    smartFloat.setAttribute('aria-label', '智慧卡詳細資訊');
    const smartMode = node('span', 'commander-smart-mode', '◉ 即時預覽');
    const smartPinBtn = node('button', 'commander-smart-pin', '📌 固定');
    smartPinBtn.type = 'button'; smartPinBtn.setAttribute('aria-label', '固定浮窗');
    const smartCloseBtn = node('button', 'commander-smart-close', '✕');
    smartCloseBtn.type = 'button'; smartCloseBtn.setAttribute('aria-label', '關閉浮窗');
    const smartActions = node('div', 'commander-smart-actions');
    smartActions.append(smartPinBtn, smartCloseBtn);
    const smartTop = node('div', 'commander-smart-top');
    smartTop.append(smartMode, smartActions);
    const smartTitle = node('div', 'commander-smart-title');
    const smartSource = node('div', 'commander-smart-source');
    const smartStatus = node('span', 'commander-smart-status');
    const smartHead = node('div', 'commander-smart-head');
    smartHead.append(smartTop, smartTitle, smartSource, smartStatus);
    const smartBody = node('div', 'commander-smart-body');
    smartBody.tabIndex = 0;
    smartBody.setAttribute('aria-label', '智慧卡明細，可捲動');
    const smartFoot = node('div', 'commander-smart-foot');
    smartFloat.append(smartHead, smartBody, smartFoot);
    chatBox.append(hourly, smartFloat, chatFilters, chatList, chatReceipt, chatNewBtn, chatResize, chatNote, chatComposer, chatSheetWrap, chatExpand);
    seatBox.append(heading, status, stale, chatResetSize);
    queueBox.append(list, more);
    historyBox.append(history);
    adminBox.append(adminHead, adminNotice, seatBox, queueBox, historyBox);
    section.append(chatBox, adminBox);
    el.prepend(section);
    const chatMessages = new Map();
    let hourlyMessage = null; let hourlyError = null; let hourlyLoaded = false;
    // 每小時回報一小時才換一次：掛上去問一次，之後大約每 60 秒問一次（對話照舊每 10 秒）。
    // 定時動作每 10 秒進來一次，前後會差幾毫秒，所以留半拍餘裕。
    const HOURLY_GAP_MS = 55000;
    // 手上有上一份回報時，連續幾次讀不到才寫讀取失敗：每 10 秒一次，第一次失敗之後再 18 次＝滿 3 分鐘。
    // 用次數不用時間算，畫面在背景（不問）的時間才不會算進去。
    const HOURLY_STALE_FAILS = 19;
    let hourlyAskedAt = 0; let hourlyFails = 0;
    // Hank #102/#104 (看板 #129): scroll + size state. Near-bottom readers
    // follow new messages; scrolled-up readers keep their exact scrollTop.
    const nearBottom = () =>
      chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight <= 80;
    function scrollChatBottom() {
      chatList.scrollTop = chatList.scrollHeight;
      chatNewBtn.hidden = true;
    }
    chatNewBtn.addEventListener('click', scrollChatBottom);
    function rememberChatScroll() {
      if (!chatMessages.size) return;
      savedChatScroll = { top: chatList.scrollTop, nearBottom: nearBottom(),
        maxId: Math.max(...chatMessages.keys()) };
    }
    chatList.addEventListener('scroll', () => {
      if (nearBottom()) chatNewBtn.hidden = true;
      rememberChatScroll();
    });
    // Resizable chat box: height (message area) + width (whole box), clamped
    // inside the section/viewport, remembered in localStorage, resettable.
    // Resizing never touches the draft, focus or scrollTop.
    const sizeKey = 'hub-commander-chat-size';
    const clampSize = (h, w) => {
      const maxH = Math.max(220, Math.min(900, (window.innerHeight || 800) * 0.8));
      const maxW = Math.max(260, section.clientWidth || window.innerWidth || 1280);
      return {
        h: h == null ? null : Math.round(Math.min(maxH, Math.max(180, h))),
        w: w == null ? null : Math.round(Math.min(maxW, Math.max(260, w))),
      };
    };
    let chatSize = { h: null, w: null };
    function applyChatSize(save) {
      const top = chatList.scrollTop;
      if (!chatList.style) chatList.style = {};
      if (!chatBox.style) chatBox.style = {};
      chatList.style.height = chatSize.h == null ? '' : chatSize.h + 'px';
      chatList.style.maxHeight = chatSize.h == null ? '' : 'none';
      chatBox.style.width = chatSize.w == null ? '' : chatSize.w + 'px';
      chatList.scrollTop = top;
      if (save) {
        try {
          if (chatSize.h == null && chatSize.w == null) window.localStorage.removeItem(sizeKey);
          else window.localStorage.setItem(sizeKey, JSON.stringify(chatSize));
        } catch (_) { /* storage unavailable: size just is not remembered */ }
      }
    }
    try {
      const saved = JSON.parse(window.localStorage.getItem(sizeKey) || 'null');
      if (saved) chatSize = clampSize(
        typeof saved.h === 'number' ? saved.h : null,
        typeof saved.w === 'number' ? saved.w : null);
    } catch (_) { /* no saved size */ }
    applyChatSize(false);
    function resetChatSize() { chatSize = { h: null, w: null }; applyChatSize(true); }
    chatResetSize.addEventListener('click', resetChatSize);
    chatResize.addEventListener('dblclick', resetChatSize);
    chatResize.addEventListener('pointerdown', event => {
      if (event.button != null && event.button !== 0) return;
      const corner = event.target === chatResizeCorner;
      const startX = event.clientX || 0;
      const startY = event.clientY || 0;
      const startH = chatSize.h != null ? chatSize.h : (chatList.clientHeight || 420);
      const startW = chatSize.w != null ? chatSize.w : (chatBox.clientWidth || section.clientWidth || 600);
      if (event.preventDefault) event.preventDefault();
      const move = e => {
        chatSize = clampSize(startH + ((e.clientY || 0) - startY),
          corner ? startW + ((e.clientX || 0) - startX) : chatSize.w);
        applyChatSize(false);
      };
      const up = () => {
        if (document.removeEventListener) {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', up);
        }
        applyChatSize(true);
      };
      if (document.addEventListener) {
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
      }
    });
    chatResize.addEventListener('keydown', event => {
      const step = event.shiftKey ? 40 : 16;
      const curH = chatSize.h != null ? chatSize.h : (chatList.clientHeight || 420);
      const curW = chatSize.w != null ? chatSize.w : (chatBox.clientWidth || 600);
      if (event.key === 'ArrowDown') chatSize = clampSize(curH + step, chatSize.w);
      else if (event.key === 'ArrowUp') chatSize = clampSize(curH - step, chatSize.w);
      else if (event.key === 'ArrowRight') chatSize = clampSize(chatSize.h, curW + step);
      else if (event.key === 'ArrowLeft') chatSize = clampSize(chatSize.h, curW - step);
      else return;
      if (event.preventDefault) event.preventDefault();
      applyChatSize(true);
    });
    let chatSeq = 0;
    let chatHolder = undefined; // undefined = not read yet; null = empty seat
    let chatMe = 'hank';
    let editingId = null;
    // #482: reuse unchanged message DOM across polls so attached images are not
    // re-created (and re-fetched) every 10s; signature covers edit/seen/quote.
    const chatItemCache = new Map(); // id -> { sig, el }
    const taskCardCache = new Map(); // task id -> task|null|undefined(讀取中)
    let taskReads = 0; let taskInFlight = 0; const taskQueue = [];
    function queueTaskRead(id, apply) {
      const known = window.HubTasks && window.HubTasks.taskById && window.HubTasks.taskById(id);
      if (known) { taskCardCache.set(id, known); apply(known); return; }
      if (taskCardCache.has(id)) { const v = taskCardCache.get(id); if (v !== undefined) apply(v); return; }
      taskQueue.push([id, apply]); pumpTaskReads();
    }
    function pumpTaskReads() {
      while (taskInFlight < 2 && taskQueue.length && taskReads < 10) {
        const [id, apply] = taskQueue.shift();
        if (taskCardCache.has(id)) { const v = taskCardCache.get(id); if (v !== undefined) apply(v); continue; }
        taskCardCache.set(id, undefined); taskReads++; taskInFlight++;
        chatApi('/tasks/' + id).then(d => (d && d.task) || null).catch(() => null).then(t => {
          taskInFlight--; taskCardCache.set(id, t); apply(t); pumpTaskReads();
        });
      }
      // 超過每次開頁 10 個：留在佇列，捲到看得見也先不讀，寫狀態讀不到
      if (taskReads >= 10) while (taskQueue.length) { const [id, apply] = taskQueue.shift(); apply(null); }
    }
    let cardObserver = null;
    function watchCard(el, id, apply) {
      if (typeof window.IntersectionObserver === 'function') {
        if (!cardObserver) cardObserver = new window.IntersectionObserver(entries => {
          for (const e of entries) if (e.isIntersecting) { cardObserver.unobserve(e.target); e.target._loadCard(); }
        }, { root: chatList });
        el._loadCard = () => queueTaskRead(id, apply);
        cardObserver.observe(el);
      } else queueTaskRead(id, apply);
    }
    // Chat requests carry the epoch they started in; a response from before a loss
    // (epoch bumped by a 401/chat 403) is stale and dropped, never written back.
    async function chatApi(path, body, method) {
      const epoch = chatEpoch;
      const data = await api(path, body, method);
      if (epoch !== chatEpoch) { const error = new Error('stale'); error.stale = true; throw error; }
      return data;
    }

    // #83：對話裡的任務卡引用變可點擊按鈕，開看板既有任務卡視窗（唯讀）；
    // 其餘文字照舊 textContent，不經 HTML。
    function richText(text) {
      const source = String(text || '');
      const parts = [];
      let at = 0;
      const refs = [...taskRefs(source).map(ref => ({ ...ref, task: true })),
        ...repoRefs(source)].sort((a, b) => a.index - b.index);
      for (const ref of refs) {
        if (ref.index < at) continue;
        if (ref.index > at) parts.push(node('span', '', source.slice(at, ref.index)));
        if (!ref.task) {
          const link = node('a', 'commander-task-ref', source.slice(ref.index, ref.index + ref.length));
          link.href = ref.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
          link.title = '在 GitHub 開啟 ' + ref.repo + ' #' + ref.id;
          link.setAttribute('aria-label', link.title);
          parts.push(link);
          at = ref.index + ref.length;
          continue;
        }
        const btn = node('button', 'commander-task-ref', source.slice(ref.index, ref.index + ref.length));
        btn.type = 'button';
        btn.title = '開啟看板 #' + ref.id + ' 任務卡';
        btn.setAttribute('aria-label', btn.title);
        btn.addEventListener('click', () => {
          if (window.HubTasks && window.HubTasks.openTask) window.HubTasks.openTask(ref.id, btn);
          else chatNote.textContent = '任務卡視窗目前打不開，請重新整理';
        });
        parts.push(btn);
        at = ref.index + ref.length;
      }
      if (at < source.length) parts.push(node('span', '', source.slice(at)));
      return parts;
    }
    function chatAuthorLabel(author) {
      if (author === 'hank') return 'Hank';
      if (author === 'commander') return 'Claude';
      return '總指揮 ' + person(author);
    }
    function chatItem(message) {
      const side = message.author === 'hank' ? 'is-hank'
        : message.author === 'commander' ? 'is-claude' : 'is-holder';
      const item = node('div', 'commander-chat-msg ' + side);
      const bubble = node('div', 'commander-chat-bubble');
      item.append(bubble);
      if (editingId === message.id) {
        const editor = node('textarea', 'commander-chat-input');
        editor.id = 'commander-chat-edit-' + message.id;
        drafts.bind(editor, 'commander-chat-edit-' + message.id, message.body);
        editor.setAttribute('rows', '2');
        editor.setAttribute('maxlength', '2000');
        const save = node('button', 'btn commander-chat-save', '儲存');
        save.type = 'button';
        const cancel = node('button', 'btn commander-chat-cancel', '取消');
        cancel.type = 'button';
        save.addEventListener('click', async () => {
          save.disabled = true;
          try {
            const data = await chatApi('/commander/chat/' + message.id, { body: editor.value }, 'PATCH');
            chatMessages.set(data.message.id, data.message);
            chatSeq = Math.max(chatSeq, data.message.seq);
            editingId = null;
            drafts.set('commander-chat-edit-' + message.id, '');
            renderChat();
          } catch (error) { if (!error || !error.stale) { chatNote.textContent = '修改失敗，請再試一次'; save.disabled = false; } }
        });
        cancel.addEventListener('click', () => { editingId = null;
          drafts.set('commander-chat-edit-' + message.id, ''); renderChat(); });
        const row = node('div', 'commander-chat-actions');
        row.append(save, cancel);
        bubble.append(editor, row);
        return item;
      }
      // 12/20 (cost): the list shows a small preview (?size=thumb, ~1/10 of the bytes); tapping it opens the original in a new tab
      if (message.image) {
        const full = endpoint + '/commander/chat/' + message.id + '/image';
        const link = node('a', 'commander-chat-image-link');
        link.href = full; link.target = '_blank'; link.rel = 'noopener'; link.title = '點開看原圖';
        const img = node('img', 'commander-chat-image'); img.src = full + '?size=thumb'; img.alt = '訊息附圖（點開看原圖）'; img.setAttribute('loading', 'lazy');
        link.append(img); bubble.append(link);
      }
      if (message.quote) {
        const quoteEl = node('div', 'commander-chat-quote');
        quoteEl.append(node('span', 'commander-chat-quote-meta',
          '引用 訊息 #' + message.quote.id + '・' + chatAuthorLabel(message.quote.author)));
        quoteEl.append(node('span', 'commander-chat-quote-excerpt', message.quote.excerpt || ''));
        bubble.append(quoteEl);
      }
      if (message.body) { const bodyEl = node('p', 'commander-chat-body'); bodyEl.append(...richText(message.body)); bubble.append(bodyEl); }
      const foot = node('div', 'commander-chat-foot');
      if (message.edited) {
        const editedBtn = node('button', 'commander-chat-edited', '已編輯（看歷次版本）');
        editedBtn.type = 'button';
        const versionsBox = node('div', 'commander-chat-versions');
        versionsBox.hidden = true;
        editedBtn.addEventListener('click', async () => {
          if (!versionsBox.hidden) { versionsBox.hidden = true; return; }
          try {
            const data = await chatApi('/commander/chat?history=' + message.id);
            versionsBox.replaceChildren(...data.versions.map(v => {
              const line = node('p', 'commander-chat-version', stamp(v.at) + '：');
              line.append(...richText(v.body));
              return line;
            }));
            versionsBox.hidden = false;
          } catch (error) { if (!error || !error.stale) chatNote.textContent = '版本讀取失敗，請再試一次'; }
        });
        foot.append(editedBtn);
        item.append(foot, versionsBox);
      }
      foot.append(node('span', 'commander-chat-who', chatAuthorLabel(message.author) + '　' + clockOrDay(message.createdAt)));
      if (message.seen) foot.append(node('span', 'commander-chat-seen', '✓✓ 已讀'));
      if (!message.edited) item.append(foot);
      // 看板卡 1354: 任務引用卡在泡泡裡，第一張＋另外 N 張可點開；捲到看得見才讀。
      const refs = taskRefs(message.body);
      if (refs.length) {
        const uniq = [...new Map(refs.map(r => [r.id, r])).values()];
        const card = node('div', 'commander-task-card');
        const cardHead = node('div', 'commander-task-card-head');
        const cardTag = node('span', 'commander-task-card-tag', '讀取中');
        cardHead.append(node('span', 'commander-task-card-label', '▤ 任務引用'), cardTag);
        const cardName = node('div', 'commander-task-card-name', '看板卡 ' + uniq[0].id);
        const cardMeta = node('div', 'commander-task-card-meta');
        const line = (k, v) => { const d = node('div', 'commander-task-card-line', k + '　' + v); cardMeta.append(d); return d; };
        line('看板卡', String(uniq[0].id));
        const execLine = line('執行', '讀取中'); const checkLine = line('核對', '讀取中');
        line('送出', clockOrDay(message.createdAt));
        const cardLink = node('button', 'commander-task-card-link', '查看任務卡　↗');
        cardLink.type = 'button';
        cardLink.addEventListener('click', () => {
          if (window.HubTasks && window.HubTasks.openTask) window.HubTasks.openTask(uniq[0].id, cardLink);
          else chatNote.textContent = '任務卡視窗目前打不開，請重新整理';
        });
        card.append(cardHead, cardName, cardMeta, cardLink);
        if (uniq.length > 1) {
          const moreBtn = node('button', 'commander-task-card-more', '另外 ' + (uniq.length - 1) + ' 張');
          moreBtn.type = 'button';
          moreBtn.addEventListener('click', () => openSheet('任務引用', uniq.slice(1).map(r =>
            ['看板卡 ' + r.id, () => { if (window.HubTasks && window.HubTasks.openTask) window.HubTasks.openTask(r.id, moreBtn); }])));
          card.append(moreBtn);
        }
        bubble.append(card);
        watchCard(card, uniq[0].id, t => {
          if (!t) { cardTag.textContent = '狀態讀不到'; execLine.textContent = '執行　狀態讀不到'; checkLine.textContent = '核對　狀態讀不到'; return; }
          cardTag.textContent = TASK_STATUS[t.status] || '狀態未確認';
          if (t.title) cardName.textContent = t.title;
          execLine.textContent = '執行　' + (t.coder || t.claimedBy || t.assignee || '未派');
          checkLine.textContent = '核對　' + (t.reviewer || '未派');
        });
      }
      // Long-press / right-click message menu: quote, edit own, copy, info.
      let holdTimer = null;
      const openMenu = () => openSheet('訊息操作', [
        ['引用訊息', () => { setPendingQuote(message); if (chatInput.focus) chatInput.focus(); }],
        ...(message.author === chatMe ? [['編輯', () => { editingId = message.id; renderChat(); }]] : []),
        ['複製文字', () => copyQuote(message.body || '', chatNote)],
        ['複製編號引用', () => copyQuote('📌 中樞訊息 #' + message.id + ': ' + excerpt(message.body), chatNote)],
        ['訊息詳情', () => { chatNote.textContent = '訊息 #' + message.id + '・' +
          chatAuthorLabel(message.author) + '・' + stamp(message.createdAt) + (message.seen ? '・已讀' : ''); }],
      ]);
      const menuBtn = node('button', 'commander-chat-menubtn', '⋯');
      menuBtn.type = 'button'; menuBtn.setAttribute('aria-label', '訊息操作');
      menuBtn.addEventListener('click', openMenu);
      foot.append(menuBtn);
      item.addEventListener('contextmenu', e => { if (e.preventDefault) e.preventDefault(); openMenu(); });
      item.addEventListener('touchstart', () => { holdTimer = setTimeout(openMenu, 550); });
      const clearHold = () => { if (holdTimer) clearTimeout(holdTimer); holdTimer = null; };
      item.addEventListener('touchend', clearHold);
      item.addEventListener('touchmove', clearHold);
      return item;
    }

    // ---- 看板卡 1423 智慧卡浮窗 ----
    const SMART_TYPE = { voice: '語音卡', video: '影片卡', post: '貼文卡', task: '任務卡',
      decision: '待裁決卡', metric: '指標卡', app: '應用卡', alert: '警示卡',
      document: '文件卡', chart: '圖表卡' };
    let smartActive = null; let smartCard = null; let smartPinned = false;
    let smartOpenTimer = null; let smartCloseTimer = null;
    let smartSavedScroll = null; let lastHourlySig = null;
    let lastHourlyStructureSig = null;
    // 最新一輪輪詢的權威卡片（key→card）：關鍵字按鈕與已顯示浮窗都讀這份，
    // 同份回報狀態變更時不重建回報區也能同步（Dot 必修）。
    let smartCardsByKey = new Map();
    const smartCardKey = card => String((card && (card.cardId || card.matterId))
      || ((card && card.reference ? card.reference.start + '-' + card.reference.end : '')
        + ':' + ((card && card.keyword) || '')));
    const smartClearTimers = () => { window.clearTimeout && window.clearTimeout(smartOpenTimer); window.clearTimeout && window.clearTimeout(smartCloseTimer);
      smartOpenTimer = null; smartCloseTimer = null; };
    function smartPlace() {
      if (!smartActive || smartFloat.hidden || !smartActive.getBoundingClientRect) return;
      if ((window.innerWidth || 0) <= 540) return; // 窄窗底部抽屜由 CSS 定位
      const r = smartActive.getBoundingClientRect();
      const w = smartFloat.offsetWidth || 390, h = smartFloat.offsetHeight || 200;
      const vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
      let x = r.right + 12;
      if (x + w > vw - 8) x = r.left - w - 12;
      let y = r.top - 8;
      if (x < 8) { // 左右都放不下：放關鍵字下方，太低改上方
        x = Math.max(8, Math.min(r.left, vw - w - 8));
        y = r.bottom + 12;
        if (y + h > vh - 8) y = r.top - h - 12;
      }
      if (y + h > vh - 8) y = vh - h - 8;
      smartFloat.style.left = Math.max(8, x) + 'px';
      smartFloat.style.top = Math.max(8, y) + 'px';
    }
    // 正式格式守門（看板卡 1423 補修）：judgement 是物件、evidence 是
    // kind/id 物件；任何欄位都不得 String(物件) 印出 [object Object]。
    // 只取認得的文字欄位，不認得的不顯示、絕不印物件原文。
    const smartText = value => {
      if (typeof value === 'string') return value.trim() ? value : null;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      if (typeof value === 'boolean') return value ? '是' : '否';
      if (Array.isArray(value)) {
        const items = value.map(smartText).filter(Boolean);
        return items.length ? items.join('、') : null;
      }
      if (value && typeof value === 'object') {
        for (const key of ['reason', 'text', 'label', 'name', 'value']) {
          const text = smartText(value[key]);
          if (text) return text;
        }
      }
      return null;
    };
    const smartField = (label, value) => {
      const text = smartText(value);
      if (!text) return null;
      const row = node('div', 'commander-smart-field');
      row.append(node('span', '', label), node('span', '', text));
      return row;
    };
    const smartDetail = (label, value) => {
      const text = smartText(value);
      if (!text) return null;
      const wrap = node('div', 'commander-smart-detail');
      wrap.append(node('b', '', label), node('p', '', text));
      return wrap;
    };
    // judgement 物件：reason 為主文，其餘認得欄位中文標籤列出。
    const SMART_JUDGEMENT_LABELS = [
      ['verdict', '判定'], ['conclusion', '結論'],
      ['unexplained', '未解釋'], ['unexplainedCount', '未解釋'],
      ['negativeCases', '反例'], ['counterexamples', '反例'],
      ['basis', '依據'], ['evidence', '實證'], ['checkedBy', '核對'],
    ];
    const smartJudgement = value => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return smartDetail('判定原因／實證', value);
      const lines = [];
      const reason = smartText(value.reason);
      if (reason) lines.push(reason);
      for (const [key, label] of SMART_JUDGEMENT_LABELS) {
        const text = smartText(value[key]);
        if (text) lines.push(label + '：' + text);
      }
      return lines.length ? smartDetail('判定原因／實證', lines.join('\n')) : null;
    };
    // 證據：顯示「看板卡 N」／「附件 N」並可點開，不只印數字。
    const smartEvidenceItem = (ev, card) => {
      const li = node('li');
      const entity = (card && card.entity) || {};
      const payload = (card && card.payload) || {};
      if (!ev || typeof ev !== 'object') {
        const text = smartText(ev);
        li.textContent = text && /^\d+$/.test(text) ? '證據 ' + text : (text || '證據');
        return li;
      }
      const id = Number(ev.id);
      const hasId = Number.isSafeInteger(id) && id > 0;
      if ((ev.kind === 'board-task' || ev.kind === 'task') && hasId) {
        const btn = node('button', 'commander-smart-link', '看板卡 ' + id);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (window.HubTasks && window.HubTasks.openTask) window.HubTasks.openTask(id, btn);
        });
        li.append(btn);
      } else if (ev.kind === 'attachment' && hasId) {
        const taskId = Number(ev.taskId || payload.taskId
          || (entity.kind === 'board-task' ? entity.sourceId : entity.taskId));
        if (Number.isSafeInteger(taskId) && taskId > 0) {
          const link = node('a', 'commander-smart-link', '附件 ' + id);
          link.href = endpoint + '/tasks/' + encodeURIComponent(taskId)
            + '/attachments/' + encodeURIComponent(id);
          link.target = '_blank'; link.rel = 'noopener';
          li.append(link);
        } else li.textContent = '附件 ' + id;
      } else {
        const text = smartText(ev.label || ev.name || ev.text);
        const kindLabel = { decision: '裁決', alert: '警示', note: '紀錄' }[ev.kind];
        li.textContent = text || (kindLabel && hasId ? kindLabel + ' ' + id : '證據');
      }
      return li;
    };
    function smartAttachmentUrl(card) {
      const payload = card.payload || {}, entity = card.entity || {};
      const taskId = payload.taskId || entity.taskId
        || (entity.kind === 'board-task' ? entity.sourceId : null);
      const attId = payload.attachmentId;
      if (!taskId || !attId) return null;
      return endpoint + '/tasks/' + encodeURIComponent(taskId)
        + '/attachments/' + encodeURIComponent(attId);
    }
    // 次要素材（看板卡 1424）：只呈現經資料契約核實的宣告物件
    // {attachmentId, taskId, version, sha256}；裸編號舊欄位未核實，
    // 不顯示為正式成品，明示未核實狀態。
    function smartAssetUrl(card, asset) {
      const payload = card.payload || {}, entity = card.entity || {};
      const taskId = payload.taskId || entity.taskId
        || (entity.kind === 'board-task' ? entity.sourceId : null);
      if (!asset || typeof asset !== 'object' || !taskId) return null;
      const id = Number(asset.attachmentId);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      if (Number(asset.taskId) !== Number(taskId)) return null;
      if (!smartText(asset.version) || !smartText(asset.sha256)) return null;
      if (card.snapshot && smartText(card.snapshot.version)
        && asset.version !== card.snapshot.version) return null;
      return endpoint + '/tasks/' + encodeURIComponent(taskId)
        + '/attachments/' + encodeURIComponent(id);
    }
    function smartAssetState(label) {
      return node('p', 'commander-smart-state',
        label + '未經資料契約核實，不顯示為正式成品。');
    }
    function smartLoadFail(el, label) {
      const fail = () => {
        const msg = node('p', 'commander-smart-state', label + '附件載入失敗。');
        if (el.parentNode) el.parentNode.replaceChild(msg, el);
      };
      el.addEventListener('error', fail);
      if ((el.tagName === 'IMG' && el.complete && el.naturalWidth === 0 && el.src)
        || (el.error && el.error.code)) fail();
      return el;
    }
    function smartImg(url, alt, label) {
      const img = node('img', 'commander-smart-media');
      img.alt = alt; img.setAttribute('loading', 'lazy');
      smartLoadFail(img, label || alt);
      img.src = url;
      return img;
    }
    // UI 改版 Before/After（看板卡 1424）：payload 帶 before/after
    // 核實宣告物件，明示示意或正式結果，不把示意當正式。
    function smartBeforeAfter(card) {
      const payload = card.payload || {};
      const entries = [['Before', payload.before], ['After', payload.after],
        ['目標圖', payload.target]];
      const legacy = ['beforeAttachmentId', 'afterAttachmentId', 'targetAttachmentId']
        .some(f => payload[f] !== undefined);
      if (!entries.some(([, a]) => a !== undefined) && !legacy) return null;
      const wrap = node('div', 'commander-smart-beforeafter');
      const label = payload.uiFormal === true ? '正式結果' : '示意（非正式結果）';
      wrap.append(node('div', 'commander-smart-ba-label', 'UI Before／After · ' + label));
      const grid = node('div', 'commander-smart-ba-grid');
      for (const [name, asset] of entries) {
        if (asset === undefined) continue;
        const cell = node('figure', 'commander-smart-ba-cell');
        const url = smartAssetUrl(card, asset);
        if (url) cell.append(smartImg(url, name + ' 截圖', name + ' 圖'));
        else cell.append(smartAssetState(name + ' 圖'));
        cell.append(node('figcaption', '', name));
        grid.append(cell);
      }
      if (legacy) grid.append(smartAssetState('UI 前後圖（舊欄位）'));
      wrap.append(grid);
      return wrap;
    }
    function smartStatusText(card) {
      // 看板卡 1425：作答狀態同步頂部，不停在回報快照的「待回答」。
      if (card.type === 'decision') {
        const did = smartDecisionId(card);
        const draft = did && smartDrafts.get(did);
        if (draft) {
          if (draft.state === 'confirmed') return '已確認收到';
          if (draft.state === 'answered') return '已回答';
          if (draft.state === 'withdrawn') return '已撤回';
          if (draft.state === 'sending') return '送出中';
        }
      }
      const payload = card.payload || {};
      const perm = card.permission || {};
      const noPerm = perm.state === 'no-permission';
      const noData = perm.state === 'no-data' || card.state === 'no-data';
      const cur = card.currentState || null;
      const timedOut = !noPerm && !noData && cur
        && (cur.status === 'unknown' || cur.fetchedAt == null);
      const liveStatus = cur && cur.status && cur.status !== 'unknown'
        ? (card.type === 'decision'
          ? (cur.status === 'open' ? '待回答' : cur.status === 'decided' ? '已回答' : cur.status)
          : (TASK_STATUS[cur.status] || cur.status)) : null;
      return noPerm ? '無權限'
        : noData ? '尚無資料'
        : timedOut ? '即時狀態無法確認（逾時）'
        : (liveStatus || payload.status || '回報當時快照');
    }

    // 看板卡 1425：待裁決直接在智慧卡作答。草稿以裁決 ID 保存，輪詢重畫、
    // 送出失敗都不丟；只有明確按「確認送出」才走既有 /decisions/:id/reply
    // 入口（管理者 session，伺服器核身分與版本），讀卡／滑過／固定／選
    // 選項都不送出。已回答／已撤回／版本更新顯示最新狀態，不覆寫。
    // Dot 必修：版本與實際作答畫面綁定——表單的問題與選項只取最新正式
    // 裁決（GET /decisions/:id），不用回報快照選項配最新版本送出；未取得
    // 有效版本（讀取中／讀取失敗／版本或選項形狀壞）禁止送出；版本更新
    // 保留草稿，但須按「我已看過新版」再次確認新版內容才可送出。
    // Dot 複審必修：「上次已確認的版本」與「目前有效綁定版本」分開保存；
    // 讀取失敗只解除有效綁定，不清已確認版，恢復後內容或版本與已確認版
    // 不同就必須重新確認，相同才可照舊送出。
    const smartDrafts = new Map();
    const smartDecisionId = card => {
      const payload = (card && card.payload) || {};
      const entity = (card && card.entity) || {};
      const raw = payload.decisionId != null ? payload.decisionId : entity.sourceId;
      const m = /^(?:decision-)?([1-9]\d*)$/.exec(String(raw == null ? '' : raw));
      return m ? Number(m[1]) : null;
    };
    const smartDraft = id => {
      if (!smartDrafts.has(id)) smartDrafts.set(id,
        { choice: '', text: '', state: 'pending', message: '', latest: null,
          loading: false, loadError: false, boundVersion: null, boundQuestion: '',
          boundOptions: [], confirmedVersion: null, confirmedQuestion: '',
          confirmedOptions: [], needsReconfirm: false, refreshSeq: 0 });
      return smartDrafts.get(id);
    };
    // 正式選項格式同伺服器 parseDecisionOptions：陣列、JSON 陣列字串，
    // 或以／、換行等分隔的普通文字；形狀壞回 null（視同讀取失敗）。
    const smartDecisionOptions = value => {
      if (Array.isArray(value))
        return value.length && value.every(v => typeof v === 'string' && v.trim())
          ? value.map(v => v.trim()) : null;
      if (value == null || value === '') return [];
      if (typeof value !== 'string') return null;
      const text = value.trim();
      if (!text) return [];
      if (text.startsWith('[')) {
        try {
          const parsed = JSON.parse(text);
          return Array.isArray(parsed) && parsed.length
            && parsed.every(v => typeof v === 'string' && v.trim())
            ? parsed.map(v => v.trim()) : null;
        } catch (_) { return null; }
      }
      const parts = text.split(/[\n、／\/；;|]+/).map(v => v.trim()).filter(Boolean);
      return parts.length ? parts : null;
    };
    // 把最新正式裁決綁到草稿：問題、選項、版本三者同源才可送出。
    // 回 true 表示綁定成功（open 且形狀有效，或已回答／已撤回終態）。
    function smartBindDecision(draft, decision) {
      if (!decision || typeof decision !== 'object') return false;
      const options = smartDecisionOptions(decision.options);
      const versionOk = Number.isSafeInteger(decision.version) && decision.version > 0;
      const questionOk = typeof decision.question === 'string' && !!decision.question.trim();
      if (decision.status !== 'open') {
        draft.latest = decision;
        draft.boundVersion = versionOk ? decision.version : null;
        draft.boundQuestion = questionOk ? decision.question : draft.boundQuestion;
        draft.boundOptions = options || [];
        draft.confirmedVersion = draft.boundVersion;
        draft.confirmedQuestion = draft.boundQuestion;
        draft.confirmedOptions = draft.boundOptions;
        draft.loadError = false; draft.needsReconfirm = false;
        return true;
      }
      if (!versionOk || !questionOk || options === null) return false;
      // 與「上次已確認的版本」比，不是與目前綁定比：讀取失敗解除綁定後
      // 恢復成新版，也要抓到不同、要求重新確認。還沒確認過任何版
      // （第一次讀到）就把這一版當已確認，照舊可送。
      const changed = draft.confirmedVersion != null
        && (draft.confirmedVersion !== decision.version
          || draft.confirmedQuestion !== decision.question
          || JSON.stringify(draft.confirmedOptions) !== JSON.stringify(options));
      draft.latest = decision;
      draft.boundVersion = decision.version;
      draft.boundQuestion = decision.question;
      draft.boundOptions = options;
      draft.loadError = false;
      if (draft.confirmedVersion == null) {
        draft.confirmedVersion = decision.version;
        draft.confirmedQuestion = decision.question;
        draft.confirmedOptions = options;
      }
      draft.needsReconfirm = changed;
      if (changed) {
        // 版本更新：草稿文字保留；舊選項不在新版選項內就清掉，不誤裁決；
        // 還在也要再次確認新版內容才可送出。
        if (draft.choice && !options.includes(draft.choice)) draft.choice = '';
        draft.needsReconfirm = true;
        draft.message = '問題或選項已更新為新版；草稿保留，請看完新版後按'
          + '「我已看過新版」再次確認，才可送出。';
      }
      return true;
    }
    function smartDecisionLoadFailed(draft, message) {
      // 讀不到最新正式版只解除有效綁定：舊畫面選項不得配任何版本送出。
      // 上次已確認的版本與待重新確認狀態不清，恢復後才比得出新舊。
      draft.loadError = true;
      draft.boundVersion = null; draft.boundQuestion = ''; draft.boundOptions = [];
      draft.message = message
        || '最新問題讀取失敗，暫時不能送出；草稿保留，請重新讀取。';
    }
    async function smartDecisionApi(id, body) {
      const response = await fetch(endpoint + '/decisions/' + id + (body ? '/reply' : ''), {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      const data = await response.json().catch(() => null);
      return { status: response.status, data };
    }
    function smartDecisionRefresh(id) {
      const draft = smartDraft(id);
      if (draft.loading || draft.state === 'sending' || draft.state === 'confirmed') return;
      draft.loading = true;
      const seq = ++draft.refreshSeq;
      smartDecisionApi(id).then(({ status, data }) => {
        if (seq !== draft.refreshSeq) return;
        draft.loading = false;
        if (status === 404) {
          draft.state = 'withdrawn'; draft.loadError = false;
          draft.message = '這題已撤回，不用再回答。';
        } else if (data && data.success && data.decision
          && smartBindDecision(draft, data.decision)) {
          if (data.decision.status !== 'open') {
            draft.state = 'answered';
            draft.message = '已回答：' + (data.decision.answer || '')
              + '（已回覆不等於執行完成，值班收到後續原流程）';
          } else if (draft.state === 'answered' || draft.state === 'withdrawn') {
            draft.state = 'pending'; draft.message = '';
          } else if (!draft.needsReconfirm
            && /讀取失敗|只有 Hank/.test(draft.message)) draft.message = '';
        } else if (status === 401 || status === 403) {
          smartDecisionLoadFailed(draft, '只有 Hank 本人登入才能在卡上作答。');
        } else {
          smartDecisionLoadFailed(draft);
        }
        if (smartCard && smartDecisionId(smartCard) === id && !smartFloat.hidden) smartRender();
      }).catch(() => {
        if (seq !== draft.refreshSeq) return;
        draft.loading = false;
        smartDecisionLoadFailed(draft);
        if (smartCard && smartDecisionId(smartCard) === id && !smartFloat.hidden) smartRender();
      });
    }
    async function smartDecisionSubmit(id) {
      const draft = smartDraft(id);
      if (draft.state === 'sending' || draft.state === 'confirmed'
        || draft.state === 'answered' || draft.state === 'withdrawn') return;
      // 未綁定有效版本／待再次確認新版：一律不送，不拿快照選項配版本。
      if (draft.loading || draft.loadError || draft.boundVersion == null
        || draft.needsReconfirm
        || draft.confirmedVersion !== draft.boundVersion
        || draft.confirmedQuestion !== draft.boundQuestion
        || JSON.stringify(draft.confirmedOptions)
          !== JSON.stringify(draft.boundOptions)) {
        draft.message = draft.needsReconfirm
          ? '問題或選項已更新為新版；草稿保留，請看完新版後按'
            + '「我已看過新版」再次確認，才可送出。'
          : '尚未取得最新問題與版本，暫時不能送出；草稿保留，請重新讀取。';
        smartRender(); return;
      }
      if (draft.choice && !draft.boundOptions.includes(draft.choice)) {
        draft.choice = '';
        draft.message = '原選項已不在最新版選項內，請重新選新版選項。';
        smartRender(); return;
      }
      const answer = [draft.choice, draft.text.trim() ? '補充：' + draft.text.trim() : '']
        .filter(Boolean).join('\n');
      if (!answer) { draft.message = '先選一個選項，或寫補充指示。'; smartRender(); return; }
      const version = draft.boundVersion;
      draft.state = 'sending'; draft.message = '送出中…'; smartRender();
      try {
        const { status, data } = await smartDecisionApi(id,
          { answer, expectedVersion: version });
        if (data && data.success && data.decision) {
          smartBindDecision(draft, data.decision);
          draft.state = 'confirmed';
          draft.message = '已確認收到：' + (data.decision.answer || answer)
            + '（已回覆不等於執行完成，值班收到後續原流程）';
        } else if (status === 409 && data && data.decision
          && smartBindDecision(draft, data.decision)) {
          if (data.decision.status !== 'open') {
            draft.state = 'answered';
            draft.message = '這題已經回答過了，不覆寫。已回答：' + (data.decision.answer || '');
          } else {
            draft.state = 'pending';
            if (!draft.needsReconfirm)
              draft.message = '問題版本已更新，已顯示最新問題與選項；草稿保留，請確認後再送出。';
          }
        } else if (status === 404) {
          draft.state = 'withdrawn'; draft.message = '這題已撤回，不用再回答；草稿保留在這裡。';
        } else if (status === 401 || status === 403) {
          draft.state = 'pending'; draft.message = '只有 Hank 本人登入才能送出；草稿保留。';
        } else {
          draft.state = 'pending'; draft.message = '送出失敗，草稿保留，可修改後再送。';
        }
      } catch (_) {
        draft.state = 'pending'; draft.message = '送出失敗，草稿保留，可修改後再送。';
      }
      if (smartCard && smartDecisionId(smartCard) === id && !smartFloat.hidden) {
        smartRender();
        // 已確認／已回答／已撤回：捲回頂部，頂部狀態與回執直接看得到。
        if (['confirmed', 'answered', 'withdrawn'].includes(draft.state))
          smartBody.scrollTop = 0;
      }
    }
    function smartDecisionForm(card) {
      const id = smartDecisionId(card);
      const payload = card.payload || {};
      const draft = smartDraft(id);
      const wrap = node('div', 'commander-smart-answer');
      // 狀態／回執放表單最上方，送出後不用捲過背景等段落就看得到。
      const status = node('p', 'commander-smart-answer-status'
        + (draft.state === 'confirmed' ? ' is-ok' : ''), draft.message
        || (draft.loading ? '正在讀取最新問題與選項…'
          : '待回答：選好選項或寫補充指示，按「確認送出」才會送出。'));
      status.setAttribute('aria-live', 'polite');
      wrap.append(status);
      // 問題與選項只用綁定的最新正式版，不用回報快照（Dot 必修）。
      if (draft.boundQuestion) wrap.append(smartDetail('最新問題', draft.boundQuestion));
      if (payload.background) wrap.append(smartDetail('背景', payload.background));
      if (payload.recommendation) wrap.append(smartDetail('建議', payload.recommendation));
      const done = ['confirmed', 'answered', 'withdrawn'].includes(draft.state);
      if (!done) {
        const bound = draft.boundVersion != null && !draft.loadError;
        const group = node('div', 'commander-smart-choices');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', '裁決選項');
        (bound ? draft.boundOptions : []).forEach(label => {
          const btn = node('button', 'commander-smart-choice'
            + (draft.choice === label ? ' is-selected' : ''), label);
          btn.type = 'button';
          btn.setAttribute('role', 'radio');
          btn.setAttribute('aria-checked', String(draft.choice === label));
          btn.disabled = draft.state === 'sending' || draft.needsReconfirm;
          btn.addEventListener('click', () => {
            draft.choice = draft.choice === label ? '' : label;
            if (draft.state === 'pending') draft.message = '';
            smartRender();
          });
          group.append(btn);
        });
        wrap.append(group);
        const text = node('textarea', 'commander-smart-answer-text');
        text.value = draft.text;
        text.placeholder = '補充指示（自由文字，可不填）';
        text.setAttribute('aria-label', '補充指示');
        text.rows = 3;
        text.disabled = draft.state === 'sending';
        text.addEventListener('input', () => { draft.text = text.value; });
        wrap.append(text);
        const actions = node('div', 'commander-smart-answer-actions');
        const cancel = node('button', 'commander-smart-cancel', '取消');
        cancel.type = 'button';
        cancel.addEventListener('click', () => smartClose(true));
        actions.append(cancel);
        if (draft.loadError) {
          const retry = node('button', 'commander-smart-submit commander-smart-retry',
            '重新讀取最新問題');
          retry.type = 'button';
          retry.addEventListener('click', () => { smartDecisionRefresh(id); smartRender(); });
          actions.append(retry);
        } else if (draft.needsReconfirm) {
          const again = node('button', 'commander-smart-submit commander-smart-reconfirm',
            '我已看過新版，確認用新版作答');
          again.type = 'button';
          again.addEventListener('click', () => {
            // 重新確認＝把目前綁定的新版記為上次已確認的版本。
            draft.confirmedVersion = draft.boundVersion;
            draft.confirmedQuestion = draft.boundQuestion;
            draft.confirmedOptions = draft.boundOptions;
            draft.needsReconfirm = false;
            draft.message = '已確認新版內容；請選新版選項後再按「確認送出」。';
            smartRender();
          });
          actions.append(again);
        }
        const submit = node('button', 'commander-smart-submit',
          draft.state === 'sending' ? '送出中…' : '確認送出');
        submit.type = 'button';
        submit.disabled = draft.state === 'sending' || draft.loading
          || !bound || draft.needsReconfirm
          || draft.confirmedVersion !== draft.boundVersion;
        submit.addEventListener('click', () => smartDecisionSubmit(id));
        actions.append(submit);
        wrap.append(actions);
      }
      return wrap;
    }
    function smartRender() {
      const card = smartCard || {};
      const payload = card.payload || {};
      const perm = card.permission || {};
      const noPerm = perm.state === 'no-permission';
      const noData = perm.state === 'no-data' || card.state === 'no-data';
      const cur = card.currentState || null;
      const timedOut = !noPerm && !noData && cur
        && (cur.status === 'unknown' || cur.fetchedAt == null);
      smartMode.textContent = smartPinned ? '📌 已固定' : '◉ 即時預覽';
      smartPinBtn.textContent = smartPinned ? '取消固定' : '📌 固定';
      smartTitle.textContent = noPerm ? '無權限查看' : (smartText(payload.title) || smartText(card.keyword) || '智慧卡');
      smartSource.textContent = (SMART_TYPE[card.type] || '智慧卡')
        + (card.snapshot && card.snapshot.at ? ' · 快照 ' + stamp(
          typeof card.snapshot.at === 'number' ? card.snapshot.at : Date.parse(card.snapshot.at)) : '')
        + (card.snapshot && smartText(card.snapshot.version) ? ' · 版本 ' + smartText(card.snapshot.version) : '');
      smartStatus.textContent = smartStatusText(card);
      const parts = [];
      if (noPerm) {
        parts.push(node('p', 'commander-smart-state', '無權限查看這張智慧卡的內容。'));
      } else if (noData) {
        parts.push(node('p', 'commander-smart-state', '尚無資料：這張卡的成品尚未提供，不以示意代替。'));
      } else {
        if (timedOut) parts.push(node('p', 'commander-smart-state is-timeout',
          '即時狀態讀取逾時／無法確認，以下是回報當時的快照，不是最新狀態。'));
        // 型別成品：有附件就直接播／看，沒有就明示尚未提供，不假裝可播。
        const url = smartAttachmentUrl(card);
        if (card.type === 'voice') {
          if (url) { const a = node('audio', 'commander-smart-media'); a.controls = true;
            a.preload = 'metadata'; a.src = url; smartLoadFail(a, '音檔'); parts.push(a); }
          else parts.push(node('p', 'commander-smart-state', '音檔尚未提供。'));
          if (payload.durationSec != null) parts.push(smartField('時長', payload.durationSec + ' 秒'));
          parts.push(smartField('實聽', payload.listened ? '已實聽' : '未實聽'));
          parts.push(smartField('版本', payload.version || (card.snapshot && card.snapshot.version)));
          parts.push(smartDetail('逐字稿', payload.transcript));
        } else if (card.type === 'video') {
          if (url) { const v = node('video', 'commander-smart-media'); v.controls = true;
            v.preload = 'metadata'; v.playsInline = true; v.src = url;
            const poster = smartAssetUrl(card, payload.cover);
            if (poster) v.poster = poster;
            const capUrl = smartAssetUrl(card, payload.caption);
            if (capUrl) { const track = document.createElement('track');
              track.kind = 'subtitles'; track.label = '字幕'; track.srclang = 'zh-Hant';
              track.src = capUrl; track.default = true;
              track.addEventListener('error', () => {
                v.after(node('p', 'commander-smart-state', '字幕附件載入失敗。'));
              });
              v.append(track); }
            smartLoadFail(v, '影片');
            parts.push(v);
            if (payload.cover !== undefined && !poster) parts.push(smartAssetState('封面'));
            if (payload.coverAttachmentId !== undefined) parts.push(smartAssetState('封面（舊欄位）'));
            if (payload.caption !== undefined && !capUrl) parts.push(smartAssetState('字幕'));
            if (payload.captionAttachmentId !== undefined) parts.push(smartAssetState('字幕（舊欄位）')); }
          else parts.push(node('p', 'commander-smart-state', '影片尚未提供。'));
          if (payload.durationSec != null) parts.push(smartField('時長', payload.durationSec + ' 秒'));
          parts.push(smartField('版本', payload.version));
          parts.push(smartDetail('字幕', payload.subtitles));
        } else if (card.type === 'post') {
          // 貼文 Demo（看板卡 1424）：依平台樣式呈現完整文案與素材，
          // 純預覽、沒有發文鈕，開啟智慧卡不會發貼文。
          const platform = (smartText(payload.platform) || '').toLowerCase();
          const platClass = /instagram|ig/.test(platform) ? 'is-ig'
            : /threads/.test(platform) ? 'is-threads'
            : /facebook|fb/.test(platform) ? 'is-fb' : 'is-other';
          const demo = node('div', 'commander-smart-post ' + platClass);
          const head = node('div', 'commander-smart-post-platform');
          head.append(node('span', 'commander-smart-post-plat',
            smartText(payload.platform) || '貼文'));
          if (smartText(payload.account))
            head.append(node('span', 'commander-smart-post-account', smartText(payload.account)));
          head.append(node('span', 'commander-smart-post-badge',
            (smartText(payload.status) || '待審') + ' · 預覽，不會發文'));
          demo.append(head);
          const media = Array.isArray(payload.media) ? payload.media : [];
          const mediaUrls = media.map(m => m && typeof m === 'object'
            ? { url: smartAssetUrl(card, m), kind: m.kind } : null)
            .filter(m => m && m.url && (m.kind === 'image' || m.kind === 'video'));
          const unverifiedMedia = media.length - mediaUrls.length;
          if (!mediaUrls.length && url) mediaUrls.push({ url, kind: 'image' });
          const cover = smartAssetUrl(card, payload.cover);
          if (cover && !mediaUrls.some(m => m.url === cover))
            mediaUrls.unshift({ url: cover, kind: 'image' });
          if (mediaUrls.length) {
            const grid = node('div', 'commander-smart-post-media');
            for (const m of mediaUrls) {
              if (m.kind === 'video') {
                const v = node('video', 'commander-smart-media'); v.controls = true;
                v.preload = 'metadata'; v.playsInline = true; v.src = m.url;
                grid.append(smartLoadFail(v, '貼文影片素材'));
              } else {
                grid.append(smartImg(m.url, '貼文素材預覽', '貼文圖片素材'));
              }
            }
            demo.append(grid);
          } else demo.append(node('p', 'commander-smart-state', '貼文素材尚未提供。'));
          if (unverifiedMedia > 0) demo.append(smartAssetState('貼文素材 ' + unverifiedMedia + ' 件'));
          if (payload.cover !== undefined && !cover) demo.append(smartAssetState('封面'));
          if (payload.coverAttachmentId !== undefined) demo.append(smartAssetState('封面（舊欄位）'));
          demo.append(node('p', '', smartText(payload.copy) || ''));
          parts.push(demo);
          parts.push(smartField('版本', payload.version));
        } else if (card.type === 'decision' || card.type === 'alert') {
          const decisionId = card.type === 'decision' ? smartDecisionId(card) : null;
          if (!(decisionId && smartPinned))
            parts.push(smartDetail('問題', payload.question));
          if (decisionId && smartPinned) {
            // 固定後才作答；滑過預覽只看，不出現送出鈕。
            parts.push(smartDecisionForm(card));
          } else {
            const options = Array.isArray(payload.options) ? payload.options : [];
            if (options.length) {
              const list = node('ul', 'commander-smart-options');
              list.append(...options.map(o => node('li', '', smartText(o) || '')));
              parts.push(list);
            }
            parts.push(node('p', 'commander-smart-note', decisionId
              ? '點擊固定後可直接在卡上作答；滑過／看選項都不會送出答案。'
              : '作答走原本的裁決入口；滑過／固定／看選項都不會送出答案。'));
          }
        } else if (card.type === 'metric') {
          parts.push(smartField('數值', payload.value != null
            ? payload.value + (payload.unit ? ' ' + payload.unit : '') : null));
          parts.push(smartField('來源', payload.source));
        } else if (card.type === 'app') {
          parts.push(smartField('應用', payload.name));
          parts.push(smartField('版本', payload.version));
          parts.push(smartField('狀態', payload.status));
          parts.push(smartBeforeAfter(card));
        }
        // 程式／任務卡成品（看板卡 1424）：PR、CI、測試原文、實際截圖。
        if (card.type === 'task') {
          const pr = payload.pr && typeof payload.pr === 'object' ? payload.pr : null;
          if (pr && smartText(pr.url) && /^https:\/\//.test(pr.url)) {
            const a = node('a', 'commander-smart-link',
              smartText(pr.label) || '開啟 PR ↗');
            a.href = pr.url; a.target = '_blank'; a.rel = 'noopener'; parts.push(a);
          }
          parts.push(smartDetail('PR 差異摘要', pr && pr.diffSummary));
          const ci = payload.ci && typeof payload.ci === 'object' ? payload.ci : null;
          if (ci) parts.push(smartField('CI',
            [smartText(ci.status), smartText(ci.detail)].filter(Boolean).join(' · ')));
          if (smartText(payload.testOutput)) {
            const wrap = node('div', 'commander-smart-detail');
            wrap.append(node('b', '', '測試原文'),
              node('pre', 'commander-smart-pre', smartText(payload.testOutput)));
            parts.push(wrap);
          }
          const shot = smartAssetUrl(card, payload.screenshot);
          if (shot) parts.push(smartImg(shot, '實際畫面截圖', '截圖'));
          else if (payload.screenshot !== undefined) parts.push(smartAssetState('截圖'));
          if (payload.screenshotAttachmentId !== undefined)
            parts.push(smartAssetState('截圖（舊欄位）'));
          parts.push(smartBeforeAfter(card));
        }
        if ((card.type === 'document' || card.type === 'chart') && url) {
          if (card.type === 'chart') parts.push(smartImg(url, '圖表預覽', '圖表'));
          if (smartText(payload.previewText)) {
            const wrap = node('div', 'commander-smart-detail');
            wrap.append(node('b', '', '內容預覽'),
              node('pre', 'commander-smart-pre', smartText(payload.previewText)));
            parts.push(wrap);
          }
          parts.push(smartBeforeAfter(card));
          const link = node('a', 'commander-smart-link', '開啟附件 ↗');
          link.href = url; link.target = '_blank'; link.rel = 'noopener';
          parts.push(link);
          parts.push(smartField('版本', payload.version));
        }
        parts.push(smartField('負責', card.owner ? person(card.owner) : null));
        parts.push(smartField('核對', card.reviewer ? person(card.reviewer) : null));
        parts.push(smartDetail('這一小時完成了什麼', card.doneThisHour));
        parts.push(smartJudgement(card.judgement));
        if (card.negativeCases != null)
          parts.push(smartDetail('反例', card.negativeCases));
        parts.push(smartDetail('剩餘問題', card.remaining));
        parts.push(smartDetail('下一步', card.nextStep));
        if (card.needsHankDecision) parts.push(node('p', 'commander-smart-state', '需要 Hank 裁決。'));
        const evidence = Array.isArray(card.evidence) ? card.evidence : [];
        if (evidence.length) {
          const list = node('ul', 'commander-smart-evidence');
          list.append(...evidence.map(ev => smartEvidenceItem(ev, card)));
          const wrap = node('div', 'commander-smart-detail');
          wrap.append(node('b', '', '證據與紀錄'), list);
          parts.push(wrap);
        }
        if (!smartPinned) parts.push(node('p', 'commander-smart-note',
          '點擊關鍵字固定，閱讀完整明細。'));
      }
      smartBody.replaceChildren(...parts.filter(Boolean));
      // 頁尾：任務卡可開完整任務；其餘只提示關閉方式，不造假連結。
      smartFoot.replaceChildren();
      const entity = card.entity || {};
      if (!noPerm && entity.kind === 'board-task' && Number.isSafeInteger(Number(entity.sourceId))) {
        const open = node('button', 'commander-smart-open', '開啟完整任務 ↗');
        open.type = 'button';
        open.addEventListener('click', () => {
          if (window.HubTasks && window.HubTasks.openTask) {
            window.HubTasks.openTask(Number(entity.sourceId), open);
          }
        });
        smartFoot.append(open);
      }
      smartFoot.append(node('small', '', 'Esc 關閉'));
      (document.querySelectorAll ? document.querySelectorAll('.commander-smart-kw') : []).forEach(k => {
        const on = k === smartActive;
        k.classList.toggle('is-selected', on);
        k.setAttribute('aria-expanded', String(on && !smartFloat.hidden));
      });
    }
    function smartShow(btn, card, pin) {
      smartClearTimers();
      if (!smartActive) smartSavedScroll = { body: hourlyBody.scrollTop,
        page: window.scrollY || 0 };
      smartActive = btn; smartCard = card; smartPinned = !!pin;
      smartFloat.hidden = false;
      smartRender();
      if (pin && card.type === 'decision' && smartDecisionId(card))
        smartDecisionRefresh(smartDecisionId(card));
      smartBody.scrollTop = 0;
      smartPlace();
    }
    function smartClose(refocus) {
      smartClearTimers();
      const old = smartActive;
      const media = smartBody.querySelectorAll ? smartBody.querySelectorAll('audio,video') : [];
      media.forEach(m => { if (m.pause) m.pause(); }); // 關閉停止播放
      smartActive = null; smartCard = null; smartPinned = false;
      smartFloat.hidden = true;
      // 已顯示內容一併移除：失權/卡片消失/失權清除後，舊內容不留在 DOM。
      smartTitle.textContent = ''; smartSource.textContent = '';
      smartStatus.textContent = '';
      smartBody.replaceChildren(); smartFoot.replaceChildren();
      (document.querySelectorAll ? document.querySelectorAll('.commander-smart-kw') : []).forEach(k => {
        k.classList.remove('is-selected'); k.setAttribute('aria-expanded', 'false');
      });
      if (smartSavedScroll) { // 回原捲動位置，不跳頁
        hourlyBody.scrollTop = smartSavedScroll.body;
        smartSavedScroll = null;
      }
      if (refocus && old && old.focus) { old.focus(); smartClearTimers(); }
    }
    // 同份回報輪詢同步（Dot 必修）：正文/報告ID/卡數沒變不代表卡片沒變。
    // 已顯示的卡換成最新權威版本，維持固定與浮窗/回報捲動；卡片消失立即
    // 關閉並移除內容；失權由新版卡的 no-permission 呈現立即剝除原內容。
    function smartSync(cards) {
      smartCardsByKey = new Map(cards.map(c => [smartCardKey(c), c]));
      if (!smartActive || smartFloat.hidden || !smartCard) return;
      const fresh = smartCardsByKey.get(smartCardKey(smartCard));
      if (!fresh) { smartClose(false); return; }
      if (JSON.stringify(fresh) === JSON.stringify(smartCard)) return;
      const stripState = c => {
        const copy = { ...c }; delete copy.currentState; return JSON.stringify(copy);
      };
      const onlyStateChanged = stripState(fresh) === stripState(smartCard);
      smartCard = fresh;
      if (onlyStateChanged) {
        // 只換狀態行：浮窗內容、媒體與捲動位置原地不動。
        smartStatus.textContent = smartStatusText(fresh);
        if (smartPinned && fresh.type === 'decision' && smartDecisionId(fresh)) {
          const d = smartDraft(smartDecisionId(fresh));
          const v = fresh.currentState && fresh.currentState.version;
          if (Number.isSafeInteger(v) && d.boundVersion != null && v !== d.boundVersion)
            smartDecisionRefresh(smartDecisionId(fresh));
        }
        return;
      }
      const bodyScroll = smartBody.scrollTop;
      const hourlyScroll = hourlyBody.scrollTop;
      smartRender();
      smartBody.scrollTop = bodyScroll;
      hourlyBody.scrollTop = hourlyScroll;
      smartPlace();
    }
    const smartLater = () => { window.clearTimeout && window.clearTimeout(smartOpenTimer);
      if (!smartPinned) { window.clearTimeout && window.clearTimeout(smartCloseTimer);
        smartCloseTimer = window.setTimeout(() => smartClose(false), 350); } };
    smartFloat.addEventListener('mouseenter', smartClearTimers);
    smartFloat.addEventListener('mouseleave', smartLater);
    smartFloat.addEventListener('focusin', smartClearTimers);
    smartFloat.addEventListener('focusout', event => {
      if (!smartFloat.contains(event.relatedTarget)) smartLater();
    });
    // 滾輪只捲浮窗：到底／到頂也不把捲動傳給原回報或主頁。
    smartFloat.addEventListener('wheel', event => {
      const b = smartBody, dy = event.deltaY || 0;
      const atTop = b.scrollTop <= 0;
      const atBottom = b.scrollTop + b.clientHeight >= b.scrollHeight - 1;
      if (b.scrollHeight <= b.clientHeight || (dy < 0 && atTop) || (dy > 0 && atBottom)) {
        if (event.preventDefault) event.preventDefault();
      }
      if (event.stopPropagation) event.stopPropagation();
    }, { passive: false });
    smartPinBtn.addEventListener('click', () => {
      if (!smartActive) return;
      smartPinned = !smartPinned;
      smartRender(); smartPlace();
      if (smartPinned && smartCard && smartCard.type === 'decision'
        && smartDecisionId(smartCard))
        smartDecisionRefresh(smartDecisionId(smartCard));
      if (!smartPinned) smartLater();
    });
    smartCloseBtn.addEventListener('click', () => smartClose(true));
    const smartOnResize = () => smartPlace();
    const smartOnScroll = event => {
      if (event && event.target && smartFloat.contains(event.target)) return;
      smartPlace();
    };
    if (window.addEventListener) {
      window.addEventListener('resize', smartOnResize);
      window.addEventListener('scroll', smartOnScroll, true);
    }
    function smartKeyword(text, card) {
      const btn = node('button', 'commander-smart-kw', text);
      btn.type = 'button';
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.title = '滑過預覽，點擊固定看明細';
      // 開啟時讀最新一輪輪詢的權威卡，不用建按鈕當下捕捉的舊版本。
      const latest = () => smartCardsByKey.get(smartCardKey(card)) || card;
      btn.addEventListener('mouseenter', () => {
        smartClearTimers();
        if (!smartPinned) smartOpenTimer = window.setTimeout(() => smartShow(btn, latest(), false), 150);
      });
      btn.addEventListener('mouseleave', smartLater);
      btn.addEventListener('focus', () => {
        smartClearTimers();
        if (!smartPinned) smartOpenTimer = window.setTimeout(() => smartShow(btn, latest(), false), 150);
      });
      btn.addEventListener('blur', smartLater);
      btn.addEventListener('click', () => {
        // 點同一詞取消固定、點其他詞替換並固定；手機點擊直接固定。
        if (smartActive === btn && smartPinned) { smartPinned = false; smartRender(); smartLater(); }
        else smartShow(btn, latest(), true);
      });
      return btn;
    }
    // 只依 smartCards.items 的 reference 切字；對不上正文的一律不連（不猜）。
    function smartRich(itemText, body, cards, cursor) {
      const at = body.indexOf(itemText, cursor.at);
      if (at < 0) return [node('span', '', itemText)];
      cursor.at = at + itemText.length;
      const inside = cards.filter(c => c && c.reference
        && c.reference.start >= at && c.reference.end <= at + itemText.length
        && body.slice(c.reference.start, c.reference.end) === c.keyword
        && itemText.slice(c.reference.start - at, c.reference.end - at) === c.keyword)
        .sort((a, b) => a.reference.start - b.reference.start);
      if (!inside.length) return [node('span', '', itemText)];
      const parts = []; let pos = at;
      for (const card of inside) {
        if (card.reference.start < pos) continue;
        if (card.reference.start > pos) parts.push(node('span', '', body.slice(pos, card.reference.start)));
        parts.push(smartKeyword(card.keyword, card));
        pos = card.reference.end;
      }
      if (pos < at + itemText.length) parts.push(node('span', '', body.slice(pos, at + itemText.length)));
      return parts;
    }

    function renderHourly() {
      if (hourlyError) {
        if (lastHourlySig !== 'error:' + hourlyError) {
          lastHourlySig = 'error:' + hourlyError;
          smartClose(false);
          hourlyMeta.textContent = '每小時回報讀取失敗（' + hourlyError + '），請重新整理；不是尚無回報';
          hourlyBody.replaceChildren();
        }
        return;
      }
      const report = hourlyReport(hourlyMessage ? [hourlyMessage] : [], Date.now());
      if (!report) {
        const sig = 'none:' + hourlyLoaded;
        if (lastHourlySig !== sig) { lastHourlySig = sig; smartClose(false);
          hourlyMeta.textContent = hourlyLoaded ? '尚無每小時回報' : '正在讀取每小時回報…';
          hourlyBody.replaceChildren(); }
        return;
      }
      if (!report.valid) {
        if (lastHourlySig !== 'invalid') { lastHourlySig = 'invalid'; smartClose(false);
          hourlyMeta.textContent = '最新一則每小時回報格式不正確（兩段順序須先 Hank 交代事項、後要問 Hank）';
          hourlyBody.replaceChildren(); }
        return;
      }
      hourlyTitle.textContent = '▤ 每小時回報 ' + clockOrDay(report.at);
      hourlyMeta.textContent = '回報時間：' + stamp(report.at) + '｜在職總指揮：' + report.holder +
        '｜字數 ' + report.length + '/500' +
        (report.stale ? '｜上次回報 ' + stamp(report.at) + '，已超過 1 小時未更新' : '');
      // 同一份回報重複輪詢不重建：關鍵字、固定浮窗與捲動位置都不丟。
      // 但不得只憑正文/卡數/報告ID認定未變（Dot 必修）：簽名含整份卡片，
      // 結構（正文/報告/關鍵字位置）相同而卡片權威狀態變了，只同步浮窗。
      const smart = hourlyMessage && hourlyMessage.smartCards;
      const body = (hourlyMessage && hourlyMessage.body) || '';
      const cards = smart && Array.isArray(smart.items) ? smart.items : [];
      const structureSig = JSON.stringify([body, smart && smart.reportId,
        smart && smart.state,
        cards.map(c => [smartCardKey(c), c && c.keyword,
          c && c.reference && c.reference.start, c && c.reference && c.reference.end])]);
      const sig = JSON.stringify([structureSig, cards]);
      if (sig === lastHourlySig && hourlyBody.children && hourlyBody.children.length) return;
      if (structureSig === lastHourlyStructureSig
        && hourlyBody.children && hourlyBody.children.length) {
        lastHourlySig = sig;
        smartSync(cards);
        return;
      }
      lastHourlySig = sig;
      lastHourlyStructureSig = structureSig;
      smartCardsByKey = new Map(cards.map(c => [smartCardKey(c), c]));
      smartClose(false);
      const cursor = { at: 0 };
      const sectionList = (label, items) => {
        const wrap = node('div', 'commander-hourly-section');
        wrap.append(node('p', 'commander-hourly-label', label + (items.length ? '：' : '：無')));
        if (items.length) {
          const ul = node('ul', 'commander-hourly-list');
          ul.append(...items.map(item => {
            const li = node('li', '');
            li.append(...smartRich(item, body, cards, cursor));
            return li;
          }));
          wrap.append(ul);
        }
        return wrap;
      };
      const prevScroll = hourlyBody.scrollTop;
      const sections = [sectionList('Hank 交代事項', report.tasks),
        sectionList('要問 Hank', report.questions)];
      if (smart && smart.state === 'missing') {
        sections.push(node('p', 'commander-smart-note', '這份回報沒有智慧卡，關鍵字不連動。'));
      } else if (smart && smart.state === 'unverified') {
        sections.push(node('p', 'commander-smart-note is-timeout',
          '智慧卡未驗證／讀取逾時，內容不顯示為最新，關鍵字不連動。'));
      }
      hourlyBody.replaceChildren(...sections);
      hourlyBody.scrollTop = prevScroll;
    }
    function renderChat(force, opts) {
      // #83 任務卡視窗開著時不重建對話列表：開啟按鈕、捲動位置與焦點都不丟，
      // 新訊息等視窗關閉後下一輪輪詢再畫。失權清除（force）例外：舊訊息必須
      // 立刻從畫面消失，不能因彈窗開著就留著（Dot 安全審必修）。
      if (!force && window.HubTasks && window.HubTasks.isTaskOpen && window.HubTasks.isTaskOpen()) {
        return;
      }
      // Hank #102 (看板 #129): rebuilding the list must not reset the Y
      // scroll. Only stick to the bottom when the reader already was near
      // it or just sent a message (opts.stick); otherwise restore
      // scrollTop exactly and flag new arrivals. Hank #309 (看板 #445):
      // first paint after a remount (background page redraw) is not an
      // exception — restore the remembered position when the reader was
      // scrolled up; only a first-ever paint (nothing remembered) or a
      // reader who was at the bottom starts at the latest message.
      const firstPaint = !chatList.children || chatList.children.length === 0;
      const restore = firstPaint && savedChatScroll && !savedChatScroll.nearBottom;
      const stick = force || (opts && opts.stick) ||
        (firstPaint ? !restore : nearBottom());
      const prevTop = restore ? savedChatScroll.top : chatList.scrollTop;
      const allOrdered = [...chatMessages.values()].sort((a, b) => a.id - b.id);
      const lastReply = [...allOrdered].reverse().find(m => m.author !== 'hank');
      chatDot.className = 'commander-chat-dot' + (chatHolder === null ? ' is-empty' : '');
      chatSubText.textContent = (chatHolder ? person(chatHolder) : '值班總指揮') +
        (lastReply ? ' · 回覆 ' + clockOrDay(lastReply.createdAt) : '');
      const ordered = allOrdered.filter(m => {
        if (chatSearchText && !(m.body || '').toLowerCase().includes(chatSearchText.toLowerCase())) return false;
        if (chatFilter === 'attachment') return !!m.image;
        if (chatFilter === 'task') return taskRefs(m.body).length > 0;
        if (chatFilter === 'decision') return /裁決|待我|請決定|要問/.test(m.body || '');
        return true;
      });
      if (force) chatItemCache.clear();
      const live = new Set();
      const items = ordered.map(message => {
        live.add(message.id);
        const sig = JSON.stringify([message.seq, message.editedAt, message.seen, message.body,
          message.image && message.image.size, message.quote && message.quote.id,
          editingId === message.id, chatMe]);
        const hit = chatItemCache.get(message.id);
        if (hit && hit.sig === sig) return hit.el;
        const el = chatItem(message);
        chatItemCache.set(message.id, { sig, el });
        return el;
      });
      for (const id of [...chatItemCache.keys()]) if (!live.has(id)) chatItemCache.delete(id);
      const withDays = [];
      let prevDay = null;
      ordered.forEach((m, i) => {
        const d = m.createdAt > 0 ? dayKey(m.createdAt) : null;
        if (d && prevDay && d !== prevDay) withDays.push(node('div', 'commander-chat-day',
          d === dayKey(Date.now()) ? '今天' : d));
        if (d) prevDay = d;
        withDays.push(items[i]);
      });
      chatList.replaceChildren(...withDays);
      if (!ordered.length) chatList.append(node('p', 'commander-empty', !chatReader ? '這個身分看不到值班對話。' : (chatFilter !== 'all' || chatSearchText) ? '目前沒有此類訊息' : '還沒有訊息。'));
      if (chatPhoto.el && (chatPhoto.ready().length || chatPhoto.failed().length || chatPhoto.processing())) chatPhoto.el.hidden = false;
      chatInput.setAttribute('placeholder', !chatReader ? '只有值班總指揮和管理者可以傳訊息' : chatHolder === null
        ? '目前空席，訊息會留給下一位值班' : '跟總指揮說…');
      if (force) savedChatScroll = null; // auth loss: forget position too
      if (stick) scrollChatBottom();
      else {
        chatList.scrollTop = prevTop;
        const arrivedWhileAway = restore && ordered.length &&
          ordered[ordered.length - 1].id > savedChatScroll.maxId;
        if ((opts && opts.hasNew) || arrivedWhileAway) chatNewBtn.hidden = false;
      }
      rememberChatScroll();
      renderHourly();
    }
    // Chat area lost: drop loaded messages and any open editor at once, board area untouched.
    // The task popup closes and empties too (on a chat-only 403, just one opened from a chat reference),
    // and the redraw is forced so no old message stays behind it.
    function dropChat(chatOnly) {
      chatMessages.clear();
      chatSeq = 0;
      editingId = null;
      smartClose(false); lastHourlySig = null; lastHourlyStructureSig = null;
      smartCardsByKey = new Map();
      const tasks = window.HubTasks || {}, close = (chatOnly && tasks.closeChatTask) || tasks.closeTask;
      if (close) close();
      renderChat(true);
    }
    // 這個身分看不到：跟收到 403 一樣清乾淨（草稿、已載入訊息、進行中的請求），之後不再問席位、指令和對話。
    function leaveChat() {
      chatReader = false;
      chatEpoch++;
      drafts.forbidden('commander');
      status.textContent = READERS_ONLY;
      refreshAdminPermission();
      dropChat(true);
    }
    // 每小時回報的回答帶著我是誰、現任是誰：接了班就開始問，交了班就停。
    function checkReader(data) {
      if (!data.me) return;
      const reader = ['hank', 'commander', 'console'].includes(data.me) || data.me === data.holder;
      if (reader === chatReader) return;
      if (!reader) { leaveChat(); return; }
      chatReader = true;
      render();
      pollChat();
    }
    async function pollChat() {
      if (disposed || !chatReader || document.visibilityState !== 'visible') return;
      // Permission polling continues while editing (handover must be noticed); a successful
      // poll just does not rebuild under the in-progress edit (typed text + focus survive).
      try {
        // Hank #358 (看板 #759): first load / reload (chatSeq 0) omits since so
        // the server returns the latest 200; later polls send since for the
        // incremental batch. Sending since=0 returned the oldest 200 and a
        // reload landed on message #200.
        const data = await chatApi(chatSeq > 0
          ? '/commander/chat?since=' + chatSeq : '/commander/chat');
        if (disposed) return;
        // #482: the hub page changed on the server — refresh this stale page, but never while
        // that would lose something (busy: a later poll retries).
        if (data.appVersion && data.appVersion !== ownVersion(data.appVersion)
            && !busy() && claimReload(data.appVersion)) { window.location.reload(); return; }
        chatHolder = data.holder;
        chatMe = data.me || chatMe;
        drafts.verify(data.me, 'commander');
        const knownMax = chatMessages.size ? Math.max(...chatMessages.keys()) : 0;
        let hasNew = false;
        for (const message of data.messages) {
          if (message.id > knownMax && knownMax > 0) hasNew = true;
          chatMessages.set(message.id, message);
        }
        chatSeq = Math.max(chatSeq, data.seq || 0);
        if (editingId === null) renderChat(false, { hasNew });
        else renderHourly();
      } catch (error) {
        if (error && (error.status === 401 || error.status === 403)) {
          // 401 full clear / 403 area clear already ran in api().
          if (error.status === 403) leaveChat(); else dropChat(false);
        }
      }
    }
    // #243: photos are converted to JPEG <=2MB by HubPhoto before upload;
    // the server still checks magic bytes and its own 3MB cap. Multiple
    // photos go as consecutive image messages (text rides the first) so
    // every photo is attached to a message and survives refresh. A failure
    // keeps the text and the not-yet-sent photos for "重新傳送".
    const sendChat = async () => {
      if (expandOpen()) syncExpandToInput();
      const body = chatInput.value.trim();
      const ready = chatPhoto.ready();
      if (chatPhoto.processing()) { chatNote.textContent = '照片還在處理中，處理好再送出'; return; }
      if (!body && !ready.length) {
        if (chatPhoto.failed().length) chatNote.textContent = '選的照片沒有準備好的，請看照片旁邊的說明或移除後重新選';
        return;
      }
      const epoch = chatEpoch;
      chatSend.disabled = true; chatExpandSend.disabled = true;
      chatSending++;
      let sent = 0;
      try {
        if (!ready.length) {
          const data = await chatApi('/commander/chat', pendingQuote ? { body, quoteId: pendingQuote.id } : { body });
          if (epoch !== chatEpoch || disposed) return;
          chatMessages.set(data.message.id, data.message);
          chatSeq = Math.max(chatSeq, data.message.seq);
        } else {
          for (const [index, item] of ready.entries()) {
            const data = await apiRaw('/commander/chat/image',
              new Blob([JSON.stringify({ body: index === 0 ? body : '', type: 'image/jpeg', ...(index === 0 && pendingQuote ? { quoteId: pendingQuote.id } : {}) }) + '\n', item.blob],
                { type: 'application/octet-stream' }));
            if (epoch !== chatEpoch || disposed) return;
            chatMessages.set(data.message.id, data.message);
            chatSeq = Math.max(chatSeq, data.message.seq);
            sent++;
          }
        }
        chatInput.value = '';
        chatExpandInput.value = '';
        drafts.set('commander-chat', '');
        autoGrowChatInput();
        if (expandOpen()) { chatExpand.hidden = true; if (chatEditorActions.style) chatEditorActions.style.visibility = ''; }
        setPendingQuote(null);
        chatPhoto.consume(sent);
        chatNote.textContent = '已送出，約 1～3 分鐘內回覆';
        chatReceipt.textContent = 'ⓘ 訊息已送出，尚未收到接手回執（送出不等於接手）';
        chatReceipt.hidden = false;
        renderChat(false, { stick: true }); // own send always goes to bottom
      } catch (error) {
        chatPhoto.consume(sent);
        if (sent > 0) { chatInput.value = ''; chatExpandInput.value = ''; drafts.set('commander-chat', ''); autoGrowChatInput(); }
        if (!error || !error.stale) chatNote.textContent = sent > 0
          ? '已送出 ' + sent + ' 張，剩下的照片還在上面，按「送出」重新傳送'
          : '送出失敗，文字和照片都還在，按「送出」重新傳送';
      } finally {
        chatSending--;
      }
      chatSend.disabled = false; chatExpandSend.disabled = false;
    };
    chatSend.addEventListener('click', sendChat);
    chatExpandSend.addEventListener('click', sendChat);
    autoGrowChatInput();
    let disposed = false;
    const thisChat = {
      holding: () => editingId !== null || !!pendingQuote || smartPinned
        || chatPhoto.processing() || chatPhoto.ready().length > 0 || chatPhoto.failed().length > 0,
      text: () => !!chatInput.value.trim(),
    };
    mountedChat = thisChat;
    // 全頁失權（401，不論看板或對話先到）：遞增同一代號作廢進行中的對話請求，
    // 並立刻清掉已載入訊息與編輯狀態；單獨對話 403 不走全清、看板草稿不受影響。
    const onForbidden = () => { chatEpoch++; if (disposed) return; chatMessages.clear(); chatSeq = 0; editingId = null; setPendingQuote(null); chatInput.value = ''; chatExpandInput.value = ''; chatExpand.hidden = true; drafts.set('commander-chat', ''); autoGrowChatInput(); chatPhoto.clear(); renderChat(true); };
    document.addEventListener('hub-chat-forbidden', onForbidden);
    const offClear = drafts.onClear ? drafts.onClear(() => {
      chatEpoch++;
      if (disposed) return;
      chatMessages.clear();
      chatSeq = 0;
      editingId = null;
      if (window.HubTasks && window.HubTasks.closeTask) window.HubTasks.closeTask();
      renderChat(true);
    }) : null;
    let expanded = false;
    const opened = new Set(); // command ids whose result the reader opened; re-rendering keeps them open

    function commandItem(command) {
      const item = node('li', 'commander-command is-' + command.state);
      const head = node('div', 'commander-command-head');
      head.append(
        node('strong', '', '#' + command.id + ' ' + argsSummary(command)),
        node('span', 'commander-state', stateLabel[command.state] || '未確認'),
        node('span', 'commander-meta', person(command.by) + '・' + stamp(command.createdAt)),
      );
      item.append(head);
      if (command.output) {
        // Result output starts collapsed on phones so the board stays in view; tap to open.
        const details = node('details', 'commander-output-wrap');
        details.open = opened.has(command.id) || window.innerWidth > 640;
        details.addEventListener('toggle', () => {
          if (details.open) opened.add(command.id); else opened.delete(command.id);
        });
        details.append(node('summary', 'commander-output-toggle', '看結果'),
          node('pre', 'commander-output', command.output));
        item.append(details);
      }
      return item;
    }

    async function render() {
      try {
        const [{ seat }, { commands }] = await Promise.all([api('/seat'), api('/commands?recent=50')]);
        if (disposed) return;
        const who = seat.holder
          ? '現任：總指揮 ' + person(seat.holder) + '，自 ' + stamp(seat.since) + '，由 ' + person(seat.by) + ' 交班'
          : '空席（Claude 代行）';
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
        stale.textContent = seat.staleQueued > 0
          ? '舊現任還在排隊的 ' + seat.staleQueued + ' 筆會由執行器拒絕。' : '';
        const shown = expanded ? commands : commands.slice(0, 5);
        list.replaceChildren(...shown.map(commandItem));
        if (!commands.length) list.append(node('li', 'commander-empty', '還沒有指令紀錄。'));
        more.hidden = expanded || commands.length <= 5;
        more.textContent = '看更多指令（共 ' + commands.length + ' 筆）';
      } catch (error) {
        if (disposed) return;
        if (error && (error.status === 401 || error.status === 403)) {
          adminNotice.hidden = false;
          Object.values(adminGroups).forEach(box => { box.hidden = true; });
        } else status.textContent = '總指揮席位讀取失敗，請重新整理';
      }
    }
    more.addEventListener('click', () => { expanded = true; render(); });
    async function pollHourly() {
      if (disposed || document.visibilityState !== 'visible') return;
      // 上一次有讀到：等滿一分鐘再問。上一次沒讀到、或第一次問到現在還沒回：跟以前一樣，下一個 10 秒就再問。
      const now = Date.now();
      if (hourlyLoaded && hourlyFails === 0 && now - hourlyAskedAt < HOURLY_GAP_MS) return;
      hourlyAskedAt = now;
      try {
        const data = await api('/commander/hourly');
        if (disposed) return;
        hourlyMessage = data.report || null; hourlyError = null; hourlyLoaded = true;
        hourlyFails = 0;
        checkReader(data);
      } catch (error) {
        if (disposed) return;
        const status = error && error.status;
        hourlyFails++;
        // 伺服器換版、被限流、沒連上是暫時的：畫面上原本的內容（上一份回報）先留著，
        // 連續讀不到滿 3 分鐘才寫讀取失敗；手上一份回報都沒有就連續 3 次。其他失敗
        // （例如沒權限）跟以前一樣馬上寫；已經寫著讀取失敗時，原因跟著最新一次換。
        const temporary = !status || status === 429 || status === 502 || status === 503 || status === 504;
        if (!temporary || hourlyError || hourlyFails >= (hourlyMessage ? HOURLY_STALE_FAILS : 3)) {
          hourlyError = status ? 'HTTP ' + status : '連線失敗';
          hourlyLoaded = true;
        }
      }
      renderHourly();
    }
    if (chatReader) render(); else leaveChat();
    pollHourly();
    pollChat();
    // Poll only while the page is visible; a background tab stays quiet.
    const chatTimer = window.setInterval(() => { pollChat(); pollHourly(); }, 10000);
    const onVisible = () => { if (document.visibilityState === 'visible') { pollChat(); pollHourly(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      rememberChatScroll(); // #445: next mount restores the reader's place
      disposed = true;
      if (mountedChat === thisChat) mountedChat = null;
      chatEpoch++; // 作廢進行中的對話請求，晚回舊 200 不得寫回已卸載區域
      if (offClear) offClear(); // 解除清除監聽器，不抓著已卸載對話資料
      chatMessages.clear(); hourlyMessage = null; // 舊訊息不留在分頁記憶體
      chatSeq = 0;
      editingId = null;
      opened.clear();
      chatList.replaceChildren();
      window.clearInterval(chatTimer);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('keydown', onOverlayKey);
      if (window.removeEventListener) {
        window.removeEventListener('resize', smartOnResize);
        window.removeEventListener('scroll', smartOnScroll, true);
      }
      smartClose(false);
      section.remove();
    };
  }

  window.HubCommander = { mount, taskRefs, repoRefs, hourlyReport, busy, holding, checkAppVersion };
})();
