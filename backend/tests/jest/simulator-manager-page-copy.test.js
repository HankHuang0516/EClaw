const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../../public/AiHankApps/tools/simulator-manager');

test('Simulator Manager 頁不寫步驟數（畫面上只有四張功能卡），網頁原文和字典一致', () => {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(dir, 'site.js'), 'utf8');
  const [en, zh] = [...js.matchAll(/afterInstallBody: "([^"]+)"/g)].map(m => m[1]);
  expect(html).toContain(`data-sm-i18n="afterInstallBody">${en}</p>`);
  expect(zh).toMatch(/^第一次打開會教你：/);
  expect(html + js).not.toMatch(/five (short |small )?steps|五個(小)?步驟/i);
});
