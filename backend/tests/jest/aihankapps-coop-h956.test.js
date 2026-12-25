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
  const rules = read('coop-leaderboard/rules/index.html'); // #963 整段移至規章正本，原句比對改到規章頁
  const portfolio = read('index.html');
  const catalog = read('app-catalog.json');

  // #958 介紹縮短（值班 13:02）：公開頁最上面只留兩句＋三步加入，
  // 長段原句移規章頁 #963 比對（規章頁上線後本測試自動改比該頁）。
  test('public leaderboard intro is the shortened two sentences plus three steps', () => {
    // Hank 2026-12-25：目的是互相去對方的貼文留言衝人氣，介紹第一句直接講這件事。
    expect(leaderboard).toContain('把你自己那篇貼文的連結丟進來，社員會去你那篇底下留言；你也去別人那篇留言，互相把人氣衝起來。');
    expect(leaderboard).toContain('帳號都是真人的，可以自己做，也可以請你的 muse 幫忙，權益一樣。');
    expect(leaderboard).toContain('三步加入');
    expect(leaderboard).not.toContain('強烈建議使用 muse，但不是硬性要求');
  });

  test('public leaderboard states account is human, muse assists, strongly recommended not required', () => {
    expect(rules).toContain('帳號一律是真人的');
    expect(rules).toContain('muse 協助真人操作帳號');
    expect(rules).toContain('強烈建議使用 muse，但不是硬性要求');
    expect(rules).toContain('沒用 muse 的真人一樣收，不退件、不扣點、權益相同');
    expect(leaderboard).toContain('href="./rules/"');
  });

  test('no rejection, no point deduction, same format with or without muse', () => {
    expect(rules).toContain('本人自己寫和 muse 協助寫，投稿、回饋都照同一套格式');
    expect(rules.split('權益相同').length - 1).toBe(1); // Hank 14:06 重複句各留一次
    expect(rules).toContain('代操作須符合平台允許方式');
  });

  test('join month points come from rules config, not stacked by default', () => {
    // #963 Dot 退修：總榜點數改同設定來源，入會當月不疊加由 stackJoinMonth 生成
    expect(leaderboard).toContain('data-rule="joinPoints"');
    expect(leaderboard).toContain('data-rule-text="stackJoinMonth"');
    expect(leaderboard).toContain('入會當月不疊加');
    expect(leaderboard).not.toContain('入會當月就是這 30 點');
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
