#!/usr/bin/env node
'use strict';

// hub-task — muse 從雲端操作中樞任務看板的小指令（看板 #49）。
// 用法：
//   node tools/aihankapps-hub/hub-task.js attach <任務編號> <檔案.png|jpg|webp>  （例行卡另外收 .mp4，單檔最多 6 MB，只留 3 天）
//   node tools/aihankapps-hub/hub-task.js create <任務.json>
//   node tools/aihankapps-hub/hub-task.js pr-url <任務編號> <GitHub PR 網址>  （審查中／驗證中／等驗收補掛新 PR 或第二支 PR，看板 #135／#143）
// create 的 JSON 檔格式同建卡 API：title、requirements、acceptance、kind（code／ops／verify／other），
// 可選 repo、priority、coder（'dot' 或 'muse-N'，只限 code 卡）、reviewer（'muse-M'，
// 不可與 coder 相同；非 code 卡也可設，核對者可留言／轉狀態，看板 #141）；
// requirements 第一行寫「寫：muse-N｜審：muse-M」也可，非 code 卡寫「執行：muse-N｜核對：muse-M」，
// 伺服器會解析 reviewer（欄位優先）。
// 通行碼讀 ~/.aihankapps-hub/passcode（不印出、不進參數列）；上傳送圖片原始位元組，
// 檔名放 ?filename=，Content-Type 依副檔名。HUB_TASK_BASE 可改指向本機測試服務。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' };
const MAX_BYTES = 2 * 1024 * 1024;
const VIDEO_MAX_BYTES = 6 * 1024 * 1024;

function fail(message) {
    console.error('hub-task: ' + message);
    process.exit(1);
}

function passcodeAndBase() {
    const passcodeFile = process.env.HUB_TASK_PASSCODE_FILE ||
        path.join(os.homedir(), '.aihankapps-hub', 'passcode');
    return {
        passcode: fs.readFileSync(passcodeFile, 'utf8').trim(),
        base: (process.env.HUB_TASK_BASE || 'https://eclawbot.com').replace(/\/$/, ''),
    };
}

function create(file) {
    let body;
    try { body = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { fail('讀不到或不是 JSON：' + file); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('任務檔要是 JSON 物件：' + file);
    const { passcode, base } = passcodeAndBase();
    // The passcode goes through curl's stdin config, never argv (visible in ps) or logs.
    const config = [
        'silent', 'show-error', 'fail-with-body',
        'request = "POST"',
        'header = "Authorization: Bearer ' + passcode + '"',
        'header = "Content-Type: application/json"',
        'data-binary = "@' + file.replace(/"/g, '\\"') + '"',
        'url = "' + base + '/api/aihankapps/hub/tasks"',
    ].join('\n') + '\n';
    const result = spawnSync('curl', ['-K', '-'], { input: config, encoding: 'utf8' });
    if (result.error) fail('curl 執行失敗：' + result.error.message);
    let parsed = null;
    try { parsed = JSON.parse(result.stdout); } catch (_) { /* reported below */ }
    if (result.status !== 0 || !parsed || parsed.success !== true) {
        fail('建卡失敗（curl ' + result.status + '）：' + ((parsed && parsed.error) || result.stderr.trim() || '未知錯誤'));
    }
    const t = parsed.task;
    console.log('已建看板 #' + t.id + '：' + t.title + '（' + t.status +
        (t.coder ? '，寫 ' + t.coder : '') + (t.reviewer ? '，審 ' + t.reviewer : '') + '）');
}

function attach(taskId, file) {
    if (!/^\d+$/.test(taskId || '')) fail('用法：hub-task attach <任務編號> <檔案.png|jpg|webp>');
    const filename = path.basename(file || '');
    const mime = TYPES[path.extname(filename).toLowerCase()];
    if (!mime) fail('只收 png／jpg／webp，例行卡另外收 mp4：' + filename);
    const isVideo = mime === 'video/mp4';
    let stat;
    try { stat = fs.statSync(file); } catch (_) { fail('讀不到檔案：' + file); }
    if (!stat.isFile() || stat.size === 0) fail('檔案是空的：' + file);
    if (stat.size > (isVideo ? VIDEO_MAX_BYTES : MAX_BYTES)) fail(isVideo ? '影片太大，單檔最多 6 MB：' + filename : '圖片太大，單張最多 2 MB：' + filename);
    const passcodeFile = process.env.HUB_TASK_PASSCODE_FILE ||
        path.join(os.homedir(), '.aihankapps-hub', 'passcode');
    const passcode = fs.readFileSync(passcodeFile, 'utf8').trim();
    const base = (process.env.HUB_TASK_BASE || 'https://eclawbot.com').replace(/\/$/, '');
    const url = base + '/api/aihankapps/hub/tasks/' + taskId + '/attachments?filename=' + encodeURIComponent(filename);
    // The passcode goes through curl's stdin config, never argv (visible in ps) or logs.
    const config = [
        'silent', 'show-error', 'fail-with-body',
        'request = "POST"',
        'header = "Authorization: Bearer ' + passcode + '"',
        'header = "Content-Type: ' + mime + '"',
        'data-binary = "@' + file.replace(/"/g, '\\"') + '"',
        'url = "' + url + '"',
    ].join('\n') + '\n';
    const result = spawnSync('curl', ['-K', '-'], { input: config, encoding: 'utf8' });
    if (result.error) fail('curl 執行失敗：' + result.error.message);
    let body = null;
    try { body = JSON.parse(result.stdout); } catch (_) { /* reported below */ }
    if (result.status !== 0 || !body || body.success !== true) {
        const hint = body && body.detail && body.detail.hint;
        fail('上傳失敗（curl ' + result.status + '）：' + ((body && body.error) || result.stderr.trim() || '未知錯誤') + (hint ? '：' + hint : ''));
    }
    const a = body.attachment;
    console.log('已附到看板 #' + taskId + '：' + a.filename + '（' + a.mime + '，' + a.size + ' bytes）' + a.url);
}

function prUrl(taskId, url) {
    if (!/^\d+$/.test(taskId || '') || !url) fail('用法：hub-task pr-url <任務編號> <GitHub PR 網址>');
    const { passcode, base } = passcodeAndBase();
    const body = JSON.stringify({ prUrl: url });
    // The passcode goes through curl's stdin config, never argv (visible in ps) or logs.
    const config = [
        'silent', 'show-error', 'fail-with-body',
        'request = "POST"',
        'header = "Authorization: Bearer ' + passcode + '"',
        'header = "Content-Type: application/json"',
        'data-binary = "' + body.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"',
        'url = "' + base + '/api/aihankapps/hub/tasks/' + taskId + '/pr-url"',
    ].join('\n') + '\n';
    const result = spawnSync('curl', ['-K', '-'], { input: config, encoding: 'utf8' });
    if (result.error) fail('curl 執行失敗：' + result.error.message);
    let parsed = null;
    try { parsed = JSON.parse(result.stdout); } catch (_) { /* reported below */ }
    if (result.status !== 0 || !parsed || parsed.success !== true) {
        const detail = parsed && parsed.detail && parsed.detail.reason;
        fail('補掛失敗（curl ' + result.status + '）：' + ((parsed && parsed.error) || result.stderr.trim() || '未知錯誤') +
            (detail ? '（' + detail + '）' : ''));
    }
    console.log('已補掛到看板 #' + taskId + '：現行 PR ' + parsed.task.currentPrUrl +
        '（狀態 ' + parsed.task.status + '，共 ' + parsed.task.prUrls.length + ' 個連結）');
}

const [command, ...args] = process.argv.slice(2);
if (command === 'attach' && args.length === 2) attach(args[0], args[1]);
else if (command === 'create' && args.length === 1) create(args[0]);
else if (command === 'pr-url' && args.length === 2) prUrl(args[0], args[1]);
else fail('用法：hub-task attach <任務編號> <檔案.png|jpg|webp>｜hub-task create <任務.json>｜hub-task pr-url <任務編號> <GitHub PR 網址>');
