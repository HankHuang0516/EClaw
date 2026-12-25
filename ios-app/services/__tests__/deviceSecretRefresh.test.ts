const mockGet = jest.fn();
const mockUse = jest.fn();
jest.mock('axios', () => {
  const instance = { get: mockGet, interceptors: { request: { use: jest.fn() }, response: { use: mockUse } } };
  return { __esModule: true, default: { create: () => instance } };
});
const mockStore: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((key: string) => Promise.resolve(mockStore[key] ?? null)),
  setItemAsync: jest.fn((key: string, value: string) => { mockStore[key] = value; return Promise.resolve(); }),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

import { refreshDeviceSecret, setDeviceSecretListener } from '../api';

const onResponse = mockUse.mock.calls[0][0];
const listener = jest.fn();
const me = (deviceId: string) => ({ data: { user: { deviceId, deviceSecret: 'example-new' } } });

beforeEach(() => {
  Object.assign(mockStore, { device_id: 'device-a', device_secret: 'example-old', auth_token: 'example-token' });
  mockGet.mockReset().mockResolvedValue(me('device-a'));
  listener.mockReset();
  setDeviceSecretListener(listener);
});

test('a marked response stores the current secret once', async () => {
  const marked = { headers: { 'x-device-secret-stale': '1' }, config: { url: '/api/entities' } };
  expect(onResponse(marked)).toBe(marked);
  onResponse(marked);
  await refreshDeviceSecret();
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockStore.device_secret).toBe('example-new');
  expect(listener).toHaveBeenCalledWith('device-a', 'example-new');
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
