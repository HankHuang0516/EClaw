/** #292 中樞全站連結：合成案例全數檢查（舊錯案例須失敗）。 */
const { tokenize, safeHref, isExpiring } = require('../../aihankapps-hub/hub-linkify-all.js');
const links = (s) => tokenize(s).filter((t) => t.type === 'link');
describe('hub-linkify-all', () => {
  test('裸 https 連結可點且 href 逐字正確（長連結不塞空格）', () => {
    const url = 'https:' + '//example.com/files/1480856923501476/abcdef';
    expect(links(`看 ${url} 好`)).toEqual([{ type: 'link', text: url, href: url, copy: url }]);
  });
  test('www 補 https、複製原文逐字', () => {
    const [l] = links('去 www.example.com/a');
    expect(l.href).toBe('https:' + '//www.example.com/a');
    expect(l.copy).toBe('www.example.com/a');
  });
  test('尾標點不吃進、括號平衡', () => {
    expect(links('（https:' + '//example.com/a）。')[0].text).toBe('https:' + '//example.com/a');
    expect(links('https:' + '//example.com/a(b)')[0].text).toBe('https:' + '//example.com/a(b)');
  });
  test('Markdown 連結、email、站內路徑、看板編號', () => {
    expect(links('[文件](/AiHankApps/hub/)')[0]).toMatchObject({ text: '文件', href: '/AiHankApps/hub/' });
    expect(links('寄 a.b@example.com')[0].href).toBe('mailto:a.b@example.com');
    expect(links('路徑 /portal/chat.html')[0].href).toBe('/portal/chat.html');
    expect(links('照看板 #292 做')[0]).toMatchObject({ text: '看板 #292', href: '#tasks-292' });
    // Hank 12/26：手機警示按看板只會到看板頁。舊警示內文「看板 #N（/AiHankApps/hub/#tasks）」的網址也要開那張卡。
    expect(links('看板 #292（/AiHankApps/hub/#tasks）').map(x => x.href)).toEqual(['#tasks-292', '#tasks-292']);
    expect(links('看板 #292 做完了，看板在 /AiHankApps/hub/#tasks').map(x => x.href)).toEqual(['#tasks-292', '/AiHankApps/hub/#tasks']);
    expect(links('看板 #292（/AiHankApps/hub/#tasks）要續跑嗎').map(x => x.text)).toEqual(['看板 #292', '/AiHankApps/hub/#tasks']);
    expect(links('成果：https:' + '//eclawbot.com/AiHankApps/hub/?a=1#tasks-971。好了')).toMatchObject([{ text: '看板 #971', href: '#tasks-971' }]);   // 中樞自己的網址：同一頁打開那張卡
    expect(links('/AiHankApps/hub/#tasks-15')[0].href).toBe('/AiHankApps/hub/#tasks-15');
  });
  test('危險協定不變連結、程式碼不誤轉', () => {
    expect(links('javascript:alert(1)')).toEqual([]);
    expect(links('[x](javascript:alert(1))')).toEqual([]);
    expect(safeHref('data:text/html;base64,x')).toBeNull();
    expect(links('`https:' + '//example.com`')).toEqual([]);
    expect(links('```\nhttps:' + '//example.com\n```')).toEqual([]);
  });
  test('分享/到期連結可辨識提示', () => {
    expect(isExpiring('https:' + '//example.com/files/abc')).toBe(true);
    expect(isExpiring('https:' + '//example.com/page')).toBe(false);
  });
  test('l/I 等字元逐字保留', () => {
    const url = 'https:' + '//example.com/lIl1O0';
    expect(links(url)[0].href).toBe(url);
  });
});
