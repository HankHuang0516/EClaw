'use strict';

// 12/26：慢網路（1.6 Mbps）約 2 秒才出現第一個字，因為要等字型清單（276 KB）下載完；/api/docs 在手機縮成電腦版。
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const express = require('express');
const request = require('supertest');

const root = path.resolve(__dirname, '../../public/AiHankApps');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

describe.each(['index.html', 'ops/index.html', 'reports/index.html'])('先用系統字，網路字型載好再換：%s', name => {
  const html = read(name);
  const outside = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
  const links = outside.match(/<link\b[^>]*fonts\.googleapis\.com\/css2[^>]*>/g);

  test('字型清單不擋第一次顯示；關掉 JavaScript 照樣有字型', () => {
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('rel="stylesheet"');
    expect(links[0]).toContain('media="print" onload="this.media=\'all\'"');
    const href = /href="([^"]+)"/.exec(links[0])[1];
    expect(html).toContain(`<noscript><link rel="stylesheet" href="${href}"></noscript>`);
    expect(href).toContain('display=swap');
    expect(href).not.toContain(';'); // 粗細寫一段範圍：清單只有一份，不是每種粗細各一份
  });
  test('系統字的行高、英數寬度調成跟網路字型差不多，每個用到 Noto 的地方都接得上', () => {
    for (const family of ['AH Sans', 'AH Serif']) {
      const faces = html.match(new RegExp(`@font-face\\{font-family:"${family}"[^}]+\\}`, 'g'));
      expect(faces).toHaveLength(4); // 中文兩種粗細＋英數兩種粗細
      const tall = family === 'AH Sans' ? [116, 28.8] : [115.1, 28.6];
      for (const face of faces) {
        const pct = key => Number((new RegExp(`${key}:([\\d.]+)%`).exec(face) || [0, 100])[1]);
        const k = pct('size-adjust') / 100;
        expect(face).toMatch(/src:local\(.*line-gap-override:0%/);
        expect(pct('ascent-override') * k).toBeCloseTo(tall[0], 0);
        expect(pct('descent-override') * k).toBeCloseTo(tall[1], 0);
      }
      expect(faces.filter(face => /size-adjust:1\d\d%.*unicode-range:U\+20-7E/.test(face))).toHaveLength(2);
    }
    const uses = html.match(/["']Noto (?:Sans|Serif) TC["'],? ?["']?[\w ]*/g);
    expect(uses.length).toBeGreaterThan(1);
    for (const use of uses) expect(use).toMatch(/Noto Sans TC["'], ?["']AH Sans|Noto Serif TC["'], ?["']AH Serif/);
  });
});

test('APP 趨勢的發布清單對得上這一份頁面', () => {
  const { files } = JSON.parse(read('reports/release.json'));
  expect(createHash('sha256').update(fs.readFileSync(path.join(root, 'reports/index.html'))).digest('hex')).toBe(files['index.html']);
});

test('/api/docs：手機照手機寬度排，名稱是 EClawbot', async () => {
  const app = express();
  app.use('/api/docs', require('../../api-docs')().router);
  const page = (await request(app).get('/api/docs/').expect(200)).text;
  expect(page.match(/<meta name="viewport" content="width=device-width, initial-scale=1">/g)).toHaveLength(1);
  expect(page).toContain('<title>EClawbot API Documentation</title>');
  expect(page).toContain('id="swagger-ui"');
  const { info } = (await request(app).get('/api/docs/openapi.json').expect(200)).body;
  expect([info.title, info.contact.name]).toEqual(['EClawbot Platform API', 'EClawbot Support']);
  expect(info.description).not.toMatch(/\bEClaw\b/);
  expect((await request(app).get('/api/docs/swagger-ui-init.js').expect(200)).text).toContain('EClawbot Platform API');
});

describe('推廣頁按鈕寫「打開 EClawbot」、評測頁的分數寫「15 分」：15 種語言都有', () => {
  const pub = path.resolve(root, '..');
  const dict = fs.readFileSync(path.join(pub, 'shared/i18n.js'), 'utf8');
  const all = key => [...dict.matchAll(new RegExp(`"${key}": "([^"]*)"`, 'g'))].map(m => m[1]);

  test.each([['promo.html', 'promo_video_primary_cta'], ['promo-meta.html', 'promo_meta_primary_cta']])('%s', (file, key) => {
    const words = all(key);
    expect(words).toHaveLength(15);
    expect(words).toContain('打開 EClawbot');
    expect(words).toContain('打开 EClawbot');
    expect(words.filter(w => !w.includes('EClawbot') || /portal|cổng|포털|พอร์ทัล|بوابة/i.test(w))).toEqual([]);
    expect(fs.readFileSync(path.join(pub, file), 'utf8')).toContain(`data-i18n="${key}">Open EClawbot</a>`);
  });
  test('/arena', () => {
    const words = all('arena_points');
    expect(words).toHaveLength(15);
    expect(words).toContain('{n} 分');
    expect(words.filter(w => !w.includes('{n}'))).toEqual([]);
    const page = fs.readFileSync(path.join(pub, 'arena/index.html'), 'utf8');
    expect(page).toContain("i18n.t('arena_points', { n: t.pts }");
    expect(page).not.toMatch(/\}pt</);
  });
});
