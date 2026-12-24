const fs = require('fs');
const path = require('path');

// #956 Hank 2026-12-24 H 定案：沒有所謂會員用的 Muse，
// 會員本身可以是真人也可以是 muse；不提供也不要求會員使用 Muse。
const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

describe('#956 coop member identity wording (H)', () => {
  const leaderboard = read('coop-leaderboard/index.html');
  const portfolio = read('index.html');
  const catalog = read('app-catalog.json');

  test('public leaderboard states members may be human or muse, Muse not provided nor required', () => {
    expect(leaderboard).toContain('會員本身可以是真人，也可以是 muse');
    expect(leaderboard).toContain('不提供 Muse，也不要求會員使用 Muse');
  });

  test('no member-owns-a-Muse wording remains on leaderboard or portfolio copy', () => {
    const banned = ['會員各有', '會員用的 Muse', '由誰提供', '自備 Muse', '取得 Muse', 'Muse 協助經營'];
    for (const phrase of banned) {
      expect(leaderboard).not.toContain(phrase);
      expect(portfolio).not.toContain(phrase);
      expect(catalog).not.toContain(phrase);
    }
  });
});
