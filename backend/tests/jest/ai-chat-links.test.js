'use strict';
// Links in the assistant's answers (public/portal/shared/ai-chat.js), rendered by the page's own code.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../../public/portal/shared/ai-chat.js'), 'utf8');
const part = source.slice(source.indexOf('    function escapeHtml('), source.indexOf('    function scrollToBottom('));
// textContent → innerHTML in a browser escapes & < > and leaves quotes as they are.
const document = { createElement: () => ({ set textContent(v) { this.innerHTML = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); } }) };
const render = vm.runInNewContext(`${part}; renderMarkdown`, { document });
const link = (href, label) => `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;

test.each([
    ['https://eclawbot.com/portal/feedback.html'], ['https://github.com/a/b/issues/1'], ['http://example.test/x?a=1&b=2#c'], ['/portal/settings.html'], ['mailto:someone@example.test'],
])('%s is a link', url => {
    expect(render(`see [here](${url}).`)).toBe(`see ${link(url.replace(/&/g, '&amp;'), 'here')}.`);
});
test.each([
    ['https://example.test/" title="x'], ["https://example.test/' title='x"], ['https://example.test/ x'], ['https://example.test/`a`'],
    ['mailto:a@example.test" x="'], ['script:x'], ['//example.test/x'], ['data:text/plain,x'], [' https://example.test'],
])('%s stays text', url => {
    const html = render(`see [here](${url}) end`);
    expect(html).not.toContain('<a ');
    expect(html).toContain('[here](');
});
test('the rest of the formatting is unchanged', () => {
    expect(render('**a** `b`\n<i>')).toBe('<strong>a</strong> <code class="ai-chat-inline-code">b</code><br>&lt;i&gt;');
});
