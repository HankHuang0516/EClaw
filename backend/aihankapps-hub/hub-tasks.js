/* global document, window, navigator */
(function () {
  'use strict';

  const statuses = [
    ['open', '待接'], ['claimed', '已接手'], ['coding', '寫程式中'],
    ['reviewing', '等合併'], ['verifying', '驗證中'], ['awaiting_acceptance', '等驗收'],
    ['accepted', '已結案']
  ];
  const endpoint = '/api/aihankapps/hub/tasks';

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  // #70 引用：沿用 EClaw 聊天 quoteToChat 格式（📌 來源: 摘要），穩定 ID 憑 API 查全文。
  const excerpt = text => { const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > 60 ? t.slice(0, 60) + '…' : t; };
  function copyQuote(text, btn) {
    const done = ok => { const old = btn.textContent;
      btn.textContent = ok ? '已複製' : '請手動複製：' + text;
      window.setTimeout(() => { btn.textContent = old; }, ok ? 1600 : 6000); };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
    else done(false);
  }
  // #70 草稿：身分隔離的分頁暫存（hub-drafts.js），驗證成功後才還原。
  const drafts = window.HubDrafts;
  function person(id, fallback) {
    if (!id) return fallback;
    if (id === 'commander') return '總指揮';
    if (id === 'console') return '管理控制台';
    if (id === 'admin') return '管理者';
    if (id === 'dot') return 'Dot';
    if (id === 'muse') return '一位 Muse 接手';
    const match = /^muse-([1-9]\d?)$/.exec(id);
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

  const actors = ['Muse 來接', 'Muse 規劃', 'Dot 寫', 'Muse 審查合併', 'Muse 實際驗證', '總指揮驗收', '完成'];
  const kinds = { code: '程式', ops: '維運', verify: '驗證', other: '其他' };
  const priorities = ['P0', 'P1', 'P2', 'P3'];
  const labels = Object.fromEntries([...statuses, ['blocked', '卡住'], ['cancelled', '已取消']]);
  const time = new Intl.DateTimeFormat('zh-TW', {timeZone:'Asia/Taipei', dateStyle:'short', timeStyle:'short'});
  const clock = new Intl.DateTimeFormat('zh-TW', {timeZone:'Asia/Taipei', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  const errors = {
    TASK_LIMIT:'這位 Muse 這條線已有一件正在動手的任務（已接或自己寫程式中）。', CODER_BUSY:'Dot 正在寫另一件任務。',
    TASK_TRANSITION:'這一步現在不能做，請重新整理看最新狀態', TASK_SECRET:'內容看起來有金鑰或密碼，請拿掉再送', TASK_CONTACT:'內容有信箱或電話，請改寫代號再送',
    TASK_TAKEN:'這件任務已有人接手。', TASK_NOT_FOUND:'找不到這件任務。', TASK_SHAPE:'有欄位缺漏或格式不符。',
    TASK_ASSIGNEE:'指定的人現在接不了（分頁凍住或用量快用完），換一個人再送。',
    TASK_TEXT_LIMIT:'文字超出可輸入的長度。', TASK_FORBIDDEN:'這個帳號沒有執行這項操作的權限。',
    TASK_ATTACHMENT_TYPE:'只收 png、jpg、webp 圖片，而且內容要是真的圖片。',
    TASK_ATTACHMENT_SIZE:'圖片太大，單張最多 2 MB。', TASK_ATTACHMENT_LIMIT:'這張卡的附件已經滿了，舊圖片滿 3 天搬走後會再空出來。'
  };
  const button = (text, fn, style='btn') => {
    const b = node('button', style, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  // 看板卡 1570：排好時間在等／真的卡住，判定在伺服器，這裡只用 blockedKind。
  const blockedText = t => (t.routine ? '卡住' : t.blockedKind === 'scheduled' ? '排好時間在等' : '真的卡住')
    + (t.blockedWhoName ? '，等 ' + t.blockedWhoName : t.waitingOn && t.waitingLabel ? '，等 ' + t.waitingLabel : '');
  const colOf = task => task.status === 'blocked' ? task.blockedFrom : task.status;
  const priorityOf = t => priorities.includes(t.priority) ? t.priority : 'P2';

  // 指定的人現在接不了、或就是核對人：寫出是誰、為什麼、可以改給誰。
  function assigneeError(code, detail) {
    if (code === 'TASK_ASSIGNEE' && detail?.who) {
      const others = (Array.isArray(detail.alternatives) ? detail.alternatives : []).map(a => person(a.who, '')).filter(Boolean);
      return person(detail.who, '指定的人') + ' 現在接不了，沒有儲存。原因：' + (detail.why || '分頁凍住或用量快用完') + '。' +
        (others.length ? '可以改給：' + others.join('、') + '。' : '請換一個人。');
    }
    return code === 'TASK_SHAPE' && detail?.reason === 'assignee_is_reviewer'
      ? person(detail.who, '指定的人') + ' 是這張的核對人，不能同時是做的人，請換一個。' : '';
  }

  function links(task) {
    const list = node('ul', 'task-board-links');
    const values = (Array.isArray(task.prUrls) ? task.prUrls : []).filter(value => reviewUrl(value));
    values.forEach((value, index) => {
      const url = reviewUrl(value);
      const li = node('li');
      // #135: old PR links stay for traceability; the last one is the current PR.
      const link = node('a', '', '看程式變更 #' + url.pathname.split('/')[4] +
        (values.length > 1 && index === values.length - 1 ? '（現行）' : ''));
      link.href = url.origin + url.pathname;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      li.append(link);
      list.append(li);
    });
    return list;
  }

  function card(t, open) {
    const p = priorityOf(t), i = statuses.findIndex(s => s[0] === colOf(t));
    const el = node('article', 'task-board-card priority-' + p + (t.stale === true ? ' is-stale' : '') + (t.status === 'blocked' ? ' is-blocked' : ''));
    const heading = node('h3');
    if (open) {
      const trigger = button(t.title || '未命名任務', e => open(t.id,e.currentTarget), 'task-title');
      heading.append(trigger);
      el.classList.add('is-interactive');
      el.addEventListener('click', e => { if (!e.target.closest('button,a')) open(t.id,trigger); });
    } else heading.textContent = t.title || '未命名任務';
    const tags = node('div','task-tags');
    const idBtn = button('#' + t.id, e => copyQuote('📌 看板 #' + t.id + ': ' + excerpt(t.title), e.currentTarget), 'task-id task-quote-id');
    idBtn.title = '複製引用（看板 #' + t.id + '），貼給 Claude 就能查這張卡';
    idBtn.setAttribute('aria-label', idBtn.title);
    tags.append(idBtn, node('span','task-priority',p), node('span','',kinds[t.kind] || '其他')); if(t.routine===true) tags.append(node('span','task-priority','例行/排程'));
    el.append(tags, heading);
    const members = [person(t.claimedBy,'還沒有人接手')];
    if (t.coder && t.coder !== t.claimedBy) members.push(person(t.coder,''));
    // #141: show the checker on every kind (驗的人), not only code cards.
    if (t.reviewer && t.reviewer !== t.claimedBy) members.push('驗 ' + person(t.reviewer,''));
    const age = elapsed(t.lastEventAt, Date.now());
    const people = node('div','task-members');
    for (const member of members) people.append(node('span','task-member',member));
    if (t.handling && t.handling.until > Date.now()) el.append(node('p','task-handling',t.handling.offered ? '配給 ' + person(t.handling.by,'指揮') + ' 驗收' + (open ? '' : '，' + clock.format(t.handling.until) + ' 前沒有動手就換總指揮') : person(t.handling.by,'指揮') + ' 正在處理' + (open ? '' : '，' + clock.format(t.handling.until) + ' 前沒有新動作就換人')));
    el.append(people,node('p','task-board-meta','上次更新：' + age + (age === '時間未確認' ? '' : '前')));
    { const b = window.HubIdle ? window.HubIdle.badge(t, Date.now()) : t.stale === true ? { text: '超過 6 小時沒動' } : null; if (b) el.append(node('span','task-board-badge' + (b.bad ? ' is-nobody' : ''),b.text)); }
    if (t.status === 'blocked') el.append(node('p','task-reason',blockedText(t) + '：' + (t.blockedReason?.split(/\r?\n/)[0] || '未提供原因')));
    const progress = node('ol','task-progress');
    progress.setAttribute('aria-label','任務進度');
    for (const [j,s] of statuses.entries()) {
      const step = node('li',j <= i ? 'reached' : '');
      step.setAttribute('aria-label',s[1]);
      step.title = s[1];
      if (j === i) step.setAttribute('aria-current','step');
      progress.append(step);
    }
    el.append(progress);
    const pr = links(t);
    if (pr.childElementCount) el.append(pr);
    if (t.waitingFor && !['accepted', 'cancelled'].includes(t.status)) {
      const waiting = node('div', 'task-card-footer');
      waiting.append(node('span','task-wait' + (t.waitingOn ? ' is-outside' : ''), t.waitingLabel ? '等 ' + t.waitingLabel : '等 ' + person(t.waitingFor,'未確認')));
      el.append(waiting);
    }
    return el;
  }

  // Clips on routine cards. Nothing is downloaded until play is pressed; covers load when they scroll into view.
  const VIDEO='video/mp4', VIDEO_PAGE=20;
  const stemOf=name=>String(name||'').replace(/\.[^.]+$/,'').toLowerCase();
  // Where a note mentions an attachment, as #12, 附件 12 or its link, or by the sender's file name; -1 when it does not.
  const mentionAt=(note,a,actor)=>{
    const byId=note.search(new RegExp('(?:[#＃/]|附件)\\s*'+a.id+'(?!\\d)'));
    return byId<0 && a.filename && a.uploadedBy===actor ? note.indexOf(a.filename) : byId;
  };
  // Cover: a picture the sender gave the same name (clip.mp4 + clip.jpg), else the first picture of the note about the clip.
  function coverOf(clip,pictures,events){
    const same=pictures.filter(p=>p.uploadedBy===clip.uploadedBy && stemOf(p.filename)===stemOf(clip.filename));
    if(same.length) return same.reduce((a,b)=>Math.abs(b.id-clip.id)<Math.abs(a.id-clip.id)?b:a);
    for(const ev of events){
      const note=typeof ev.note==='string'?ev.note:'';
      if(!note || mentionAt(note,clip,ev.actor)<0) continue;
      const found=pictures.map(p=>[mentionAt(note,p,ev.actor),p]).filter(x=>x[0]>=0).sort((a,b)=>a[0]-b[0])[0];
      if(found) return found[1];
    }
    return null;
  }
  function videoSection(clips,pictures,events,hrefOf,cleared){
    const root=node('section','task-videos'), grid=node('div','task-video-grid');
    root.setAttribute('aria-label','影片');
    root.append(node('h3','','影片'+(clips.length?'（'+clips.length+' 支）':'')),
      node('p','task-board-meta','影片只留 3 天。'+(cleared?'之前交的 '+cleared+' 支已經滿 3 天清掉。':'')));
    const covers=typeof window.IntersectionObserver==='function' ? new window.IntersectionObserver(entries=>{
      for(const entry of entries) if(entry.isIntersecting){entry.target.poster=entry.target.dataset.cover;covers.unobserve(entry.target);}
    },{rootMargin:'200px'}) : null;
    const player=clip=>{
      const item=node('figure','task-video'), el=node('video');
      el.controls=true; el.preload='none'; el.playsInline=true; el.src=hrefOf(clip);
      el.setAttribute('aria-label','影片 '+(clip.filename||''));
      const cover=coverOf(clip,pictures,events);
      if(cover){ if(covers){el.dataset.cover=hrefOf(cover);covers.observe(el);} else el.poster=hrefOf(cover); }
      el.addEventListener('play',()=>{for(const other of grid.querySelectorAll('video')) if(other!==el) other.pause();});
      const problem=node('p','task-form-error'); problem.setAttribute('role','alert');
      el.addEventListener('error',()=>{problem.textContent='播不出來：可能剛滿 3 天清掉了，或網路斷了。';});
      const about=node('figcaption');
      about.append(node('strong','',clip.filename||'影片'),
        node('span','',person(clip.uploadedBy,'未確認')),
        node('span','',Number.isFinite(clip.createdAt)?time.format(clip.createdAt):'時間未確認'));
      item.append(el,about,problem);
      return item;
    };
    const newest=[...clips].sort((a,b)=>b.id-a.id);
    let shown=0;
    const more=button('',()=>{const first=shown; paint(); grid.children[first]?.querySelector('video').focus({preventScroll:true});},'btn task-video-more');
    const paint=()=>{
      for(const clip of newest.slice(shown,shown+VIDEO_PAGE)) grid.append(player(clip));
      shown=Math.min(shown+VIDEO_PAGE,newest.length);
      more.hidden=shown>=newest.length;
      more.textContent='看更多（還有 '+(newest.length-shown)+' 支）';
    };
    paint();
    root.append(grid,more);
    return root;
  }

  function mount(el, linkedId) {
    const controller = new AbortController();
    let tasks = [], selected = 'open', opener, openerScroll = null, detailSeq = 0, schedQ = '', schedFilter = 'all';
    const schedOpen = new Set();
    let createPhoto=null, createCreatedId=null;
    const section = node('section','task-board'), summary = node('header','task-board-summary');
    summary.append(node('h1','','任務看板'),node('p','','總指揮把任務放上來，Muse 自己接；寫程式交給 Dot，Muse 審查合併、實際驗證，最後交總指揮驗收。'));
    const legend = node('aside','task-legend');
    legend.setAttribute('aria-label', '分工');
    legend.append(node('h2','','分工'));
    ['總指揮：建任務、最後驗收','Muse：接任務、推進度、審查合併、實際驗證','Dot：寫程式、送 PR'].forEach(x=>legend.append(node('p','',x)));
    const toolbar = node('div','task-toolbar'), search = node('input'), filter = node('select');
    search.type='search'; search.placeholder='搜尋標題或任務編號'; search.setAttribute('aria-label',search.placeholder);
    filter.setAttribute('aria-label','篩選任務');
    const options=[['','全部任務'],['dot','Dot'],['blocked','真的卡住'],['scheduled','排好時間在等'],['stale','停滯超過 6 小時'],...Array.from({length:30},(_,i)=>['muse-'+(i+1),'Muse '+(i+1)+' 號'])];
    for(const [value,label] of options) {const o=node('option','',label);o.value=value;filter.append(o);}
    const cancelLabel=node('label','task-toggle'), cancelled=node('input');
    cancelled.type='checkbox';
    cancelLabel.append(cancelled,document.createTextNode('顯示已取消'));
    toolbar.append(search,filter,cancelLabel,button('＋ 新任務',openCreate,'btn is-primary'));
    const status=node('p','task-board-message','正在讀取任務…');
    status.setAttribute('role','status');
    const trial=node('p','task-trial'); trial.hidden=true;
    const tabs=node('div','task-mobile-tabs'), board=node('div','task-board-grid');
    tabs.setAttribute('role','group'); tabs.setAttribute('aria-label','任務階段');
    const dialog=node('dialog','task-drawer');
    dialog.addEventListener('close',()=>{++detailSeq; for(const v of dialog.querySelectorAll('video')) v.pause();
      // 看板 #1341: 返回回到原本那則訊息的位置（捲動與焦點），不跳回看板頂端。
      if(openerScroll){ if(openerScroll.scroller) openerScroll.scroller.scrollTop=openerScroll.top;
        if(typeof window.scrollTo==='function') window.scrollTo(openerScroll.x, openerScroll.y); }
      if(opener && opener.isConnected){ opener.focus({preventScroll:true});
        if(opener.scrollIntoView) opener.scrollIntoView({block:'nearest'}); }
      else toolbar.querySelector('button')?.focus();});
    // #83 點背景關閉（Esc 與關閉按鈕本來就有）；點視窗內容不關。
    dialog.addEventListener('click',e=>{if(e.target===dialog) dialog.close();});
    // 失權清除：關閉任務卡視窗並清空內容，任務詳情不留在隱藏的 dialog 裡；
    // detailSeq 遞增作廢進行中的詳情請求，晚到的舊回應不會把內容寫回。
    const closeTask=()=>{ ++detailSeq; if(dialog.open) dialog.close(); dialog.replaceChildren(); };
    // 從對話引用開的卡：讀不到對話時跟著關。從看板或 #tasks-N 開的是看板自己的權限，不受影響
    //（12/26 #1151：非值班的 muse 讀不到對話，卡片一打開就被對話輪詢關掉）。
    let fromChat=false;
    const closeChatTask=()=>{ if(fromChat) closeTask(); };
    const offClear=drafts.onClear ? drafts.onClear(closeTask) : null;
    const schedule=node('section','task-schedule'); schedule.setAttribute('aria-label','排程任務');
    // #881 統一管理：排程區由 routine 旗標推導（未結案例行卡），不再寫死清單；
    // 一次性看板排除同一批卡，兩區不重複、加總=未結案總數。默認收合。
    let schedCollapsed=true, me=null;
    const isRoutineOpen=t=>t.routine===true && !['accepted','cancelled'].includes(t.status);
    // 看板卡 1570：兩種卡住的判定在伺服器（blockedKind），和總覽同一份數字。
    const isScheduledWait=t=>t&&t.status==='blocked'&&!t.routine&&t.blockedKind==='scheduled';
    const isTrulyStuck=t=>t&&t.status==='blocked'&&!t.routine&&t.blockedKind!=='scheduled';
    const schedHead=node('div','task-schedule-head');
    const schedCount=node('span','task-schedule-count','');
    const schedToggle=button('展開',()=>{
      schedCollapsed=!schedCollapsed;
      schedBody.hidden=schedCollapsed;
      schedToggle.textContent=schedCollapsed?'展開':'收合';
      schedToggle.setAttribute('aria-expanded',String(!schedCollapsed));
    },'task-schedule-collapse');
    schedToggle.setAttribute('aria-expanded','false');
    schedHead.append(node('h2','','排程任務'),schedCount,
      node('span','task-schedule-note','例行卡統一管理；移除只取消排程身分，不刪卡、不停其他工作'),schedToggle);
    const schedTools=node('div','task-schedule-tools');
    const schedSearch=node('input','task-schedule-search'); schedSearch.type='search';
    schedSearch.placeholder='搜尋排程名稱或編號'; schedSearch.setAttribute('aria-label',schedSearch.placeholder);
    schedSearch.addEventListener('input',()=>{schedQ=schedSearch.value.trim().toLowerCase();paintSchedule();});
    const schedFilters=node('div','task-schedule-filters'); schedFilters.setAttribute('role','group'); schedFilters.setAttribute('aria-label','篩選排程狀態');
    for(const [value,label] of [['all','全部'],['on','進行中'],['blocked','卡住'],['stale','停滯']]){
      const b=button(label,()=>{schedFilter=value;for(const x of schedFilters.children)x.setAttribute('aria-pressed',String(x===b));paintSchedule();},'task-schedule-filter');
      b.dataset.filter=value; b.setAttribute('aria-pressed',String(value==='all')); schedFilters.append(b);}
    schedTools.append(schedSearch,schedFilters);
    const schedList=node('div','task-schedule-grid');
    const schedBody=node('div','task-schedule-body');
    schedBody.hidden=true;
    schedBody.append(schedTools,schedList);
    // 移除確認框：點背景可關閉（Esc 與取消按鈕亦可），防誤觸。
    const schedConfirm=node('dialog','task-schedule-confirm');
    schedConfirm.addEventListener('click',e=>{if(e.target===schedConfirm) schedConfirm.close();});
    schedule.append(schedHead,schedBody,schedConfirm);
    const freqOf=t=>{
      const text=(t.title||'')+' '+(t.requirements||'');
      const m=/每\s?\d+\s?(?:分鐘|小時|天)|每小時|每2小時|每兩小時|每日|每天|每週|每周|逐日|例行|心跳/.exec(text);
      return m?m[0].replace(/\s/g,''):'未知（看卡上說明）';
    };
    function confirmRemove(t){
      const unit=t.claimedBy||t.coder||'負責單位';
      const box=node('div','task-schedule-confirm-box');
      const msg=node('p','','確定把 #'+t.id+'「'+(t.title||'')+'」移出排程任務嗎？只取消排程身分，卡與歷史保留，並立刻留言通知 '+person(unit,'負責單位')+'。');
      const err=node('p','task-form-error'); err.setAttribute('role','alert');
      const row=node('div','task-schedule-confirm-row');
      const cancel=button('取消',()=>schedConfirm.close(),'task-schedule-toggle');
      const ok=button('確定移除',async()=>{
        ok.disabled=true; err.textContent='';
        try{
          await apiPatch('/'+encodeURIComponent(t.id),{routine:false,reason:'任務頁移除排程（#881）'});
          await api('/'+encodeURIComponent(t.id)+'/note',{note:'【移出排程任務】'+unit+'：#'+t.id+' 已被 '+(me||'操作者')+' 移出排程任務（只取消排程身分，卡與歷史保留，不影響其他工作）。'});
          schedConfirm.close();
          await reload().catch(error=>{status.textContent=error.message;});
        }catch(error){ err.textContent=error.message; ok.disabled=false; }
      },'task-schedule-remove is-confirm');
      row.append(cancel,ok);
      box.append(node('h3','','移除排程'),msg,err,row);
      schedConfirm.replaceChildren(box);
      if(!schedConfirm.open) schedConfirm.showModal();
      cancel.focus();
    }
    // #1323 超過 6 小時沒動的：分清楚在等什麼
    const idle=node('section','task-idle'); idle.hidden=true; idle.setAttribute('aria-label','超過 6 小時沒動的卡');
    const paintIdle=()=>{ if(window.HubIdle) window.HubIdle.paint(idle,tasks,Date.now(),(id,target)=>showDetail(id,target)); };
    function paintSchedule(){
      const items=tasks.filter(isRoutineOpen).sort((a,b)=>a.id-b.id)
        .map(t=>({sid:t.id,freq:freqOf(t),beat:window.HubIdle?window.HubIdle.beatOf(t.id,Date.now()):null,t,stale:window.HubIdle?window.HubIdle.nobody(t,Date.now()):t.stale===true,name:t.title||('#'+t.id),
          owner:t.claimedBy||t.coder||'未知',state:t.status==='blocked'?blockedText(t):(window.HubIdle?window.HubIdle.nobody(t,Date.now()):t.stale===true)?'停滯':(labels[t.status]||t.status)}));
      schedCount.textContent='共 '+items.length+' 張';
      const shown=items.filter(it=>{
        if(schedFilter==='on'&&it.t.status==='blocked')return false;
        if(schedFilter==='blocked'&&it.t.status!=='blocked')return false;
        if(schedFilter==='stale'&&!it.stale)return false;
        return !schedQ||it.name.toLowerCase().includes(schedQ)||String(it.sid).includes(schedQ.replace(/^#/,''));});
      schedList.replaceChildren();
      if(!shown.length){schedList.append(node('p','task-board-empty','沒有符合條件的排程'));return;}
      for(const it of shown){
        const key='#'+it.sid;
        const el=node('article','task-schedule-card'+(it.stale?' is-stale':''));
        el.tabIndex=0; el.setAttribute('aria-label',key+' '+it.name+' '+it.state);
        const top=node('div','task-schedule-top'+(it.t.status==='blocked'&&it.t.waitingOn?' has-wait':''));
        const icon=node('span','task-schedule-icon'); icon.setAttribute('aria-hidden','true');
        icon.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
        const title=node('h3','task-schedule-name','#'+it.sid+' '+it.name);
        const pill=node('span','task-schedule-pill '+(it.stale?'is-stale':'is-on'),it.state);
        top.append(icon,title,pill);
        const meta=node('dl','task-schedule-meta');
        for(const [k,v] of [['負責',person(it.owner,'未知')],['頻率',it.beat?.every||it.freq],['下一次',it.beat?.next||'沒有排程'],['上次更新',elapsed(it.t.lastEventAt,Date.now())+(it.t.stale===true?'（超過 6 小時沒動）':'')],['上一輪結果','看卡上回報']]){
          const d=node('div'); d.append(node('dt','',k),node('dd','',v)); meta.append(d);}
        const actions=node('div','task-schedule-actions');
        const detail=node('div','task-schedule-detail');
        detail.hidden=!schedOpen.has(key);
        detail.append(node('p','','看板狀態：'+(labels[it.t.status]||it.t.status)+'｜上次更新：'+elapsed(it.t.lastEventAt,Date.now())+(it.t.stale===true?'｜超過 6 小時沒動':'')+'｜移除只取消排程身分，歷史保留'));
        const toggle=button(detail.hidden?'展開詳情':'收合詳情',()=>{
          detail.hidden=!detail.hidden;
          if(detail.hidden)schedOpen.delete(key);else schedOpen.add(key);
          toggle.textContent=detail.hidden?'展開詳情':'收合詳情';
          toggle.setAttribute('aria-expanded',String(!detail.hidden));},'task-schedule-toggle');
        toggle.setAttribute('aria-expanded',String(!detail.hidden));
        actions.append(toggle,
          button('看卡 #'+it.sid,e=>showDetail(it.t.id,e.currentTarget),'task-schedule-link'),
          button('移除排程',()=>confirmRemove(it.t),'task-schedule-remove'));
        el.append(top,meta,detail,actions);
        schedList.append(el);
      }
    }
    section.append(summary,trial,idle,schedule,toolbar,status,tabs,board,legend,dialog);
    el.replaceChildren(section);
    // 總指揮席位區 (看板 #38) sits above the board; it reads its own endpoints.
    const disposeCommander = window.HubCommander ? window.HubCommander.mount(el) : null;

    // #881: schedule removal PATCHes through api() so the board 401 path stays
    // the single unified drafts.clear() route (#70), not a third copy.
    function apiPatch(path, body) {
      return api(path, body, {method:'PATCH', forbidden:'這個帳號沒有移除排程的權限。'});
    }

    async function api(path='', body, opts={}) {
      const response=await fetch(endpoint+path,{
        method:opts.method || (body ? 'POST' : 'GET'), credentials:'same-origin',cache:'no-store',signal:controller.signal,
        ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
      });
      const data=await response.json().catch(()=>null);
      if(response.status===401) drafts.clear();
      else if(response.status===403 && !body && path==='') { closeTask(); drafts.forbidden('tasks'); }
      if(!response.ok || data?.success!==true) {
        const errorCode=data?.code || data?.error?.code || data?.error, why=assigneeError(errorCode, data?.detail);
        if(why) throw new Error(why);
        if(/^DESK_/.test(errorCode) && data?.detail?.hint) throw new Error(data.detail.hint);
        throw new Error(errors[errorCode] || (response.status===401?'登入已過期。':response.status===403?(opts.forbidden||'這個帳號沒有權限。'):body?'目前無法儲存變更。':'目前讀不到任務。'));
      }
      return data;
    }

    // #243: upload HubPhoto-prepared JPEGs as task attachments, one by one.
    // Already-uploaded photos are consumed so a failure retry ("重新傳送")
    // never duplicates them; the rest stay selected with the draft text.
    async function uploadPhotos(id, photo) {
      if (photo.processing()) throw new Error('照片還在處理中，處理好再送出。');
      const ready = photo.ready();
      let sent = 0;
      try {
        for (const item of ready) {
          const response = await fetch(endpoint + '/' + encodeURIComponent(id) +
            '/attachments?filename=' + encodeURIComponent(item.name), {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
            headers: { 'Content-Type': 'image/jpeg' }, body: item.blob
          });
          const data = await response.json().catch(() => null);
          if(response.status===401) drafts.clear();
          if (!response.ok || data?.success !== true) {
            const errorCode = data?.code || data?.error?.code || data?.error;
            throw new Error(errors[errorCode] || '照片上傳失敗，文字和剩下的照片都還在，按原按鈕重新傳送。');
          }
          sent++;
        }
      } finally {
        photo.consume(sent);
      }
      return sent;
    }

    function paint() {
      const activeStatuses=cancelled.checked?[...statuses,['cancelled','已取消']]:statuses;
      if(!activeStatuses.some(([id])=>id===selected)) selected='open';
      const q=search.value.trim().replace(/^#/,'').toLowerCase();
      const f=filter.value;
      const shown=tasks.filter(t=>{ if(isRoutineOpen(t)) return false; // #881 排程卡只在排程區，不重複出現
        if(t.status==='accepted' && Date.now()-t.updatedAt>7*86400000) return false;
        if(t.status==='cancelled' && !cancelled.checked) return false;
        if(q && !String(t.title||'').toLowerCase().includes(q) && !String(t.id).includes(q)) return false;
        return !f || (f==='blocked'?isTrulyStuck(t):f==='scheduled'?isScheduledWait(t):f==='stale'?t.stale===true:f==='dot'?t.coder==='dot':t.claimedBy===f);
      });
      // #881 退回修復：狀態列兩區數字必須是未結案數且加總=未結案總數；
      // shown 含近 7 天已結案且受搜尋/篩選影響，只能另列為看板顯示數。
      const schedN=tasks.filter(isRoutineOpen).length, openN=tasks.filter(t=>!['accepted','cancelled'].includes(t.status)).length;
      const oneOpenN=openN-schedN;
      const acceptedShown=shown.filter(t=>t.status==='accepted').length;
      status.textContent='一次性未結案 '+oneOpenN+' 件｜排程任務 '+schedN+' 件｜未結案共 '+openN+' 件｜看板顯示 '+shown.length+' 件'+(acceptedShown?'（含近 7 天已結案 '+acceptedShown+' 件）':'');
      paintIdle();
      paintSchedule();
      const cols=document.createDocumentFragment(), tabItems=document.createDocumentFragment();
      for(const [i,[id,label]] of activeStatuses.entries()){
        const list=shown.filter(t=>colOf(t)===id);
        const stuck=list.filter(isTrulyStuck).length, scheduled=list.filter(isScheduledWait).length;
        const col=node('section','task-board-column');
        col.dataset.status=id;
        col.classList.toggle('mobile-current',id===selected);
        const h=node('h2','task-board-label',i<7?(i+1)+'. '+label:label);
        h.id='task-status-'+id;
        const counts = node('span','task-board-count');
        counts.append(node('span','',list.length+' 件'));
        if (stuck) counts.append(node('span','task-blocked-count','真的卡住 '+stuck+' 件'));
        if (scheduled) counts.append(node('span','task-blocked-count','排好時間在等 '+scheduled+' 件'));
        h.append(counts);
        col.setAttribute('aria-labelledby',h.id);
        col.append(h,node('p','task-board-meta',actors[i] || ''));
        const visible=(id==='accepted'||id==='cancelled')?list.slice(0,10):list;
        for(const t of visible) col.append(card(t,showDetail));
        if(visible.length<list.length) col.append(node('p','task-board-empty','只顯示最近 10 件，共 '+list.length+' 件，搜尋可找舊卡'));
        if(!list.length) col.append(node('p','task-board-empty','目前沒有任務'));
        cols.append(col);
        const tab=button(label+' '+list.length,e=>{
          selected=id;
          for(const b of tabs.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b===e.currentTarget));
          for(const c of board.children) c.classList.toggle('mobile-current',c.dataset.status===id);
        },'task-mobile-tab');
        tab.setAttribute('aria-pressed',String(id===selected));
        tabItems.append(tab);
      }
      board.replaceChildren(cols);
      tabs.replaceChildren(tabItems);
    }
    for(const [control,event] of [[search,'input'],[filter,'change'],[cancelled,'change']]) control.addEventListener(event,paint);
    async function reload() {
      const [data]=await Promise.all([api(),window.HubIdle?window.HubIdle.load(controller.signal):null]);
      if(!Array.isArray(data.tasks)) throw new Error('目前讀不到任務。');
      if(controller.signal.aborted) return;
      me=data.me||null; drafts.verify(data.me, 'tasks');
      tasks=data.tasks;
      const helpers=data.deputies?.active ? data.deputies.muses : [];
      trial.hidden=!helpers.length;
      trial.textContent=helpers.length ? '副指揮試行中：'+helpers.map(id=>person(id,'')).join('、')+' 也可以派工和驗收'+(data.deputies.community?'，'+person(data.deputies.community,'')+' 只核對社群的卡':'')+
        (data.deputies.days && !data.deputies.firstActAt ? '。從副指揮第一次動手起算 '+data.deputies.days+' 天。' : '，到 '+time.format(data.deputies.until)+' 為止。') : '';
      paint();
    }

    function shell(title, target) {
      if(!dialog.open){ opener=target;
        let scroller=null;
        for(let el=target && target.parentElement; el; el=el.parentElement){
          if(el.scrollHeight>el.clientHeight && el.clientHeight>0){ scroller=el; break; } }
        openerScroll={ scroller, top: scroller?scroller.scrollTop:0,
          x: window.scrollX||0, y: window.scrollY||0 };
      }
      const head=node('div','task-drawer-heading'), h=node('h2','',title), close=button('關閉',()=>dialog.close());
      h.id='task-drawer-title';
      dialog.setAttribute('aria-labelledby',h.id);
      head.append(h,close);
      const body=node('div','task-drawer-body');
      dialog.replaceChildren(head,body);
      if(!dialog.open) dialog.showModal();
      close.focus();
      return body;
    }

    function field(form,label,key,{multiline=false,required=false,values=[],value=''}={}) {
      const wrapper=node('label','task-field',label), input=node(values.length?'select':multiline?'textarea':'input');
      input.name=key;
      input.required=required;
      if(values.length) for(const [id,text] of values) {const o=node('option','',text);o.value=id;input.append(o);}
      input.value=value;
      if(multiline) {input.rows=3;input.maxLength=8192;}
      wrapper.append(input);
      form.append(wrapper);
      return input;
    }

    function formAction(form,title,action) {
      const warning=node('p','task-form-error');
      warning.setAttribute('role','alert');
      const submit=node('button','btn is-primary',title);
      submit.type='submit';
      form.append(warning,submit);
      form.addEventListener('submit', async e=>{
        e.preventDefault();
        if(submit.disabled) return;
        submit.disabled=true;
        warning.textContent='';
        try { await action(); } catch(error) {if(!controller.signal.aborted) warning.textContent=error.message;}
        finally {submit.disabled=false;}
      });
      return warning;
    }

    function openCreate(e) {
      const body=shell('新增任務',e.currentTarget), form=node('form','task-form');
      const title=field(form,'標題','title',{required:true});
      const req=field(form,'需求','requirements',{multiline:true,required:true});
      const acc=field(form,'完成條件','acceptance',{multiline:true,required:true});
      for(const [input,key] of [[title,'title'],[req,'requirements'],[acc,'acceptance']]){
        input.id='task-create-'+key;
        drafts.bind(input,'task-create-'+key);
      }
      const repo=field(form,'程式庫（選填）','repo');
      const kind=field(form,'類型','kind',{values:Object.entries(kinds),value:'code'});
      const priority=field(form,'優先順序','priority',{values:priorities.map(p=>[p,p]),value:'P2'});
      // #243 E2E: chosen photos survive closing/reopening the create drawer,
      // like the text draft; cleared only after a successful create+upload.
      if(!createPhoto) createPhoto=window.HubPhoto.create({maxBytes:2*1024*1024,maxCount:10});
      const photo=createPhoto;
      photo.bindPaste(req); photo.bindPaste(acc);
      form.append(photo.el);
      let createdId=createCreatedId; // photo retry must not create a second card
      let assignNotice='';
      formAction(form,'建立任務',async()=>{
        if(!createdId){
          const payload={title:title.value.trim(),requirements:req.value.trim(),acceptance:acc.value.trim(),repo:repo.value.trim()||undefined,kind:kind.value,priority:priority.value};
          if(!payload.title||!payload.requirements||!payload.acceptance) throw new Error('請填標題、需求和完成條件。');
          const data=await api('',payload);
          createdId=data.task?.id; createCreatedId=createdId; assignNotice=data.task?.assignNotice||'';
          if(photo.ready().length && !Number.isSafeInteger(createdId)) throw new Error('任務已建立，但讀不到卡號，照片還在上面，請到卡片裡加照片。');
        }
        if(photo.ready().length) await uploadPhotos(createdId,photo);
        photo.clear(); createCreatedId=null;
        for(const key of ['title','requirements','acceptance']) drafts.set('task-create-'+key,'');
        dialog.close(); await reload().catch(error=>{status.textContent=error.message;});
        if(assignNotice) status.textContent='任務已建立。提醒：'+assignNotice;
      });
      body.append(form);
      title.focus();
    }

    async function showDetail(id,target,readOnly=false) {
      const seq=++detailSeq, body=shell('任務 #'+id,target);
      fromChat=readOnly;
      body.append(node('p','','正在讀取任務…'));
      try {
        const data=await api('/'+encodeURIComponent(id));
        if(seq!==detailSeq || controller.signal.aborted || !dialog.open) return;
        if(!data.task) throw new Error('找不到這件任務。');
        const h2=dialog.querySelector('h2'); h2.replaceChildren(); window.HubLinkify.linkify(h2,'#'+id+' '+data.task.title);
        body.replaceChildren();
        const t=data.task;
        body.append(card(t));
        const duplicate=body.querySelector('h3');
        if(duplicate) duplicate.remove();
        // #83 摘要列：狀態／coder／reviewer／waitingFor 一眼看清（唯讀彈窗也一樣）。
        const events=Array.isArray(data.events)?data.events:[];
        const last=events[events.length-1];
        body.append(node('p','task-detail-meta',
          '狀態：'+(labels[t.status]||'未確認')+
          (t.kind==='code'
            ? '｜寫：'+person(t.coder,'未指定')+'｜審：'+person(t.reviewer,'未指定')
            : '｜執行：'+person(t.claimedBy,'未指定')+'｜核對：'+person(t.reviewer,'未指定'))+
          (t.waitingFor&&!['accepted','cancelled'].includes(t.status)
            ?'｜等：'+(t.waitingLabel||person(t.waitingFor,'未確認')):'')+
          (last?'｜最近事件：'+person(last.actor,'未確認')+' '+
            excerpt(last.note||labels[last.toStatus??last.to_status]||'狀態變更'):'') ));
        for(const [label,value] of [['需求',t.requirements],['完成條件',t.acceptance],['程式庫',t.repo],['合併版本',t.mergeSha],['驗證證據',t.evidence]]){
          if (typeof value === 'string' && value.trim()) body.append(node('h3','',label),window.HubLinkify.paragraph('task-multiline',value));
        }
        const every=(Array.isArray(data.attachments)?data.attachments:[]).filter(a=>Number.isSafeInteger(a.id));
        const attachments=every.filter(a=>a.mime!==VIDEO), clips=every.filter(a=>a.mime===VIDEO);
        const hrefOf=a=>endpoint+'/'+encodeURIComponent(id)+'/attachments/'+encodeURIComponent(a.id);
        if(clips.length || data.clearedVideos>0) body.append(videoSection(clips,attachments,events,hrefOf,data.clearedVideos));
        body.append(node('h3','','附件截圖'+(attachments.length?'（'+attachments.length+' 張）':'')));
        if(attachments.length){
          const grid=node('div','task-attachments');
          for(const attachment of attachments){
            const href=hrefOf(attachment);
            const link=node('a','task-attachment');
            link.href=href; link.target='_blank'; link.rel='noopener noreferrer';
            link.title='點開看大圖：'+(attachment.filename||'附件');
            const img=node('img');
            img.src=href; img.alt=attachment.filename||'任務附件截圖'; img.loading='lazy';
            link.append(img,node('span','',attachment.filename||'附件'));
            grid.append(link);
          }
          body.append(grid);
        } else body.append(node('p','task-board-meta','目前沒有截圖。'));
        if(!readOnly&&!['accepted','cancelled'].includes(t.status)){
          const uploadForm=node('form','task-form');
          const uploadPhoto=window.HubPhoto.create({maxBytes:2*1024*1024,maxCount:10});
          uploadForm.append(node('p','task-board-meta','加照片到這張卡（自動轉 JPEG、單張最多 2 MB）'),uploadPhoto.el);
          formAction(uploadForm,'上傳照片',async()=>{
            if(!uploadPhoto.ready().length) throw new Error('請先選照片，或看照片旁邊的說明。');
            await uploadPhotos(id,uploadPhoto);
            if(dialog.open && seq===detailSeq) await showDetail(id,opener);
          });
          body.append(uploadForm);
        }
        body.append(node('h3','','任務紀錄'));
        const history=node('ol','task-history');
        for(const ev of Array.isArray(data.events)?data.events:[]){
          const from=ev.fromStatus ?? ev.from_status, to=ev.toStatus ?? ev.to_status;
          const note=ev.kind==='comment'||ev.kind==='note'||ev.eventType==='note'||(from!=null&&from===to);
          const line=node('li',note?'is-comment':'');
          const ts=typeof ev.at==='number'?ev.at:Date.parse(ev.at);
          line.append(node('strong','',(note?'進度備註':'狀態變更')+'・'+person(ev.actor,'未確認')));
          if (Number.isSafeInteger(ev.id)) {
            const evBtn = button('留言 #' + ev.id, e => copyQuote(
              '📌 看板 #' + id + ' 留言 #' + ev.id + ': ' + excerpt(ev.note || ''), e.currentTarget), 'task-quote-id');
            evBtn.title = '複製引用（看板 #' + id + ' 留言 #' + ev.id + '），貼給 Claude 就能查這則';
            evBtn.setAttribute('aria-label', evBtn.title);
            line.append(evBtn);
          }
          line.append(node('p','task-board-meta',Number.isFinite(ts)?time.format(ts)+'（台北時間）':'時間未確認'));
          if(!note && to) line.append(node('p','',(from?labels[from]+' → ':'')+(labels[to]||'未確認')));
          if(ev.note) line.append(window.HubLinkify.paragraph('task-multiline',ev.note));
          history.append(line);
        }
        if(!history.childElementCount) history.append(node('li','','目前沒有紀錄'));
        body.append(history);

        const form=node('form','task-form');
        const note=field(form,'新增進度備註（可只加照片）','note',{multiline:true});
        note.id='task-note-'+id;
        drafts.bind(note,'task-note-'+id);
        const notePhoto=window.HubPhoto.create({maxBytes:2*1024*1024,maxCount:10});
        notePhoto.bindPaste(note);
        form.append(notePhoto.el);
        let notePosted=false; // photo retry must not post the note twice
        formAction(form,'儲存備註',async()=>{
          if(!notePosted){
            if(!note.value.trim() && !notePhoto.ready().length) throw new Error('請輸入備註或選照片。');
            if(note.value.trim()) await api('/'+encodeURIComponent(id)+'/note',{note:note.value.trim()});
            notePosted=true;
          }
          if(notePhoto.ready().length) await uploadPhotos(id,notePhoto);
          drafts.set('task-note-'+id,'');
          await reload().catch(error=>{status.textContent=error.message;});
          if(dialog.open && seq===detailSeq) await showDetail(id,opener);
        });
        if(!readOnly&&!['accepted','cancelled'].includes(t.status)) body.append(form);

        const actions=node('div','task-actions');
        const action=(label,to,{reason=false,confirm=false}={})=>button(label,()=>{
          const box=node('form','task-form task-transition'), title=node('h3','',label);
          box.append(title);
          if(confirm) box.append(node('p','','確定要取消這件任務嗎？'));
          const reasonInput=reason?field(box,'原因','note',{multiline:true,required:true}):null;
          if(reasonInput){reasonInput.id='task-reason-'+id+'-'+to;
            drafts.bind(reasonInput,'task-reason-'+id+'-'+to);}
          box.append(button('返回',()=>box.remove()));
          formAction(box,confirm?'確定取消':'確認變更',async()=>{
            const note=reasonInput?.value.trim();
            if(reason && !note) throw new Error('請填寫原因。');
            await api('/'+encodeURIComponent(id)+'/transition',{to,...(note?{note}:{})});
            if(reason) drafts.set('task-reason-'+id+'-'+to,'');
            await reload().catch(error=>{status.textContent=error.message;});
            if(dialog.open && seq===detailSeq) await showDetail(id,opener);
          });
          body.querySelector('.task-transition')?.remove();
          body.append(box);
          (reasonInput || box.querySelector('button')).focus();
        });
        if(t.status==='awaiting_acceptance') actions.append(action('驗收結案','accepted'),action('退回驗證中補證據','verifying',{reason:true}),action('退回','reopened',{reason:true}));
        if(t.status==='blocked' && t.blockedFrom && labels[t.blockedFrom]) actions.append(action('解除卡住',t.blockedFrom));
        if(!['accepted','cancelled'].includes(t.status)) actions.append(action('取消任務','cancelled',{confirm:true}));
        if(!readOnly&&actions.childElementCount) body.append(actions);
      } catch(error) {
        if(seq!==detailSeq || controller.signal.aborted) return;
        // 看板 #1341: 卡不存在時改查編號種類，顯示說明而不是只寫找不到任務。
        if(error.message==='找不到這件任務。'){ await showRef(id, body, seq); return; }
        body.replaceChildren(node('p','task-form-error',error.message));
      }
    }
    const refStatus={queued:'排隊中',running:'處理中',done:'已處理完',refused:'已拒絕',failed:'失敗',
      seen:'已讀',unseen:'未讀'};
    async function showRef(id, body, seq) {
      let data=null;
      try {
        const response=await fetch('/api/aihankapps/hub/ref/'+encodeURIComponent(id),
          {credentials:'same-origin',cache:'no-store',signal:controller.signal});
        data=await response.json().catch(()=>null);
        if(!response.ok || data?.success!==true) data=null;
      } catch(_) { data=null; }
      if(seq!==detailSeq || controller.signal.aborted || !dialog.open) return;
      const box=node('div','task-ref-note');
      box.setAttribute('role','status');
      const back=button('返回原訊息',()=>dialog.close(),'btn');
      if(!data || !data.found || !data.ref){
        box.append(node('p','', '找不到 '+id+'，可能打錯或已刪除。'), back);
        body.replaceChildren(box); back.focus(); return;
      }
      const describe=r=>{
        if(r.kind==='command') return id+' 是內部指令，不是任務卡。內容：'+(r.summary||r.verb||'內部指令')+
          '；狀態：'+(refStatus[r.status]||r.status||'未確認')+
          (r.to?'；送給：'+person(r.to,r.to):'')+
          (r.createdAt?'；時間：'+time.format(r.createdAt):'')+'。';
        if(r.kind==='message') return id+' 是'+(r.label||'訊息')+'，不是任務卡。狀態：'+
          (refStatus[r.status]||r.status||'未確認')+
          (r.createdAt?'；時間：'+time.format(r.createdAt):'')+'。';
        return id+' 是看板卡「'+(r.title||'')+'」，狀態：'+(labels[r.status]||r.status||'未確認')+'。';
      };
      box.append(node('p','',describe(data.ref)));
      for(const extra of Array.isArray(data.also)?data.also:[])
        box.append(node('p','task-board-meta','同一個編號也是：'+describe(extra)));
      const related=data.ref.relatedCard;
      if(Number.isSafeInteger(related) && related>0 && data.ref.kind!=='task'){
        box.append(button('相關：看板卡 '+related,()=>showDetail(related,opener,true),'btn'));
      }
      box.append(back);
      body.replaceChildren(box);
      back.focus();
    }
    reload().catch(error=>{if(!controller.signal.aborted) status.textContent=error.message;});
    // #83 對話框引用任務卡：重用同一任務卡視窗、唯讀呈現（不新增寫入操作，
    // 權限照既有 GET /tasks/:id，未授權讀不到內容）。
    const openTask=(id,target)=>{ if(Number.isSafeInteger(id)&&id>0) showDetail(id,target,true); };
    window.HubTasks.openTask=openTask;
    // 從警示或通知的「看板 #N」連結進來（#tasks-N）：直接打開那張卡，和在看板上點它一樣。
    // 關掉後網址回到 #tasks，重新整理不會再跳出來；瀏覽器返回仍回到原本那一頁。
    if(Number.isSafeInteger(linkedId)&&linkedId>0){
      dialog.addEventListener('close',()=>{
        if(!controller.signal.aborted&&window.location.hash==='#tasks-'+linkedId) window.history.replaceState(window.history.state,'','#tasks');
      });
      showDetail(linkedId);
    }
    window.HubTasks.isTaskOpen=()=>dialog.open;
    window.HubTasks.closeTask=closeTask;
    window.HubTasks.closeChatTask=closeChatTask;
    // 新增任務選的照片，視窗關掉還留著（#243）；中樞改版要重新整理前先問這裡，有照片就等。
    window.HubTasks.taskById=id=>tasks.find(t=>t.id===id)||null;
    window.HubTasks.hasPhotos=()=>!!createPhoto&&(createPhoto.processing()||createPhoto.ready().length>0||createPhoto.failed().length>0);
    return ()=>{controller.abort();if(offClear) offClear();if(disposeCommander) disposeCommander();closeTask();
      if(window.HubTasks.openTask===openTask){delete window.HubTasks.openTask;delete window.HubTasks.isTaskOpen;delete window.HubTasks.closeTask;delete window.HubTasks.closeChatTask;delete window.HubTasks.hasPhotos;delete window.HubTasks.taskById;}};
  }

  window.HubTasks={mount};
})();
