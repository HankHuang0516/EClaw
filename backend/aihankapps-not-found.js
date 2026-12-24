// 打錯 /AiHankApps/ 底下的網址時，原本只看到英文「Cannot GET /AiHankApps/…」。
// 用瀏覽器看網頁的人給中文的「找不到這一頁」和回作品集的按鈕（狀態仍是 404）；程式、圖片、樣式照舊交給預設的 404。
const path = require('path');

const PAGE = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>找不到這一頁｜我的APP作品集</title>
<link rel="icon" type="image/png" href="/AiHankApps/favicon.png">
<style>
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:linear-gradient(140deg,#fbf6ea,#eadfc9);color:#2b2a26;font-family:"Noto Sans TC","PingFang TC",sans-serif;line-height:1.7}
main{width:min(100%,440px);box-sizing:border-box;padding:40px 28px;border:1px solid rgba(67,93,75,.2);border-radius:28px;background:rgba(255,255,255,.78);text-align:center;box-shadow:0 18px 50px rgba(54,45,31,.12)}
h1{margin:0 0 12px;font:700 1.9rem/1.3 "Noto Serif TC","Songti TC",serif}p{margin:0;color:#5b5348}
a{display:inline-flex;align-items:center;justify-content:center;min-height:48px;margin-top:28px;padding:0 26px;border-radius:999px;background:#2f5d45;color:#fff;font-weight:700;text-decoration:none}a:focus-visible{outline:3px solid #b1843f;outline-offset:4px}
</style>
</head>
<body><main><h1>找不到這一頁</h1><p>網址可能打錯了，或是這一頁已經拿掉。</p><a href="/AiHankApps/">回到我的 APP 作品集</a></main></body>
</html>
`;

function aihankappsNotFound(req, res, next) {
    const extension = path.extname(req.path).toLowerCase();
    if (!['GET', 'HEAD'].includes(req.method) || (extension && extension !== '.html' && extension !== '.htm')) return next();
    if (!String(req.headers.accept || '').includes('text/html')) return next();
    res.set('Cache-Control', 'no-store');
    return res.status(404).type('html').send(PAGE);
}

module.exports = { aihankappsNotFound, PAGE };
