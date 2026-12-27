'use strict';

// The policy is written in three places: the web page, PRIVACY_POLICY.md and the Android app.
// They used to say "we do not collect your e-mail" and "not shared with anyone", which was not true.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

// Account line, sign-in line, photo line, who receives a position or a voice message.
const WORDS = {
    'zh-TW': ['電子郵件地址及加密密碼', '顯示名稱與頭像', '聊天照片', 'AI Agent 可能由其他人架設'],
    'zh-CN': ['电子邮件地址及加密密码', '显示名称与头像', '聊天照片', 'AI Agent 可能由其他人架设'],
    en: ['mail address and encrypted password', 'display name and picture', 'Chat photos', 'An AI Agent may be run by someone else'],
    ja: ['メールアドレスと暗号化されたパスワード', '表示名とプロフィール画像', 'チャットの写真', '他の人が運用している場合があり'],
    ko: ['이메일 주소 및 암호화된 비밀번호', '표시 이름과 프로필 사진', '채팅 사진', '다른 사람이 운영할 수 있으며'],
    vi: ['ịa chỉ email và mật khẩu được mã hóa', 'tên hiển thị và ảnh đại diện', 'Ảnh trong trò chuyện', 'có thể do người khác vận hành'],
    th: ['อีเมลและรหัสผ่านที่เข้ารหัส', 'ชื่อที่แสดงและรูปโปรไฟล์', 'รูปภาพในแชต', 'อาจดูแลโดยบุคคลอื่น'],
    id: ['lamat email dan kata sandi terenkripsi', 'nama tampilan dan foto profil', 'Foto obrolan', 'dapat dijalankan oleh orang lain'],
    ms: ['alamat e-mel dan kata laluan', 'nama paparan dan gambar profil', 'Foto sembang', 'mungkin dikendalikan oleh orang lain'],
    es: ['correo electrónico y contraseña cifrada', 'nombre visible y la foto de perfil', 'Fotos del chat', 'puede estar gestionado por otra persona'],
    fr: ['adresse e-mail et mot de passe chiffré', 'nom affiché et la photo de profil', 'Photos dans le chat', 'peut être géré par une autre personne'],
    de: ['E-Mail-Adresse und verschlüsseltes Passwort', 'Anzeigenamen und das Profilbild', 'Chat-Fotos', 'kann von jemand anderem betrieben werden'],
    hi: ['ईमेल पता और एन्क्रिप्ट किया हुआ पासवर्ड', 'डिस्प्ले नाम और प्रोफ़ाइल फ़ोटो', 'चैट की फ़ोटो', 'कोई और व्यक्ति चला सकता है'],
    ar: ['عنوان البريد الإلكتروني وكلمة المرور المشفّرة', 'اسم العرض وصورة الملف الشخصي', 'صور الدردشة', 'شخصٌ آخر'],
};
const expectAll = (text, lang) => { for (const words of WORDS[lang]) expect(text).toContain(words); };

test.each(['zh-TW', 'zh-CN', 'en', 'ja', 'ko', 'vi', 'th', 'id'])('web page, %s', lang => {
    const page = read('backend/public/privacy-policy.html');
    expectAll(page.split(/(?=<div data-lang=")/).find(part => part.startsWith(`<div data-lang="${lang}"`)), lang);
});

test('PRIVACY_POLICY.md, both languages', () => {
    const [zh, en] = read('PRIVACY_POLICY.md').split('# Privacy Policy and OpenClaw');
    expectAll(zh, 'zh-TW');
    expectAll(en.replace('Chat Photos', 'Chat photos'), 'en');
    expect(zh).not.toMatch(/❌ 您的(姓名|相機)|分享給任何第三方/);
    expect(en).not.toMatch(/❌ Your (name|camera)|shared with any third party/);
});

const FOLDERS = { values: 'en', 'values-zh-rTW': 'zh-TW', 'values-zh-rCN': 'zh-CN', 'values-in': 'id' };
const folders = fs.readdirSync(path.join(ROOT, 'app/src/main/res')).filter(name => /^values(-[a-z]{2}(-r[A-Z]{2})?)?$/.test(name)
    && fs.existsSync(path.join(ROOT, 'app/src/main/res', name, 'strings.xml')));
test.each(folders)('Android, %s', folder => {
    const found = /<string name="privacy_policy_content"[^>]*>([^]*?)<\/string>/.exec(read(`app/src/main/res/${folder}/strings.xml`));
    if (!found) return expect(['values-it', 'values-pt-rBR', 'values-ru']).toContain(folder); // these show the English text
    const text = found[1];
    expectAll(text, FOLDERS[folder] || folder.replace('values-', ''));
    expect(text.match(/^\s*- /gm)).toHaveLength(9); // eight things collected, one that is not
    // Android joins lines unless they end in \n, and shows &lt;b&gt; as it is.
    const lines = text.trim().split(/\r?\n/);
    for (const line of lines.slice(0, -1)) expect(line).toMatch(/\\n$/);
    expect(text).not.toContain('&lt;');
});

test('the full text in the web settings, all 15 languages', () => {
    const texts = [...read('backend/public/shared/i18n.js').matchAll(/"settings_privacy_content": "((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
    expect(texts).toHaveLength(15);
    const words = { ...WORDS, pt: ['endereço de e-mail e senha criptografada', 'nome de exibição e a foto do perfil', 'Fotos na conversa'] };
    for (const [lang, [account, signIn, photos]] of Object.entries(words)) {
        const text = texts.filter(item => item.includes(account));
        expect(`${lang} ${text.length}`).toBe(`${lang} 1`);
        const lines = text[0].split('<br>').filter(line => line.startsWith('- '));
        expect(lines).toHaveLength(10);
        expect(lines[1]).toContain(signIn);
        expect(lines[9]).toContain(photos);
    }
});
