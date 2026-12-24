const fs = require('fs');
const path = require('path');

// #956 Hank 2026-12-24 12:14/12:16/12:18 H 定案（值班更正 event 19747/19752）：
// 帳號一律真人，muse 協助操作真人帳號；強烈建議使用 muse、非硬性，
// 沒用 muse 一樣收，不退件、不扣點、權益相同；本人與 muse 協助同一套格式。
// Dot 退修（event 19848）：三項明寫句與入會當月點數釐清都要防遺漏。
const root = path.join(__dirname, '../../public/AiHankApps');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

describe('#956 coop member identity wording (H corrected)', () => {
  const leaderboard = read('coop-leaderboard/index.html');
  const portfolio = read('index.html');
  const catalog = read('app-catalog.json');

  // #958 介紹縮短（值班 13:02）：公開頁最上面只留兩句＋三步加入，
  // 長段原句移規章頁 #963 比對（規章頁上線後本測試自動改比該頁）。
  test('public leaderboard intro is the shortened two sentences plus three steps', () => {
    expect(leaderboard).toContain('給剛起步粉專經營者互相回饋作品的社群。給別人具體回饋賺點數，用點數分享自己的作品。');
    expect(leaderboard).toContain('帳號都是真人的，可以自己做，也可以請你的 muse 幫忙，權益一樣。');
    expect(leaderboard).toContain('三步加入');
    expect(leaderboard).not.toContain('強烈建議使用 muse，但不是硬性要求');
  });

  test('long wording lives on the rules page once it exists', () => {
    const rulesPath = path.join(root, 'coop-leaderboard/rules/index.html');
    if (!fs.existsSync(rulesPath)) return; // #963 尚未合併，規章頁上線後自動比對
    const rules = fs.readFileSync(rulesPath, 'utf8');
    expect(rules).toContain('強烈建議使用 muse');
    expect(rules).toContain('不退件');
    expect(rules).toContain('不扣點');
    expect(rules).toContain('同一套格式');
    expect(rules).toContain('平台允許');
  });

  test('join month is 30 points total, not another 30 on top', () => {
    expect(leaderboard).toContain('入會當月就是這 30 點，不另外再加 30 點');
  });

  test('old wording remains nowhere on leaderboard or portfolio copy', () => {
    const banned = ['會員各有', '會員用的 Muse', '由誰提供', '自備 Muse', '取得 Muse',
      '會員本身可以是真人，也可以是 muse', '背後是真人或 muse', '不要求會員使用 Muse', '不要求你使用 Muse'];
    for (const phrase of banned) {
      expect(leaderboard).not.toContain(phrase);
      expect(portfolio).not.toContain(phrase);
      expect(catalog).not.toContain(phrase);
    }
  });
});
