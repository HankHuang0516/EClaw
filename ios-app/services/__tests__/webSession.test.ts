import { readFileSync } from 'fs';
import { join } from 'path';
import vm from 'vm';
import { createWebPage, isPortalLoginUrl, isPortalUrl, syncScript, type WebSession } from '../webSession';

const HOME = 'https://eclawbot.com/portal/chat.html?embed=1&deviceId=device-a&deviceSecret=example-old#top';
const reply = (status: number, body: object = {}) => ({ ok: status < 300, status, json: async () => body });

/** Runs a script the way an embedded page would. */
function browser(href: string, routes: Record<string, object>, currentUser?: object) {
  const calls: string[] = [];
  const stored: Record<string, string> = {};
  const messages: string[] = [];
  const url = new URL(href);
  const location = { origin: url.origin, href, reload: jest.fn() };
  const history = { replaceState: jest.fn() };
  const window = { currentUser, ReactNativeWebView: { postMessage: (m: string) => messages.push(m) } };
  const fetch = async (path: string) => { calls.push(path); if (!routes[path]) throw new TypeError('Failed to fetch'); return routes[path]; };
  const localStorage = { setItem: (k: string, v: string) => { stored[k] = v; }, removeItem: (k: string) => { delete stored[k]; } };
  const run = (script: string) => vm.runInNewContext(script, { location, history, window, fetch, localStorage, URL, JSON });
  return { run, calls, stored, messages, location, history };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test('only our own portal counts', () => {
  expect(isPortalUrl(HOME)).toBe(true);
  expect(isPortalUrl('https://example.com/?x=https://eclawbot.com/')).toBe(false);
  expect(isPortalUrl('https://eclawbot.com.example.com/')).toBe(false);
  expect(isPortalLoginUrl('https://eclawbot.com/portal/index.html?authReason=token_expired')).toBe(true);
  expect(isPortalLoginUrl('https://eclawbot.com/portal/')).toBe(true);
  expect(isPortalLoginUrl(HOME)).toBe(false);
});

test('a page that switched to another device says so, and only our pages are heard', () => {
  const onSignedIn = jest.fn();
  const { receive } = createWebPage(() => {}, () => HOME, onSignedIn);
  expect(receive({ type: 'eclaw:signed-in' }, 'https://example.com/')).toBe(true);
  expect(onSignedIn).not.toHaveBeenCalled();
  expect(receive({ type: 'eclaw:signed-in' }, HOME)).toBe(true);
  expect(onSignedIn).toHaveBeenCalledTimes(1);

  // "Switch device" in Settings never passes the login page.
  const settings = readFileSync(join(__dirname, '../../../backend/public/portal/settings.html'), 'utf8');
  const switching = settings.slice(settings.indexOf('async function performSwitchDevice'));
  const told = switching.indexOf("type: 'eclaw:signed-in'");
  expect(told).toBeGreaterThan(0);
  expect(told).toBeLessThan(switching.indexOf("SmartRouter.navigate('dashboard')"));
});

describe('asking a page', () => {
  async function ask(routes: Record<string, object>, fromUrl = HOME) {
    const web = browser(HOME, routes);
    const { page, receive } = createWebPage(web.run, () => HOME);
    const answer = page.ask();
    await settled();
    web.messages.forEach((m) => expect(receive(JSON.parse(m), fromUrl)).toBe(true));
    return answer;
  }
  const user = { deviceId: 'device-a', deviceSecret: 'example-new', deviceSecretCurrent: true };

  test('returns the confirmed login with a fresh token', async () => {
    expect(await ask({ '/api/auth/me': reply(200, { user }), '/api/auth/refresh': reply(200, { token: 'example-token' }) }))
      .toMatchObject({ status: 200, deviceId: 'device-a', deviceSecret: 'example-new', authToken: 'example-token' });
  });

  test('leaves out a login the server does not confirm, and tells offline from signed out', async () => {
    expect((await ask({ '/api/auth/me': reply(200, { user: { ...user, deviceSecretCurrent: false } }) }))?.deviceSecret).toBeUndefined();
    expect((await ask({ '/api/auth/me': reply(401) }))?.status).toBe(401);
    expect((await ask({}))?.status).toBe(0);
  });

  test('an answer from another site is ignored', async () => {
    let id: string | undefined;
    const { page, receive } = createWebPage((script) => { id = JSON.parse(/id: ("[^"]+")/.exec(script)![1]); }, () => HOME);
    let answer: WebSession | null | undefined;
    void page.ask().then((a) => { answer = a; });
    expect(receive({ type: 'eclaw:web-session', id, status: 200, deviceId: 'x', deviceSecret: 'x' }, 'https://example.com/')).toBe(true);
    await settled();
    expect(answer).toBeUndefined();
    // A frame inside our page has the same address, but not the number of the question.
    receive({ type: 'eclaw:web-session', id: 1, status: 200, deviceId: 'x', deviceSecret: 'x' }, HOME);
    await settled();
    expect(answer).toBeUndefined();
    receive({ type: 'eclaw:web-session', id, status: 401 }, HOME);
    await settled();
    expect(answer).toMatchObject({ status: 401 });
  });

  test('every question has its own number that cannot be guessed', () => {
    jest.useFakeTimers();
    const ids: string[] = [];
    const { page } = createWebPage((script) => ids.push(/id: "([^"]+)"/.exec(script)![1]), () => HOME);
    for (let i = 0; i < 20; i++) void page.ask();
    expect(new Set(ids).size).toBe(20);
    ids.forEach((id) => expect(id).toMatch(/^[0-9a-f-]{36}$/));
    jest.useRealTimers();
  });

  test('nothing runs on a page of another site', async () => {
    const run = jest.fn();
    const { page } = createWebPage(run, () => 'https://example.com/');
    expect(await page.ask()).toBeNull();
    page.sync('device-a', 'example-new');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('handing a page the new login', () => {
  const me = (deviceId: string) => reply(200, { user: { deviceId } });

  test('a page already on this login is not reloaded', async () => {
    const web = browser(HOME, { '/api/auth/me': me('device-a') }, { deviceId: 'device-a', deviceSecret: 'example-new' });
    web.run(syncScript('device-a', 'example-new'));
    await settled();
    expect(web.location.reload).not.toHaveBeenCalled();
  });

  test('a signed-out page signs in and stays on the same address, without the login in it', async () => {
    const web = browser(HOME, { '/api/auth/me': reply(401), '/api/auth/device-login': reply(200) }, { deviceId: 'device-a', deviceSecret: 'example-old' });
    web.run(syncScript('device-a', 'example-new'));
    await settled();
    expect(web.calls).toEqual(['/api/auth/me', '/api/auth/device-login']);
    expect(web.stored).toEqual({ deviceId: 'device-a', deviceSecret: 'example-new' });
    expect(web.history.replaceState).toHaveBeenCalledWith(null, '', 'https://eclawbot.com/portal/chat.html?embed=1#top');
    expect(web.location.reload).toHaveBeenCalledTimes(1);
  });

  test('offline or refused: the page is left as it is', async () => {
    const cases: Record<string, object>[] = [{}, { '/api/auth/me': reply(401), '/api/auth/device-login': reply(401) }];
    for (const routes of cases) {
      const web = browser(HOME, routes);
      web.run(syncScript('device-a', 'example-new'));
      await settled();
      expect(web.location.reload).not.toHaveBeenCalled();
      expect(web.stored).toEqual({});
    }
  });
});
