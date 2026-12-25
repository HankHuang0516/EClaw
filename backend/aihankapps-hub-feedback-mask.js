'use strict';
// Masks what people wrote in a feedback form before an agent reads it (aihankapps-hub-feedback-inbox.js). When in doubt a
// rule masks: losing a word of a report costs little. Still best effort: a name with no cue around it is not recognised.
//
// Every rule in RULES has its own sample in tests/jest/aihankapps-hub-feedback-mask.test.js, which fails if it is removed.

const { maskPublicText } = require('./lib/public-text');

const TEXT_MAX = 1200;        // what is handed over
const RAW_MAX = 4000;         // what is looked at: longer text is cut before any pattern runs
const CUT_TAIL = 120;         // a cut can split a number or an address in two, so the end of a cut text is dropped

// While the rules run, a masked piece is one private-use character, so no later rule can match inside a label.
const LABELS = ['[已遮蔽]', '[已遮蔽信箱]', '[已遮蔽密碼或金鑰]', '[連結]', '[已遮蔽帳號]', '[已遮蔽證號]', '[已遮蔽地址]', '[已遮蔽號碼]', '[已遮蔽編號]', '[已遮蔽位址]', '[已遮蔽路徑]'];
const [ANY, MAIL, KEY, URL_, ACCOUNT, IDNO, PLACE, NUMBER, CODE, NET, PATH] = LABELS.map((_, i) => String.fromCharCode(0xe000 + i));
const DROPPED = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad\ue000-\uf8ff]/g;
// Full-width and styled characters become their plain form; sentence punctuation stays as written.
const plain = value => String(value === undefined || value === null ? '' : value).replace(DROPPED, '')
    .replace(/[^，！？；…]+/g, part => part.normalize('NFKC')).replace(DROPPED, '');

const CJK = '\\u4e00-\\u9fff';
const WORD = '[A-Za-z0-9][A-Za-z0-9._-]{2,}';
const TLD = '(?:com|net|org|edu|gov|info|biz|tw|hk|cn|jp|sg|us|uk|io|ai|app|dev|me|cc|co|xyz|shop|store|site|online|link|page|gg|tv|club|top|ly|gl|be)';
// A link to a well-known site keeps the site's name; any other host can itself name a person or a company.
const KNOWN_HOSTS = ['facebook.com', 'instagram.com', 'threads.net', 'threads.com', 'youtube.com', 'youtu.be', 'google.com', 'apple.com', 'github.com', 'line.me', 'shopee.tw', 'ruten.com.tw', 'eclawbot.com'];
const linkLabel = raw => {
    const host = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#\\].*$/s, '').replace(/^.*@/, '').replace(/:\d*$/, '').toLowerCase();
    const known = KNOWN_HOSTS.find(h => host === h || host.endsWith('.' + h));
    return known ? URL_ + known.replace(/\./g, '\ue0ff') + URL_ : URL_;
};
const SURNAME = '(?:歐陽|司馬|諸葛|上官|[王李張劉陳楊黃趙吳周徐孫馬朱胡郭何高林羅鄭梁謝宋唐許鄧韓馮曹彭曾蕭田董潘袁蔡蔣余于杜葉程魏蘇呂丁任盧姚沈鍾姜崔譚陸汪范廖石金賈夏韋方白鄒孟熊秦邱江尹薛閻段雷侯龍史陶黎賀顧毛郝龔邵萬錢嚴賴覃洪武莫孔莊柯翁游詹簡])';
// Everyday words that begin with a surname's character: 我是高中生 is not somebody called 高中生.
const NOT_NAME = '(?!王[者子]|張[貼數]|陳[列舊]|黃[色金標]|周[末邊期年一二三四五六日]|孫[子女]|馬[上來]|何[時必處]|高[中職雄興級手齡一二三度低速品]|林口|梁柱|謝[謝了]|許[多久可願]|曾經|程[式序度]|葉[子片]|任[何務一意]|金[牌屬色額流鑰門]|石[頭門]|夏[天季]|方[便案式法面向塊形]|白[天色目屏畫底癡痴]|顧[客問]|萬[一華元]|嚴[重格謹]|游[泳標]|簡[單易體訊介]|賴床|錢[包都]|雷[同達]|龍[潭年]|史[上料]|武[器漢]|毛[病孩]|江[湖浙])';
const NAME = NOT_NAME + SURNAME + '[' + CJK + ']{1,2}';
const PLAIN_WORDS = '(?:' + ['account', 'admin', 'after', 'always', 'and', 'android', 'api', 'app', 'apple', 'before', 'blank', 'bot', 'bots', 'box', 'broken', 'button', 'can', 'cannot', 'change', 'changed',
    'chat', 'code', 'correct', 'different', 'does', 'doesn', 'empty', 'error', 'expired', 'facebook', 'failed', 'field', 'for', 'friend', 'friends', 'from', 'google', 'group', 'groups', 'has', 'icon', 'incorrect',
    'input', 'instagram', 'invalid', 'ios', 'ipad', 'iphone', 'is', 'isn', 'length', 'limit', 'line', 'link', 'login', 'long', 'message', 'messages', 'messenger', 'missing', 'must', 'never', 'not', 'notification',
    'notifications', 'notify', 'null', 'official', 'page', 'pay', 'post', 'posts', 'premium', 'prompt', 'required', 'reset', 'rule', 'rules', 'same', 'screen', 'server', 'service', 'setting', 'settings', 'share', 'shop', 'short', 'should', 'sticker', 'stickers',
    'still', 'strength', 'support', 'sync', 'telegram', 'the', 'threads', 'today', 'too', 'undefined', 'video', 'was', 'weak', 'webhook', 'when', 'will', 'working', 'wrong'].join('|') + ')(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])';
// Longest first, so that insta never matches the start of instagram.
const APPS = '(?:' + ['line', '賴', 'ig', 'insta', 'instagram', 'fb', 'facebook', 'messenger', '臉書', 'wechat', 'weixin', '微信', 'wx', 'telegram', 'tg', 'whatsapp', 'discord', 'threads', 'twitter', '推特',
    '小紅書', '抖音', 'tiktok', 'signal', 'skype', 'viber', 'kakao', 'kakaotalk'].sort((a, b) => b.length - a.length).join('|') + ')';
const DIGIT = '[\\d零〇○一二三四五六七八九]';
const STREET = '(?:street|st|road|rd|avenue|ave|boulevard|blvd|lane|ln|drive|dr|alley|aly|section|sec|court|ct|terrace|highway|hwy|parkway)';

const RULES = [
    { name: 'private-key', find: /-----BEGIN[\s\S]*?(?:-----END[^-\n]*-----|$)/g, put: KEY },
    // With the name in front of it: 王小假 wang@…, 假人甲 <wang@…>.
    { name: 'email', find: new RegExp('(?:[' + CJK + ']{2,4}\\s{0,3}[<(]\\s{0,2}|' + NAME + '\\s{0,3}[:,，]?\\s{0,3})?[A-Za-z0-9._%+-]{1,64}\\s{0,3}(?:@|\\(at\\)|\\[at\\])\\s{0,3}[A-Za-z0-9-]{1,63}(?:\\s{0,3}(?:\\.|\\(dot\\)|\\[dot\\])\\s{0,3}[A-Za-z0-9-]{1,63}){1,5}', 'gi'), put: MAIL },
    { name: 'scheme-link', find: /[a-z][a-z0-9+.-]{1,20}:\/\/[^\s，。；、）)」"'<>]+/gi, put: linkLabel },
    { name: 'host-with-path', find: /(?<![A-Za-z0-9@.-])(?:[A-Za-z0-9-]{1,63}\.){1,6}[A-Za-z]{2,24}(?::\d{1,5})?[/?#][^\s，。；、）)」"'<>]*/g, put: linkLabel },
    { name: 'bare-host', find: new RegExp('(?<![A-Za-z0-9@.-])(?:[A-Za-z0-9-]{1,63}\\.){1,6}' + TLD + '(?![A-Za-z0-9-])', 'gi'), put: linkLabel },
    // "password": "…", token=…, secret: …, also inside a log line's escaped JSON.
    { name: 'keyed-secret', find: /[A-Za-z0-9_-]{0,40}(?:passw(?:or)?d|passcode|passphrase|pwd|token|secret|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|credential|authorization|bearer|cookie|session(?:[-_ ]?id)?|signature|otp|jwt)s?\\?["']?\s{0,3}(?:=>|[:=])\s{0,3}(?:\\?"(?:[^"\\\n]|\\[^"])*\\?"?|\\?'[^'\n]*'?|(?:Bearer|Basic)\s+\S+|[^\s,;，。；&"'}]+(?: [^\s,;，。；&"'}]+){0,3})/gi, put: KEY },
    { name: 'keyed-code', find: /(?<![A-Za-z])(?:(?<!(?:error|status|http|exit|錯誤|狀態)[\s_-]{0,3})code|pin|key|auth|sid|state|sig|pw|pass)\\?["']?\s{0,3}[:=]\s{0,3}\\?["']?(?!\d{1,3}(?!\w))[^\s,;，。；&"'}]+/gi, put: KEY },
    { name: 'spoken-secret', find: new RegExp('(?<![A-Za-z])(?:password|passwd|passcode|pwd|pw|token|secret|bearer)\\s{1,3}(?:is\\s{1,3})?(?!["\'(]?' + PLAIN_WORDS + ')[!-~]{3,}', 'gi'), put: KEY },
    { name: 'one-time-code', find: /(?<![A-Za-z])otp(?![A-Za-z])[^\d\n]{0,12}\d[\d -]{2,}/gi, put: KEY },
    { name: 'chinese-secret', find: new RegExp('(?:密碼|口令|通行碼|驗證碼|金鑰|密鑰|私鑰|權杖|憑證)(?:\\s{0,3}[:=]\\s{0,3}[^\\n，。；！？]{1,60}|\\s{0,3}(?:是|為|叫|改成|設成|設為)\\s{0,3}["\'「]?(?!' + PLAIN_WORDS + ')[!-~]{2,}(?: [!-~]+){0,3}|[' + CJK + '\\s"\'(「-]{0,10}(?<![!-~])(?!' + PLAIN_WORDS + ')[!-~]{3,})', 'gi'), put: KEY },
    { name: 'jwt', find: /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*){0,2}/g, put: KEY },
    { name: 'aws-key', find: /(?<![A-Za-z0-9])A(?:KIA|SIA|GPA|IDA|ROA|NPA|IPA)[A-Z0-9]{12,}/g, put: KEY },
    { name: 'google-key', find: /(?<![A-Za-z0-9])(?:AIza[A-Za-z0-9_-]{10,}|ya29\.[A-Za-z0-9_.-]{5,}|GOCSPX-[A-Za-z0-9_-]{5,})/g, put: KEY },
    { name: 'vendor-key', find: /(?<![A-Za-z0-9])(?:sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abeprs]|npm|wmcp)[-_][A-Za-z0-9_-]{8,}/g, put: KEY },
    { name: 'user-path', find: /(?:\/(?:Users|home|root|var|private|Volumes|storage|sdcard|data\/(?:user|data))|~)\/[^\s"'，。；)]+|[A-Z]:\\{1,2}[^\n"'，。；]{1,120}/gi, put: PATH },
    { name: 'mac-address', find: /(?<![A-Za-z0-9])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![A-Za-z0-9])|(?<![A-Za-z0-9])[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}(?![A-Za-z0-9])/gi, put: NET },
    { name: 'ipv4', find: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g, put: NET },
    { name: 'ipv6', find: /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){3,7}(?::?[0-9a-f]{1,4}){1,4}|(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?|::[0-9a-f]{1,4})(?![\w:])/gi, put: NET },
    { name: 'device-code', find: /(?:(?<![A-Za-z])(?:device|deviceid|entity|user|member|account|customer|order|serial|imei|udid|uid)|裝置|設備|機器|序號|會員|帳號|用戶|使用者|訂單)\s{0,3}(?:[-_ ]?(?:id|no|number)(?![A-Za-z])|編號|代碼|識別碼|號碼|碼|號|名稱|名)?\\?["']?\s{0,3}(?:是|為|[:=#-]|\s)\s{0,3}\\?["']?(?!iphone|ipad|ios|android|pixel|samsung)(?=[A-Za-z0-9_.-]*\d)[A-Za-z0-9][A-Za-z0-9_.-]{2,}/gi, put: CODE },
    { name: 'id-value', find: new RegExp('(?<![A-Za-z])(?:(?:device|user|member|account|customer|client)[-_ ]?(?:id|name)\\\\?["\']?\\s{0,3}[:=]\\s{0,3}\\\\?["\']?[^\\s,;，。；"\'}]{2,}'
        + '|(?:user|member|account|customer|client|owner|sender|login|uid)\\\\?["\']?(?:=\\\\?["\']?[^\\s,;，。；"\'}&]{2,}|\\s{0,3}:\\s{0,3}\\\\?["\']?(?!' + PLAIN_WORDS + ')[A-Za-z0-9][^\\s,;，。；"\'}]+))', 'gi'), put: CODE },
    { name: 'hex-code', find: /(?<![A-Za-z0-9])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}(?![A-Za-z0-9])/gi, put: CODE },
    { name: 'long-code', find: /(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}/g, put: CODE },
    { name: 'app-account', find: new RegExp('(?<![A-Za-z])' + APPS + '\\s{0,3}(?:的\\s{0,3}|[_-])?(?:id|username|user|handle|帳號|號碼|號|名稱|名字|暱稱)?(?:是|為|叫|找|搜尋|搜|\\bis\\b|[\\s:=~/|"\'\\\\「『【(\\[<-]){0,8}@?(?!' + PLAIN_WORDS + ')' + WORD, 'gi'), put: ACCOUNT },
    { name: 'app-name', find: new RegExp('(?<![A-Za-z])' + APPS + '\\s{0,3}(?:(?:的\\s{0,3})?(?:帳號|名稱|名字|暱稱|叫|找|搜尋|搜|:)\\s{0,3}(?:是|叫|為|:)?\\s{0,3}["\'「]?[' + CJK + ']{2,8}|' + NAME + ')', 'gi'), put: ACCOUNT },
    { name: 'at-account', find: new RegExp('@\\s?[A-Za-z0-9._' + CJK + '-]{2,30}', 'g'), put: ACCOUNT },
    { name: 'national-id', find: /(?<![A-Za-z0-9])[A-Za-z][\s-]?[1289A-D](?:[\s-]?\d){8}(?!\d)/gi, put: IDNO },
    { name: 'labelled-address', find: /(?:(?:地址|住址|收件(?:人|地)?|address|addr)\s{0,3}(?:是|為|在|[:=-])|住在|住於|寄到|寄去)\s{0,3}[^\n，。；！？]{2,80}/gi, put: PLACE },
    { name: 'house-number', find: new RegExp('[' + CJK + '\\d\\s之-]{0,40}\\d{1,4}\\s{0,2}(?:[-之]\\s{0,2}\\d{1,3}\\s{0,2})?號(?:\\s{0,2}(?:之\\s{0,2}\\d{1,3}|\\d{1,3}\\s{0,2}(?:樓|室|F)))*', 'g'),
        put: hit => {
            const unit = hit.search(/[縣市鄉鎮區村里鄰路街段巷弄]/);
            return unit < 0 ? hit : hit.slice(0, Math.max(0, unit - 6)) + PLACE;
        } },
    { name: 'road', find: new RegExp('[' + CJK + ']{1,6}(?<![網線思電迴退套走])(?:路|街|大道|巷|弄)\\s{0,2}[一二三四五六七八九十\\d]{1,4}(?:\\s{0,2}[段巷弄號樓之-]\\s{0,2}[一二三四五六七八九十\\d]{0,4})*', 'g'), put: PLACE },
    { name: 'district', find: new RegExp('[' + CJK + ']{1,3}\\s{0,2}[縣市]\\s{0,2}[' + CJK + ']{1,3}\\s{0,2}[區鄉鎮市](?:\\s{0,2}[' + CJK + ']{1,4}[村里])?', 'g'), put: PLACE },
    { name: 'english-address', find: new RegExp('(?<![A-Za-z0-9.])\\d{1,5}[A-Za-z]?(?:-\\d{1,4})?,?\\s{1,3}(?:[A-Za-z0-9.\'-]{1,20},?\\s{1,3}){0,5}?' + STREET + '\\b[^\\n。]{0,60}|\\b(?!the\\b)[A-Za-z.\'-]{2,20}\\s{1,3}' + STREET + '\\.?,?\\s{0,3}(?:No\\.?\\s{0,3})?\\d{1,5}\\b[^\\n。]{0,60}|\\bP\\.?\\s?O\\.?\\s?Box\\s{0,3}\\d+', 'gi'), put: PLACE },
    // Dates stay (they say when it broke); every other run of eight or more digits goes, however it is spaced.
    { name: 'number', find: new RegExp('(?<!\\d)(20\\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:[12]\\d|3[01]|0?[1-9])(?!\\d)(?:[ T]{1,2}(?:[01]?\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,3})?)?(?!\\d))?)|' + DIGIT + '(?:(?:[\\s()._/·•~+-]{0,10}|[,，、])' + DIGIT + '){7,}', 'g'), put: (hit, date) => (date === undefined ? NUMBER : hit) },
    { name: 'labelled-phone', find: /(?:電話|手機|市話|傳真|分機|(?<![A-Za-z])(?:phone|tel|mobile|cell|fax|ext)(?![A-Za-z]))\s{0,3}(?:號碼|number|no\.?)?\s{0,3}(?:是|為|[:=.#-]|\bis\b)?\s{0,3}[\d(+][\d\s()-]{2,}/gi, put: NUMBER },
    { name: 'said-name', find: new RegExp('(?:我叫|我的名字|(?:姓名|本人|聯絡人|署名|暱稱)\\s{0,3}(?=[是叫為:=]))\\s{0,3}(?:是|叫|為|[:=])?\\s{0,3}(?:[' + CJK + ']{2,4}|[A-Za-z][A-Za-z\' .-]{1,30})|(?:姓名|本人|聯絡人|聯絡窗口|署名)\\s{0,3}' + NAME, 'g'), put: ANY },
    { name: 'surname', find: new RegExp('(?:我是|我姓|叫我)\\s{0,3}' + NOT_NAME + SURNAME + '[' + CJK + ']{0,2}|(?<!謝)' + NOT_NAME + SURNAME + '[' + CJK + ']{0,2}(?:先生|小姐|女士|太太|老師|媽媽|爸爸)', 'g'), put: ANY },
    { name: 'english-name', find: /\b(?:my name is|my name's|name\s?:|signed,?|regards,?)\s{0,3}[A-Za-z][A-Za-z'.-]{1,20}(?:\s[A-Z][A-Za-z'.-]{1,20}){0,2}/gi, put: ANY },
    { name: 'public-text', run: text => maskPublicText(text) },     // what the public issue tracker masks: UUIDs and long keys
];

// These run before the known values: a known name taken out of the middle of an address or a link would leave the rest of it
// in a form no rule recognises.
const WHOLE = new Set(['private-key', 'email', 'scheme-link', 'host-with-path', 'bare-host']);

const escaped = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const loosely = word => [...word.replace(/\s+/g, '')].map(escaped).join('\\s{0,2}');
// Known addresses, however they are spaced, and every other address at the same domain, also with a name before the @ that
// the email rule does not take.
function knownAddresses(known) {
    const addresses = known.map(value => (typeof value === 'string' ? plain(value).trim() : '')).filter(word => /^[^@]+@[^@]{3,}$/.test(word));
    const before = "(?<![A-Za-z0-9._%+'’-])", others = "(?:[A-Za-z0-9._%+'’-]{1,64}|[" + CJK + ']{1,4})\\s{0,3}@\\s{0,3}';
    return [...addresses.map(word => before + loosely(word)), ...new Set(addresses.map(word => others + loosely(word.split('@')[1])))].map(source => new RegExp(source, 'gi'));
}
// What the form kept in its own fields. Each is looked for however it is spaced, and a name's or address's parts too.
function knownPatterns(known) {
    const words = new Set();
    for (const value of known) {
        const word = typeof value === 'string' ? plain(value).trim() : '';
        if (word.length < 2) continue;
        words.add(word);
        for (const part of word.split(/[\s@]+/)) if (part.length >= 3 || new RegExp('^[' + CJK + ']{2,}$').test(part)) words.add(part);
    }
    return [...words].sort((a, b) => b.length - a.length).map(word => {
        const latin = /^[A-Za-z0-9]/.test(word) && /[A-Za-z0-9]$/.test(word);
        const body = loosely(word);
        return new RegExp(latin ? '(?<![A-Za-z0-9])' + body + '(?![A-Za-z0-9])' : body, 'gi');
    });
}

// known: the values the form kept in their own fields. cut: the caller already received this text cut short.
function mask(value, known = [], { cut = false, rules = RULES } = {}) {
    const source = String(value === undefined || value === null ? '' : value);
    let text = plain(source.slice(0, RAW_MAX));
    const short = cut || source.length > RAW_MAX || text.length > RAW_MAX;    // the plain form of a character can be longer
    text = text.slice(0, RAW_MAX);
    const run = list => { for (const rule of list) text = rule.run ? rule.run(text) : text.replace(rule.find, rule.put); };
    for (const pattern of knownAddresses(known)) text = text.replace(pattern, MAIL);
    run(rules.filter(rule => WHOLE.has(rule.name)));
    for (const pattern of knownPatterns(known)) text = text.replace(pattern, ANY);
    run(rules.filter(rule => !WHOLE.has(rule.name)));
    if (short) text = text.slice(0, -CUT_TAIL);
    text = text.replace(/\ue003([^\ue003\s]*\ue0ff[^\ue003\s]*)\ue003/g, (_all, host) => '[連結 ' + host.replace(/\ue0ff/g, '.') + ']')
        .replace(/[\ue000-\ue00a]/g, c => LABELS[c.charCodeAt(0) - 0xe000]).trim();
    return short || text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) + '…' : text;
}

module.exports = { mask, RULES, LABELS, TEXT_MAX, RAW_MAX, CUT_TAIL };
