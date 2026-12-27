'use strict';

/**
 * What Dream Buddy tells a guest, once, before Muse answers for the first time,
 * and the three whole-message replies that change who answers. Only text and
 * pure functions here; dream-buddy-inference.js decides when they apply.
 *
 * Change NOTICE_VERSION when the meaning of the notice changes: everybody who
 * accepted the older one is told again before Muse answers. Guests who declined
 * are left alone.
 */
const NOTICE_VERSION = '2026-12-27';
const POLICY_URL = 'https://hankhuang0516.github.io/dreambuddy-legal/';
const DEFAULT_LANG = 'zh-Hant';

// lines: the notice. no: keep MiniMax. muse / minimax: switch later on.
// The notice shows `no`; the other ways a guest may put it are in NO_ALSO.
const TEXT = {
    'zh-Hant': {
        lines: ['跟你說一聲：你傳下一則之後，會由 Meta 的 Muse 回答，它來不及時由 MiniMax 回答。',
            '不想換，回「不用」就好，會維持只用 MiniMax。', '請不要輸入敏感的個人資料。', '隱私權政策：'],
        no: '不用', muse: '用 Muse', minimax: '用 MiniMax',
        kept: '好，維持原來的方式。', toMuse: '好，接下來由 Muse 回答，它來不及時由 MiniMax 回答。', toMiniMax: '好，接下來只用 MiniMax 回答。',
    },
    'zh-CN': {
        lines: ['跟你说一声：你发下一条之后，会由 Meta 的 Muse 回答，它来不及时由 MiniMax 回答。',
            '不想换，回“不用”就好，会维持只用 MiniMax。', '请不要输入敏感的个人信息。', '隐私政策：'],
        no: '不用', muse: '用 Muse', minimax: '用 MiniMax',
        kept: '好，维持原来的方式。', toMuse: '好，接下来由 Muse 回答，它来不及时由 MiniMax 回答。', toMiniMax: '好，接下来只用 MiniMax 回答。',
    },
    en: {
        lines: ['A quick note: from your next message, Muse from Meta will answer, and MiniMax will step in when Muse is too slow.',
            'If you would rather not, just reply "No" and only MiniMax will answer.', 'Please don\'t enter sensitive personal details.', 'Privacy policy: '],
        no: 'No', muse: 'Use Muse', minimax: 'Use MiniMax',
        kept: 'Okay, we\'ll keep things as they were.', toMuse: 'Okay, Muse will answer from now on, and MiniMax will step in when Muse is too slow.', toMiniMax: 'Okay, only MiniMax will answer from now on.',
    },
    ja: {
        lines: ['ひとことお知らせです。次のメッセージからは Meta の Muse が返事をします。間に合わないときは MiniMax が返事をします。',
            '変えたくないときは「そのまま」と返してください。これまでどおり MiniMax だけが返事をします。', '機密性の高い個人情報は入力しないでください。', 'プライバシーポリシー：'],
        no: 'そのまま', muse: 'Muse を使う', minimax: 'MiniMax を使う',
        kept: 'はい、これまでどおりにします。', toMuse: 'はい、これからは Muse が返事をします。間に合わないときは MiniMax が返事をします。', toMiniMax: 'はい、これからは MiniMax だけが返事をします。',
    },
    ko: {
        lines: ['잠깐 알려 드려요. 다음 메시지부터는 Meta의 Muse가 답하고, 늦어지면 MiniMax가 답해요.',
            '바꾸고 싶지 않으면 "아니요"라고만 답해 주세요. 지금처럼 MiniMax만 답해요.', '민감한 개인정보는 입력하지 마세요.', '개인정보 처리방침: '],
        no: '아니요', muse: 'Muse 사용', minimax: 'MiniMax 사용',
        kept: '네, 원래대로 할게요.', toMuse: '네, 이제부터 Muse가 답하고, 늦어지면 MiniMax가 답해요.', toMiniMax: '네, 이제부터 MiniMax만 답해요.',
    },
    th: {
        lines: ['ขอบอกสักนิด ตั้งแต่ข้อความถัดไป Muse ของ Meta จะเป็นผู้ตอบ ถ้าตอบไม่ทัน MiniMax จะตอบแทน',
            'ถ้าไม่อยากเปลี่ยน ตอบแค่ "ไม่" ก็พอ จะใช้ MiniMax อย่างเดียวเหมือนเดิม', 'โปรดอย่ากรอกข้อมูลส่วนตัวที่อ่อนไหว', 'นโยบายความเป็นส่วนตัว: '],
        no: 'ไม่', muse: 'ใช้ Muse', minimax: 'ใช้ MiniMax',
        kept: 'ได้เลย ใช้แบบเดิมต่อไป', toMuse: 'ได้เลย ต่อจากนี้ Muse จะเป็นผู้ตอบ ถ้าตอบไม่ทัน MiniMax จะตอบแทน', toMiniMax: 'ได้เลย ต่อจากนี้ MiniMax จะตอบอย่างเดียว',
    },
    vi: {
        lines: ['Báo bạn một chút: từ tin nhắn tiếp theo, Muse của Meta sẽ trả lời; khi Muse không kịp thì MiniMax trả lời.',
            'Nếu không muốn đổi, chỉ cần trả lời "Không", bạn vẫn chỉ dùng MiniMax.', 'Xin đừng nhập thông tin cá nhân nhạy cảm.', 'Chính sách quyền riêng tư: '],
        no: 'Không', muse: 'Dùng Muse', minimax: 'Dùng MiniMax',
        kept: 'Được, mình giữ như cũ.', toMuse: 'Được, từ giờ Muse sẽ trả lời; khi Muse không kịp thì MiniMax trả lời.', toMiniMax: 'Được, từ giờ chỉ MiniMax trả lời.',
    },
    id: {
        lines: ['Sekadar memberi tahu: mulai pesanmu berikutnya, Muse dari Meta yang akan menjawab; kalau Muse tidak sempat, MiniMax yang menjawab.',
            'Kalau tidak mau ganti, cukup balas "Tidak", dan hanya MiniMax yang menjawab.', 'Jangan masukkan data pribadi yang sensitif.', 'Kebijakan privasi: '],
        no: 'Tidak', muse: 'Pakai Muse', minimax: 'Pakai MiniMax',
        kept: 'Baik, tetap seperti semula.', toMuse: 'Baik, mulai sekarang Muse yang menjawab; kalau Muse tidak sempat, MiniMax yang menjawab.', toMiniMax: 'Baik, mulai sekarang hanya MiniMax yang menjawab.',
    },
    ms: {
        lines: ['Makluman ringkas: mulai mesej anda yang seterusnya, Muse daripada Meta akan menjawab; jika Muse tidak sempat, MiniMax akan menjawab.',
            'Jika tidak mahu bertukar, balas "Tidak" sahaja, dan hanya MiniMax akan menjawab.', 'Jangan masukkan data peribadi yang sensitif.', 'Dasar privasi: '],
        no: 'Tidak', muse: 'Guna Muse', minimax: 'Guna MiniMax',
        kept: 'Baik, kekal seperti biasa.', toMuse: 'Baik, mulai sekarang Muse akan menjawab; jika Muse tidak sempat, MiniMax akan menjawab.', toMiniMax: 'Baik, mulai sekarang hanya MiniMax akan menjawab.',
    },
    es: {
        lines: ['Un aviso rápido: a partir de tu próximo mensaje responderá Muse, de Meta; si no llega a tiempo, responderá MiniMax.',
            'Si no quieres cambiar, responde solo "No" y seguirá respondiendo únicamente MiniMax.', 'No escribas datos personales sensibles.', 'Política de privacidad: '],
        no: 'No', muse: 'Usar Muse', minimax: 'Usar MiniMax',
        kept: 'De acuerdo, seguimos como antes.', toMuse: 'De acuerdo, a partir de ahora responderá Muse; si no llega a tiempo, responderá MiniMax.', toMiniMax: 'De acuerdo, a partir de ahora solo responderá MiniMax.',
    },
    fr: {
        lines: ['Petite information : dès votre prochain message, c\'est Muse, de Meta, qui répondra ; s\'il tarde trop, MiniMax prendra le relais.',
            'Si vous préférez ne rien changer, répondez simplement « Non » : seul MiniMax répondra.', 'N\'écrivez pas de données personnelles sensibles.', 'Politique de confidentialité : '],
        no: 'Non', muse: 'Utiliser Muse', minimax: 'Utiliser MiniMax',
        kept: 'D\'accord, on continue comme avant.', toMuse: 'D\'accord, Muse répondra désormais ; s\'il tarde trop, MiniMax prendra le relais.', toMiniMax: 'D\'accord, seul MiniMax répondra désormais.',
    },
    de: {
        lines: ['Kurz zur Info: Ab deiner nächsten Nachricht antwortet Muse von Meta. Ist Muse zu langsam, antwortet MiniMax.',
            'Wenn du das nicht möchtest, antworte einfach „Nein“, dann antwortet weiter nur MiniMax.', 'Gib bitte keine sensiblen persönlichen Daten ein.', 'Datenschutzerklärung: '],
        no: 'Nein', muse: 'Muse nutzen', minimax: 'MiniMax nutzen',
        kept: 'Gut, es bleibt alles wie bisher.', toMuse: 'Gut, ab jetzt antwortet Muse. Ist Muse zu langsam, antwortet MiniMax.', toMiniMax: 'Gut, ab jetzt antwortet nur noch MiniMax.',
    },
    pt: {
        lines: ['Um aviso rápido: a partir da sua próxima mensagem, quem responde é o Muse, da Meta; se ele demorar demais, a MiniMax responde.',
            'Se preferir não mudar, responda só "Não" e apenas a MiniMax continuará respondendo.', 'Não digite dados pessoais sensíveis.', 'Política de privacidade: '],
        no: 'Não', muse: 'Usar Muse', minimax: 'Usar MiniMax',
        kept: 'Certo, continua como antes.', toMuse: 'Certo, de agora em diante o Muse responde; se ele demorar demais, a MiniMax responde.', toMiniMax: 'Certo, de agora em diante só a MiniMax responde.',
    },
    hi: {
        lines: ['एक छोटी सी बात: आपके अगले संदेश से जवाब Meta का Muse देगा; वह समय पर न दे पाए तो MiniMax देगा।',
            'बदलना न चाहें तो बस "नहीं" लिखें, तब सिर्फ़ MiniMax ही जवाब देगा।', 'कृपया संवेदनशील निजी जानकारी न लिखें।', 'गोपनीयता नीति: '],
        no: 'नहीं', muse: 'Muse इस्तेमाल करें', minimax: 'MiniMax इस्तेमाल करें',
        kept: 'ठीक है, पहले जैसा ही रहेगा।', toMuse: 'ठीक है, अब से Muse जवाब देगा; वह समय पर न दे पाए तो MiniMax देगा।', toMiniMax: 'ठीक है, अब से सिर्फ़ MiniMax जवाब देगा।',
    },
    ar: {
        lines: ['تنبيه بسيط: ابتداءً من رسالتك التالية سيجيبك Muse التابع لشركة Meta، وإذا تأخر فسيجيبك MiniMax.',
            'إذا لم ترغب في التغيير فأرسل "لا" فقط، وسيبقى MiniMax وحده من يجيبك.', 'يُرجى عدم إدخال بيانات شخصية حساسة.', 'سياسة الخصوصية: '],
        no: 'لا', muse: 'استخدم Muse', minimax: 'استخدم MiniMax',
        kept: 'حسنًا، سنبقى كما كنا.', toMuse: 'حسنًا، سيجيبك Muse من الآن فصاعدًا، وإذا تأخر فسيجيبك MiniMax.', toMiniMax: 'حسنًا، سيجيبك MiniMax وحده من الآن فصاعدًا.',
    },
};

const textFor = lang => TEXT[lang] || TEXT[DEFAULT_LANG];
const notice = lang => textFor(lang).lines.join('\n') + POLICY_URL;

// The whole message has to be the word: spaces, punctuation, case and full-width
// forms (and Arabic vowel marks) do not count, anything else makes it an ordinary message.
const bare = text => String(text).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\p{C}\u064b-\u0652]/gu, '');
const NO_ALSO = [
    '不用了', '不用謝謝', '不用了謝謝', '不要', '不要了', '不要謝謝', '不必', '不必了', '不了', '先不用', '先不要', '不換', '不想換',
    '不用谢谢', '不用了谢谢', '不要谢谢', '不换', '不想换',
    'no thanks', 'no thank you', 'nope', 'nah', "don't", "don't change", 'not now',
    'いいえ', 'いや', 'いらない', 'いりません', '結構です', 'けっこうです', 'やめて', 'このまま', 'このままで', 'そのままで', 'そのままでいい', '変えないで',
    '아니', '아뇨', '아니오', '싫어', '싫어요', '괜찮아요', '괜찮습니다', '필요 없어요', '그대로', '그대로 해주세요',
    'ไม่ต้อง', 'ไม่เอา', 'ไม่เป็นไร', 'ไม่ครับ', 'ไม่ค่ะ', 'ไม่คะ', 'ไม่ต้องครับ', 'ไม่ต้องค่ะ', 'ไม่เอาครับ', 'ไม่เอาค่ะ', 'ไม่ ขอบคุณ', 'ไม่เปลี่ยน',
    'không cần', 'không muốn', 'không đổi', 'không cảm ơn', 'không, cám ơn', 'không cần đâu', 'thôi', 'khong',
    'tidak usah', 'tidak perlu', 'tidak mau', 'tidak, terima kasih', 'nggak', 'enggak', 'gak', 'ga', 'gak usah', 'nggak usah', 'jangan',
    'tak', 'tak nak', 'tak mahu', 'tak perlu', 'tak payah', 'tidak mahu', 'tak, terima kasih',
    'no gracias', 'no quiero', 'mejor no', 'non merci', 'pas la peine', 'pas besoin',
    'nein danke', 'nee', 'ne', 'nicht nötig', 'lieber nicht',
    'não obrigado', 'não obrigada', 'não quero', 'nao', 'nao obrigado', 'nao obrigada', 'melhor não',
    'नहीं धन्यवाद', 'नहीं चाहिए', 'मत बदलो', 'मत बदलिए', 'रहने दो', 'रहने दीजिए', 'nahi', 'nahin',
    'لا شكرا', 'لا أريد', 'لا اريد', 'لا داعي', 'كلا',
];
const WORDS = new Map(NO_ALSO.map(text => [bare(text), 'no']));
for (const row of Object.values(TEXT)) {
    for (const choice of ['no', 'muse', 'minimax']) WORDS.set(bare(row[choice]), choice);
}
const choiceIn = message => WORDS.get(bare(message)) || null;

const SIMPLIFIED = /[梦见说话这们从来时间开关门为马鸟鱼车长东龙乐觉过还会对让给红绿蓝飞电脑妈亲爱]/g;
const TRADITIONAL = /[夢見說話這們從來時間開關門為馬鳥魚車長東龍樂覺過還會對讓給紅綠藍飛電腦媽親愛]/g;
const LATIN_WORDS = {
    en: 'i the a an was were and my in of it had hi hello dream dreamed dreamt dreams that with but she he they me you is to there',
    es: 'yo el la los las un una y mi que en con soñé sueño hola estaba había pero era de me se por muy',
    pt: 'eu o os as um uma e meu minha que em com sonhei sonho olá oi estava havia mas não era de me no na muito',
    fr: 'je le la les un une et mon ma dans avec rêvé rêve bonjour était mais il elle des du que qui sur',
    de: 'ich der die das ein eine und mein meine im in mit geträumt traum hallo war aber nicht von habe es auf',
    id: 'aku saya kamu dan yang di mimpi bermimpi halo ada tapi tidak dengan itu ini semalam bisa karena sedang banget',
    ms: 'saya awak dan yang di mimpi bermimpi helo ada tetapi tidak dengan itu ini malam tadi boleh kerana sedang sangat',
};
const LATIN_SETS = Object.entries(LATIN_WORDS).map(([lang, words]) => [lang, new Set(words.split(' '))]);
const hits = (text, pattern) => (text.match(pattern) || []).length;

/** The language the guest is writing in, or null when the text does not tell. */
function detectLang(text) {
    const value = String(text || '').normalize('NFC');
    // Not one stray character: Taiwanese guests write a lone の in Chinese.
    if (hits(value, /[\u3040-\u309f\u30a0-\u30ff]/g) >= 2) return 'ja';
    for (const [lang, pattern] of [['ko', /[\uac00-\ud7af]/g], ['th', /[\u0e00-\u0e7f]/g],
        ['hi', /[\u0900-\u097f]/g], ['ar', /[\u0600-\u06ff]/g]]) {
        if (hits(value, pattern) >= 2) return lang;
    }
    if (/\p{Script=Han}/u.test(value)) {
        return hits(value, SIMPLIFIED) > hits(value, TRADITIONAL) ? 'zh-CN' : 'zh-Hant';
    }
    const lower = value.toLowerCase();
    if (/[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/.test(lower)) return 'vi';
    const words = lower.match(/[\p{L}']+/gu) || [];
    const scores = LATIN_SETS.map(([lang, set]) => [lang, words.filter(word => set.has(word)).length])
        .sort((a, b) => b[1] - a[1]);
    return scores[0][1] > 0 && scores[0][1] > scores[1][1] ? scores[0][0] : null;
}

/** texts: newest first. The newest message that tells wins. */
function langOf(texts) {
    for (const text of texts) {
        const lang = detectLang(text);
        if (lang) return lang;
    }
    return DEFAULT_LANG;
}

module.exports = { NOTICE_VERSION, POLICY_URL, DEFAULT_LANG, TEXT, NO_ALSO, textFor, notice, choiceIn, detectLang, langOf };
