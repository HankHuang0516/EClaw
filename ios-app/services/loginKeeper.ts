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

/** null without open pages. Status 0 when none could answer: still loading, or too slow. */
async function askPages(): Promise<WebSession | null> {
  const pages = openWebPages();
  for (const page of pages) {
    const answer = await page.ask();
    if (answer) return answer; // pages share one session
  }
  return pages.length ? { status: 0 } : null;
}

const FIRST_WAIT_MS = 3_000;
const LONGEST_WAIT_MS = 60_000;
const nextWait = (wait: number) => Math.min(wait * 2, LONGEST_WAIT_MS);

let renewal: Promise<void> | null = null;
let renewalWait = FIRST_WAIT_MS;
let renewalTimer: ReturnType<typeof setTimeout> | undefined;

/** The server refused `refusedSecret`: renew it, or end the login. */
export function renewOrEndLogin(refusedSecret: string): Promise<void> {
  renewal ??= (async () => {
    clearTimeout(renewalTimer);
    const { deviceId, deviceSecret, authToken, user } = useAuthStore.getState();
    if (deviceSecret !== refusedSecret) { // no longer the login of this app
      renewalWait = FIRST_WAIT_MS;
      return;
    }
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
    if (!interrupted) return useAuthStore.getState().endLogin();
    // Could not ask: the login stays, and this is asked again later.
    renewalTimer = setTimeout(() => { void renewOrEndLogin(refusedSecret); }, renewalWait);
    renewalWait = nextWait(renewalWait);
  })().finally(() => { renewal = null; });
  return renewal;
}

let signedInOn: WebPage | null = null;

/** The person signed in on an embedded page: the app follows. False when the page could not tell. */
export async function adoptWebSignIn(page: WebPage): Promise<boolean> {
  const session = await page.ask();
  if (!session || !isFinal(session.status)) return false;
  if (!session.deviceId || !session.deviceSecret) return true;
  const { deviceId, deviceSecret, user, signIn } = useAuthStore.getState();
  if (session.deviceId === deviceId && session.deviceSecret === deviceSecret) return true;
  signedInOn = page;
  try {
    await signIn({
      deviceId: session.deviceId, deviceSecret: session.deviceSecret, authToken: session.authToken,
      user: session.deviceId === deviceId ? user : null,
    });
  } finally {
    signedInOn = null;
  }
  return true;
}

/**
 * Follows the sign-ins on one page. The page usually leaves for another one right
 * then, which cuts the question off, so it is asked until there is an answer:
 * when the next page has loaded, and after a while when none does.
 */
export function followWebSignIns(page: WebPage) {
  let pending = false;
  let turn = 0;
  let wait = FIRST_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = async () => {
    clearTimeout(timer);
    const mine = ++turn;
    const answered = await adoptWebSignIn(page);
    if (mine !== turn) return; // asked again meanwhile
    if (answered) pending = false;
    else askLater();
  };
  const askLater = () => {
    timer = setTimeout(ask, wait);
    wait = nextWait(wait);
  };
  return {
    signedIn() {
      clearTimeout(timer);
      pending = true;
      turn++;
      wait = FIRST_WAIT_MS;
      askLater();
    },
    pageLoaded() { if (pending) void ask(); },
    stop() {
      clearTimeout(timer);
      pending = false;
      turn++;
    },
  };
}

/** Call once at app start. */
export function startLoginKeeper(): void {
  setDeviceLoginRefusedListener((secret) => { void renewOrEndLogin(secret); });
  useAuthStore.subscribe((now, before) => {
    // Pages load with the login they started with; tell the open ones about a new
    // secret. For another device app/_layout.tsx opens them again from the start.
    if (!before.isInitialized && now.isInitialized) return;
    if (!now.deviceId || !now.deviceSecret) return;
    if (now.deviceId !== before.deviceId || now.deviceSecret === before.deviceSecret) return;
    openWebPages().filter((page) => page !== signedInOn).forEach((page) => page.sync(now.deviceId!, now.deviceSecret!));
  });
}
