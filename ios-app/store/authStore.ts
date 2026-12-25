import { create } from 'zustand';
import * as SecureStore from 'expo-secure-store';
import { STORAGE_KEYS, setCredentialsListener } from '../services/api';

export type AuthProvider = 'apple' | 'google' | 'facebook' | 'email' | 'device';

export interface AuthUser {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  provider: AuthProvider;
  subscriptionStatus?: string;
  googleLinked?: boolean;
  facebookLinked?: boolean;
  appleLinked?: boolean;
}

interface AuthState {
  // Device identity (always present after first launch)
  deviceId: string | null;
  deviceSecret: string | null;

  // User account (present after user login; null for pure device auth)
  authToken: string | null;
  user: AuthUser | null;

  // Meta
  isInitialized: boolean;
  loginEnded: boolean; // the server ended this login; the login page says so
  language: string;

  // Actions
  initialize: () => Promise<void>;
  setUserSession: (authToken: string, user: AuthUser) => Promise<void>;
  signIn: (login: { deviceId: string; deviceSecret: string; authToken?: string | null; user?: AuthUser | null }) => Promise<void>;
  endLogin: () => Promise<void>;
  clearUserSession: () => Promise<void>;
  clearAll: () => Promise<void>;
  setLanguage: (lang: string) => void;

  // Computed
  isAuthenticated: () => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  deviceId: null,
  deviceSecret: null,
  authToken: null,
  user: null,
  isInitialized: false,
  loginEnded: false,
  language: 'system',

  initialize: async () => {
    const [deviceId, deviceSecret, authToken, userJson] = await Promise.all([
      SecureStore.getItemAsync(STORAGE_KEYS.DEVICE_ID),
      SecureStore.getItemAsync(STORAGE_KEYS.DEVICE_SECRET),
      SecureStore.getItemAsync(STORAGE_KEYS.AUTH_TOKEN),
      SecureStore.getItemAsync(STORAGE_KEYS.USER_PROFILE),
    ]);

    let user: AuthUser | null = null;
    if (userJson) {
      try {
        user = JSON.parse(userJson);
      } catch {
        // Corrupted user profile — ignore, user will need to re-login
      }
    }

    set({
      deviceId,
      deviceSecret,
      authToken,
      user,
      isInitialized: true,
    });
  },

  setUserSession: async (authToken, user) => {
    await SecureStore.setItemAsync(STORAGE_KEYS.AUTH_TOKEN, authToken);
    await SecureStore.setItemAsync(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    set({ authToken, user });
  },

  // Everything in one state change, so screens never see half of a login.
  signIn: async ({ deviceId, deviceSecret, authToken = null, user = null }) => {
    const put = (key: string, value: string | null) =>
      value ? SecureStore.setItemAsync(key, value) : SecureStore.deleteItemAsync(key);
    await put(STORAGE_KEYS.DEVICE_ID, deviceId);
    await put(STORAGE_KEYS.DEVICE_SECRET, deviceSecret);
    await put(STORAGE_KEYS.AUTH_TOKEN, authToken);
    await put(STORAGE_KEYS.USER_PROFILE, user && JSON.stringify(user));
    set({ deviceId, deviceSecret, authToken, user, loginEnded: false });
  },

  // Only the refused login goes. Device id, drafts and settings stay on the phone.
  endLogin: async () => {
    await SecureStore.deleteItemAsync(STORAGE_KEYS.DEVICE_SECRET);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.AUTH_TOKEN);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.USER_PROFILE);
    set({ deviceSecret: null, authToken: null, user: null, loginEnded: true });
  },

  clearUserSession: async () => {
    await SecureStore.deleteItemAsync(STORAGE_KEYS.AUTH_TOKEN);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.USER_PROFILE);
    set({ authToken: null, user: null });
    // deviceId + deviceSecret retained so next launch isn't a fresh device
  },

  clearAll: async () => {
    await Promise.all([
      SecureStore.deleteItemAsync(STORAGE_KEYS.AUTH_TOKEN),
      SecureStore.deleteItemAsync(STORAGE_KEYS.USER_PROFILE),
      SecureStore.deleteItemAsync(STORAGE_KEYS.DEVICE_ID),
      SecureStore.deleteItemAsync(STORAGE_KEYS.DEVICE_SECRET),
    ]);
    set({ deviceId: null, deviceSecret: null, authToken: null, user: null });
  },

  setLanguage: (lang) => set({ language: lang }),

  isAuthenticated: () => {
    const s = get();
    return !!(s.authToken || (s.deviceId && s.deviceSecret));
  },
}));

// Keep the in-memory copy in step when api.ts stores a changed secret or session.
setCredentialsListener((deviceId, change) => {
  if (useAuthStore.getState().deviceId === deviceId) useAuthStore.setState(change);
});
