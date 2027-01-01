'use strict';
const fs = require('fs');
const path = require('path');
const { updateNoticeEnabled, updateNoticeMessage, postUpdateNoticeOnce } = require('../../aihankapps-discord');

describe('update notice (board 1569)', () => {
  test('switch is off by default', () => {
    expect(updateNoticeEnabled({})).toBe(false);
    expect(updateNoticeEnabled({ AIHANKAPPS_DISCORD_UPDATE_NOTICE: '0' })).toBe(false);
    expect(updateNoticeEnabled({ AIHANKAPPS_DISCORD_UPDATE_NOTICE: '1' })).toBe(true);
  });

  test('posts once and pins; restart with saved state does not repost', async () => {
    const calls = [];
    const client = { request: async (method, route, body) => { calls.push([method, route, body]); return { id: 'm1' }; } };
    const first = await postUpdateNoticeOnce(client, 'chan', {}, { enabled: true, apps: [] });
    expect(first.posted).toBe(true);
    expect(calls.map(c => c[0])).toEqual(['POST', 'PUT']);
    expect(calls[1][1]).toBe('/channels/chan/pins/m1');
    const again = await postUpdateNoticeOnce(client, 'chan', { updateNotice: first.state }, { enabled: true, apps: [] });
    expect(again).toEqual({ posted: false, reason: 'already-posted' });
    expect(calls).toHaveLength(2);
  });

  test('disabled switch posts nothing', async () => {
    const client = { request: async () => { throw new Error('must not be called'); } };
    expect(await postUpdateNoticeOnce(client, 'chan', {}, { enabled: false, apps: [] }))
      .toEqual({ posted: false, reason: 'disabled' });
  });

  test('empty app list shows no app names; listed apps carry store links', () => {
    expect(updateNoticeMessage([])).not.toContain('受影響的 App');
    const msg = updateNoticeMessage([{ name: '範例', appStoreUrl: 'https://apps.apple.com/app/id1', googlePlayUrl: 'https://play.google.com/store/apps/details?id=x' }]);
    expect(msg).toContain('範例');
    expect(msg).toContain('https://apps.apple.com/app/id1');
    expect(msg).toContain('https://play.google.com/store/apps/details?id=x');
  });

  test('portfolio banner has all 15 languages with title, body, discord and community labels', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/update-notice.js'), 'utf8');
    const langs = ['en', 'zh-Hant', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];
    for (const lang of langs) {
      // title/body may be double-quoted when the text itself contains apostrophes (en, fr).
      const block = src.match(new RegExp(`'${lang}': \\{ title: (?:'([^']*)'|"([^"]*)"), body: (?:'([^']*)'|"([^"]*)"), apps: '([^']*)', discord: '([^']*)', community: '([^']*)' \\}`));
      expect(block).not.toBeNull();
      const fields = [block[1] || block[2], block[3] || block[4], block[5], block[6], block[7]];
      for (const field of fields) expect(field.length).toBeGreaterThan(0);
    }
    const apps = JSON.parse(fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/update-notice-apps.json'), 'utf8'));
    expect(Array.isArray(apps)).toBe(true);
  });

  test('discord entry survives coop-lang-change rebuild of traffic summary', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/portfolio-analytics.js'), 'utf8');
    const handler = src.slice(src.indexOf("addEventListener('coop-lang-change'"));
    expect(handler).toContain("querySelector('.portfolio-discord-entry')");
    expect(handler).toContain('insertBefore(discordEntry');
    const html = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/index.html'), 'utf8');
    expect(html).toContain('portfolio-analytics.js?v=1569-discord-entry');
  });

  test('notice says address already retired; web and discord zh-Hant identical', () => {
    const zh = '我們在 2027 年 1 月把伺服器搬到新主機，舊版 App 用的網址已經停用。請到 App Store 或 Google Play 更新到最新版，更新後就能正常使用。更新後還是連不上，請到 Discord 的問題回報告訴我們。';
    const web = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/update-notice.js'), 'utf8');
    const discord = fs.readFileSync(path.join(__dirname, '../../aihankapps-discord.js'), 'utf8');
    expect(web).toContain(zh);
    expect(discord).toContain(zh);
    for (const future of ['會停用','会停用','will be retired','停止します','중단됩니다','จะถูกปิด','sẽ ngừng','akan dihentikan','dejará de funcionar','sera retirée','wird abgeschaltet','será desativado','बंद कर दिया जाएगा','وسيتوقف']) {
      expect(web).not.toContain(future);
    }
    expect(discord).not.toContain('會停用');
    const html = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/index.html'), 'utf8');
    expect(html).toContain('update-notice.js?v=1569-retired');
  });
});
