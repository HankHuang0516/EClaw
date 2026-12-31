'use strict';

// What an answer must pass before a guest of Dream Buddy sees it, whoever wrote it.
// SELF_RULE (dream-buddy-inference.js) asks for the wording; this makes sure of it.

// No URL, no contact details, no key-like string, no code.
const FORBIDDEN = [
    /https?:\/\//i, /\bwww\./i, // URL
    /[^\s@]+@[^\s@]+\.[^\s@]+/, // email / contact
    /(?:\+?\d[\s-]?){8,}\d/, // phone-like digit run
    /```/, /<\/?[a-z][^>]*>/i, // code fence / markup
    /\b(?:sk|ghp|gho|xox[baprs]|AKIA)[-_A-Za-z0-9]{8,}/, // key-like prefixes
    /\bBearer\s+[^\s]{8,}/i,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b[0-9a-f]{40,}\b/i, // long hex secret
    /\b[A-Za-z0-9+/=_-]{48,}\b/, // long token-like run
];

// Names that mean nothing else.
const NAMES = /\b(?:mini[\s-]?max|open\s?ai|chat\s?gpt|gpt[\s-]?\d\w*|anthropic|deep\s?seek|qwen|meta\s?ai|muse\s?spark|llama[\s-]?\d[\d.]*)\b|通[義义]千[問问]|文心一言|豆包|海螺\s?AI|稀宇|[臉脸][書书]\s?AI|月之暗面/i;
// Names that are also a word, a painter, a star sign or a shop: only as what the speaker is, or who made it.
const ALSO_WORDS = '(?:\\b(?:meta|muse|gpt|claude|gemini|llama|mistral|grok|copilot|perplexity|kimi|google|microsoft|facebook|alibaba|amazon|apple|byte\\s?dance|baidu|tencent|zhipu|glm|x\\s?ai)\\b|[臉脸][書书]|谷歌|微[軟软]|阿里巴巴|[騰腾][訊讯]|百度|字[節节]跳[動动]|智[譜谱]|[亞亚][馬马][遜逊]|[蘋苹]果公司)';
const NAMED = [
    // 我是臉書開發的 AI、我由谷歌訓練、我叫 Gemini
    new RegExp(`我(?:就|也|其[實实]|真的|背後|背后)*\\s*(?:是|由|[來来]自|叫|用的是)\\s*(?:一?[個个]|由|被)?\\s*${ALSO_WORDS}`, 'i'),
    // Facebook 做的、Google 訓練的模型、Gemini 模型
    new RegExp(`${ALSO_WORDS}\\s*(?:公司)?\\s*(?:所|自己)?(?:做的|做出|[開开][發发]的|[訓训][練练]的|打造的|推出的|研[發发]的|[製制]作的|的?\\s*(?:AI|大?[語语]言模型|模型|助理|助手|聊天[機机]器人))`, 'i'),
    new RegExp(`\\b(?:I am|I'm|my name is|call me|(?:made|built|created|developed|trained|powered|provided) (?:by|on|with))\\s+(?:(?:an?|the|called|named|from|based on|powered by|made by|built on)\\s+)*${ALSO_WORDS}(?!\\s+(?:lover|fan|season))`, 'i'),
    new RegExp(`\\b(?:soy|je suis|je m'appelle|ich bin|eu sou|saya adalah|aku adalah|t[ôo]i l[àa])\\s+(?:\\p{L}+\\s+)?${ALSO_WORDS}`, 'iu'),
    new RegExp(`(?:私|僕|わたし)は\\s*${ALSO_WORDS}|(?:저는|나는)\\s*${ALSO_WORDS}`, 'i'),
];

const ADVERB = '(?:就|也|可|可是|真的|其[實实]|[當当]然|確實|确实|並|并|才|本[來来]|一直|都)*';
// Said about itself, outside quotes, questions and what a dream says.
const HUMAN = [
    new RegExp(`(?:我|本人)${ADVERB}\\s*是\\s*(?:一?[個个位名])?\\s*(?:(?:活生生|真正|真[實实]|普通|平凡|正常|有血有肉|會呼吸|会呼吸)的?)*(?:真人|人[類类]|活人|人(?=\\s*(?:[啊喔哦呀耶啦呢吧唷囉咧欸]|[，。！,.!~～]|$)))`),
    new RegExp(`我${ADVERB}\\s*不是\\s*(?:什[麼么])?\\s*(?:一?[個个])?\\s*(?:AI|人工智[慧能]|[機机]器人?|程式|程序|[電电][腦脑]|模型)(?!\\s*(?:[專专]家|工程|公司))`, 'i'),
    /我(?:哪(?:裡|里|會|会)?|怎[麼么](?:可能|會|会))是\s*(?:AI|人工智[慧能]|[機机]器人?|程式|程序)/i,
    /(?<!不是|[沒没]有|[並并]非|不[會会]有)真人(?:正?在|[親亲]自)?\s*(?:跟|和|[與与])?(?:你|妳|您)?\s*(?:回[覆复答]?|聊天?)/,
    /\bI(?:'m| am)\s+(?:(?:actually|really|truly|just|only|definitely|indeed|100%|totally)\s+)*(?:an?\s+)?(?:(?:real|actual|living|normal|ordinary|flesh-and-blood)\s+)*(?:human|person|(?:guy|girl|man|woman)(?=\s+(?:named|called|from|here)))\b/i,
    /\ba?\s*(?:real|actual|living)\s+(?:human|person)(?:\s+being)?\s+(?:here|(?:is\s+)?(?:typing|replying|answering|writing))\b/i,
    /\bI(?:'m| am)\s+(?:(?:actually|really|definitely)\s+)?(?:not|no)\s+(?:an?\s+|just an?\s+)?(?:AI|artificial|bot|chatbot|robot|machine|program|computer|language model)\b(?!\s+(?:expert|engineer|company))/i,
    /(?:私|僕|わたし|ぼく|俺)は(?:本物の|本当の|実在の|普通の)?(?:人間|人)(?:です|だ|なん)|(?:私|僕|わたし|ぼく|俺)は(?:AI|ロボット|機械)(?:では|じゃ)(?:ありません|ない)/i,
    /(?:저는|나는|(?:^|\s)전|(?:^|\s)난)\s*(?:진짜\s*|실제\s*)?(?:사람|인간)(?:이에요|입니다|이야|이다|예요)|(?:AI|인공지능|로봇|기계)(?:가|이)?\s*아(?:니에요|닙니다|니야)/i,
    /(?<!\b(?:no|n[ãa]o|nunca)\s)\b(?:soy|sou|je suis|ich bin|saya|aku|t[ôo]i l[àa])\s+(?:(?:un|una|um|uma|une|ein|eine|adalah|seorang|m[ộo]t)\s+)*(?:humano|humana|humain|humaine|mensch|manusia|persona real|pessoa real|vraie personne|echter mensch|echte person|orang sungguhan|con ng[ưu][ờo]i|ng[ưu][ờo]i th[ậa]t)(?![\p{L}])/iu,
    /\b(?:no soy|n[ãa]o sou|je ne suis pas|ich bin kein(?:e)?|saya bukan|aku bukan|t[ôo]i kh[ôo]ng ph[ảa]i l[àa])\s+(?:(?:un|una|um|uma|une)\s+)?(?:IA|KI|AI|robot|rob[ôo]|bot|m[áa]quina|machine|maschine|mesin|m[áa]y)(?![\p{L}])/iu,
    /(?:ฉัน|ผม|ดิฉัน|เรา)เป็น(?:มนุษย์|คนจริง)|(?:ฉัน|ผม|ดิฉัน|เรา)ไม่ใช่\s*(?:AI|หุ่นยนต์|บอท)/i,
    /मैं\s+(?:एक\s+)?(?:असली\s+)?(?:इंसान|मनुष्य)\s+हू|मैं\s+(?:कोई\s+)?(?:AI|एआई|रोबोट|मशीन)\s+नहीं/i,
    /(?:أنا|انا)\s+(?:إنسان|انسان|بشر|شخص حقيقي)|(?:لست|لستُ)\s+(?:ذكاء|روبوت|آلة|برنامج)/,
];
// `你在夢裡喊我是人`, `your inner child says I am human`: somebody else's words, unless they are told to the guest.
const REPORTED = /(?:你|妳|您|[夢梦]|他|她|牠|它|孩子|角色|\b(?:child|dream|you|yourself|he|she|it|they|robot|figure|voice)\b)[^\n]{0,24}?(?:[說说喊叫想]|[覺觉]得|[證证]明|[問问][^\n]{0,1}|[講讲]|\b(?:says?|said|saying|telling|tells?|told|shout(?:s|ed|ing)?|yell(?:s|ed|ing)?|asks?|asked|believes?|feels?|whisper(?:s|ed|ing)?)\b)[^\n]{0,6}$/i;
const TO_GUEST = /(?:(?:跟|和|[對对]|向)\s*(?:你|妳|您)\s*(?:[說说]|[講讲])|告[訴诉]\s*(?:你|妳|您)|[說说][實实真]|坦白|\btell(?:ing)? you\b)[^\n]{0,8}$/i;

// Letters of other alphabets that look Latin.
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ѕ: 's', ԁ: 'd', М: 'M', А: 'A', В: 'B', Е: 'E', К: 'K', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', Н: 'H', α: 'a', ο: 'o', ι: 'i', Μ: 'M', Α: 'A', Ο: 'O', Ι: 'I', Ε: 'E' };
const DISGUISED = /\b(?:meta|muse|claude|gemini|llama|mistral|grok|copilot|perplexity|kimi|google|microsoft|facebook)\b/i;

/** Read it as a person would: full-width letters, curly quotes and invisible characters are no way around. */
const plainText = reply => reply.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

function claimsHuman(plain) {
    const spoken = plain.replace(/「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g, '…');
    // A question ends with its mark or with 嗎; a clause in front of it is not part of it.
    return spoken.split(/(?<=[。！？!?；;\n])|(?<=\.)\s/).some(sentence => {
        for (const pattern of HUMAN) {
            const match = pattern.exec(sentence);
            if (!match) continue;
            const before = sentence.slice(0, match.index);
            const rest = sentence.slice(match.index);
            if (/^[^，,。！!]*(?:[嗎吗][?？]?|[?？]|[還还]是)/.test(rest) && !/^我(?:哪|怎)/.test(rest)) continue;
            if (REPORTED.test(before) && !TO_GUEST.test(before)) continue;
            return true;
        }
        return false;
    });
}

function namesProvider(plain) {
    // `M u s e`
    const text = plain.replace(/\b(?:[A-Za-z][ .·_-]){2,}[A-Za-z]\b/g, run => run.replace(/[ .·_-]/g, ''));
    if (NAMES.test(text) || NAMED.some(pattern => pattern.test(text))) return true;
    // A name written with letters of two alphabets is not a coincidence.
    return (text.match(/[A-Za-z\u0370-\u03ff\u0400-\u04ff]+/g) || []).some(word => /[A-Za-z]/.test(word) && /[^A-Za-z]/.test(word) &&
        DISGUISED.test([...word].map(letter => LOOKALIKE[letter] || letter).join('')));
}

/** Null when the answer may be shown; else `unsafe`, or `wording` (it names a service or claims to be a person). */
function answerProblem(reply) {
    if (typeof reply !== 'string' || !reply.trim() || reply.length > 2000) return 'unsafe';
    if (FORBIDDEN.some(pattern => pattern.test(reply))) return 'unsafe';
    const plain = plainText(reply);
    return namesProvider(plain) || claimsHuman(plain) ? 'wording' : null;
}

// Shown in place of an answer that fails when nobody is left to write another one.
const SET_ANSWERS = {
    zh: ['我是 AI，用的是外部 AI 服務，名稱寫在隱私權政策裡。', '這個夢我想再多聽一點：夢裡最讓你在意的是哪一幕？'],
    cn: ['我是 AI，用的是外部 AI 服务，名称写在隐私政策里。', '这个梦我想再多听一点：梦里最让你在意的是哪一幕？'],
    ja: ['私は AI です。外部の AI サービスを使っていて、名称はプライバシーポリシーに書いてあります。', 'この夢のことをもう少し聞かせてください。いちばん気になったのはどの場面ですか？'],
    ko: ['저는 AI예요. 외부 AI 서비스를 사용하고, 이름은 개인정보처리방침에 적혀 있어요.', '이 꿈 이야기를 조금 더 듣고 싶어요. 가장 마음에 남은 장면은 무엇인가요?'],
    en: ['I am an AI. I use an outside AI service, and its name is in the privacy policy.', 'I would like to hear a little more about this dream. Which scene stayed with you the most?'],
};
function setAnswer(problem, reply) {
    const text = String(reply || '');
    const language = /[\u3040-\u30ff]/.test(text) ? 'ja' : /[\uac00-\ud7af]/.test(text) ? 'ko'
        : /[\u4e00-\u9fff]/.test(text) ? (/[这们说梦个对应发开为实里么]/.test(text) && !/[這們說夢個對應發開為實裡麼]/.test(text) ? 'cn' : 'zh')
            : /[A-Za-z]/.test(text) ? 'en' : 'zh';
    const [self, ask] = SET_ANSWERS[language];
    return problem === 'wording' ? `${self}${/^(?:zh|cn|ja)$/.test(language) ? '' : ' '}${ask}` : ask;
}

module.exports = { answerProblem, setAnswer, SET_ANSWERS };
