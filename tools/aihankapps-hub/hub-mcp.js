'use strict';
/**
 * 中樞 MCP 小程式 (看板 #1345 需求第 8 點): Muse 不能直接接自訂 MCP 伺服器，
 * 所以附這支不用安裝套件的 Node 小程式，用金鑰檔呼叫中樞 MCP，不印金鑰。
 * 用法: node hub-mcp.js list
 *       node hub-mcp.js call mac_status '{}'
 *       node hub-mcp.js want '我想看電腦狀態'
 * 金鑰檔: ~/.aihankapps-hub/passcode (600)
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function rpc(method, params) {
    const passcode = fs.readFileSync(path.join(os.homedir(), '.aihankapps-hub', 'passcode'), 'utf8').trim();
    const res = await fetch('https://eclawbot.com/api/aihankapps/hub/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + passcode, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
}
(async () => {
    const [command, arg, json] = process.argv.slice(2);
    if (command === 'list') console.log(JSON.stringify(await rpc('tools/list'), null, 2));
    else if (command === 'call') {
        const keyAt = process.argv.indexOf('--key');
        const idempotencyKey = keyAt >= 0 ? process.argv[keyAt + 1] : crypto.randomUUID();
        console.error('idempotencyKey: ' + idempotencyKey + '（斷線重跑加 --key ' + idempotencyKey + ' 沿用，不會做兩次）');
        console.log(JSON.stringify(await rpc('tools/call',
            { name: arg, arguments: JSON.parse(json || '{}'), _meta: { idempotencyKey } }), null, 2));
    }
    else if (command === 'want') console.log(JSON.stringify(await rpc('tools/call',
        { name: 'want', arguments: { text: arg } }), null, 2));
    else { console.error('用法: node hub-mcp.js list | call <工具> <參數JSON> | want <一句白話>'); process.exit(2); }
})().catch(error => { console.error(error.message); process.exit(1); });
