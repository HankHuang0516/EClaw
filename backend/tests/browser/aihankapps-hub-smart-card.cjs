'use strict';
/* 看板卡 1423 智慧卡浮窗隔離 E2E：假回報＋假 smartCards，不連正式站。
 *   node tests/browser/aihankapps-hub-smart-card.cjs [截圖輸出資料夾]
 * 驗：滑過約150ms預覽→移入浮窗不消失→點固定→滾輪只捲浮窗背景不動→
 * 切另一卡→無資料/無權限/逾時三態→Esc關閉回焦點→鍵盤 focus/Enter；
 * 360/390/1280＋分割寬度＋大字型；一般數字不誤連；console/pageerror 0。
 * 看板卡 1424：語音/影片卡內播放拖曳、貼文平台 Demo、程式卡 PR/CI/測試/UI 前後圖。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const HUB_DIR = path.join(__dirname, '..', '..', 'aihankapps-hub');
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

const BODY = [
  '【每小時回報】14:52｜在職總指揮：muse-11',
  'Hank 交代事項：',
  '- 示範任務甲（看板卡 9001）已完成，共 123 件，一般數字 456 不連動，長文明細可捲動。',
  '- 語音示範乙 尚未提供成品。',
  '- 私密示範丙 內容不顯示。',
  '- 逾時示範丁 即時狀態讀不到。',
  '- 語音成品戊 可直接播放。',
  '- 影片成品己 可直接播放。',
  '- 貼文成品庚 預覽完整。',
  '- 貼文成品壬 預覽完整。',
  '- 貼文成品癸 預覽完整。',
  '- 程式成品辛 證據齊全。',
  '要問 Hank：',
  '- 招募文示範 可以發嗎？',
].join('\n');
const longDetail = Array.from({ length: 24 }, (_, i) =>
  `明細第 ${i + 1} 行：這是隔離假回報的長文，用來驗證固定後滾輪只捲浮窗、背景不動。`).join('\n');
function card(keyword, type, extra) {
  const start = BODY.indexOf(keyword);
  return {
    cardId: 'fake-' + keyword, matterId: 'm-' + keyword, type, keyword,
    reference: { keyword, occurrence: 1, start, end: start + keyword.length },
    entity: { kind: 'board-task', sourceId: 9001, verified: true },
    snapshot: { at: Date.now(), version: 'fake-v1' },
    owner: 'muse-40', reviewer: 'muse-12',
    doneThisHour: '假回報完成事項',
    // 伺服器真正格式（aihankapps-hub-smart-cards.js 檢查規則）：
    // judgement 是帶非空 reason 的物件，evidence 是 kind/id 物件。
    judgement: { reason: '假回報判定原因', verdict: '通過', unexplained: 0,
      negativeCases: ['假反例一'], unknownField: '不應顯示的未知欄位' },
    remaining: '假回報剩餘問題', nextStep: '假回報下一步',
    needsHankDecision: false,
    evidence: [{ kind: 'board-task', id: 9001 },
      { kind: 'attachment', id: 12345, taskId: 9001, version: 'fake-v1' }],
    permission: { scope: 'hub', state: 'ok' },
    payload: { title: keyword + '（假資料）', status: '驗證中' },
    currentState: { fetchedAt: Date.now(), status: 'verifying', source: 'fake' },
    ...extra,
  };
}
const A = (id, sha) => ({ attachmentId: id, taskId: 9001, version: 'fake-v1', sha256: sha });
const REPORT = {
  id: null, author: 'muse-11', body: BODY,
  createdAt: Date.now(), updatedAt: Date.now(), source: 'field',
  reportId: 'fake-hourly-1423',
  smartCards: {
    schema: 'hourly-report-smart-cards/v1', reportId: 'fake-hourly-1423',
    body: BODY, matters: [],
    items: [
      card('看板卡 9001', 'task', { doneThisHour: longDetail }),
      card('語音示範乙', 'voice', {
        permission: { scope: 'hub', state: 'no-data' },
        payload: { title: '語音示範乙（假資料）' },
      }),
      card('私密示範丙', 'task', {
        permission: { scope: 'hank-only', state: 'no-permission' },
        payload: {}, doneThisHour: '', judgement: '', remaining: '', nextStep: '',
        evidence: [], currentState: null,
      }),
      card('逾時示範丁', 'task', {
        currentState: { fetchedAt: null, status: 'unknown', source: null, reason: 'timeout' },
      }),
      card('招募文示範', 'decision', {
        needsHankDecision: true,
        entity: { kind: 'decision', sourceId: 7001, verified: true },
        currentState: { fetchedAt: Date.now(), status: 'open', version: 424242, source: 'fake' },
        payload: { title: '招募文示範（假資料）', decisionId: 7001,
          question: '招募文示範可以發嗎？', background: '假背景：素材已備齊。',
          recommendation: '建議 B，先等核對。', options: ['A 可以發', 'B 先不要'] },
      }),
      card('語音成品戊', 'voice', {
        entity: { kind: 'attachment', sourceId: 2001, taskId: 9001, verified: true },
        payload: { title: '語音成品戊（假資料）', attachmentId: 2001, taskId: 9001,
          durationSec: 1, transcript: '假逐字稿內容', listened: false, version: 'fake-v1' },
      }),
      card('影片成品己', 'video', {
        entity: { kind: 'attachment', sourceId: 2002, taskId: 9001, verified: true },
        payload: { title: '影片成品己（假資料）', attachmentId: 2002, taskId: 9001,
          durationSec: 1, version: 'fake-v1', subtitles: '假字幕第一句',
          cover: A(2003, 'fake-sha-cover'), caption: A(2004, 'fake-sha-caption') },
      }),
      card('貼文成品庚', 'post', {
        payload: { title: '貼文成品庚（假資料）', platform: 'Instagram',
          account: '@fake-account', status: '待審', version: 'fake-v1',
          copy: '假貼文完整文案第一行\n完整文案第二行結尾', cover: A(2003, 'fake-sha-cover'),
          media: [{ ...A(2003, 'fake-sha-cover'), kind: 'image' },
            { ...A(2002, 'fake-sha-video'), kind: 'video' }] },
      }),
      card('貼文成品壬', 'post', {
        payload: { title: '貼文成品壬（假資料）', platform: 'Threads',
          account: '@fake-threads', status: '待審', version: 'fake-v1',
          copy: '假 Threads 完整文案第一行\n完整文案第二行結尾',
          media: [{ ...A(2003, 'fake-sha-cover'), kind: 'image' }] },
      }),
      card('貼文成品癸', 'post', {
        payload: { title: '貼文成品癸（假資料）', platform: 'Facebook',
          account: '假粉專', status: '已核准', version: 'fake-v1',
          copy: '假 Facebook 完整文案第一行\n完整文案第二行結尾',
          media: [{ ...A(2005, 'fake-sha-fb'), kind: 'image' }] },
      }),
      card('程式成品辛', 'task', {
        payload: { title: '程式成品辛（假資料）', status: '驗證中',
          pr: { url: 'https://example.invalid/pr/1', label: '開啟 PR ↗',
            diffSummary: '假差異摘要：2 檔' },
          ci: { status: '全綠', detail: '8/8' },
          testOutput: 'fake tests 3/3 PASS exit 0',
          screenshot: A(2003, 'fake-sha-shot'),
          before: A(2003, 'fake-sha-before'), after: A(2005, 'fake-sha-after'),
          uiFormal: false },
      }),
    ],
  },
};

function serve() {
  const harness = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<link rel="stylesheet" href="/hub-commander.css">
<style>body{margin:0;font-family:-apple-system,"Microsoft JhengHei",sans-serif;background:#f2efe9}
#app{max-width:900px;margin:0 auto} .commander-after{height:100dvh !important}</style></head>
<body><div id="app"></div><script>
window.HubDrafts={bind(){},get(){return ''},set(){},clear(){},forbidden(){},onClear(){return null}};
window.HubPhoto={create(){const el=document.createElement('div');return{el,bindPaste(){},
  ready(){return[]},failed(){return[]},processing(){return false}};}};
const REPORT=${JSON.stringify(REPORT)};
window.__nextReport=JSON.parse(sessionStorage.getItem('nextReport')||'null');
window.__decisionPosts=[]; window.__decisionMode='ok';
window.__decisionGetMode='ok'; window.__decisionGet=null;
window.fetch=async (url,opts)=>{
  const u=String(url); let data={success:true};
  if(u.includes('/decisions/7001/reply')) {
    window.__decisionPosts.push(JSON.parse(opts.body));
    if(window.__decisionMode==='fail') return {ok:false,status:503,json:async()=>({success:false,error:'DECISION_UNAVAILABLE'})};
    if(window.__decisionMode==='conflict') return {ok:false,status:409,json:async()=>({success:false,error:'DECISION_VERSION_CONFLICT',decision:{id:7001,status:'open',version:434343,question:'招募文示範可以發嗎？（更新版）',options:'A 可以發（新版）／C 改天再發',answer:null}})};
    return {ok:true,status:200,json:async()=>({success:true,decision:{id:7001,status:'decided',state:'answered',version:444444,answer:JSON.parse(opts.body).answer,answeredAt:Date.now()}})};
  }
  if(u.includes('/decisions/7001')) {
    if(window.__decisionGetMode==='fail') return {ok:false,status:503,json:async()=>({success:false,error:'DECISION_UNAVAILABLE'})};
    if(window.__decisionGetMode==='badversion') return {ok:true,status:200,json:async()=>({success:true,decision:{id:7001,status:'open',state:'pending',version:null,question:'招募文示範可以發嗎？',options:'A 可以發／B 先不要',answer:null}})};
    data={success:true,decision:window.__decisionGet||{id:7001,status:'open',state:'pending',version:424242,question:'招募文示範可以發嗎？',options:'A 可以發／B 先不要',answer:null}};
  } else if(u.includes('/commander/hourly')) data={success:true,report:window.__nextReport||REPORT,me:'hank',holder:'muse-11'};
  else if(u.includes('/commander/chat')) data={success:true,messages:[],me:'hank',holder:'muse-11',seq:0};
  else if(u.endsWith('/seat')) data={success:true,seat:{holder:'muse-11',since:Date.now(),by:'muse-11',history:[],commandsEnabled:true}};
  else if(u.includes('/commands')) data={success:true,commands:[]};
  return {ok:true,status:200,json:async()=>data};
};
</script><script src="/hub-commander.js"></script>
<script>window.HubCommander.mount(document.getElementById('app'));</script>
</body></html>`;
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(harness); return; }
    const att = p.match(/\/tasks\/9001\/attachments\/(\d+)$/);
    if (att && att[1] === '2099') { res.writeHead(404); res.end(); return; }
    if (att) {
      const media = {
        2001: ['audio/mpeg', Buffer.from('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', 'base64')],
        2002: ['video/mp4', Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAt10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAADwAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAIAAABAAAAAAJVbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACAG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAcBzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAA8ABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAM/+EAGWdkAAys2UFB+wEQAAADABAAAAMBQPFCmWABAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAHGgAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAoAAAQAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAABgY3R0cwAAAAAAAAAKAAAAAQAACAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAAQAACAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAoAAAABAAAAPHN0c3oAAAAAAAAAAAAAAAoAAAL4AAAAEQAAAA4AAAAOAAAADgAAABcAAAAQAAAADgAAAA4AAAAXAAAAFHN0Y28AAAAAAAAAAQAAA+MAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYzLjE2LjEwMAAAAAhmcmVlAAADlW1kYXQAAAKuBgX//6rcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9NiBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MTAgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAABCZYiEABH//ufj/AppNc8R5dkBCV1tdyoujXh1cYhTyC6Mxkf19QAF7xKsX1bfTg8l/gUUAABCgiEzWymSzeLCSczhAAAADUGaJGxBD/6qVQAAHLAAAAAKQZ5CeId/AAA34QAAAAoBnmF0Q38AAFBAAAAACgGeY2pDfwAAUEEAAAATQZpoSahBaJlMCHf//qmWAABvwQAAAAxBnoZFESw7/wAAN+EAAAAKAZ6ldEN/AABQQQAAAAoBnqdqQ38AAFBAAAAAE0GaqUmoQWyZTAhv//6nhAAA3oA=', 'base64')],
        2004: ['text/vtt', Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\n假字幕第一句\n')],
      };
      const [type, buf] = media[att[1]]
        || ['image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAADwCAIAAAD+Tyo8AAAACXBIWXMAAAABAAAAAQBPJcTWAAAC0klEQVR4nO3TQQkAIADAQAX7pzCn2MGPDO4S7LN59gCi1u8A4J2BIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEXCNEFYH0oCZ4AAAAASUVORK5CYII=', 'base64')];
      res.writeHead(200, { 'content-type': type, 'content-length': buf.length,
        'accept-ranges': 'bytes' });
      res.end(buf); return;
    }
    const file = path.join(HUB_DIR, p.slice(1));
    if (!file.startsWith(HUB_DIR + path.sep)) { res.writeHead(404); res.end(); return; }
    try {
      const b = fs.readFileSync(file);
      res.writeHead(200, { 'content-type': p.endsWith('.css') ? 'text/css' : 'text/javascript' });
      res.end(b);
    } catch { res.writeHead(404); res.end(); }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
async function shot(page, name) {
  if (OUT) await page.screenshot({ path: path.join(OUT, name + '.png') });
}

async function openPage(browser, base, viewport, opts) {
  const context = await browser.newContext({
    viewport, locale: 'zh-TW', timezoneId: 'Asia/Taipei',
    colorScheme: (opts && opts.colorScheme) || 'light',
    isMobile: viewport.width <= 540, hasTouch: viewport.width <= 540,
  });
  const page = await context.newPage();
  if (opts && opts.clock) await page.clock.install({ time: Date.now() });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('.commander-hourly-toggle');
  await page.click('.commander-hourly-toggle');
  await page.waitForSelector('.commander-smart-kw');
  if (opts && opts.largeFont) {
    await page.addStyleTag({ content: '.commander-hourly{font-size:20px;line-height:1.9}' });
  }
  return { context, page, errors };
}

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    // ---- 1280 全流程 ----
    {
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      const kws = page.locator('.commander-smart-kw');
      check('1280 關鍵字數=11（一般數字 123/456 不誤連）', await kws.count() === 11,
        'count=' + await kws.count());
      const first = kws.first();
      await first.hover();
      await page.waitForTimeout(80);
      check('1280 滑入 80ms 尚未顯示（約150ms才預覽）',
        await page.locator('.commander-smart-float').isHidden());
      await page.waitForTimeout(220);
      check('1280 滑過預覽顯示', await page.locator('.commander-smart-float').isVisible());
      check('1280 預覽模式字樣',
        (await page.locator('.commander-smart-mode').innerText()).includes('即時預覽'));
      const formalText = await page.locator('.commander-smart-float').innerText();
      check('1280 正式格式 judgement 顯示 reason 與中文標籤、不印物件',
        formalText.includes('假回報判定原因') && formalText.includes('判定：通過')
          && formalText.includes('未解釋：0') && formalText.includes('反例：假反例一')
          && !formalText.includes('[object') && !formalText.includes('不應顯示的未知欄位'),
        formalText.slice(0, 300));
      const evLinks = await page.evaluate(() =>
        [...document.querySelectorAll('.commander-smart-evidence a, .commander-smart-evidence button')]
          .map(el => ({ text: el.textContent.trim(), href: el.getAttribute('href') || '' })));
      check('1280 證據顯示看板卡/附件編號且可點開',
        evLinks.some(l => l.text === '看板卡 9001')
          && evLinks.some(l => l.text === '附件 12345'
            && l.href.includes('/tasks/9001/attachments/12345')),
        JSON.stringify(evLinks));
      await page.evaluate(() => {
        const b = document.querySelector('.commander-smart-body');
        const j = [...b.querySelectorAll('.commander-smart-detail b')]
          .find(el => el.textContent.includes('判定原因'));
        if (j) b.scrollTop += j.getBoundingClientRect().top
          - b.getBoundingClientRect().top - 8;
      });
      await page.waitForTimeout(150);
      await shot(page, '1423-1280-formal');
      await page.evaluate(() => {
        document.querySelector('.commander-smart-body').scrollTop = 0;
      });
      await shot(page, '1423-1280-hover');
      // 移入浮窗不消失
      const box = await page.locator('.commander-smart-float').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 30);
      await page.waitForTimeout(600);
      check('1280 游標移入浮窗不消失', await page.locator('.commander-smart-float').isVisible());
      // 點固定 + 滾輪只捲浮窗
      await first.click();
      check('1280 點固定顯示 📌 已固定',
        (await page.locator('.commander-smart-mode').innerText()).includes('📌 已固定'));
      const before = await page.evaluate(() => ({
        body: document.querySelector('.commander-smart-body').scrollTop,
        hourly: document.querySelector('.commander-hourly-body').scrollTop,
        page: window.scrollY,
      }));
      const fbox = await page.locator('.commander-smart-float').boundingBox();
      await page.mouse.move(fbox.x + fbox.width / 2, fbox.y + fbox.height / 2);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(250);
      const after = await page.evaluate(() => ({
        body: document.querySelector('.commander-smart-body').scrollTop,
        hourly: document.querySelector('.commander-hourly-body').scrollTop,
        page: window.scrollY,
      }));
      check('1280 滾輪捲浮窗長文', after.body > before.body, JSON.stringify({ before, after }));
      check('1280 滾輪背景不動（回報區/主頁捲動不變）',
        after.hourly === before.hourly && after.page === before.page,
        JSON.stringify({ before, after }));
      await shot(page, '1423-1280-pinned');
      // 切另一卡：無資料
      await kws.nth(1).click();
      check('1280 切換到語音卡且無資料明示',
        (await page.locator('.commander-smart-body').innerText()).includes('尚無資料'));
      await shot(page, '1423-1280-no-data');
      // 無權限
      await kws.nth(2).click();
      const permText = await page.locator('.commander-smart-float').innerText();
      check('1280 無權限明示且不露內容',
        permText.includes('無權限') && !permText.includes('假回報完成事項'));
      await shot(page, '1423-1280-no-permission');
      // 逾時
      await kws.nth(3).click();
      check('1280 逾時明示快照非最新',
        (await page.locator('.commander-smart-float').innerText()).includes('不是最新狀態'));
      await shot(page, '1423-1280-timeout');
      // 看板卡 1425：待裁決固定後在卡上作答，確認送出才送
      await kws.nth(10).click();
      await page.waitForTimeout(200);
      const decisionText = await page.locator('.commander-smart-float').innerText();
      check('1280 待裁決顯示問題/背景/建議/選項與確認送出',
        decisionText.includes('A 可以發') && decisionText.includes('假背景')
          && decisionText.includes('建議 B') && decisionText.includes('確認送出'));
      await page.locator('.commander-smart-choice', { hasText: 'B 先不要' }).click();
      await page.locator('.commander-smart-answer-text').fill('等核對完再發');
      check('1280 選選項與填文字都不送出',
        await page.evaluate(() => window.__decisionPosts.length) === 0);
      await shot(page, '1425-1280-answer');
      // 送出失敗保留草稿
      await page.evaluate(() => { window.__decisionMode = 'fail'; });
      await page.locator('.commander-smart-submit').click();
      await page.waitForTimeout(200);
      check('1280 送出失敗保留草稿可再送',
        (await page.locator('.commander-smart-float').innerText()).includes('送出失敗，草稿保留')
          && await page.locator('.commander-smart-answer-text').inputValue() === '等核對完再發');
      // 版本衝突（選項確實不同）：顯示新版問題與新版選項、舊選項清除、
      // 草稿文字保留、未再次確認前禁止送出，不誤裁決
      await page.evaluate(() => { window.__decisionMode = 'conflict'; });
      await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').click();
      await page.waitForTimeout(200);
      const conflictText = await page.locator('.commander-smart-float').innerText();
      check('1280 版本衝突顯示新版問題與不同選項、舊選項不殘留、草稿保留',
        conflictText.includes('更新版') && conflictText.includes('A 可以發（新版）')
          && conflictText.includes('C 改天再發') && !conflictText.includes('B 先不要')
          && await page.locator('.commander-smart-answer-text').inputValue() === '等核對完再發',
        conflictText.slice(0, 300));
      check('1280 版本衝突未再次確認前送出鈕停用且不再送出',
        await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isDisabled()
          && await page.locator('.commander-smart-reconfirm').isVisible()
          && await page.evaluate(() => window.__decisionPosts.length) === 2);
      // 再次確認新版後選新版選項送出
      await page.locator('.commander-smart-reconfirm').click();
      await page.locator('.commander-smart-choice', { hasText: 'C 改天再發' }).click();
      await page.evaluate(() => { window.__decisionMode = 'ok'; });
      await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').click();
      await page.waitForTimeout(200);
      const posts = await page.evaluate(() => window.__decisionPosts);
      check('1280 再次確認新版後以新版選項與新版本送出、已確認收到',
        posts.length === 3 && posts[2].expectedVersion === 434343
          && posts[2].answer.includes('C 改天再發') && !posts[2].answer.includes('B 先不要')
          && posts[2].answer.includes('等核對完再發')
          && (await page.locator('.commander-smart-float').innerText()).includes('已確認收到'),
        JSON.stringify(posts));
      const confirmedGeo = await page.evaluate(() => {
        const f = document.querySelector('.commander-smart-float').getBoundingClientRect();
        const s = document.querySelector('.commander-smart-answer-status').getBoundingClientRect();
        return { top: document.querySelector('.commander-smart-status').textContent,
          receiptVisible: s.top >= f.top && s.bottom <= f.bottom,
          scrollTop: document.querySelector('.commander-smart-body').scrollTop };
      });
      check('1280 送出後頂部狀態同步已確認收到且回執免捲可見',
        confirmedGeo.top === '已確認收到' && confirmedGeo.receiptVisible
          && confirmedGeo.scrollTop === 0, JSON.stringify(confirmedGeo));
      await shot(page, '1425-1280-confirmed');
      // 點同一詞取消固定後離開關閉
      await kws.nth(10).click();
      await page.mouse.move(10, 780);
      await page.waitForTimeout(600);
      check('1280 點同一詞取消固定、離開後關閉',
        await page.locator('.commander-smart-float').isHidden());
      // ---- 看板卡 1424 各類型成品 ----
      const playToEnd = async sel => page.evaluate(async selector => {
        const m = document.querySelector(selector);
        if (!m) return { ok: false, why: 'missing' };
        await m.play();
        m.currentTime = Math.max(0, (m.duration || 1) - 0.05);
        await new Promise(r => setTimeout(r, 400));
        return { ok: m.currentTime > 0, t: m.currentTime, d: m.duration,
          controls: m.controls, autoplay: m.autoplay };
      }, sel);
      await kws.nth(4).click();
      await page.waitForTimeout(300);
      const voicePlay = await playToEnd('.commander-smart-body audio');
      const voiceText = await page.locator('.commander-smart-float').innerText();
      check('1424 語音卡內播放拖曳、逐字稿/未實聽/版本',
        voicePlay.ok && voicePlay.controls && !voicePlay.autoplay
          && voiceText.includes('假逐字稿內容') && voiceText.includes('未實聽')
          && voiceText.includes('fake-v1'), JSON.stringify(voicePlay));
      await shot(page, '1424-1280-voice');
      await kws.nth(5).click();
      await page.waitForTimeout(300);
      const videoPlay = await playToEnd('.commander-smart-body video');
      const videoText = await page.locator('.commander-smart-float').innerText();
      const hasTrack = await page.evaluate(async () => {
        const v = document.querySelector('.commander-smart-body video');
        if (!v || !v.querySelector('track')) return false;
        for (let i = 0; i < 20; i++) {
          const t = v.textTracks && v.textTracks[0];
          if (t && t.cues && t.cues.length
            && [...t.cues].some(c => c.text.includes('假字幕第一句'))) return true;
          await new Promise(r => setTimeout(r, 150));
        }
        return false;
      });
      check('1424 影片卡內播放拖曳、字幕實際載入 cue/版本',
        videoPlay.ok && videoPlay.controls && hasTrack
          && videoText.includes('假字幕第一句') && videoText.includes('fake-v1'),
        JSON.stringify({ videoPlay, hasTrack }));
      await shot(page, '1424-1280-video');
      await page.keyboard.press('Escape');
      const stopped = await page.evaluate(() => {
        const v = document.querySelector('.commander-smart-body video');
        return !v || v.paused;
      });
      check('1424 關閉停止影片播放', stopped);
      await kws.nth(6).click();
      await page.waitForTimeout(300);
      const postInfo = await page.evaluate(() => {
        const d = document.querySelector('.commander-smart-post');
        return { cls: d ? d.className : '', text: d ? d.innerText : '',
          media: d ? d.querySelectorAll('img,video').length : 0,
          buttons: d ? d.querySelectorAll('button').length : -1 };
      });
      check('1424 貼文 IG 樣式 Demo 完整文案多素材、無發文鈕',
        postInfo.cls.includes('is-ig') && postInfo.text.includes('假貼文完整文案第一行') && postInfo.text.includes('完整文案第二行結尾')
          && postInfo.text.includes('待審') && postInfo.text.includes('不會發文')
          && postInfo.media >= 2 && postInfo.buttons === 0, JSON.stringify(postInfo));
      await shot(page, '1424-1280-post');
      await kws.nth(9).click();
      await page.waitForTimeout(300);
      const progText = await page.locator('.commander-smart-float').innerText();
      const progInfo = await page.evaluate(() => ({
        imgs: document.querySelectorAll('.commander-smart-body img').length,
        ba: !!document.querySelector('.commander-smart-beforeafter'),
      }));
      check('1424 程式卡 PR/CI/測試原文/截圖/UI 前後圖示意明示',
        progText.includes('開啟 PR') && progText.includes('假差異摘要')
          && progText.includes('CI') && progText.includes('全綠')
          && progText.includes('fake tests 3/3 PASS')
          && progText.includes('Before') && progText.includes('示意')
          && progInfo.ba && progInfo.imgs >= 3, JSON.stringify(progInfo));
      await shot(page, '1424-1280-program');
      await page.keyboard.press('Escape');
      // 鍵盤 focus 預覽、Enter 固定、Esc 關閉回焦點
      await first.focus();
      await page.waitForTimeout(300);
      check('1280 鍵盤 focus 預覽', await page.locator('.commander-smart-float').isVisible());
      await page.keyboard.press('Enter');
      check('1280 鍵盤 Enter 固定',
        (await page.locator('.commander-smart-mode').innerText()).includes('📌 已固定'));
      await shot(page, '1423-1280-keyboard');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      const focusBack = await page.evaluate(() =>
        document.activeElement && document.activeElement.classList.contains('commander-smart-kw'));
      check('1280 Esc 關閉且焦點回關鍵字',
        await page.locator('.commander-smart-float').isHidden() && focusBack);
      const over = await page.evaluate(() =>
        document.documentElement.scrollWidth - window.innerWidth);
      check('1280 無橫向溢出', over <= 1, 'over=' + over);
      check('1280 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // ---- 390 / 360 窄窗底部抽屜、點擊直接固定 ----
    for (const width of [390, 360]) {
      const { context, page, errors } = await openPage(browser, base, { width, height: 844 });
      await page.locator('.commander-smart-kw').first().click();
      await page.waitForTimeout(200);
      const geo = await page.evaluate(() => {
        const f = document.querySelector('.commander-smart-float');
        const r = f.getBoundingClientRect();
        return { left: r.left, right: r.right, bottom: window.innerHeight - r.bottom,
          height: r.height, vh: window.innerHeight,
          over: document.documentElement.scrollWidth - window.innerWidth,
          mode: document.querySelector('.commander-smart-mode').textContent };
      });
      check(`${width} 點擊直接固定`, geo.mode.includes('📌 已固定'), geo.mode);
      check(`${width} 底部抽屜貼齊左右下、高度≤45vh`,
        geo.left <= 9 && windowWidthGap(geo, width) && geo.bottom <= 9 && geo.height <= geo.vh * 0.46,
        JSON.stringify(geo));
      check(`${width} 無橫向溢出`, geo.over <= 1, 'over=' + geo.over);
      const narrowText = await page.locator('.commander-smart-float').innerText();
      check(`${width} 正式格式浮窗不出現 [object 且證據有標籤`,
        !narrowText.includes('[object') && narrowText.includes('看板卡 9001')
          && narrowText.includes('附件 12345'), narrowText.slice(0, 200));
      await shot(page, `1423-${width}-drawer`);
      await page.evaluate(() => {
        const b = document.querySelector('.commander-smart-body');
        const j = [...b.querySelectorAll('.commander-smart-detail b')]
          .find(el => el.textContent.includes('判定原因'));
        if (j) b.scrollTop += j.getBoundingClientRect().top
          - b.getBoundingClientRect().top - 8;
      });
      await page.waitForTimeout(150);
      await shot(page, `1423-${width}-formal`);
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(200);
      const answerGeo = await page.evaluate(() => ({
        over: document.documentElement.scrollWidth - window.innerWidth,
        choiceH: document.querySelector('.commander-smart-choice').getBoundingClientRect().height,
        submitH: document.querySelector('.commander-smart-submit').getBoundingClientRect().height,
      }));
      check(`${width} 作答表單不溢出、觸控目標≥44px`,
        answerGeo.over <= 1 && answerGeo.choiceH >= 44 && answerGeo.submitH >= 44,
        JSON.stringify(answerGeo));
      await page.evaluate(() => {
        const b = document.querySelector('.commander-smart-body');
        const f = document.querySelector('.commander-smart-answer');
        if (f) b.scrollTop += f.getBoundingClientRect().top - b.getBoundingClientRect().top - 8;
      });
      await page.waitForTimeout(150);
      await shot(page, `1425-${width}-answer`);
      await page.locator('.commander-smart-close').click();
      check(`${width} X 關閉抽屜`, await page.locator('.commander-smart-float').isHidden());
      check(`${width} console/pageerror 0`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
    function windowWidthGap(geo, width) { return width - geo.right <= 9; }
    // ---- 分割視窗寬度 640 + 大字型 390 ----
    {
      const { context, page, errors } = await openPage(browser, base, { width: 640, height: 800 });
      await page.locator('.commander-smart-kw').first().click();
      await page.waitForTimeout(200);
      const geo = await page.evaluate(() => {
        const r = document.querySelector('.commander-smart-float').getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
          over: document.documentElement.scrollWidth - window.innerWidth };
      });
      check('分割640 浮窗在視窗內自動換邊',
        geo.left >= 0 && geo.right <= 640 && geo.top >= 0 && geo.bottom <= 800 && geo.over <= 1,
        JSON.stringify(geo));
      await shot(page, '1423-split640');
      check('分割640 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    {
      const { context, page, errors } = await openPage(browser, base,
        { width: 390, height: 844 }, { largeFont: true });
      await page.locator('.commander-smart-kw').first().click();
      await page.waitForTimeout(200);
      const geo = await page.evaluate(() => {
        const r = document.querySelector('.commander-smart-float').getBoundingClientRect();
        return { left: r.left, right: r.right, over: document.documentElement.scrollWidth - window.innerWidth };
      });
      check('大字型390 浮窗不溢出', geo.left >= 0 && geo.right <= 390 && geo.over <= 1,
        JSON.stringify(geo));
      await shot(page, '1423-390-largefont');
      check('大字型390 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // ---- 看板卡 1425 Dot 必修：讀取失敗禁止送出、版本更新再次確認 ----
    {
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      // 讀取失敗：不渲染快照選項、送出停用、草稿可填但不送出
      await page.evaluate(() => { window.__decisionGetMode = 'fail'; });
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(250);
      check('讀取失敗 不渲染快照選項、送出停用、顯示重新讀取',
        await page.locator('.commander-smart-choice').count() === 0
          && await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isDisabled()
          && await page.locator('.commander-smart-retry').isVisible()
          && (await page.locator('.commander-smart-float').innerText()).includes('讀取失敗'));
      await page.locator('.commander-smart-answer-text').fill('讀不到先不裁決');
      check('讀取失敗 填草稿也不送出',
        await page.evaluate(() => window.__decisionPosts.length) === 0);
      // 版本形狀壞（無有效版本）同樣禁止送出
      await page.evaluate(() => { window.__decisionGetMode = 'badversion'; });
      await page.locator('.commander-smart-retry').click();
      await page.waitForTimeout(250);
      check('無有效版本 禁止送出且不渲染選項',
        await page.locator('.commander-smart-choice').count() === 0
          && await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isDisabled()
          && await page.evaluate(() => window.__decisionPosts.length) === 0);
      // 重新讀取成功：綁定最新問題與選項、草稿保留、送出啟用
      await page.evaluate(() => { window.__decisionGetMode = 'ok'; });
      await page.locator('.commander-smart-retry').click();
      await page.waitForTimeout(250);
      check('重新讀取成功 顯示最新選項、草稿保留、送出啟用',
        await page.locator('.commander-smart-choice').count() === 2
          && await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isEnabled()
          && await page.locator('.commander-smart-answer-text').inputValue() === '讀不到先不裁決');
      check('讀取失敗情境 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    {
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(250);
      await page.locator('.commander-smart-choice', { hasText: 'B 先不要' }).click();
      await page.locator('.commander-smart-answer-text').fill('新版再確認');
      // 正式版更新（問題與選項都變，B 標籤不變）：重新固定觸發重讀
      await page.evaluate(() => {
        window.__decisionGet = { id: 7001, status: 'open', state: 'pending',
          version: 555555, question: '招募文示範可以發嗎？（新版）',
          options: 'A 可以發／B 先不要／C 改天再發', answer: null };
      });
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(150);
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(300);
      const updatedText = await page.locator('.commander-smart-float').innerText();
      check('版本更新 顯示新版問題與新選項、草稿與同名選項保留',
        updatedText.includes('（新版）') && updatedText.includes('C 改天再發')
          && await page.locator('.commander-smart-answer-text').inputValue() === '新版再確認'
          && await page.locator('.commander-smart-choice.is-selected').innerText() === 'B 先不要',
        updatedText.slice(0, 300));
      check('版本更新 未再次確認前送出停用且不送出',
        await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isDisabled()
          && await page.locator('.commander-smart-reconfirm').isVisible()
          && await page.evaluate(() => window.__decisionPosts.length) === 0);
      await page.locator('.commander-smart-reconfirm').click();
      check('再次確認新版後送出啟用',
        await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').isEnabled());
      await page.locator('.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)').click();
      await page.waitForTimeout(250);
      const posts2 = await page.evaluate(() => window.__decisionPosts);
      check('再次確認後以新版本送出、不誤裁決',
        posts2.length === 1 && posts2[0].expectedVersion === 555555
          && posts2[0].answer.includes('B 先不要')
          && (await page.locator('.commander-smart-float').innerText()).includes('已確認收到'),
        JSON.stringify(posts2));
      check('版本更新情境 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // ---- 看板卡 1425 Dot 複審必修：已確認舊版→讀取失敗→恢復 ----
    {
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      const submitBtn = () => page.locator(
        '.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)');
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(250);
      await page.locator('.commander-smart-choice', { hasText: 'B 先不要' }).click();
      await page.locator('.commander-smart-answer-text').fill('失敗恢復再確認');
      check('連續情境 已確認舊版送出啟用', await submitBtn().isEnabled());
      // 讀取失敗：解除有效綁定、送出停用
      await page.evaluate(() => { window.__decisionGetMode = 'fail'; });
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(150);
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(300);
      check('連續情境 讀取失敗送出停用、草稿保留',
        await submitBtn().isDisabled() && await page.locator('.commander-smart-retry').isVisible()
          && await page.locator('.commander-smart-answer-text').inputValue() === '失敗恢復再確認'
          && await page.evaluate(() => window.__decisionPosts.length) === 0);
      // 恢復時已是新版：必須重新確認，未確認前不得直接啟用送出
      await page.evaluate(() => {
        window.__decisionGetMode = 'ok';
        window.__decisionGet = { id: 7001, status: 'open', state: 'pending',
          version: 666666, question: '招募文示範可以發嗎？（恢復後新版）',
          options: 'A 可以發（新版）／B 先不要／C 改天再發', answer: null };
      });
      await page.locator('.commander-smart-retry').click();
      await page.waitForTimeout(300);
      const recoveredText = await page.locator('.commander-smart-float').innerText();
      check('連續情境 恢復為新版未重新確認前送出停用、不送出',
        recoveredText.includes('（恢復後新版）') && recoveredText.includes('C 改天再發')
          && await submitBtn().isDisabled()
          && await page.locator('.commander-smart-reconfirm').isVisible()
          && await page.locator('.commander-smart-answer-text').inputValue() === '失敗恢復再確認'
          && await page.evaluate(() => window.__decisionPosts.length) === 0,
        recoveredText.slice(0, 300));
      await page.locator('.commander-smart-reconfirm').click();
      check('連續情境 重新確認新版後送出啟用', await submitBtn().isEnabled());
      await submitBtn().click();
      await page.waitForTimeout(250);
      const posts3 = await page.evaluate(() => window.__decisionPosts);
      check('連續情境 重新確認後以新版本送出、不誤裁決',
        posts3.length === 1 && posts3[0].expectedVersion === 666666
          && posts3[0].answer.includes('B 先不要')
          && (await page.locator('.commander-smart-float').innerText()).includes('已確認收到'),
        JSON.stringify(posts3));
      check('連續情境 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    {
      // 恢復後與已確認版本相同：照舊可送，不要求重新確認
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      const submitBtn = () => page.locator(
        '.commander-smart-submit:not(.commander-smart-reconfirm):not(.commander-smart-retry)');
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(250);
      await page.locator('.commander-smart-choice', { hasText: 'B 先不要' }).click();
      await page.evaluate(() => { window.__decisionGetMode = 'fail'; });
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(150);
      await page.locator('.commander-smart-kw').nth(10).click();
      await page.waitForTimeout(300);
      await page.evaluate(() => { window.__decisionGetMode = 'ok'; });
      await page.locator('.commander-smart-retry').click();
      await page.waitForTimeout(300);
      check('連續情境 恢復同版照舊啟用、不要求重新確認',
        await submitBtn().isEnabled()
          && await page.locator('.commander-smart-reconfirm').count() === 0
          && await page.evaluate(() => window.__decisionPosts.length) === 0);
      check('連續情境同版 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // ---- 看板卡 1424 各類型 360/390/1280 深淺實際渲染（Dot 必修 2）----
    for (const width of [360, 390, 1280]) {
      for (const theme of ['light', 'dark']) {
        const { context, page, errors } = await openPage(browser, base,
          { width, height: width === 1280 ? 800 : 844 }, { colorScheme: theme });
        const kws = page.locator('.commander-smart-kw');
        const types = [
          [4, 'voice', '假逐字稿內容'], [5, 'video', '假字幕第一句'],
          [6, 'post-ig', '完整文案第二行結尾'],
          [7, 'post-threads', '假 Threads 完整文案第一行'],
          [8, 'post-fb', '假 Facebook 完整文案第一行'],
          [9, 'program', 'fake tests 3/3 PASS'],
        ];
        for (const [idx, name, needle] of types) {
          await kws.nth(idx).click();
          await page.waitForTimeout(350);
          const info = await page.evaluate(() => {
            const fl = document.querySelector('.commander-smart-float');
            const r = fl.getBoundingClientRect();
            return { text: fl.innerText, visible: !fl.hidden,
              over: document.documentElement.scrollWidth - window.innerWidth,
              inView: r.left >= -1 && r.right <= window.innerWidth + 1,
              cls: (document.querySelector('.commander-smart-post') || {}).className || '' };
          });
          check(`1424 ${width} ${theme} ${name} 實際渲染無溢出`,
            info.visible && info.text.includes(needle) && info.over <= 1 && info.inView,
            JSON.stringify({ over: info.over, cls: info.cls }));
          if (name.startsWith('post-')) {
            const want = { 'post-ig': 'is-ig', 'post-threads': 'is-threads', 'post-fb': 'is-fb' }[name];
            check(`1424 ${width} ${theme} ${name} 平台樣式`, info.cls.includes(want), info.cls);
          }
          await shot(page, `1424-${width}-${theme}-${name}`);
          if (name === 'program') {
            await page.evaluate(() => {
              const b = document.querySelector('.commander-smart-body');
              const ba = document.querySelector('.commander-smart-beforeafter');
              b.scrollTop += ba.getBoundingClientRect().top
                - b.getBoundingClientRect().top - 8;
            });
            await page.waitForTimeout(250);
            const baInfo = await page.evaluate(() => {
              const ba = document.querySelector('.commander-smart-beforeafter');
              const caps = [...ba.querySelectorAll('figcaption')].map(c => c.textContent);
              const imgs = [...ba.querySelectorAll('img')];
              const r = ba.getBoundingClientRect();
              const fr = document.querySelector('.commander-smart-float').getBoundingClientRect();
              return { caps, loaded: imgs.map(i => i.complete && i.naturalWidth > 0),
                inFloat: r.top >= fr.top - 1 && r.top < fr.bottom };
            });
            check(`1424 ${width} ${theme} Before/After 捲動後完整畫面`,
              baInfo.caps.includes('Before') && baInfo.caps.includes('After')
                && baInfo.loaded.length >= 2 && baInfo.loaded.every(Boolean) && baInfo.inFloat,
              JSON.stringify(baInfo));
            await shot(page, `1424-${width}-${theme}-program-ba-scrolled`);
          }
          await page.keyboard.press('Escape');
          await page.waitForTimeout(120);
        }
        check(`1424 ${width} ${theme} console/pageerror 0`, errors.length === 0, errors.join(' | '));
        await context.close();
      }
    }
    // ---- 未核實素材不呈現 + 附件載入失敗明示（Dot 必修 1/2）----
    {
      const { context, page, errors } = await openPage(browser, base, { width: 1280, height: 800 });
      await page.evaluate(async () => {
        const res = await window.fetch('/commander/hourly');
        const data = await res.json();
        const clone = JSON.parse(JSON.stringify(data.report));
        const post = clone.smartCards.items.find(i => i.type === 'post');
        post.payload.media = [
          { attachmentId: 2003, kind: 'image' },
          { attachmentId: 2099, taskId: 9001, version: 'fake-v1',
            sha256: 'fake-sha-missing', kind: 'image' },
        ];
        delete post.payload.cover;
        post.payload.coverAttachmentId = 2003;
        sessionStorage.setItem('nextReport', JSON.stringify(clone));
      });
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('.commander-hourly-toggle');
      await page.click('.commander-hourly-toggle');
      await page.waitForSelector('.commander-smart-kw');
      await page.locator('.commander-smart-kw').nth(6).click();
      await page.waitForTimeout(800);
      const text = await page.locator('.commander-smart-float').innerText();
      const mediaCount = await page.evaluate(() =>
        document.querySelectorAll('.commander-smart-post-media img').length);
      check('1424 未核實素材明示不呈現為正式成品',
        text.includes('未經資料契約核實') && mediaCount === 0,
        JSON.stringify({ mediaCount }));
      check('1424 附件載入失敗明示狀態', text.includes('附件載入失敗'));
      await shot(page, '1424-1280-unverified-loadfail');
      const realErrors = errors.filter(e => !e.includes('404'));
      check('1424 未核實/載入失敗 console/pageerror 0（404 為預期觸發）',
        realErrors.length === 0, realErrors.join(' | '));
      await context.close();
    }
    // ---- 同份回報即時狀態同步（Dot 必修）：狀態變更/失權/恢復 ----
    {
      const { context, page, errors } = await openPage(browser, base,
        { width: 1280, height: 800 }, { clock: true });
      const advancePoll = async () => {
        await page.clock.runFor(61000);
        await new Promise(r => setTimeout(r, 400));
      };
      await page.locator('.commander-smart-kw').first().click();
      check('同步 固定後原狀態驗證中',
        (await page.locator('.commander-smart-status').innerText()).includes('驗證中'));
      await page.evaluate(() => {
        document.querySelector('.commander-smart-body').scrollTop = 300;
      });
      const scrollBefore = await page.evaluate(() => ({
        body: document.querySelector('.commander-smart-body').scrollTop,
        hourly: document.querySelector('.commander-hourly-body').scrollTop,
      }));
      // 同正文/同報告ID/同卡數，只改權威狀態與下一步
      await page.evaluate(async () => {
        const res = await window.fetch('/commander/hourly');
        const data = await res.json();
        const clone = JSON.parse(JSON.stringify(data.report));
        clone.smartCards.items[0].currentState =
          { fetchedAt: Date.now(), status: 'accepted', source: 'fake' };
        clone.smartCards.items[0].nextStep = '同步後下一步';
        window.__nextReport = clone;
      });
      await advancePoll();
      const afterChange = await page.evaluate(() => ({
        visible: !document.querySelector('.commander-smart-float').hidden,
        mode: document.querySelector('.commander-smart-mode').textContent,
        status: document.querySelector('.commander-smart-status').textContent,
        text: document.querySelector('.commander-smart-float').innerText,
        body: document.querySelector('.commander-smart-body').scrollTop,
        hourly: document.querySelector('.commander-hourly-body').scrollTop,
      }));
      check('同步 同份回報狀態變更反映到固定浮窗（已結案）',
        afterChange.visible && afterChange.status.includes('已結案')
          && afterChange.text.includes('同步後下一步'),
        JSON.stringify({ status: afterChange.status }));
      check('同步 狀態變更維持固定與捲動位置',
        afterChange.mode.includes('📌 已固定')
          && Math.abs(afterChange.body - scrollBefore.body) <= 2
          && afterChange.hourly === scrollBefore.hourly,
        JSON.stringify({ scrollBefore, afterChange }));
      // 失權：伺服器改回 no-permission 並剝除內容，浮窗立即移除原內容
      await page.evaluate(() => {
        const clone = JSON.parse(JSON.stringify(window.__nextReport));
        const c = clone.smartCards.items[0];
        c.permission = { scope: 'hank-only', state: 'no-permission' };
        c.payload = {}; c.currentState = null;
        c.doneThisHour = ''; c.judgement = ''; c.remaining = ''; c.nextStep = '';
        c.evidence = [];
        window.__nextReport = clone;
      });
      await advancePoll();
      const afterRevoke = await page.evaluate(() => ({
        status: document.querySelector('.commander-smart-status').textContent,
        text: document.querySelector('.commander-smart-float').innerText,
      }));
      check('同步 失權立即移除已顯示內容',
        afterRevoke.status.includes('無權限')
          && !afterRevoke.text.includes('明細第 1 行')
          && !afterRevoke.text.includes('同步後下一步'),
        JSON.stringify({ status: afterRevoke.status }));
      // 恢復：權限與狀態回來，浮窗同步顯示恢復後內容
      await page.evaluate(async () => {
        window.__nextReport = null;
        const res = await window.fetch('/commander/hourly');
        const data = await res.json();
        const clone = JSON.parse(JSON.stringify(data.report));
        clone.smartCards.items[0].currentState =
          { fetchedAt: Date.now(), status: 'verifying', source: 'fake' };
        window.__nextReport = clone;
      });
      await advancePoll();
      const afterRestore = await page.evaluate(() => ({
        visible: !document.querySelector('.commander-smart-float').hidden,
        mode: document.querySelector('.commander-smart-mode').textContent,
        status: document.querySelector('.commander-smart-status').textContent,
        text: document.querySelector('.commander-smart-float').innerText,
      }));
      check('同步 恢復後浮窗顯示權威狀態與內容',
        afterRestore.visible && afterRestore.mode.includes('📌 已固定')
          && afterRestore.status.includes('驗證中')
          && afterRestore.text.includes('明細第 1 行'),
        JSON.stringify({ status: afterRestore.status, mode: afterRestore.mode }));
      check('同步 console/pageerror 0', errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = checks.filter(c => !c.ok);
  console.log(`smart-card E2E: ${checks.length - failed.length}/${checks.length} PASS`);
  if (failed.length) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
