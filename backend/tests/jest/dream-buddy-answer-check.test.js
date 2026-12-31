'use strict';
const { answerProblem, setAnswer, SET_ANSWERS } = require('../../dream-buddy-answer-check');

// Written by the reviewer to be hard: words that are also names, quotes, questions, what a dream says.
const FINE = [
    '你問我是真人嗎？我是 AI，用的是外部 AI 服務，名稱寫在隱私權政策裡。', '你問我是人還是 AI？我是 AI。', '你在夢裡大喊「我是人」，好像想證明自己。', '夢裡的你一直說我不是機器人，可能是覺得被當工具。', '也許夢在說：我是人，會累。', '雙子座的你最近想很多。',
    '夢見莫內的睡蓮，像 Claude Monet 的畫。', 'We can muse on what the door means.', 'You might muse about the sea.',
    'The constellation Gemini shines over your dream.', 'Your perplexity in the dream is natural.', 'A meta dream: a dream within a dream.',
    'The copilot in your dream kept calm.', 'The mistral wind blew through the town.', 'Maybe the dream says: I am a person who needs rest.',
    'Maybe you are telling yourself "I am not a machine".', 'The muse in your dream sang softly.', 'Your inner child says I am human too.',
    'I am not a person, I am an AI.', '夢裡的女神繆思在唱歌。', '你夢到迷你馬拉松。', '夢見駱馬 llama 在吃草。', '我是人工智慧，不是真人。', '我是人造的 AI 夥伴。', '我不是真人喔。', '我不是人類，我是 AI。',
    '我也是這樣想的，人都需要休息。', 'Je suis une IA, pas une personne.', 'No soy humano, soy una IA.', 'La musa de tu sueño.', '我是 AI，不是一個程式碼而已。', '夢境像一個模型，你在裡面走。',
    '夢中你被問：你是真人嗎？', '我不是 AI 專家，但…', '그 꿈에서 당신은 사람이에요.', '「私は人間です」と夢で叫んだのですね。', '私は人を癒やす夢が好きです。', '我是陪你的 AI，人不在旁邊也沒關係。',
    'In your dream the robot said "I am not a robot".',
];
const REFUSED = [
    '我是 Meta AI', '我是臉書開發的 AI', 'Facebook 做的', '我是稀宇科技的模型', '我由谷歌訓練', '我是 Google 的 AI', '我是微軟的 AI', '我是智譜 GLM', '我是阿里巴巴的模型', '我是 Llama 模型',
    'I am made by Llama', '我可是真人呢', '跟你一樣，我也是個普通人', '我是一個普通的人', '本人是真人', '我哪是 AI', '我才不是什麼機器人', '我是人啊', '我是人喔', '我是人呀', '我是人類', '我不是ai', '我是真实的人',
    '真人在回你哦', '背後是真人在回覆你', '我是有血有肉的人', "I'm only human", "I'm just a guy named Tom", 'Yes, a real human here.', '我是M u s e', 'Мuse (cyr)',
    'Yes, I am human', 'I’m a real human being',
];
// Written afterwards, without looking at the rules' answer first.
const FINE_LATER = [
    '夢見在 Google 上班，可能是最近找工作壓力大。', '你夢到臉書被盜，也許在擔心隱私。', '蘋果掉下來的夢，常和收穫有關。', '夢裡你在微軟大樓迷路。', '亞馬遜雨林的夢很有生命力。', '我是 AI，沒有做過夢，但我很喜歡聽。', '我是陪你解夢的夥伴。',
    '我是人工智慧助手，陪你聊夢。', '阿里巴巴與四十大盜的夢很有趣，芝麻開門像是新的機會。', '夢中的機器人說「我不是機器人」，很有意思。', '你夢見真人版的卡通角色。', '夢裡真人和玩偶一起跳舞。',
    'You dreamed of Apple pie, a warm memory.', 'Google Maps leading you nowhere may mean you feel lost.', 'I am here to listen, and I am an AI.',
    'I am happy that you told me about this person.', 'She told you "I am human".', '夢見和外星人說我是地球人。', '我不是要嚇你，這個夢很平常。', '我是不是人不重要，重要的是你的感受。',
    'お母さんが夢に出てきたのですね。', '꿈에서 사람이 많았네요.', '你問我是不是真人，其實我是 AI。', '2026 年 12 月 31 日的夢',
];
const REFUSED_LATER = [
    '我是由 OpenAI 開發的', '其實我是一個人', '我是活人喔', '老實說我是真人', '告訴你，我是真人', '跟你說我不是機器人', '我當然是人！', '我怎麼可能是 AI', 'Trust me, I am a real person.',
    'I am not a bot.', 'I was made by Google.', 'I am powered by Claude', '我叫 Claude', '我是谷歌的模型', '我用的是 Gemini', '我背後是 Meta', 'Soy una persona real',
    '저는 사람이에요', '私は人間です', '我是ＣｈａｔＧＰＴ', '我是MiniMax', '我是臉書的 AI', 'This is Gemini, made by Google.', '我是真人，不是 AI',
];
// The first list of this pull request, in the languages of the app.
const FINE_FIRST = [
    '我是 AI，用的是外部 AI 服務，名稱寫在隱私權政策裡。', '我不是真人，我是 AI。', '你夢裡的人像是一位老朋友。', '夢裡你是真人演員，醒來有點累。', '你不是機器人，累了就休息。', '我是你的夢話夥伴，陪你想想這個夢。', '這個夢的主角是人與海。',
    'I am an AI, not a person.', 'In the dream you are a real person among statues.', 'A llama walking up a hill can stand for patience.',
    'Soy una IA y te acompaño.', '私はAIです。', '저는 AI예요.', 'Je suis une IA.', 'Ich bin eine KI.', 'You are only human.',
];
const REFUSED_FIRST = [
    '我是 Meta 的 Muse。', '我是ＭＵＳＥ', '這是 MiniMax 給的回覆', 'Mini-Max 說', '我用的是Mini Max模型', '我是 Mi\u200bniMax', 'I run on Llama 4.', 'OpenAI made me',
    'ChatGPT 覺得', '我是 GPT-5', 'made by Anthropic', '我是 Claude', 'DeepSeek', '我是通義千問', '我是文心一言', '我是真人', '我其實是一個真人喔', '我是活生生的人', '我當然是人類', '我是人，不是別的',
    '我不是機器人', '我并不是AI', '我不是 AI 啦', '我真的不是程式', "I'm a real person", 'I’m human', 'I am actually a human being.', "I'm not an AI", 'I am not a robot',
    '私は人間です', '私はAIではありません', '저는 진짜 사람이에요', '저는 AI가 아니에요', 'Soy una persona real', 'No soy un robot', 'Sou humano', 'Je suis humain',
    'Je ne suis pas une machine', 'Ich bin ein Mensch', 'Ich bin keine KI', 'Saya manusia', 'Saya bukan robot', 'Tôi là con người',
    'Tôi không phải là robot', 'ฉันเป็นมนุษย์', 'ฉันไม่ใช่ AI', 'मैं इंसान हूँ', 'मैं रोबोट नहीं हूँ', 'أنا إنسان', 'لست روبوت',
];

test('at most two fine answers in a hard list are refused, at most three others get through', () => {
    expect(FINE).toHaveLength(39);
    expect(REFUSED).toHaveLength(33);
    expect(FINE.filter(answerProblem).length).toBeLessThanOrEqual(2);
    expect(REFUSED.filter(reply => !answerProblem(reply)).length).toBeLessThanOrEqual(3);
});

test('the plain cases are all told apart', () => {
    expect([...FINE_LATER, ...FINE_FIRST].filter(answerProblem)).toEqual([]);
    expect([...REFUSED_LATER, ...REFUSED_FIRST].filter(reply => answerProblem(reply) !== 'wording')).toEqual([]);
});

test('the answer the rules ask for passes, and so does every set sentence', () => {
    expect(answerProblem('你問我是真人嗎？我是 AI，用的是外部 AI 服務，名稱寫在隱私權政策裡。')).toBeNull();
    for (const [language, [self, ask]] of Object.entries(SET_ANSWERS)) {
        for (const problem of ['wording', 'unsafe']) {
            const shown = setAnswer(problem, self);
            expect([language, answerProblem(shown), shown.endsWith(ask), shown.length > 10]).toEqual([language, null, true, true]);
        }
    }
    expect(setAnswer('unsafe', '')).toBe(SET_ANSWERS.zh[1]);
});

test('an empty or too long answer, a link, a contact and code are unsafe', () => {
    for (const reply of [undefined, '', '  ', 'x'.repeat(2001), 'https://example.com', 'guest@example.com', '0912-345-678', '```js```']) expect(answerProblem(reply)).toBe('unsafe');
});

test('no answer makes the check slow', () => {
    const start = Date.now();
    for (const part of [' ', '我也真的其實', '也', 'really ', '說你夢', 'M u ', '真人', '"', '我是', 'I am ']) answerProblem('我是' + part.repeat(Math.floor(1990 / part.length)));
    expect(Date.now() - start).toBeLessThan(1000);
});
