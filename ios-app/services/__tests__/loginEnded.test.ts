/**
 * When the server says this phone's login no longer counts, the app renews it
 * from a session that is still signed in, or goes to the login page. Anything
 * less certain (offline, 503, an ordinary 403) must leave the login alone.
 */
const mockGet = jest.fn();
const mockRequestUse = jest.fn();
const mockResponseUse = jest.fn();
jest.mock('axios', () => {
  const instance = {
    get: mockGet, post: jest.fn(),
    interceptors: { request: { use: mockRequestUse }, response: { use: mockResponseUse } },
  };
  return { __esModule: true, default: { create: () => instance } };
});
const mockStored: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((key: string) => Promise.resolve(mockStored[key] ?? null)),
  setItemAsync: jest.fn((key: string, value: string) => { mockStored[key] = value; return Promise.resolve(); }),
  deleteItemAsync: jest.fn((key: string) => { delete mockStored[key]; return Promise.resolve(); }),
}));

import '../api';
import { adoptWebSignIn, followWebSignIns, renewOrEndLogin, startLoginKeeper } from '../loginKeeper';
import { createWebPage, registerWebPage, type WebSession } from '../webSession';
import { useAuthStore } from '../../store/authStore';

const onRequest = mockRequestUse.mock.calls[0][0];
const onError = mockResponseUse.mock.calls[0][1];
const auth = () => useAuthStore.getState();
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

async function fail(status: number | undefined, headers = {}, data = {}, url = '/api/entities') {
  const config = await onRequest({ method: 'get', url, params: {} });
  await onError({ config, message: 'x', response: status ? { status, headers, data } : undefined }).catch(() => {});
  await settled();
}
const refused = { 'x-device-credentials': 'invalid' };

let leavePages: Array<() => void> = [];
function page(reply: WebSession | null) {
  const web = { ask: jest.fn().mockResolvedValue(reply), sync: jest.fn() };
  leavePages.push(registerWebPage(web));
  return web;
}

startLoginKeeper();

const nothingPending = () => renewOrEndLogin('example-none');
afterAll(nothingPending);

beforeEach(async () => {
  await nothingPending();
  leavePages.forEach((leave) => leave());
  leavePages = [];
  Object.keys(mockStored).forEach((key) => delete mockStored[key]);
  Object.assign(mockStored, { device_id: 'device-a', device_secret: 'example-old', auth_token: 'example-token' });
  useAuthStore.setState({ deviceId: 'device-a', deviceSecret: 'example-old', authToken: 'example-token', user: null, loginEnded: false });
  mockGet.mockReset().mockRejectedValue(Object.assign(new Error('Session expired'), { status: 401 }));
});

test.each([
  ['offline or timed out', undefined, {}],
  ['server starting up', 503, {}],
  ['server error', 500, {}],
  ['ordinary 403', 403, {}],
  ['ordinary 401', 401, {}],
  ['marked, but not a refusal', 503, refused],
])('%s keeps the login', async (_name, status, headers) => {
  await fail(status as number | undefined, headers);
  expect(auth().isAuthenticated()).toBe(true);
  expect(auth().loginEnded).toBe(false);
  expect(mockStored).toEqual({ device_id: 'device-a', device_secret: 'example-old', auth_token: 'example-token' });
  expect(mockGet).not.toHaveBeenCalled();
});

test('an ended session token is dropped, the device login stays', async () => {
  await fail(401, {}, { reason: 'token_expired' });
  expect(mockStored.auth_token).toBeUndefined();
  expect(auth().authToken).toBeNull();
  expect(auth().isAuthenticated()).toBe(true);
});

test('refused and nothing to renew from: login page, device id kept', async () => {
  await fail(403, refused);
  expect(auth()).toMatchObject({ loginEnded: true, deviceId: 'device-a', deviceSecret: null, authToken: null });
  expect(auth().isAuthenticated()).toBe(false);
  expect(mockStored).toEqual({ device_id: 'device-a' });
});

test('the server no longer knows this device: login page', async () => {
  await fail(404, refused);
  expect(auth().loginEnded).toBe(true);
});

test('an ordinary 404 keeps the login', async () => {
  await fail(404);
  expect(auth().isAuthenticated()).toBe(true);
});

test('a refusal of another login that was typed in does not end this one', async () => {
  const config = await onRequest({ method: 'post', url: '/api/auth/device-login', data: { deviceId: 'device-b', deviceSecret: 'example-typed' } });
  await onError({ config, response: { status: 401, headers: refused, data: {} } }).catch(() => {});
  await settled();
  expect(auth()).toMatchObject({ deviceId: 'device-a', deviceSecret: 'example-old', loginEnded: false });
});

test('a late answer to the previous login does not end the new one', async () => {
  const config = await onRequest({ method: 'get', url: '/api/entities', params: {} });
  await auth().signIn({ deviceId: 'device-a', deviceSecret: 'example-new' });
  await onError({ config, response: { status: 403, headers: refused, data: {} } }).catch(() => {});
  await settled();
  expect(auth().deviceSecret).toBe('example-new');
  expect(auth().loginEnded).toBe(false);
});

test('several refusals at once are handled once', async () => {
  await Promise.all([fail(403, refused), fail(401, refused)]);
  expect(mockGet).toHaveBeenCalledTimes(1);
});

test('renews from the app session', async () => {
  mockGet.mockResolvedValue({ data: { user: { deviceId: 'device-a', deviceSecret: 'example-new', deviceSecretCurrent: true } } });
  await fail(403, refused);
  expect(auth()).toMatchObject({ deviceSecret: 'example-new', loginEnded: false });
  expect(mockStored.device_secret).toBe('example-new');
});

test('renews from the page session when the app session has ended', async () => {
  const web = page({ status: 200, deviceId: 'device-a', deviceSecret: 'example-new', authToken: 'example-token-2' });
  await fail(403, refused);
  expect(web.ask).toHaveBeenCalledTimes(1);
  expect(mockStored).toMatchObject({ device_secret: 'example-new', auth_token: 'example-token-2' });
  expect(auth().loginEnded).toBe(false);
});

test('a page signed in to another device is not taken over silently', async () => {
  page({ status: 200, deviceId: 'device-b', deviceSecret: 'example-b' });
  await fail(403, refused);
  expect(auth()).toMatchObject({ deviceId: 'device-a', loginEnded: true });
});

test.each([[0], [503]])('renewal interrupted (%i): try again later instead of signing out', async (status) => {
  page({ status });
  await renewOrEndLogin('example-old');
  expect(auth().isAuthenticated()).toBe(true);

  mockGet.mockRejectedValue(new Error('Network Error'));
  leavePages[0]();
  await renewOrEndLogin('example-old');
  expect(auth().isAuthenticated()).toBe(true);
});

const askedId = (script: string) => /id: "([^"]+)", status/.exec(script)?.[1]; // undefined for other scripts

describe('a page that cannot tell yet', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  test('still loading: the login stays, and is renewed once the page is ready', async () => {
    let address: string | undefined;
    const web = createWebPage((script) => {
      const id = askedId(script);
      if (id) web.receive({ type: 'eclaw:web-session', id, status: 200, deviceId: 'device-a', deviceSecret: 'example-new' }, address);
    }, () => address);
    leavePages.push(registerWebPage(web.page));

    await renewOrEndLogin('example-old');
    expect(auth()).toMatchObject({ deviceSecret: 'example-old', loginEnded: false });

    address = 'https://eclawbot.com/portal/dashboard.html';
    await jest.advanceTimersByTimeAsync(3100);
    expect(auth()).toMatchObject({ deviceSecret: 'example-new', loginEnded: false });
  });

  test('slow answer: 6 seconds are fine, and no answer at all does not sign out', async () => {
    const address = 'https://eclawbot.com/portal/dashboard.html';
    let answers = false;
    const web = createWebPage((script) => {
      const id = askedId(script);
      if (id && answers) setTimeout(() => web.receive({ type: 'eclaw:web-session', id, status: 200, deviceId: 'device-a', deviceSecret: 'example-new' }, address), 6000);
    }, () => address);
    leavePages.push(registerWebPage(web.page));

    void renewOrEndLogin('example-old');
    await jest.advanceTimersByTimeAsync(17500);
    expect(auth()).toMatchObject({ deviceSecret: 'example-old', loginEnded: false });
    answers = true;
    await jest.advanceTimersByTimeAsync(600 + 6000);
    expect(auth()).toMatchObject({ deviceSecret: 'example-new', loginEnded: false });
  });

  test('a page that says later that it is signed out: login page', async () => {
    const web = page(null);
    await renewOrEndLogin('example-old');
    expect(auth().loginEnded).toBe(false);
    web.ask.mockResolvedValue({ status: 401 });
    await jest.advanceTimersByTimeAsync(3000);
    expect(auth().loginEnded).toBe(true);
  });
});

// The page tells the app and leaves for the next page in the same moment, so the
// question "who is signed in" is cut off whenever the server needs any time.
describe('switching device on a page that leaves right away', () => {
  const settingsPage = 'https://eclawbot.com/portal/settings.html';
  const dashboard = 'https://eclawbot.com/portal/dashboard.html';
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  test.each([[0], [80], [150], [2500]])('server answers after %i ms: the app follows', async (delay) => {
    let address = settingsPage;
    let shown = 0; // counts page changes: what an earlier page asked is lost
    const web = createWebPage((script) => {
      const id = askedId(script);
      const askedOn = shown;
      setTimeout(() => {
        if (askedOn === shown) web.receive({ type: 'eclaw:web-session', id, status: 200, deviceId: 'device-b', deviceSecret: 'example-b' }, address);
      }, delay + 1);
    }, () => address, () => signIns.signedIn());
    const signIns = followWebSignIns(web.page);

    web.receive({ type: 'eclaw:signed-in' }, settingsPage);
    setTimeout(() => { shown++; address = dashboard; signIns.pageLoaded(); }, delay);
    await jest.advanceTimersByTimeAsync(delay * 2 + 5);
    expect(auth()).toMatchObject({ deviceId: 'device-b', deviceSecret: 'example-b' });
    signIns.stop();
  });

  test('cut off on every page but the last, or no page change at all: asked until answered, then never again', async () => {
    const web = page(null);
    const signIns = followWebSignIns(web);
    signIns.pageLoaded();
    expect(web.ask).not.toHaveBeenCalled(); // nobody signed in
    web.ask.mockResolvedValue({ status: 0 });
    signIns.signedIn();
    signIns.pageLoaded();
    await jest.advanceTimersByTimeAsync(3000);
    expect(auth().deviceId).toBe('device-a');
    web.ask.mockResolvedValue({ status: 200, deviceId: 'device-b', deviceSecret: 'example-b' });
    await jest.advanceTimersByTimeAsync(60000);
    expect(auth().deviceId).toBe('device-b');
    const asked = web.ask.mock.calls.length;
    signIns.pageLoaded();
    await jest.advanceTimersByTimeAsync(600000);
    expect(web.ask).toHaveBeenCalledTimes(asked);
  });

  test('a page that closed is not asked any more', async () => {
    const web = page({ status: 0 });
    const signIns = followWebSignIns(web);
    signIns.signedIn();
    signIns.stop();
    await jest.advanceTimersByTimeAsync(600000);
    expect(web.ask).not.toHaveBeenCalled();
  });
});

test('signing in on a page as someone else updates the app; its pages open again by themselves', async () => {
  const signedIn = { status: 200, deviceId: 'device-b', deviceSecret: 'example-b', authToken: 'example-token-b' };
  const source = page(signedIn);
  const other = page(null);
  await adoptWebSignIn(source);
  expect(mockStored).toMatchObject({ device_id: 'device-b', device_secret: 'example-b', auth_token: 'example-token-b' });
  expect(auth()).toMatchObject({ deviceId: 'device-b', deviceSecret: 'example-b', loginEnded: false });
  expect(other.sync).not.toHaveBeenCalled();
  expect(source.sync).not.toHaveBeenCalled();
});

test('a new secret of the same device reaches the other open pages', async () => {
  const source = page({ status: 200, deviceId: 'device-a', deviceSecret: 'example-new' });
  const other = page(null);
  await adoptWebSignIn(source);
  expect(other.sync).toHaveBeenCalledWith('device-a', 'example-new');
  expect(source.sync).not.toHaveBeenCalled();
});

test('a page sign-in the server does not confirm changes nothing', async () => {
  await adoptWebSignIn(page({ status: 401 }));
  await adoptWebSignIn(page(null));
  expect(auth()).toMatchObject({ deviceId: 'device-a', deviceSecret: 'example-old' });
});

test('typed device credentials win over the stored ones', async () => {
  const config = await onRequest({ method: 'post', data: { deviceId: 'device-b', deviceSecret: 'typed' } });
  expect(config.data).toEqual({ deviceId: 'device-b', deviceSecret: 'typed' });
});
