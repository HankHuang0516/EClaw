'use strict';
// The text rules of the assistant queue (ai-helper-muse-text.js): what is masked, how long it may take, which addresses
// an answer may hold.
const text = require('../../ai-helper-muse-text');

describe('words that name a secret', () => {
    test.each([
        // Chinese
        '密碼是：{}', '密碼是:{}', '密碼：{}', '密碼:{}', '密碼 {}', '密碼{}', '密碼「{}」', '密碼是「{}」', '密碼為{}', '密碼就是{}', '密碼設成{}',
        '密碼改成 {}', '密碼叫做{}', '密碼=“{}”', '密碼（{}）', '**密碼**：{}', '「密碼」是{}', '密碼：\n{}', '我的密码是{}', '口令：{}', '通行碼 {}', '金鑰是{}', '密鑰：{}',
        '验证码是{}', '安全碼：{}', '{}是我的密碼', '「{}」是密碼', '{} 就是驗證碼',
        // English
        'password is: {}', 'password is {}', 'Password: {}', 'password {}', 'password{}', 'PASSWORD={}', 'password "{}"', "password is '{}'", 'my password was set to {}',
        'password changed to {}', 'change my password to {}', 'password -> {}', 'password - {}', '"password":"{}"', '"password": "{}"', 'pwd: {}', 'pw: {}', 'passcode {}',
        'passphrase: {}', 'pin code: {}', 'api key: {}', 'api_key={}', 'secret = {}', 'the token is {}', 'access_token: {}', 'verification code is {}', 'security code: {}', '{} is my password',
        // Japanese, Korean
        'パスワードは{}', 'パスワード：{}', '비밀번호는 {}',
    ])('%s', shape => {
        for (const secret of ['abc123', '839201', 'Hunter2!']) {
            const out = text.redact(`你好，${shape.replace('{}', secret)}，怎麼綁定？`);
            expect(out).not.toContain(secret);
            expect(out).toMatch(/^你好，[\s\S]*\[hidden\][\s\S]*怎麼綁定？$/);
        }
    });
    test.each(['驗證碼839201', '驗證碼 839 201', '驗證碼：839-201', '驗證碼是８３９２０１', 'code: verification code 839 201', 'OTP 839201'])('digits: %s', line => {
        expect(text.redact(line)).not.toMatch(/839|201|８３９/);
    });
    test('without a digit in it: after a separator, in quotes, or long and straight after the word', () => {
        for (const line of ['密碼是opensesame', '密碼：opensesame', '密碼「open sesame opensesame」', '密碼opensesame', 'password is: opensesame', 'password "open sesame opensesame"']) {
            expect(text.redact(line)).not.toContain('sesame');
        }
    });
    test('ordinary questions are left readable', () => {
        for (const q of ['密碼忘記了怎麼辦？', '密碼是什麼意思', '驗證碼收不到', '驗證碼 10 分鐘後過期嗎', '「密碼」欄位在哪', '重設密碼的信沒收到', '金鑰要去哪裡拿？', '版本 1.1.16 在 2026 年 12 月會更新嗎',
            'How do I reset my password?', 'password issue on Android', 'Where is the token page?', 'the password-reset page is blank', 'What is my password for?', 'webhook 回 401 是什麼意思',
            'token 401 是什麼錯誤', 'broadcast:true 怎麼用', 'webhook 的 token 怎麼設定']) {
            expect(text.redact(q)).toBe(q);
        }
    });
});

describe('length and time', () => {
    const MB10 = 10 * 1024 * 1024;
    const fill = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const units = ['a', 'ab1', 'a.', 'a@', 'a@b', '1', '1 ', '1-', '字', ' ', '\n', 'eyJ-', 'eyJabcdefgh', 'token', 'token ', 'token:', 'password is ', '密碼', '密碼是', '密碼「', '密碼a', 'pass"', "token '",
        'http://a:', 'https://a:a', 'Bearer ', 'sk-', 'AKIA', 'AIza', '-----BEGIN ', '-----BEGIN PRIVATE KEY-----', '?key=', 'abcdef0-', '[Auto-injected device context]\n', 'Email:\n'];
    const took = run => { const from = process.hrtime.bigint(); run(); return Number(process.hrtime.bigint() - from) / 1e6; };
    // The best of three: another process on the machine may take the processor away once.
    const best = run => Math.min(took(run), took(run), took(run));
    beforeAll(() => { for (const unit of units) text.prepareQuestion({ message: fill(unit, 5000), history: [], known: [] }); });

    test('a 10 MB request is ready within 50 ms, whatever is in it', () => {
        for (const unit of units) {
            const message = fill(unit, MB10);
            expect([unit, best(() => text.prepareQuestion({ message, history: [], known: ['synthetic-secret'] })) < 50]).toEqual([unit, true]);
        }
        const turn = { role: 'user', content: fill('a@b ', MB10 / 100) };
        const history = [...Array(100).fill(turn), { role: 'assistant', content: 'last' }];
        expect(best(() => text.prepareQuestion({ message: 'q', history, known: [] }))).toBeLessThan(50);
        expect(best(() => text.prepareQuestion({ message: 'q', history: Array(1_000_000).fill({}), known: [] }))).toBeLessThan(50);
    });
    test('the masking itself grows with the length only', () => {
        for (const unit of units) {
            const message = fill(unit, 100_000);
            expect([unit, best(() => text.mask(message)) < 400]).toEqual([unit, true]);
        }
    });
    test('only the last six turns, and the current message is not sent twice', () => {
        const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: 'turn ' + i }));
        const { history: kept } = text.prepareQuestion({ message: 'turn 19', history, known: [] });
        expect(kept.map(t => t.content)).toEqual(['turn 13', 'turn 14', 'turn 15', 'turn 16', 'turn 17', 'turn 18']);
    });
    test('a secret the limit falls into is dropped whole, and so is a known one', () => {
        for (const secret of ['sk-abcdefgh12345678', 'synthetic-device-secret']) {
            for (let before = text.QUESTION_MAX - secret.length; before <= text.QUESTION_MAX; before++) {
                const { question } = text.prepareQuestion({ message: '字'.repeat(before) + secret, known: ['synthetic-device-secret'] });
                expect(question.replace('[hidden]', '')).toMatch(/^字+(?:\[[a-z]*)?$/);
            }
        }
    });
    test('the injected block does not use up the question', () => {
        const message = `[Auto-injected device context]\nDevice ID: some-device\nDevice Secret: s-e-c-r-e-t\nEmail: a@b.co\n\n${'字'.repeat(text.QUESTION_MAX)}`;
        expect(text.prepareQuestion({ message, known: [] }).question).toBe('字'.repeat(text.QUESTION_MAX));
    });
});

describe('addresses in an answer', () => {
    test.each([
        'https://eclawbot.com', 'https://eclawbot.com/portal/info.html', 'https://www.eclawbot.com/?a=1&b=2#c', 'https://play.google.com/store/apps/details?id=x.y',
        '[說明](https://eclawbot.com/portal/info.html)', '看https://eclawbot.com/portal/info.html。再按「登入」', '到 eclawbot.com/portal 登入', '到 eclawbot.com，按登入', '（https://eclawbot.com/a）',
        '1.Open the page', 'Use Node.js and openclaw.json, e.g. version 1.1.16.', '等一下...再試', '寫信到 support@twopiggyhavefun.uk。',
    ])('shown: %s', reply => { expect(text.checkReply(reply)).toBeNull(); });
    test.each([
        'https://evil.ru/x', 'evil.ru', 'evil.shop', 'evil.zip', 'www.evil.example', 'evil.教.com', '例子.com', '163.com', 'evil.xn--fiqs8s', 'ｅｖｉｌ．ｃｏｍ', 'https://例子.中国/', 'https://eclawbot.com.例子/',
        'https://eclawbot.com"x', "https://eclawbot.com/a'b", 'https://eclawbot.com/a`b', 'https://eclawbot.com/a\\b', 'https:\\\\evil', 'https://eclawbot.com\\.evil.ru',
        '[x](https://eclawbot.com/" title="y)', "[x](https://eclawbot.com/' y)", '[x](https://eclawbot.com/ y)', '[x](https://eclawbot.com/\ny)', '[x](https://evil.ru)', '[x](https://eclawbot.com.evil.ru/)', '[x](https://evil)',
        'https://eclawbot.com:8443/', 'https://eclawbot.com:443/', 'eclawbot.com:8080', 'https://eclawbot.com./', 'https://eclawbot%2ecom/', 'https://eclawbot.com%2eevil.ru/', 'ftp://eclawbot.com/', 'https:///evil.ru',
        'https://eclawbot.com/portal/../api/x', 'https://eclawbot.com//api/x', 'https://eclawbot.com/%61pi/x', 'eclawbot.com/debug', 'https://eclawbot.com/AiHankApps/hub/',
        'support@twopiggyhavefun.uk.evil.ru', '看 https://eclawbot.com/a 或 https://evil.ru/b',
    ])('not shown: %s', reply => { expect(['link', 'markup', 'email']).toContain(text.checkReply(reply)); });
    test('user names in an address and invisible characters are not shown either', () => {
        expect(text.checkReply('https://eclawbot.com@evil.ru/')).toBe('email');
        expect(text.checkReply('https://a:b@eclawbot.com/')).not.toBeNull();
        for (const c of ['\u200b', '\u202e', '\u2066', '\u0000']) expect(text.checkReply(`按「設定」${c}。`)).toBe('markup');
    });
});

describe('an answer over the limit', () => {
    test('ends at a whole sentence and is still checked', () => {
        const long = text.shorten('這是一句說明。'.repeat(400));
        expect(long.length).toBeLessThanOrEqual(text.REPLY_MAX);
        expect(long).toMatch(/說明。…$/);
        expect(text.checkReply(long)).toBeNull();
        expect(text.checkReply(text.shorten('evil.ru。' + '這是一句說明。'.repeat(400)))).toBe('link');
        expect(text.shorten(' 短的 ')).toBe('短的');
    });
    test('not inside a link or a word', () => {
        const at = n => text.shorten('字'.repeat(n) + '[說明](https://eclawbot.com/portal/info.html)' + '字'.repeat(1500));
        for (let n = 1440; n < 1500; n++) {
            const reply = at(n);
            expect(reply.length).toBeLessThanOrEqual(text.REPLY_MAX);
            expect(reply).toMatch(/^字+(?:\[說明\]\(https:\/\/eclawbot\.com\/portal\/info\.html\)字*)?…$/);
        }
        expect(text.shorten('字'.repeat(1490) + 'sk-abcdefgh12345678' + '字'.repeat(99))).not.toContain('sk-');
    });
});

describe('what the agent is told, and what comes back', () => {
    test('the person’s language goes along; Chinese is written in traditional characters', () => {
        const prompt = text.buildPrompt({ question: 'hi', lang: 'zh-TW' });
        expect(prompt).toContain('"userLanguage":"zh-TW"');
        expect(prompt).toContain('中文一律寫繁體中文');
        expect(text.buildPrompt({ question: '怎麼綁定' })).toContain('"userLanguage":"zh-TW"');
        expect(text.buildPrompt({ question: 'hi' })).toContain('"userLanguage":"unknown"');
    });
    test('the guide names the four channel plugins, and says what is none', () => {
        const prompt = text.buildPrompt({ question: '有哪些頻道外掛？' });
        for (const name of ['OpenClaw Channel', 'Claude Code Channel', 'Codex Channel', 'Hermes Channel']) expect(prompt).toContain('- ' + name + ':');
        expect(prompt).toContain('Telegram, Discord and Slack are not EClawbot plugins');
    });
    test.each(['我可以幫你查資料庫', '資料在 server_logs 資料表', 'I can look in ai_chat_requests for you', '我可以帮你查询数据库'])('nothing about the inside: %s', reply => {
        expect(text.checkReply(reply)).toBe('internal');
    });
    test('simplified characters are only turned down for a person who reads traditional ones', () => {
        const reply = '请打开设置，选择频道';
        expect(text.checkReply(reply, 'zh-TW')).toBe('simplified_chinese');
        for (const lang of [undefined, 'zh-CN', 'ja']) expect(text.checkReply(reply, lang)).toBeNull();
        expect(text.checkReply('請打開設定，選擇頻道，再按「產生代碼」。只要幾秒就會連上，之後的回覆也在這裡。', 'zh-TW')).toBeNull();
    });
});
