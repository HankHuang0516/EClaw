const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const big = 'anthill/icon-360-game-h-35b35a117f85.webp';

describe('Anthill portfolio icon and card regression', () => {
  test('both catalog formats and the page name the same icon, marked as already carrying its H', () => {
    const json = JSON.parse(read('app-catalog.json'));
    const script = read('app-catalog.js');
    const js = JSON.parse(script.slice(script.indexOf('=') + 1).trim().replace(/;$/, ''));
    expect(js).toEqual(json);
    expect(json.apps.find(app => app.communityId === 'anthill')).toMatchObject({ category: '遊戲', icon: big, iconHasWatermark: true });
    const html = read('index.html');
    expect(html).toContain(`"icon": "${big}",\n    "iconHasWatermark": true,`);
    expect(html).toContain('img.src = app.icon;');
    expect(html).toContain('.app-icon--watermarked::after { content: none; }');
  });

  test('every page uses the 12/25 icon, and each file name is its own content', () => {
    // 舊檔名的圖還在：快取裡的舊頁面要用。
    const pages = ['guides/anthill/index.html', 'anthill/support.html', 'anthill/privacy.html'];
    const used = new Set([big]);
    for (const page of pages) {
      const names = [...read(page).matchAll(/icon-\d+-game-h-[0-9a-f]{12}\.(?:png|webp)/g)].map(match => 'anthill/' + match[0]);
      expect(names.length).toBeGreaterThan(1);
      names.forEach(name => used.add(name));
    }
    expect([...used].map(name => Number(/icon-(\d+)/.exec(name)[1])).sort((a, b) => a - b)).toEqual([32, 48, 64, 180, 360]);
    for (const name of used) {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex');
      expect(name).toContain(hash.slice(0, 12));
    }
    expect(read('guides/anthill/index.html')).toContain(`<img class="brand-art" src="../../${big}"`);
  });

  test('card width, not a fixed right reservation, controls action placement', () => {
    const script = read('portfolio-analytics.js');
    expect(script).toContain('container-type:inline-size');
    expect(script).toContain('grid-template-columns:104px minmax(0,1fr)');
    expect(script).toContain('@container (min-width:540px)');
    expect(script).toContain('grid-column:1/-1');
    expect(script).not.toContain('padding-right:172px');
  });

  test('existing traffic behavior is retained outside the verified web-version action', () => {
    // 12/25: opening the web version is counted. Put these three places back, and the rest is what it was, byte for byte.
    let script = read('portfolio-analytics.js').replace(/ {2}style\.textContent = `[\s\S]*?`;/, '');
    for (const [now, before] of [
      [/ {4}\/\/ The web version is an action of its own;.*\n.*'official-site-link'.*\n {4}else if \(card/, "    if (card"],
      ["['web', '網頁版'], ", ''], ['展開四項明細', '展開三項明細'],
    ]) { expect(script.replace(now, before)).not.toBe(script); script = script.replace(now, before); }
    expect(crypto.createHash('sha256').update(script).digest('hex'))
      .toBe('54f415bce42aa24f59ebafb06ee640a983568c61ed2cc5a13309aef6fe40b3c7');
  });
});
