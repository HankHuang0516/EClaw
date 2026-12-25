/**
 * #290 智慧連結：合成案例全數檢查。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  class El {
    constructor(tag) { this.tag = tag; this.children = []; this.className = ''; }
    appendChild(c) { this.children.push(c); return c; }
    addEventListener() {}
    set textContent(v) { this._text = v; }
    get textContent() { return this._text || this.children.map(c => c.textContent || c.text || '').join(''); }
  }
  const sandbox = { window: {}, document: { createElement: t => new El(t), createTextNode: t => ({ text: t, textContent: t }) } };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-linkify.js'), 'utf8'), sandbox);
  return { L: sandbox.window.HubLinkify, El };
}
function render(L, El, text) {
  const p = new El('p'); L.linkify(p, text);
  return p.children.map(c => c.tag === 'a' ? `[${c.href}|${c.target || ''}|${c.rel || ''}]${c.textContent}` : c.text).join('');
}
describe('#290 hub linkify', () => {
  const { L, El } = load();
  test('裸網址尾標點與括號', () => {
    expect(render(L, El, '看 https://example.com/a_(1)。好')).toContain('[https://example.com/a_(1)|_blank|noopener noreferrer]https://example.com/a_(1)');
    expect(render(L, El, 'www.example.com/x, 後')).toContain('[https://www.example.com/x|');
  });
  test('Markdown 與 HTML 不重複包、危險協定不轉', () => {
    expect(render(L, El, '[文件](https://example.com/doc)')).toContain(']文件');
    expect(render(L, El, '[壞](javascript:alert(1))')).not.toContain('[javascript');
    expect(render(L, El, '<a href="https://example.com">站</a>')).toContain(']站');
    expect(render(L, El, '<a href="javascript:x">壞</a>')).toBe('壞');
    expect(render(L, El, 'javascript:alert(1)')).not.toContain('[');
  });
  test('程式碼內不轉、站內路徑同分頁、email 不誤判', () => {
    expect(render(L, El, '`https://code.example.com`')).not.toContain('[https');
    expect(render(L, El, '/api/aihankapps/hub/tasks/1/attachments/2')).toContain('[/api/aihankapps/hub/tasks/1/attachments/2||]');
    expect(render(L, El, 'a@example.com')).not.toContain('[');
    expect(render(L, El, 'https://example.com/x（說明）')).toContain('[https://example.com/x|');
  });
  test('hub-tasks 需求/留言/標題接上 linkify', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.js'), 'utf8');
    expect(src).toContain('HubLinkify.paragraph');
    expect(src).toContain('HubLinkify.linkify(h2');
  });
});
