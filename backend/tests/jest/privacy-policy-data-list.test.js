/**
 * The public privacy policy must name the account, payment, usage and photo data the server
 * really stores, in every language it offers, and say where chat photos go.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../../public/privacy-policy.html'), 'utf8');
const flickr = fs.readFileSync(path.join(__dirname, '../../flickr.js'), 'utf8');
const LANGS = [...html.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);

const block = lang => {
    const a = html.indexOf(`<div data-lang="${lang}"`);
    const b = html.indexOf('<div data-lang="', a + 10);
    return html.slice(a, b < 0 ? html.indexOf('</main>', a) : b);
};

test('all eight languages are offered', () => {
    expect(LANGS).toEqual(['zh-TW', 'zh-CN', 'en', 'ja', 'ko', 'vi', 'th', 'id']);
});

test.each(LANGS)('%s lists the data the server stores', lang => {
    const text = block(lang);
    expect(text.match(/<ul>[\s\S]*?<\/ul>/)[0].match(/<li>/g)).toHaveLength(8);
    expect(text).toMatch(/email|電子郵件|电子邮件|メール|이메일|อีเมล/i);
    for (const word of ['Google', 'Facebook', 'Apple', 'IP', 'Flickr', 'TapPay']) expect(text).toContain(word);
    expect(text).toMatch(/2026/);
    expect(text).not.toMatch(/3月28日|March 28|3월 28일|28 tháng 3|28 มีนาคม|28 Maret/);
});

test('the policy says chat photos are private, and the upload code agrees', () => {
    expect(block('zh-TW')).toContain('傳到 Flickr 存放，設為不公開');
    expect(block('en')).toContain('stored on Flickr and set to private');
    expect(flickr).not.toMatch(/is_public['"]?\s*:\s*['"]?1/);
});
