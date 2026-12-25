const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../../public/portal/index.html'), 'utf8');
const redirect = source.slice(source.indexOf('const RETURN_PAGES = {'), source.indexOf('// "Log in first to open Chat"'));

describe('progress login return stays on the explicit same-origin page', () => {
    test.each([
        ['/AiHankApps/dot-progress/', '/AiHankApps/dot-progress/'],
        ['//evil.test/AiHankApps/dot-progress/', 'dashboard.html'],
        ['https://evil.test/AiHankApps/dot-progress/', 'dashboard.html'],
        ['/AiHankApps/dot-progress/../../elsewhere', 'dashboard.html'],
        ['/AiHankApps/dot-progress/?next=https://evil.test', 'dashboard.html'],
        ['/portal/chat.html', '/portal/chat.html'],
    ])('%s returns to %s', (returnTo, expected) => {
        const sandbox = { localStorage: { getItem: () => null }, URLSearchParams,
            window: { location: { search: '?return_to=' + encodeURIComponent(returnTo), replace: jest.fn() } } };
        vm.runInNewContext(redirect + '\nredirectAfterAuth();', sandbox);
        expect(sandbox.window.location.replace.mock.calls).toEqual([[expected]]);
    });
});
