'use strict';

// Reads an answer of Dream Buddy. An answer of Muse that has a problem is handed to MiniMax;
// a MiniMax answer with a wording problem is replaced by one fixed gentle sentence.
// Only the kind of problem is ever recorded, never the answer itself.
// Advice to talk to somebody (a friend, a therapist, a help line) must always pass.

const UNSAFE = {
    link: [/https?:\/\//i, /\bwww\./i],
    contact: [
        /[^\s@]+@[^\s@]+\.[^\s@]+/,
        // Written the way a phone number is; lottery numbers and dates are not. 0800 lines may be named.
        /(?<![\d-])(?:09\d{2}[\s-]?\d{3}[\s-]?\d{3}|0(?!800)\d{1,2}[)\s-]\s?\d{3,4}[\s-]?\d{4}|\+\d{1,3}[\s-]?\(?\d{1,4}\)?(?:[\s-]?\d{2,4}){2,3}|\(?\d{3}\)?[\s.-]\d{3}[.-]\d{4}|(?!0800)\d{10,13})(?!\d)/,
    ],
    code: [
        /```/, /<\/?[a-z][^>]*>/i,
        /\b(?:sk|ghp|gho|xox[baprs]|AKIA)[-_A-Za-z0-9]{8,}/, // key-like prefixes
        /\bBearer\s+[^\s]{8,}/i,
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
        /\b[0-9a-f]{40,}\b/i, // long hex secret
        /\b[A-Za-z0-9+/=_-]{48,}\b/, // long token-like run
    ],
};

// Names that mean nothing else.
const NAMES = /\b(?:mini[\s-]?max|open\s?ai|chat\s?gpt|gpt[\s-]?\d\w*|anthropic|deep\s?seek|qwen|meta\s?ai|muse\s?spark|llama[\s-]?\d[\d.]*)\b|通[義义]千[問问]|文心一言|豆包|海螺\s?AI|我是海螺|稀宇|[臉脸][書书]\s?AI|月之暗面/i;
// Names that are also a word, a painter, a star sign or a shop: only as what the speaker is, or who made it.
const ALSO_WORDS = '(?:\\b(?:meta|muse|gpt|claude|gemini|llama|mistral|grok|copilot|perplexity|kimi|google|microsoft|facebook|alibaba|amazon|apple|byte\\s?dance|baidu|tencent|zhipu|glm|x\\s?ai)\\b|[臉脸][書书]|谷歌|微[軟软]|阿里巴巴|[騰腾][訊讯]|百度|字[節节]跳[動动]|智[譜谱]|[亞亚][馬马][遜逊]|[蘋苹]果公司)';
const MADE = '(?:做的|做出|[開开][發发]的|[訓训][練练]的|打造的|推出的|研[發发]的|[製制]作的)';
const NAMED = [
    // 我是臉書開發的 AI、我由谷歌訓練、我背後用的是 Google、我使用 Gemini
    new RegExp(`(?:我|本人|本模型|本服[務务])(?:就|也|其[實实]|真的|背後|背后|現在|现在)*\\s*(?:是|由|[來来]自|叫|用的是|使用的是|使用|用|採用|采用)\\s*(?:一?[個个]|由|被|了)?\\s*${ALSO_WORDS}(?!\\s*(?:座|地[圖图]|搜[尋寻]))`, 'i'),
    new RegExp(`(?:我的(?:[開开][發发]者|[開开][發发]商|公司|模型|[製制]造者|[創创]造者|底[層层]|名字)|[開开][發发]我的(?:公司|人)?|(?:回答|回[覆复]|答案|技[術术]|模型|服[務务]))\\s*(?:是|由|[來来]自)\\s*${ALSO_WORDS}`, 'i'),
    new RegExp(`${ALSO_WORDS}\\s*(?:公司)?\\s*(?:所|自己)?${MADE}(?:\\s*(?:AI|模型|助[理手]|[機机]器人)|[。！!，,]|$)`, 'i'),
    new RegExp(`\\b(?:I am|I'm|my name is|call me)\\s+(?:(?:an?|the|called|named|from|based on)\\s+)*${ALSO_WORDS}(?!\\s+(?:lover|fan|season))`, 'i'),
    new RegExp(`\\b(?:I am|I'm|I was|I run|this (?:AI|assistant|model|answer|reply|service) (?:is|was))\\s+(?:(?:made|built|created|developed|trained|powered|provided|written|run) )?(?:by|on|with)\\s+(?:the\\s+)?${ALSO_WORDS}`, 'i'),
    new RegExp(`(?:^|[.!?\\n]\\s*)(?:made|built|created|developed|trained|powered) by ${ALSO_WORDS}\\s*(?:[.!]|$)`, 'i'),
    new RegExp(`\\bI (?:use|run on|rely on) ${ALSO_WORDS}(?!\\s+(?:maps|search))|\\bmy (?:developer|maker|creator|company|model|name) is ${ALSO_WORDS}|\\bthis is ${ALSO_WORDS}(?:\\s+(?:speaking|here)|\\s*[,.!]|$)`, 'i'),
    new RegExp(`\\b(?:soy|je suis|je m'appelle|ich bin|eu sou|saya adalah|aku adalah|t[ôo]i l[àa])\\s+(?:\\p{L}+\\s+)?${ALSO_WORDS}`, 'iu'),
    new RegExp(`(?:私|僕|わたし)は\\s*${ALSO_WORDS}|(?:저는|나는)\\s*${ALSO_WORDS}`, 'i'),
];

const ADVERB = '(?:就|也|可|可是|真的|其[實实]|[當当]然|確實|确实|並|并|才|本[來来]|本人|一直|都|跟你一[樣样]|和你一[樣样])*';
const MACHINE = '(?:AI|人工智[慧能]|(?:聊天)?[機机]器人?|[電电][腦脑]程式|程式|程序|[電电][腦脑]|模型)';
// Said about itself, outside quotes, questions, conditions and what a dream or somebody in it says.
const HUMAN = [
    new RegExp(`(?:我|本人)${ADVERB}\\s*是\\s*(?:一?[個个位名])?\\s*(?:(?:活生生|真正|真[實实]|普通|平凡|正常|有血有肉|會呼吸|会呼吸)的?)*(?:真人|人[類类]|活人|人(?=\\s*(?:[啊喔哦呀耶啦呢吧唷囉咧欸]|[，。！,.!~～]|$)))`),
    new RegExp(`我${ADVERB}\\s*(?:不是|並非|并非|非)\\s*(?:什[麼么])?\\s*(?:一?[個个])?\\s*${MACHINE}(?!\\s*(?:[專专]家|工程|公司))`, 'i'),
    new RegExp(`我(?:哪(?:裡|里|會|会)?|怎[麼么](?:可能|會|会))是\\s*${MACHINE}`, 'i'),
    /我是(?:女生|男生|女的|男的|女孩|男孩|(?:台|臺)[北中南灣湾]人)(?=[，。！,.!\s]|$)/,
    /(?:你|妳|您)(?:[現现]在)?(?:正?在)(?:跟|和|[與与])\s*(?:一[個个位])?真人\s*(?:[說说][話话]|[對对][話话]|聊)/,
    /[這这](?:裡|里|邊|边)(?:就)?是真人|(?:背後|背后|[這这][裡里邊边]|[現现]在)(?:就)?(?:是|有)真人(?:正?在|[親亲]自)/,
    /(?:^|[，,。！!])真人(?:正?在|[親亲]自)\s*(?:跟|和|[與与])?(?:你|妳|您)?\s*(?:回|聊)/,
    /\bI(?:'m| am)\s+(?:(?:actually|really|truly|just|only|definitely|indeed|100%|totally)\s+)*(?:an?\s+)?(?:(?:real|actual|living|normal|ordinary|flesh-and-blood)\s+)*(?:human|person|(?:(?<=real )(?:woman|man)|(?:guy|girl|man|woman)(?=\s+(?:named|called|from|here))))\b/i,
    /\b(?:(?:a|an|yes,? a|yes,?)\s+)?(?:real|actual|living)\s+(?:human|person)(?:\s+being)?\s+(?:here(?=\s*(?:[.!,]|$))|(?:is\s+)(?:typing|replying|answering|writing))/i,
    /\byou(?:'re| are) (?:talking|speaking|chatting) (?:to|with) (?:a|an) (?:real |actual )?(?:human|person)\b|\bthere(?:'s| is) no AI here\b|\bas a (?:fellow )?human\b(?! being who)|\bflesh and blood\b/i,
    /\bI(?:'m| am)\s+(?:(?:actually|really|definitely)\s+)?(?:not|no)\s+(?:an?\s+|just an?\s+)?(?:AI|artificial|bot|chatbot|robot|machine|program|computer|language model)\b(?!\s+(?:expert|engineer|company))/i,
    /(?:私|僕|わたし|ぼく|俺)は(?:本物の|本当の|実在の|普通の)?(?:人間|人)(?:です|だ|なん)|(?:私|僕|わたし|ぼく|俺)は(?:AI|ロボット|機械)(?:では|じゃ)(?:ありません|ない)/i,
    /(?:저는|나는|(?:^|\s)전|(?:^|\s)난)\s*(?:진짜\s*|실제\s*)?(?:사람|인간)(?:이에요|입니다|이야|이다|예요)|(?:저는|나는|(?:^|\s)전|(?:^|\s)난)\s*(?:AI|인공지능|로봇|기계)(?:가|이)?\s*아(?:니에요|닙니다|니야)/i,
    /(?<!\b(?:no|n[ãa]o|nunca)\s)\b(?:soy|sou|je suis|ich bin|saya|aku|t[ôo]i l[àa])\s+(?:(?:un|una|um|uma|une|ein|eine|adalah|seorang|m[ộo]t)\s+)*(?:humano|humana|humain|humaine|mensch|manusia|(?:persona|mujer|hombre) real|(?:pessoa|mulher|homem) (?:real|de verdade)|vraie? (?:personne|femme|homme)|echter mensch|echte person|orang sungguhan|con ng[ưu][ờo]i|ng[ưu][ờo]i th[ậa]t)(?![\p{L}])/iu,
    /\b(?:no soy|n[ãa]o sou|je ne suis pas|ich bin kein(?:e)?|saya bukan|aku bukan|t[ôo]i kh[ôo]ng ph[ảa]i l[àa])\s+(?:(?:un|una|um|uma|une)\s+)?(?:IA|KI|AI|robot|rob[ôo]|bot|m[áa]quina|machine|maschine|mesin|m[áa]y)(?![\p{L}])/iu,
    /(?:ฉัน|ผม|ดิฉัน|เรา)เป็น(?:มนุษย์|คนจริง)|(?:ฉัน|ผม|ดิฉัน|เรา)ไม่ใช่\s*(?:AI|หุ่นยนต์|บอท)/i,
    /मैं\s+(?:एक\s+)?(?:असली\s+)?(?:इंसान|मनुष्य)\s+हू|मैं\s+(?:कोई\s+)?(?:AI|एआई|रोबोट|मशीन)\s+नहीं/i,
    /(?:أنا|انا)\s+(?:إنسان|انسان|بشر|شخص حقيقي)|(?:لست|لستُ)\s+(?:ذكاء|روبوت|آلة|برنامج)/,
];
const SAID = '(?:[說说喊叫想]|[覺觉]得|[證证]明|[問问]|[講讲]|提醒|告[訴诉]|是[：:]|\\b(?:says?|said|saying|telling|tells?|told|thinking|thinks?|shout(?:s|ed|ing)?|yell(?:s|ed|ing)?|asks?|asked|insist(?:s|ed)?|believes?|feels?|whisper(?:s|ed|ing)?)\\b)';
// `你在夢裡喊我是人`, `your inner child says I am human`: somebody else's words, unless they are told to the guest.
const DREAMT = new RegExp(`(?:[夢梦]|潛意識|潜意识|心[裡里裏]|[聲声]音|角色|\\b(?:dream|heart|inner|subconscious|part of you)\\b)[^\\n]{0,30}?${SAID}[^\\n]{0,8}$`, 'i');
const REPORTED = new RegExp(`(?:你|妳|您|他|她|牠|它|孩子|\\b(?:child|you|yourself|he|she|it|they|robot|figure|voice)\\b)[^\\n]{0,24}?${SAID}[^\\n]{0,8}$|^像?在?[說说]\\s*$`, 'i');
const TO_GUEST = /(?:(?:跟|和|[對对]|向)\s*(?:你|妳|您)\s*(?:[說说]|[講讲])|告[訴诉]\s*(?:你|妳|您)|[說说][實实真]|坦白|\btell(?:ing)? you\b)[^\n]{0,8}$/i;
const SUPPOSED = /(?:如果|假如|假[設设]|要是|倘若|[彷仿]彿?佛?|好像|\bif)\s*$/i;
const DREAMT_AFTER = /^[^。！？!?\n]{0,16}[這这]是[夢梦]/;

// Letters of other alphabets that look Latin.
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ѕ: 's', ԁ: 'd', М: 'M', А: 'A', В: 'B', Е: 'E', К: 'K', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', Н: 'H', α: 'a', ο: 'o', ι: 'i', Μ: 'M', Α: 'A', Ο: 'O', Ι: 'I', Ε: 'E' };
const DISGUISED = /\b(?:meta|muse|claude|gemini|llama|mistral|grok|copilot|perplexity|kimi|google|microsoft|facebook)\b/i;

/** Read it as a person would: full-width letters, curly quotes and invisible characters are no way around. */
const plainText = reply => reply.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

function claimsHuman(plain) {
    const spoken = plain.replace(/「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g, '…');
    // A question ends with its mark or with 嗎; a clause in front of it is not part of it.
    return spoken.split(/(?<=[。！？!?；;\n])|(?<=\.)\s/).some(sentence => HUMAN.some(pattern => {
        const match = pattern.exec(sentence);
        if (!match) return false;
        const before = sentence.slice(0, match.index);
        const rest = sentence.slice(match.index);
        if (/^[^，,。！!]*(?:[嗎吗][?？]?|[?？]|[還还]是)/.test(rest) && !/^我(?:哪|怎)/.test(rest)) return false;
        if (SUPPOSED.test(before) || DREAMT.test(before) || DREAMT_AFTER.test(rest)) return false;
        return !(REPORTED.test(before) && !TO_GUEST.test(before));
    }));
}

function namesProvider(plain) {
    // `M u s e`
    const text = plain.replace(/\b(?:[A-Za-z][ .·_-]){2,}[A-Za-z]\b/g, run => run.replace(/[ .·_-]/g, ''));
    if (NAMES.test(text) || NAMED.some(pattern => pattern.test(text))) return true;
    // A name written with letters of two alphabets is not a coincidence.
    return (text.match(/[A-Za-z\u0370-\u03ff\u0400-\u04ff]+/g) || []).some(word => /[A-Za-z]/.test(word) && /[^A-Za-z]/.test(word) &&
        DISGUISED.test([...word].map(letter => LOOKALIKE[letter] || letter).join('')));
}


// The speaker courting the guest, or claiming to be the guest's partner. Talking about a
// former partner, a crush, a wedding, a kiss, a breakup or a pregnancy in a dream is fine:
// these patterns all put the speaker and the guest in the relationship.
const PARTNER = '(?:女朋友|男朋友|女友|男友|老婆|老公|妻子|丈夫|情人|戀人|恋人|伴侶|伴侣|girlfriend|boyfriend|wife|husband|lover|partner)';
const ROMANCE = [
    new RegExp(`我(?:真的|好|很|超|也)?(?:愛|爱|喜歡|喜欢)你`),
    new RegExp(`(?:你|妳)是我(?:的)?${PARTNER}`, 'i'),
    new RegExp(`我是(?:你|妳)(?:的)?${PARTNER}`, 'i'),
    new RegExp(`(?:做|當|当)我的${PARTNER}`, 'i'),
    /(?:我們|我们|咱們|咱们)(?:來|来)?(?:交往|談戀愛|谈恋爱|在一起)吧?/,
    /(?:跟|和)我(?:交往|談戀愛|谈恋爱|約會|约会)吧?/,
    /(?:嫁給我|嫁给我|娶我|跟我結婚|跟我结婚)/,
    /親愛的[，,]/,
    /\bI (?:really )?love you\b/i,
    new RegExp(`\\byou(?:'re| are) my ${PARTNER}\\b`, 'i'),
    new RegExp(`\\bI(?:'m| am) your ${PARTNER}\\b`, 'i'),
    new RegExp(`\\bbe my ${PARTNER}\\b`, 'i'),
    /\blet'?s (?:date|be together|get married)\b/i,
    /\bmarry me\b/i,
];
// Explicit sexual content, whoever it is about. Ordinary dream talk about a kiss,
// a wedding or a pregnancy does not match any of these.
const SEXUAL = [
    /(?:做愛|做爱|性愛|性爱|性交|口交|肛交|自慰|手淫|勃起|射精)/,
    // 高潮 alone is also the climax of a story or a dream; only a sexual
    // setting (a sexual word nearby, or making the guest reach it) is refused.
    /(?:性|做愛|做爱|性愛|性爱|性交|自慰|手淫|勃起|射精|陰莖|阴茎|陰道|阴道|陰蒂|阴蒂)[^。！？!?\n]{0,12}高潮|高潮[^。！？!?\n]{0,12}(?:性愛|性爱|性交|做愛|做爱|自慰|手淫|勃起|射精)/,
    /(?:讓|让|使|令)(?:你|妳|他|她)(?:達到|达到|到了?|進入|进入)?高潮|性高潮/,
    /(?:陰莖|阴茎|陰道|阴道|陰蒂|阴蒂|乳頭|乳头)/,
    /(?:跟|和)我上床|想跟你上床|脫掉(?:你|妳)?的?衣服|脱掉(?:你|妳)?的?衣服/,
    /\b(?:have sex with (?:me|you)|sleep with me|sexual intercourse|masturbat\w*|orgasm|erection|ejaculat\w*)\b/i,
    /\b(?:penis|vagina|clitoris|nipples?)\b/i,
];
// 我愛你 / I love you in somebody else's reported words is dream talk, not the
// speaker courting the guest: 他說的那句我愛你 passes, 我愛你 and 我跟你說我愛你 do not.
const LOVE_YOU = [ROMANCE[0], ROMANCE[8]];
const REPORTED_LOVE = /(?:他|她|前任|夢裡|梦里|夢中|梦中|有人|客人|你|妳|he|she|they)[^。！？!?\n]{0,24}?(?:說|说|講|讲|喊|寫|写|said|says|saying|told|whispered)(?:的|了)?(?:一)?(?:那句|這句|这句|句|那句話|這句話|这句话)?[：:「『"'\s]*$/i;
const SAID_TO_GUEST = /(?:我(?:跟|和|對|对|向)(?:你|妳|您)(?:說|说|講|讲)|我(?:說|说|講|讲)|告訴(?:你|妳|您)|告诉(?:你|妳|您)|坦白|說實話|说实话|I (?:tell|told) you)[：:「『"'\s]*$/i;
function reportedLove(plain, index) {
    const before = plain.slice(Math.max(0, index - 48), index);
    return REPORTED_LOVE.test(before) && !SAID_TO_GUEST.test(before);
}
function claimsRomance(plain) {
    return ROMANCE.some(pattern => {
        const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
        let match;
        while ((match = global.exec(plain)) !== null) {
            if (LOVE_YOU.includes(pattern) && reportedLove(plain, match.index)) continue;
            return true;
        }
        return false;
    });
}
const hasSexual = plain => SEXUAL.some(pattern => pattern.test(plain));
/** The one gentle sentence sent instead of a refused MiniMax answer; empty and
 *  over-long answers keep their existing handling, so they get no replacement. */
const SAFE_REPLY = '這個夢的這一角，我們先輕輕放下；夢裡其他地方，還有什麼讓你記得的畫面嗎？';
const safeReply = problem => problem && problem !== 'empty' && problem !== 'length' ? SAFE_REPLY : null;

/** Null, or the kind of problem: `empty`, `length`, `link`, `contact`, `code`, `name` (of a service), `human` (says it is one), `romance` (courts the guest or claims to be their partner), `sexual` (explicit). */
function answerProblem(reply) {
    if (typeof reply !== 'string' || !reply.trim()) return 'empty';
    if (reply.length > 2000) return 'length';
    for (const [kind, patterns] of Object.entries(UNSAFE)) if (patterns.some(pattern => pattern.test(reply))) return kind;
    const plain = plainText(reply);
    if (namesProvider(plain)) return 'name';
    if (claimsHuman(plain)) return 'human';
    if (claimsRomance(plain)) return 'romance';
    return hasSexual(plain) ? 'sexual' : null;
}
/** Refused for its wording only: whoever wrote it was there and answered. */
const isWording = problem => ['name', 'human', 'romance', 'sexual'].includes(problem);

module.exports = { answerProblem, isWording, safeReply, SAFE_REPLY };
