#!/usr/bin/env node
/**
 * Pictures of guide pages in one language, from the files in this checkout. How to: docs/i18n-guide.md
 *
 *   node backend/scripts/i18n-guide-shots.js <lang> <page,page,…> <folder for the pictures>
 *   node backend/scripts/i18n-guide-shots.js pt quickstart,guide/features,faq /tmp/shots
 *
 * Each page is taken at 390 and 1280 wide. It also prints what is cut off at the side of the screen, and the
 * sentences that still look English or Chinese, including those that have no data-i18n and so cannot be translated yet.
 * Nothing leaves this computer: the page talks to an empty local API. CHROME_CHANNEL=chrome uses the installed Chrome.
 */
/* global document, window, localStorage, getComputedStyle -- used inside the page */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '../public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };

function serve() {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            const { pathname } = new URL(req.url, 'http://x');
            if (pathname.startsWith('/api/')) { res.setHeader('content-type', 'application/json'); return res.end('{"success":true}'); }
            const file = path.join(ROOT, path.normalize(decodeURIComponent(pathname)));
            if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end(); }
            res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
            return res.end(fs.readFileSync(file));
        }).listen(0, '127.0.0.1', () => resolve(server));
    });
}

/** Runs in the page: sentences with common English words, and Chinese where the language has none. */
function notTranslated(chinese) {
    const common = /\b(the|and|your|you|with|for|from|this|that|are|when|every|into|not|can)\b/gi;
    const found = new Set();
    for (const el of document.querySelectorAll('.info-panel.active *')) {
        if (el.closest('code, pre, script, style, svg') || !el.offsetParent) continue;
        const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
        if ((text.match(common) || []).length >= 2 || (!chinese && /\p{Script=Han}/u.test(text))) {
            found.add(`${el.closest('[data-i18n]') ? '' : '[no data-i18n] '}${text.slice(0, 90)}`);
        }
    }
    return [...found];
}

/** Runs in the page: what sticks out of the screen and cannot be scrolled to. */
function cutOff() {
    const scrolls = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true; return false; };
    return [...document.querySelectorAll('.info-panel.active *')].filter(el => el.offsetParent && el.textContent.trim()
        && (el.getBoundingClientRect().right > window.innerWidth + 1 || el.getBoundingClientRect().left < -1) && !scrolls(el))
        .map(el => el.textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
}

async function main([lang, pages, out]) {
    if (!lang || !pages || !out) { console.error('usage: i18n-guide-shots.js <lang> <page,page,…> <folder>'); return 2; }
    const { chromium } = require('playwright');
    fs.mkdirSync(out, { recursive: true });
    const server = await serve();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {});
    try {
        for (const width of [390, 1280]) {
            const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
            await context.route('**', r => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
            await context.addInitScript(l => localStorage.setItem('eclaw-language', l), lang);
            for (const name of pages.split(',')) {
                const page = await context.newPage();
                await page.goto(`${origin}/portal/info.html#${name}`, { waitUntil: 'domcontentloaded' });
                await page.waitForTimeout(2000);
                await page.evaluate(() => window.scrollTo(0, 0));
                await page.screenshot({ path: path.join(out, `${lang}-${name.replace(/\W+/g, '-')}-${width}.png`), fullPage: true });
                const cut = await page.evaluate(cutOff);
                const left = await page.evaluate(notTranslated, /^(zh|ja)/.test(lang));
                console.log(`${lang} ${name} ${width}: ${cut.length ? `❌ cut off at the side: ${cut[0]}` : 'fits'}, ${left.length} not translated`);
                if (width === 1280) left.forEach(t => console.log(`   ${t}`));
                await page.close();
            }
            await context.close();
        }
    } finally { await browser.close(); server.close(); }
    return 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e); process.exitCode = 1; });
