'use strict';
const fs = require('fs');
const path = require('path');
const { TEXT, NO_ALSO, POLICY_URL, notice, choiceIn, detectLang, langOf } = require('../../dream-buddy-muse-notice');

test('繁體中文的說明就是定案的四句', () => {
    expect(notice('zh-Hant')).toBe('跟你說一聲：你傳下一則之後，會由 Meta 的 Muse 回答，它來不及時由 MiniMax 回答。\n'
        + '不想換，回「不用」就好，會維持只用 MiniMax。\n請不要輸入敏感的個人資料。\n'
        + '隱私權政策：https://hankhuang0516.github.io/dreambuddy-legal/');
    expect(TEXT['zh-Hant'].kept).toBe('好，維持原來的方式。');
});

test.each(Object.keys(TEXT))('%s：四行、寫到兩家、寫出要回的那個詞、附政策連結', lang => {
    const row = TEXT[lang];
    const lines = notice(lang).split('\n');
    expect(lines).toHaveLength(4);
    for (const name of ['Meta', 'Muse', 'MiniMax']) expect(lines[0]).toContain(name);
    expect(lines[1]).toContain(row.no);
    expect(lines[1]).toContain('MiniMax');
    expect(lines[3].endsWith(POLICY_URL)).toBe(true);
    for (const key of ['kept', 'toMuse', 'toMiniMax']) expect(row[key].trim()).toBeTruthy();
    expect([choiceIn(row.no), choiceIn(row.muse), choiceIn(row.minimax)]).toEqual(['no', 'muse', 'minimax']);
});

test('整則就是那個詞才算；空白、標點、全形和大小寫不計', () => {
    for (const text of ['不用', ' 不用。', '「不用」！', '\n不用\n', 'NO', 'Ｎｏ.', 'não!']) expect(choiceIn(text)).toBe('no');
    for (const text of ['用Muse', '用 muse。', 'use muse!']) expect(choiceIn(text)).toBe('muse');
    for (const text of ['用MiniMax', 'Usar MiniMax.']) expect(choiceIn(text)).toBe('minimax');
    for (const text of ['我夢到不用上班', '他說「不用」就走了', '不用 不用', 'no one was there', 'I use Muse at work', '', '。', '🙂']) {
        expect(choiceIn(text)).toBeNull();
    }
});

test('同樣意思的說法也算拒絕，但不能是同意、換服務或一般的夢', () => {
    for (const text of ['不用了', '不要', '不要了', '不要了！', 'no', 'No thanks', 'no, thank you.', 'いいえ', '아뇨', 'ไม่ต้อง', 'Không cần',
        'Tidak usah', 'Tak nak', 'No, gracias', 'Non, merci', 'Nein danke', 'Não, obrigada', 'नहीं चाहिए', 'لا شكرًا', 'لا أريد', 'Don’t']) {
        expect([text, choiceIn(text)]).toEqual([text, 'no']);
    }
    for (const text of NO_ALSO) expect([text, choiceIn(text)]).toEqual([text, 'no']);
    for (const text of ['好', '可以', '要', 'ok', 'yes', '不要跑', '我不要了那隻貓', 'no thanks to him I fell']) expect(choiceIn(text)).toBeNull();
    for (const row of Object.values(TEXT)) expect([choiceIn(row.muse), choiceIn(row.minimax)]).toEqual(['muse', 'minimax']);
});

test.each([
    ['我夢到一隻白鹿', 'zh-Hant'], ['我梦见一只白鹿', 'zh-CN'], ['我の夢', 'zh-Hant'], ['大きな鳥の夢を見た', 'ja'],
    ['하얀 사슴이 나왔어', 'ko'], ['I dreamed of a white deer', 'en'], ['Soñé con un ciervo blanco', 'es'],
    ['Sonhei com um cervo branco', 'pt'], ["J'ai rêvé d'un cerf dans la forêt", 'fr'],
    ['Ich habe von einem Hirsch geträumt', 'de'], ['Aku mimpi rusa putih semalam', 'id'],
    ['Saya bermimpi rusa putih malam tadi', 'ms'], ['Tôi mơ thấy con hươu trắng', 'vi'],
    ['ฉันฝันเห็นกวางขาว', 'th'], ['मैंने सफ़ेद हिरण देखा', 'hi'], ['حلمت بغزال أبيض', 'ar'],
    ['🙂', null], ['123', null], ['zzz', null],
])('語言：%s → %s', (text, lang) => expect(detectLang(text)).toBe(lang));

test('最新一則看不出來就看前幾則，都看不出來用繁體中文', () => {
    expect(langOf(['🙂', 'I dreamed of the sea', '我夢到海'])).toBe('en');
    expect(langOf(['🙂', '...'])).toBe('zh-Hant');
    expect(langOf([])).toBe('zh-Hant');
});

test('隱私權政策 8 種語言寫的三個詞，就是伺服器認得的那三個', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/privacy-policy.html'), 'utf8');
    const sections = [...html.matchAll(/<h2>7\.[^<]*Dream Buddy[^<]*<\/h2>\s*<p>([^]*?)<\/p>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
    ['zh-Hant', 'zh-CN', 'en', 'ja', 'ko', 'vi', 'th', 'id'].forEach((lang, i) => {
        for (const key of ['no', 'muse', 'minimax']) expect(sections[i]).toMatch(new RegExp('["「“]' + TEXT[lang][key] + '["」”]'));
    });
});
