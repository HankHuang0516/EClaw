'use strict';
const fs = require('fs');
const path = require('path');

const read = file => fs.readFileSync(path.join(__dirname, '../../..', file), 'utf8');
const POLICY = 'https://hankhuang0516.github.io/dreambuddy-legal/privacy.html';
// The text has to be true both before and after Muse is opened to everybody, so it names both services and no date or stage.
// What was promised while the notice was planned as a chat message. Agreement is now a ticked box in the app.
const CHAT_NOTICE = /「不用」|“不用”|"No"|“No”|「そのまま」|"아니요"|"ไม่"|"Không"|"Tidak"|« Non »|„Nein“|"Não"|"नहीं"|"لا"|「用 (?:Muse|MiniMax)」/;
// The box, and MiniMax for apps without it. In the order of the page: zh-TW, zh-CN, en, ja, ko, vi, th, id.
const AGREED = [/勾選同意.*舊版 App 一律由 MiniMax/, /勾选同意.*旧版 App 一律由 MiniMax/, /ticked the box.*Older versions.*always answered by MiniMax/,
    /チェックを入れて同意.*必ず MiniMax/, /체크하고 동의.*항상 MiniMax/, /đánh dấu đồng ý.*luôn do MiniMax/,
    /ทำเครื่องหมายยินยอม.*MiniMax เสมอ/, /mencentang persetujuan.*selalu dijawab (?:oleh )?MiniMax/];
const GUIDE = { 'zh-CN': AGREED[1], en: AGREED[2], ja: AGREED[3], ko: AGREED[4], vi: AGREED[5], th: AGREED[6], id: AGREED[7],
    ms: /menandakan persetujuan.*sentiasa dijawab oleh MiniMax/, es: /marcaste la casilla.*siempre responde MiniMax/,
    fr: /coché la case.*toujours MiniMax/, de: /Kästchen zur Zustimmung.*immer MiniMax/, pt: /marcou a caixa.*sempre a MiniMax/,
    hi: /सहमति का बॉक्स.*हमेशा MiniMax/, ar: /مربع الموافقة.*MiniMax دائمًا/ };
const STAGE = /目前|目前由|準備中|尚未|日後|之後若|currently|at present|planned|not enabled|later|現在は|準備中|현재|준비 중|Hiện tại|Hiện do|đang chuẩn bị|ปัจจุบัน|ตอนนี้|กำลังเตรียม|Saat ini|masih disiapkan|Buat masa ini|Zurzeit|actuellement|pour l'instant|Ahora|Hoje|अभी|حاليًا/i;

function names(text, where) {
    for (const name of ['Muse', 'Meta', 'MiniMax']) if (!text.includes(name)) throw new Error(`${where}: ${name} missing`);
    const stage = text.match(STAGE);
    if (stage) throw new Error(`${where}: says "${stage[0]}", which is wrong either before or after the switch`);
}

test('夢話夥伴介紹頁：說明由 Muse 或 MiniMax 回答，切換前後都成立', () => {
    const html = read('backend/public/AiHankApps/guides/dreambuddy/index.html');
    expect(html).toContain('由 Meta 的 Muse 或 MiniMax 回覆');
    expect(html).toContain('Muse 沒能及時完成時，同一則內容會改由 MiniMax 處理');
    expect(html).toContain('只有在 App 第一次使用的視窗裡勾選同意，內容才會交給 Muse；沒有這個視窗的舊版 App 一律由 MiniMax 回覆。');
    expect(html).toContain('兩家各依自己的政策處理資料。請勿輸入敏感個資。');
    expect(html).toContain(POLICY);
    expect(html).not.toMatch(/本機模型|夢境不會離開裝置|尚未對一般使用者啟用|目前由 MiniMax/);
});

test('介紹頁 14 種翻譯都寫到兩家，也連到隱私權政策', () => {
    const dir = path.join(__dirname, '../../public/AiHankApps/guides/dreambuddy/i18n');
    const files = fs.readdirSync(dir).filter(name => /^[a-zA-Z-]+\.js$/.test(name));
    expect(files).toHaveLength(14);
    for (const file of files) {
        const window = {};
        new Function('window', fs.readFileSync(path.join(dir, file), 'utf8'))(window);
        const rows = Object.entries(Object.values(window.COOP_I18N_DICT)[0]).filter(([key]) => key.includes('MiniMax'));
        expect(rows).toHaveLength(2);
        for (const [key, value] of rows) { names(key, `${file} key`); names(value, file); }
        const where = rows.find(([, value]) => value.includes(POLICY));
        expect(where[1]).toMatch(GUIDE[file.slice(0, -3)]);
        expect(where[1]).not.toMatch(CHAT_NOTICE);
    }
});

test('EClaw 隱私權政策 8 種語言和 PRIVACY_POLICY.md 都寫到兩家', () => {
    const html = read('backend/public/privacy-policy.html');
    const sections = [...html.matchAll(/<h2>7\.[^<]*Dream Buddy[^<]*<\/h2>\s*<p>([^]*?)<\/p>/g)].map(m => m[1]);
    expect(sections).toHaveLength(8);
    const md = [...read('PRIVACY_POLICY.md').matchAll(/## 8\.5 [^\n]*Dream Buddy[^\n]*\n([^]*?)\n## /g)].map(m => m[1]);
    expect(md).toHaveLength(2);
    [...sections, ...md].forEach((body, i) => {
        names(body, `section ${i + 1}`);
        expect(body).toContain(POLICY);
        expect(body).toMatch([...AGREED, AGREED[0], AGREED[2]][i]);
        expect(body).not.toMatch(CHAT_NOTICE);
    });
});

test('Muse 仍預設只給名單內的測試裝置', () => {
    // Muse answers listed test devices only, until DREAM_BUDDY_MUSE_AUDIENCE is set to "all".
    const code = fs.readFileSync(path.join(__dirname, '../../dream-buddy-inference.js'), 'utf8');
    expect(code).toContain("const forGuests = () => String(museAudience() || '').trim().toLowerCase() === 'all';");
    expect(code).toContain('(museForAll() && version === CONSENT_VERSION)');
});
