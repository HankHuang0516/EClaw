'use strict';
const fs = require('fs');
const path = require('path');

test('Dream Buddy introduction distinguishes current MiniMax processing from future Muse rollout', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/AiHankApps/guides/dreambuddy/index.html'), 'utf8');
    expect(html.includes('目前由 MiniMax')).toBe(true);
    expect(html.includes('Meta 的 Muse')).toBe(true);
    expect(html.includes('尚未對一般使用者啟用')).toBe(true);
    expect(html.includes('仍可能由 MiniMax')).toBe(true);
    expect(html.includes('https://hankhuang0516.github.io/dreambuddy-legal/privacy.html')).toBe(true);
    expect(/本機模型|夢境不會離開裝置/.test(html)).toBe(false);
});
