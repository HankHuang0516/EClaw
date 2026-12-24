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

test('all eight EClaw privacy languages link the actual app policy and avoid unconditional Muse activation', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/privacy-policy.html'), 'utf8');
    const sections = [...html.matchAll(/<h2>7\.[^<]*Dream Buddy[^<]*<\/h2>\s*<p>([^]*?)<\/p>/g)];
    expect(sections).toHaveLength(8);
    const conditional = [/尚未對一般使用者啟用/, /尚未向普通用户启用/, /not enabled for general users/, /一般ユーザー向けにはまだ有効になっていません/, /일반 사용자에게는 아직 활성화되지 않았습니다/, /chưa được bật cho người dùng nói chung/, /ยังไม่เปิดใช้งานสำหรับผู้ใช้ทั่วไป/, /belum diaktifkan untuk pengguna umum/];
    sections.forEach((match, index) => {
        const body = match[1];
        expect(body.includes('MiniMax') && body.includes('Muse')).toBe(true);
        expect(conditional[index].test(body)).toBe(true);
        expect(body.includes('https://hankhuang0516.github.io/dreambuddy-legal/privacy.html')).toBe(true);
    });
});
