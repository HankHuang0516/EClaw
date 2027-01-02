/**
 * Opening the app without a network shows the page it was on, not the login
 * page: the login comes from the phone, and no failed request may end it.
 */
const mockStored: Record<string, string> = {};
const mockSend = jest.fn();
const mockSocket = { on: jest.fn(), connect: jest.fn(), disconnect: jest.fn(), connected: false };
jest.mock('socket.io-client', () => ({ io: jest.fn(() => mockSocket) }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn((key: string) => Promise.resolve(mockStored[key] ?? null)),
  setItemAsync: jest.fn((key: string, value: string) => { mockStored[key] = value; return Promise.resolve(); }),
  deleteItemAsync: jest.fn((key: string) => { delete mockStored[key]; return Promise.resolve(); }),
}));

import axios, { AxiosError } from 'axios';
// Every request the app's client sends goes through here and fails like a dead network.
axios.defaults.adapter = (config) => {
  mockSend(config.url);
  return Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config));
};

const login = { device_id: 'device-a', device_secret: 'example-secret', auth_token: 'example-token' };
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test('no network at launch: still signed in, nothing on the phone is removed', async () => {
  Object.assign(mockStored, login);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { useAuthStore } = require('../../store/authStore');
  const { startLoginKeeper } = require('../loginKeeper');
  const { socketService } = require('../socketService');
  const { actionRequestApi, deviceApi } = require('../api');

  startLoginKeeper();
  await useAuthStore.getState().initialize();
  expect(useAuthStore.getState().isInitialized).toBe(true);
  expect(mockSend).not.toHaveBeenCalled(); // knowing who is signed in needs no network

  await socketService.connect();
  const refused = mockSocket.on.mock.calls.find(([event]) => event === 'connect_error')![1];
  refused(new Error('websocket error'));
  await Promise.allSettled([actionRequestApi.getPendingCount(), deviceApi.getEntities('device-a', 'example-secret')]);
  await settled();

  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(useAuthStore.getState().isAuthenticated()).toBe(true);
  expect(useAuthStore.getState().loginEnded).toBe(false);
  expect(mockStored).toEqual(login);
  socketService.disconnect();
});
