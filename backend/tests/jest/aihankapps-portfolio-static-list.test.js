/**
 * 作品集 noscript 靜態清單與 app-catalog.json 一致性（看板卡 1394，1389 後續）:
 * 不跑 JS 的爬蟲讀的是 index.html 裡的靜態清單，清單名稱、簡介、款數
 * 必須與 app-catalog.json 完全一致，catalog 改了清單沒跟上就紅燈。
 */
/* global describe, test, expect */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'public', 'AiHankApps');
const catalog = JSON.parse(fs.readFileSync(path.join(DIR, 'app-catalog.json'), 'utf8'));
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');

function staticList() {
    const section = html.match(/<noscript><section aria-label="應用清單">([\s\S]*?)<\/section><\/noscript>/);
    expect(section).not.toBeNull();
    return [...section[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => {
        const linked = m[1].match(/^<a href="([^"]+)">([^<]+)<\/a>：([\s\S]*)$/);
        if (linked) return { href: linked[1], name: linked[2], desc: linked[3] };
        const plain = m[1].match(/^([^<：]+)：([\s\S]*)$/);
        expect(plain).not.toBeNull();
        return { href: null, name: plain[1], desc: plain[2] };
    });
}

describe('作品集靜態清單與 app-catalog.json 一致', () => {
    test('款數相同', () => {
        expect(staticList()).toHaveLength(catalog.apps.length);
    });

    test('逐款名稱與簡介完全一致（同序）', () => {
        const list = staticList();
        catalog.apps.forEach((app, i) => {
            expect(list[i].name).toBe(app.name);
            expect(list[i].desc).toBe(app.desc);
        });
    });

    test('詐騙帝國連介紹頁，不連未上架的商店頁', () => {
        const fraud = staticList().find((item) => item.name === '詐騙帝國');
        expect(fraud).toBeDefined();
        expect(fraud.href).toBe('https://eclawbot.com/AiHankApps/projects/fraud-empire/');
    });
});
