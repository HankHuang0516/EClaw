/**
 * After someone else signed in, nothing of the previous person may come back:
 * not the screens that were open, not the address of a page, not a log line.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import ts from 'typescript';
import vm from 'vm';
import { nextScreen } from '../nextScreen';

const app = join(__dirname, '../..');
const read = (path: string) => readFileSync(join(app, path), 'utf8');

describe('which screen comes next', () => {
  const signedIn = { authed: true, inAuthGroup: true, loginEnded: false, deviceId: 'device-a', screensOf: 'device-a', canGoBack: true };

  test.each([
    ['login ended by the server: login page on top', { ...signedIn, authed: false, inAuthGroup: false, loginEnded: true }, 'login on top'],
    ['the same person signs in again: back to the same screen', signedIn, 'back'],
    ['someone else signs in: home, not the screen left open', { ...signedIn, deviceId: 'device-b' }, 'home'],
    ['someone else signs in on an embedded page: home', { ...signedIn, inAuthGroup: false, deviceId: 'device-b' }, 'home'],
    ['first sign-in', { ...signedIn, screensOf: null, canGoBack: false }, 'home'],
    ['signed out by hand', { ...signedIn, authed: false, inAuthGroup: false }, 'login'],
    ['already on the login page', { ...signedIn, authed: false }, null],
    ['nothing changed', { ...signedIn, inAuthGroup: false }, null],
  ])('%s', (_name, now, next) => expect(nextScreen(now)).toBe(next));

  test('every screen starts over for another device', () => {
    expect(read('app/_layout.tsx')).toMatch(/screenLayout=\{\(\{ children \}\) => <Fragment key=\{deviceId\}>/);
  });
});

describe('the script in every embedded page', () => {
  const source = read('components/WebViewScreen.tsx');
  const code = source.slice(source.indexOf('const CHROME_HIDE_CSS'), source.indexOf('type NativeNavIntent'));
  const script: string = new Function(`${ts.transpile(code, { target: ts.ScriptTarget.ES2020 })}; return buildInjectedJs('settings');`)();

  function open(address: string, stored: Record<string, string>) {
    const messages: string[] = [];
    const location = new URL(address);
    const history = { state: { step: 1 }, replaceState: jest.fn((_state: unknown, _title: string, to: string) => { location.href = to; }) };
    const window = { location, ReactNativeWebView: { postMessage: (m: string) => messages.push(m) } };
    const localStorage = { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } };
    const element = () => ({ setAttribute() {}, classList: { add() {} }, appendChild() {} });
    const document = { createElement: element, documentElement: element(), head: element(), getElementById: () => null, querySelector: () => null };
    vm.runInNewContext(script, { window, location, history, localStorage, document, URL, URLSearchParams, setTimeout: () => 0 });
    return { address: location.href, history, stored, messages };
  }
  const withLogin = 'https://eclawbot.com/portal/chat.html?embed=1&hideChrome=1&deviceId=device-b&deviceSecret=example-b&authToken=example-token&contact=x#top';

  test('takes the login out of the address, and leaves the rest', () => {
    const page = open(withLogin, {});
    expect(page.address).toBe('https://eclawbot.com/portal/chat.html?embed=1&hideChrome=1&contact=x#top');
    expect(page.history.replaceState).toHaveBeenCalledWith({ step: 1 }, '', page.address);
  });

  test('what the page stored for the previous person is replaced', () => {
    const { stored } = open(withLogin, { deviceId: 'device-a', deviceSecret: 'example-a', eclaw_device_id: 'device-a', eclaw_device_secret: 'example-a' });
    expect(stored).toMatchObject({ deviceId: 'device-b', deviceSecret: 'example-b', eclaw_device_id: 'device-b', eclaw_device_secret: 'example-b' });
  });

  test('a newer secret the page already stored for the same device stays', () => {
    const { stored } = open(withLogin, { deviceId: 'device-b', deviceSecret: 'example-newer' });
    expect(stored.deviceSecret).toBe('example-newer');
  });

  test('an address without a login is not touched', () => {
    expect(open('https://eclawbot.com/portal/chat.html?embed=1', {}).history.replaceState).not.toHaveBeenCalled();
  });

  test('no login in what the page tells the app, nor in the log', () => {
    expect(open(withLogin, {}).messages.join()).not.toMatch(/example-|device-b/);
    expect(source.match(/console\.\w+\(.*/g)).toEqual([
      "console.warn('[EClawNativeNav] consume failed', e); }", "console.log('[WebView]', data?.type); // never the message: it can hold a login",
    ]);
  });
});
