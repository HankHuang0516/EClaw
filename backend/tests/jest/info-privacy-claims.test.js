const fs = require('fs');
const path = require('path');

describe('Info enterprise false claims regression', () => {
    test('info.html does not link or thumbnail the false enterprise claims slide', () => {
        const infoPath = path.join(__dirname, '../../public/portal/info.html');
        const infoHtml = fs.readFileSync(infoPath, 'utf8');

        // Should not link to enterprise slide
        expect(infoHtml).not.toMatch(/href=["']assets\/slides\/info-enterprise\.html["']/);

        // Should not display enterprise thumbnail
        expect(infoHtml).not.toMatch(/src=["']assets\/slides\/info-enterprise-thumb\.png["']/);

        // Should not use enterprise i18n key
        expect(infoHtml).not.toMatch(/data-i18n=["']info_enterprise_slide_cta["']/);
    });

    test('no public portal file outside the slide folder references the false enterprise slide', () => {
        const portalDir = path.join(__dirname, '../../public/portal');
        const slideDir = path.join(portalDir, 'assets', 'slides');

        const checkDirectory = (dir) => {
            const entries = fs.readdirSync(dir, { withFileTypes: true });

            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);

                if (entry.isDirectory()) {
                    // Skip the slides directory itself - that's where the files can legitimately exist
                    if (fullPath === slideDir) continue;
                    checkDirectory(fullPath);
                } else if (/\.(html|js|css)$/i.test(entry.name)) {
                    const content = fs.readFileSync(fullPath, 'utf8');

                    // Check for references to enterprise slide files
                    expect(content).not.toMatch(/info-enterprise(?:-thumb)?\.(?:html|png)/);
                }
            }
        };

        checkDirectory(portalDir);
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
