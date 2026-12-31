const fs = require('fs');
const path = require('path');

describe('no certificate or security level we do not have', () => {
    const PUBLIC = path.join(__dirname, '../../public');
    const CLAIM = /ISO ?\/? ?(?:IEC)? ?-?270\d\d|\bSOC[ -]?[123]\b|HIPAA|PCI[ -]?DSS|FedRAMP|軍用級|军用级|military[- ]grade|bank[- ]grade|銀行級|银行级/i;

    test('nowhere in a public page, script or text file', () => {
        const found = [];
        const walk = dir => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(file);
                else if (/\.(?:html|js|mjs|css|json|md|txt|svg|xml)$/i.test(entry.name)) {
                    const claim = CLAIM.exec(fs.readFileSync(file, 'utf8').replace(/base64,[A-Za-z0-9+/=]+/g, '')); // not the pictures inside a page
                    if (claim) found.push(`${path.relative(PUBLIC, file)}: ${claim[0]}`);
                }
            }
        };
        walk(PUBLIC);
        expect(found).toEqual([]);
    });

    test.each(['ISO 27001', 'ISO/IEC 27001', 'SOC 2', 'HIPAA', 'PCI DSS', '軍用級AES-256'])('%s would be found', text => {
        expect(CLAIM.test(`<b>${text}</b>`)).toBe(true);
    });

    // The slides that said so, with prices and support nobody offers. Their thumbnails are pictures, so they are listed by name.
    test.each(['info-privacy', 'info-enterprise'])('%s is gone', name => {
        for (const file of [`${name}.html`, `${name}-mobile.html`, `${name}-thumb.png`]) {
            expect(fs.existsSync(path.join(PUBLIC, 'portal/assets/slides', file))).toBe(false);
        }
    });
});
describe('privacy page: who gets a position or a voice message', () => {
    const page = fs.readFileSync(path.join(__dirname, '../../public/privacy-policy.html'), 'utf8');
    const block = lang => page.split(/(?=<div data-lang=")/).find(part => part.startsWith(`<div data-lang="${lang}"`));
    // Each language: an agent may be somebody else's, and that person decides what it does with the data.
    test.each([
        ['zh-TW', '由架設的人決定'], ['zh-CN', '由架设的人决定'], ['en', 'may be run by someone else'], ['ja', '他の人が運用している場合があり'],
        ['ko', '다른 사람이 운영할 수 있으며'], ['vi', 'có thể do người khác vận hành'], ['th', 'อาจดูแลโดยบุคคลอื่น'], ['id', 'dapat dijalankan oleh orang lain'],
    ])('%s', (lang, words) => {
        const section = block(lang).split('<h2>3.')[1].split('<h2>4.')[0];
        expect(section).toContain(words);
        expect(section).not.toContain('HTTPS'); // encryption is section 4
        expect(block(lang).split('<h2>4.')[1]).toMatch(/^[^]*?TLS\/SSL[^]*?<h2>5\./);
    });
});
