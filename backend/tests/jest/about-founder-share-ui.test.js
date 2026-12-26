const fs = require('fs');
const path = require('path');

describe('about-founder share controls', () => {
  const htmlPath = path.join(__dirname, '../../public/portal/about-founder.html');
  let html;

  beforeAll(() => {
    html = fs.readFileSync(htmlPath, 'utf8');
  });

  test('adds native share and copy-link actions with an accessible status region', () => {
    expect(html).toContain('id="aboutFounderShareLabel"');
    expect(html).toContain('onclick="sharePage()" aria-describedby="shareStatus"');
    expect(html).toContain('onclick="copyPageLink()" aria-describedby="shareStatus"');
    expect(html).toContain('id="shareStatus" class="share-status" role="status" aria-live="polite" aria-atomic="true"');
    expect(html).toContain('const PAGE_URL = \'https://eclawbot.com/portal/about-founder.html\'');
  });

  test('says "Link copied" only after copying, in every language', () => {
    // Empty in the HTML and without data-i18n, so no translation can fill it in when the page opens.
    const status = html.match(/<span id="shareStatus"([^>]*)>([^<]*)<\/span>/);
    expect(status[1]).not.toMatch(/data-i18n/);
    expect(status[2]).toBe('');
    expect(html.match(/about_use_copied/g)).toHaveLength(1);
    expect(html).toMatch(/copyTextFallback\(PAGE_URL\);\s*\}\s*setShareStatus\(i18n\.t\('about_use_copied'/);
  });

  test('keeps a browser-safe copy fallback and never leaks credentials', () => {
    expect(html).toContain('navigator.clipboard.writeText(PAGE_URL)');
    expect(html).toContain("document.execCommand('copy')");
    expect(html).toContain('navigator.share');
    expect(html).not.toMatch(/botSecret|deviceSecret|DATABASE_URL|CLOUDFLARE_API_TOKEN/);
  });

  test('keeps mobile share controls full-width to avoid clipped labels', () => {
    expect(html).toMatch(/@media \(max-width:\s*560px\)[\s\S]*\.share-row\s*\{[\s\S]*grid-template-columns:\s*1fr/);
    expect(html).toMatch(/@media \(max-width:\s*560px\)[\s\S]*\.share-btn,\s*\n\s*\.share-action\s*\{[\s\S]*width:\s*100%/);
    expect(html).toMatch(/\.share-btn,\s*\n\s*\.share-action\s*\{[\s\S]*min-height:\s*36px/);
  });
});
