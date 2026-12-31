// 分隔線（同一個標點連打）不是金鑰；真金鑰跟它黏在一起照擋。金鑰是現場拼的假字。
const inbox = require('../../aihankapps-hub-inbox');
const long = 'aB3xK9zQ'.repeat(7);
const note = text => inbox.validateNote({ ref: 'human-divider', state: 'human', title: '標題', ask: '請選：A／B', note: text });

test.each(['-', '=', '_', '+', '/', '*', '·'])('一整行 %s 可以寫進警示，原文不變', mark => {
    const text = `需求\n${mark.repeat(62)}\n做法\n${mark.repeat(200)}`;
    expect(inbox.sensitive(text)).toBe(false);
    expect(note(text).note).toBe(text);
});
test('分隔線中間夾日期也可以', () => { expect(inbox.sensitive('-'.repeat(45) + '12/31' + '-'.repeat(45))).toBe(false); });
test.each([long, 'sk-' + long, '-'.repeat(62) + '\n' + long, '-'.repeat(30) + long + '-'.repeat(30)])('真金鑰樣式照擋：第 %# 種', text => {
    expect(inbox.sensitive(text)).toBe(true);
    expect(() => note(text)).toThrow('NOTE_SENSITIVE');
});
