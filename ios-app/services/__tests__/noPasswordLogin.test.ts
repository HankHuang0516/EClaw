/**
 * An account made with Google or Facebook has no password, and the app has no
 * button for either. The login page has to show the way in: set one by email.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import axios, { AxiosError } from 'axios';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));

const app = join(__dirname, '../..');
const read = (file: string) => readFileSync(join(app, file), 'utf8');

test('the app can tell "no password yet" from a wrong password', async () => {
  axios.defaults.adapter = (config) => Promise.reject(new AxiosError('refused', 'ERR_BAD_REQUEST', config, null, {
    status: 401, statusText: '', headers: {}, config, data: { error: 'refused', code: 'SOCIAL_ONLY_ACCOUNT' },
  }));
  const { authApi } = require('../api');
  await expect(authApi.login('person@example.com', 'example')).rejects.toMatchObject({ status: 401, code: 'SOCIAL_ONLY_ACCOUNT' });
});

test('the login page offers it, before and after a failed login', () => {
  const page = read('app/(auth)/login.tsx');
  expect(page).toContain("err.code === 'SOCIAL_ONLY_ACCOUNT'");
  expect(page.match(/errors\.no_password_yet/g)).toHaveLength(2);
  expect(page.match(/openForgotPassword/g)!.length).toBeGreaterThanOrEqual(3);
  expect(read('app/(auth)/forgot-password.tsx')).toContain('useLocalSearchParams');
});

test('in every language of the app', () => {
  const files = readdirSync(join(app, 'i18n')).filter((file) => file.endsWith('.json'));
  const texts = files.map((file) => JSON.parse(read(`i18n/${file}`)).errors.no_password_yet);
  texts.forEach((text) => expect(text).toMatch(/Google.*Facebook/));
  expect(new Set(texts).size).toBe(files.length);
});
