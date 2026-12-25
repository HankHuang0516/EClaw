/**
 * Keeps the app's own login in step with the server and with the embedded pages.
 * Live connection and push follow by themselves: app/_layout.tsx starts them
 * again whenever the stored device login changes.
 */
import { authApi, setDeviceLoginRefusedListener } from './api';
import { openWebPages, type WebPage, type WebSession } from './webSession';
import { useAuthStore } from '../store/authStore';

/** The server answered, and trying again would give the same answer. */
const isFinal = (status?: number) => !!status && status < 500 && status !== 408 && status !== 429;

async function askApp(): Promise<WebSession> {
  try {
    const { user } = (await authApi.me()).data;
    return { status: 200, ...(user?.deviceSecretCurrent === true && { deviceId: user.deviceId, deviceSecret: user.deviceSecret }) };
  } catch (error) {
    return { status: (error as { status?: number }).status ?? 0 };
  }
}

async function askPages(): Promise<WebSession | null> {
  for (const page of openWebPages()) {
    const answer = await page.ask();
    if (answer) return answer; // pages share one session
  }
  return null;
}

let renewal: Promise<void> | null = null;

/** The server refused `refusedSecret`: renew it, or end the login. */
export function renewOrEndLogin(refusedSecret: string): Promise<void> {
  renewal ??= (async () => {
    const { deviceId, deviceSecret, authToken, user } = useAuthStore.getState();
    if (deviceSecret !== refusedSecret) return;
    const usable = (s: WebSession | null) => !!s && s.deviceId === deviceId && !!s.deviceSecret && s.deviceSecret !== refusedSecret;

    let interrupted = false;
    for (const ask of [...(authToken ? [askApp] : []), askPages]) {
      const session = await ask();
      if (useAuthStore.getState().deviceSecret !== refusedSecret) return; // signed in meanwhile
      if (session && usable(session)) {
        await useAuthStore.getState().signIn({
          deviceId: session.deviceId!, deviceSecret: session.deviceSecret!, authToken: session.authToken ?? authToken, user,
        });
        return;
      }
      if (session && !isFinal(session.status)) interrupted = true;
    }
    // Could not ask: the next refused request tries again.
    if (!interrupted) await useAuthStore.getState().endLogin();
  })().finally(() => { renewal = null; });
  return renewal;
}

let signedInOn: WebPage | null = null;

/** The person signed in on an embedded page: the app follows. */
export async function adoptWebSignIn(page: WebPage): Promise<void> {
  const session = await page.ask();
  if (!session?.deviceId || !session.deviceSecret) return;
  const { deviceId, deviceSecret, user, signIn } = useAuthStore.getState();
  if (session.deviceId === deviceId && session.deviceSecret === deviceSecret) return;
  signedInOn = page;
  try {
    await signIn({
      deviceId: session.deviceId, deviceSecret: session.deviceSecret, authToken: session.authToken,
      user: session.deviceId === deviceId ? user : null,
    });
  } finally {
    signedInOn = null;
  }
}

/** Call once at app start. */
export function startLoginKeeper(): void {
  setDeviceLoginRefusedListener((secret) => { void renewOrEndLogin(secret); });
  useAuthStore.subscribe((now, before) => {
    // Pages load with the login they started with; tell the open ones about a new one.
    if (!before.isInitialized && now.isInitialized) return;
    if (!now.deviceId || !now.deviceSecret) return;
    if (now.deviceId === before.deviceId && now.deviceSecret === before.deviceSecret) return;
    openWebPages().filter((page) => page !== signedInOn).forEach((page) => page.sync(now.deviceId!, now.deviceSecret!));
  });
}
