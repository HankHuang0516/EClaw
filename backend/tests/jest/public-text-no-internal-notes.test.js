'use strict';
/* 開發路線頁已經收起來，但原始碼仍是公開的；草稿檔也看得到。
   頁面不寫人名和內部紀錄；草稿一打開就知道不能直接發。 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const roadmap = read('backend/public/portal/roadmap.html');

test('開發路線頁：畫面文字不掛人名（專案網址除外）', () => {
    const text = roadmap.replace(/<script[\s\S]*?<\/script>/g, '').replace(/HankHuang0516/g, '');
    expect(text).not.toMatch(/Hank/i);
});

test('開發路線頁：第一段是功能說明，不是內部紀錄，各語言都一樣', () => {
    const section = roadmap.match(/<div class="rm-section" id="ai-agent-self-improvement"[\s\S]*?(?=<div class="rm-section")/)[0].replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|style="[^"]*"/g, '');
    expect(section).not.toMatch(/card_|PR ?#\d|#\d{3,}/);
    const i18n = read('backend/public/shared/i18n.js');
    for (const key of ['rm_loop_title', 'rm_loop_desc', 'rm_wl_desc', 'rm_oodar_live_help']) {
        const values = [...i18n.matchAll(new RegExp(`"${key}": "((?:[^"\\\\]|\\\\.)*)"`, 'g'))].map(m => m[1]);
        expect(values.length).toBeGreaterThanOrEqual(3);
        for (const value of values) expect(value).not.toMatch(/Hank|card_|PR ?#\d/i);
    }
});

test.each(['docs/promo/vector-memory-launch-platforms.md', 'docs/specs/promo-material-library.md'])('%s 開頭標明是未查證的草稿', file => {
    expect(read(file).split('\n').slice(0, 5).join('\n')).toContain('草稿，內容未經查證，不可直接發');
});
