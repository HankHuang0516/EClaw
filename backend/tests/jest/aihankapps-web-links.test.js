const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const expected = {
  eclawbot: 'https://eclawbot.com/',
  weesh: 'https://wishlist-app-production.up.railway.app/explore',
  timehut: 'https://timehut.eclawbot.com/app/',
  'piggy-growth': 'https://hank-app01-save-money.netlify.app/',
  'stray-map': 'https://eclawbot.com/AiHankApps/stray-map/',
  chinesewords: 'https://eclawbot.com/AiHankApps/chinesewords/',
  bpmf: 'https://eclawbot.com/AiHankApps/bpmf/',
  'ten-lab': 'https://eclawbot.com/AiHankApps/ten-lab/',
  'coop-leaderboard': 'https://eclawbot.com/AiHankApps/coop-leaderboard/',
  'scam-records': 'https://eclawbot.com/scam-records/',
};

function loadFunction(source, name, context = {}) {
  const start = source.lastIndexOf(`function ${name}(`);
  let depth = 0;
  for (let end = source.indexOf('{', start); end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && --depth === 0) {
      return vm.runInNewContext(`${source.slice(start, end + 1)}; ${name}`, { appName: app => app.name, ...context });
    }
  }
  throw new Error(`Missing function ${name}`);
}

function element(tag) {
  const node = {
    tagName: tag.toUpperCase(), children: [], attributes: {}, className: '',
    style: { setProperty() {} }, listeners: {},
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); return child; },
    querySelector(selector) {
      const descendants = parent => parent.children.flatMap(child => [child, ...descendants(child)]);
      const children = descendants(this);
      if (selector === '.card-head') return children.find(child => child.className === 'card-head') || null;
      if (selector === '.guide-actions') return children.find(child => child.className === 'guide-actions') || null;
      if (selector === '.guide-link:not(.web-link)') return children.find(child => child.className === 'guide-link') || null;
      return null;
    },
  };
  node.classList = {
    add(name) { if (!this.contains(name)) node.className += ` ${name}`; },
    remove(name) { node.className = node.className.split(' ').filter(value => value !== name).join(' '); },
    contains(name) { return node.className.split(' ').includes(name); },
  };
  return node;
}

describe('public portfolio web-version actions', () => {
  const catalog = JSON.parse(read('app-catalog.json'));
  const html = read('index.html');
  const inline = vm.runInNewContext(`(${html.match(/const appList = (\[[\s\S]*?\n\s*\]);/)[1]})`);
  const document = { createElement: element };
  const createWebLink = loadFunction(html, 'createWebLink', { document, URL });

  test('published downloads stay links while review-pending labels stay disabled and render as text', () => {
    const storeLink = loadFunction(html, 'createStoreLink', { document });
    const google = storeLink('https://play.google.com/store/apps/details?id=example', 'google', '正式版');
    expect(google).toMatchObject({ tagName: 'A', target: '_blank', textContent: '▶ Google Play' });
    const pending = storeLink('https://apps.apple.com/tw/app/id123', 'apple', '等待審查');
    expect(pending.tagName).toBe('SPAN');
    expect(pending.href).toBeUndefined();
    expect(pending.children[0]).toMatchObject({ tagName: 'SMALL', textContent: '等待審查' });
    const untrusted = storeLink('https://apps.apple.com/tw/app/id123', 'apple', '<img src=x onerror=alert(1)>');
    expect(untrusted.children[0].textContent).toBe('<img src=x onerror=alert(1)>');
    expect(untrusted.children[0].innerHTML).toBeUndefined();
  });

  test('the inline cards and both catalog formats agree on all public web versions', () => {
    const script = read('app-catalog.js');
    expect(JSON.parse(script.slice(script.indexOf('=') + 1).trim().replace(/;$/, ''))).toEqual(catalog);
    for (const [id, url] of Object.entries(expected)) {
      for (const apps of [catalog.apps, inline]) {
        expect(apps.find(app => app.communityId === id)).toMatchObject({ webUrl: url, publicWeb: true });
      }
    }
    expect(inline.filter(app => app.publicWeb).map(app => app.communityId).sort()).toEqual(Object.keys(expected).sort());
    expect(catalog.apps.find(app => app.communityId === 'weesh').name).toBe('Wishlist.ai');
  });

  test('launch links are named, localized, HTTPS, and isolated from the opener', () => {
    const link = createWebLink({ name: 'EClawbot', publicWeb: true, webUrl: expected.eclawbot });
    expect(link).toMatchObject({ tagName: 'A', href: expected.eclawbot, target: '_blank', rel: 'noopener noreferrer', textContent: '開啟網頁版' });
    expect(link.attributes).toMatchObject({ 'data-i18n': 'portfolio_web_version', 'aria-label': 'EClawbot：開啟網頁版' });
  });

  test.each([
    { publicWeb: false, webUrl: expected.eclawbot },
    { publicWeb: 'true', webUrl: expected.eclawbot },
    { publicWeb: true },
    { publicWeb: true, webUrl: 'not a url' },
    { publicWeb: true, webUrl: 'javascript:alert(1)' },
    { publicWeb: true, webUrl: 'http://example.com/' },
  ])('never exposes a draft, absent, or unsafe URL: %j', record => {
    expect(createWebLink(record)).toBeNull();
  });

  test('Wishlist official root and web Explore remain distinct from its current introduction', () => {
    const record = catalog.apps.find(app => app.communityId === 'weesh');
    const createOfficialLink = loadFunction(html, 'createOfficialLink', { createWebLink });
    const official = createOfficialLink(record);
    expect(official.href).toBe('https://wishlist-app-production.up.railway.app/');
    expect(official.textContent).toBe('官方網站');
    expect(official.classList.contains('web-link')).toBe(true);
    expect(official.attributes['aria-label']).toBe('Wishlist.ai：官方網站');
    expect(createWebLink(record).href).toBe('https://wishlist-app-production.up.railway.app/explore');
    expect(record.guide).toBe('https://eclawbot.com/AiHankApps/guides/weesh/');
    expect(createOfficialLink({ ...record, publicWebsite: false })).toBeNull();
    expect(createOfficialLink({ ...record, officialUrl: record.webUrl })).toBeNull();
    expect(createOfficialLink({ ...record, officialUrl: 'javascript:alert(1)' })).toBeNull();
  });

  test.each([['timehut', true, '已上架'], ['anthill', false, '開發中']])('%s introduction matches its public iOS availability', (id, publicApple, iosStatus) => {
    const record = catalog.apps.find(app => app.communityId === id);
    expect(record.publicGoogle).toBe(true);
    expect(record.publicApple).toBe(publicApple);
    const url = new URL(record.guide);
    const guide = read(url.pathname.replace('/AiHankApps/', '') + 'index.html');
    expect(guide).toContain('data-intro-toolbar');
    expect(guide).toContain('data-apple-status="' + iosStatus + '"');
    expect(guide).toContain(record.googleUrl);
    expect(guide).toContain('data-shortcuts=');
  });

  test('a web action does not suppress the original introduction or create a second action row', () => {
    const card = element('article');
    const head = element('div'); head.className = 'card-head'; card.appendChild(head);
    const actions = element('div'); actions.className = 'guide-actions'; head.appendChild(actions);
    actions.appendChild(createWebLink({ name: 'Weesh', publicWeb: true, webUrl: expected.weesh }));
    const addGuideLink = loadFunction(read('community-v6.js'), 'addGuideLink', { document, URL });
    const config = { guide: 'guides/weesh/' };
    addGuideLink(card, { textContent: 'Weesh' }, config);
    addGuideLink(card, { textContent: 'Weesh' }, config);
    expect(head.children).toHaveLength(1);
    expect(actions.children).toHaveLength(2);
    expect(actions.children[1]).toMatchObject({ href: 'https://eclawbot.com/AiHankApps/guides/weesh/', textContent: '查看 APP 介紹' });
  });

  test('web clicks are counted as web clicks, never as the APP introduction; the official site is not counted', () => {
    const record = { name: 'EClawbot', communityId: 'eclawbot' };
    const tracked = [];
    const card = element('article');
    const link = createWebLink({ ...record, publicWeb: true, webUrl: expected.eclawbot });
    link.matches = () => false; link.closest = () => card;
    const click = loadFunction(read('portfolio-analytics.js'), 'click', {
      URL, location: { href: 'https://eclawbot.com/AiHankApps/' }, recordForCard: () => record,
      track: (...args) => tracked.push(args),
    });
    const event = { isTrusted: true, type: 'click', target: { closest: () => link } };
    click(event); expect(tracked).toEqual([['eclawbot', 'web']]);
    link.className = 'guide-link web-link official-site-link'; click(event);
    expect(tracked).toHaveLength(1);
    link.className = 'guide-link'; click(event);
    expect(tracked).toEqual([['eclawbot', 'web'], ['eclawbot', 'intro']]);
    click({ ...event, isTrusted: false }); click({ ...event, type: 'auxclick', button: 2 });
    expect(tracked).toHaveLength(2);
  });

  test.each(['一般', '遊戲'])('a baked-H %s icon restores the selected H on image failure or missing image', category => {
    const createIcon = loadFunction(html, 'createIcon', { document, H_WATERMARK_TIGHT: {} });
    const record = { name: 'Fallback', iconText: 'FB', category, iconHasWatermark: true, icon: 'https://example.com/icon.png' };
    for (const icon of [createIcon(record), createIcon({ ...record, icon: null })]) {
      if (icon.children[0]) icon.children[0].listeners.error();
      expect(icon.className).toBe(`app-icon app-icon--${category === '遊戲' ? 'game' : 'general'}`);
      expect(icon.textContent).toBe('FB');
    }
  });

  test.each([['timehut', true], ['piggy-growth', true]])('%s reuses its accepted baked-watermark asset without a second H overlay', (id, publicApple) => {
    const record = catalog.apps.find(app => app.communityId === id);
    const createIcon = loadFunction(html, 'createIcon', { document, H_WATERMARK_TIGHT: {} });
    const icon = createIcon(record);
    expect(icon.className).toBe('app-icon app-icon--watermarked');
    expect(icon.children[0].src).toBe(record.icon);
    expect(record).toMatchObject({ publicGoogle: true, publicApple });
    const createStoreLink = loadFunction(html, 'createStoreLink', { document });
    const apple = createStoreLink(record.iosUrl, 'apple', record.iosStatus);
    expect(apple.tagName).toBe(publicApple ? 'A' : 'SPAN');
    expect(apple.href).toBe(publicApple ? record.iosUrl : undefined);
  });
});
