const mockGet = jest.fn();
const mockPost = jest.fn();
const mockUse = jest.fn();
jest.mock('axios', () => {
  const instance = { get: mockGet, post: mockPost, interceptors: { request: { use: jest.fn() }, response: { use: mockUse } } };
  return { __esModule: true, default: { create: () => instance } };
});
const mockStore: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((key: string) => Promise.resolve(mockStore[key] ?? null)),
  setItemAsync: jest.fn((key: string, value: string) => { mockStore[key] = value; return Promise.resolve(); }),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

import { authApi, refreshDeviceSecret, setCredentialsListener } from '../api';

const onResponse = mockUse.mock.calls[0][0];
const listener = jest.fn();
const me = (deviceId: string, deviceSecretCurrent = true) => ({ data: { user: { deviceId, deviceSecret: 'example-new', deviceSecretCurrent } } });

beforeEach(() => {
  Object.assign(mockStore, { device_id: 'device-a', device_secret: 'example-old', auth_token: 'example-token' });
  mockGet.mockReset().mockResolvedValue(me('device-a'));
  listener.mockReset();
  setCredentialsListener(listener);
});

test('a marked response stores the current secret once', async () => {
  const marked = { headers: { 'x-device-secret-stale': '1' }, config: { url: '/api/entities' } };
  expect(onResponse(marked)).toBe(marked);
  onResponse(marked);
  await refreshDeviceSecret();
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockStore.device_secret).toBe('example-new');
  expect(listener).toHaveBeenCalledWith('device-a', { deviceSecret: 'example-new' });
});

test('ordinary responses, other devices and signed-out apps change nothing', async () => {
  onResponse({ headers: {}, config: { url: '/api/entities' } });
  expect(mockGet).not.toHaveBeenCalled();

  mockGet.mockResolvedValue(me('device-b'));
  await refreshDeviceSecret();
  delete mockStore.auth_token;
  await refreshDeviceSecret();
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockStore.device_secret).toBe('example-old');
  expect(listener).not.toHaveBeenCalled();
});

test('a value the server does not confirm is not stored', async () => {
  mockGet.mockResolvedValue(me('device-a', false));
  await refreshDeviceSecret();
  expect(mockStore.device_secret).toBe('example-old');
  expect(listener).not.toHaveBeenCalled();
});

test('an ended session is asked once, and again after a new sign-in', async () => {
  mockGet.mockRejectedValue(Object.assign(new Error('Session expired'), { status: 401 }));
  await refreshDeviceSecret();
  await refreshDeviceSecret();
  expect(mockGet).toHaveBeenCalledTimes(1);

  mockStore.auth_token = 'example-token-2';
  mockGet.mockResolvedValue(me('device-a'));
  await refreshDeviceSecret();
  expect(mockStore.device_secret).toBe('example-new');
});

test('rotating from this phone keeps it signed in', async () => {
  mockPost.mockResolvedValue({ data: { success: true, newDeviceSecret: 'example-new', authToken: 'example-token-3' } });
  await authApi.rotateDeviceSecret('device-a', 'example-old');
  expect(mockStore.auth_token).toBe('example-token-3');
  expect(listener).toHaveBeenCalledWith('device-a', { authToken: 'example-token-3' });
});
