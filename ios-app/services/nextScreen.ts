/** Where the app goes when the login changes. Used by app/_layout.tsx. */
export type NextScreen = 'login' | 'login on top' | 'back' | 'home' | null;

export function nextScreen(now: {
  authed: boolean;
  inAuthGroup: boolean;
  loginEnded: boolean;
  deviceId: string | null;
  /** The device the open screens belong to, null before the first sign-in. */
  screensOf: string | null;
  canGoBack: boolean;
}): NextScreen {
  if (!now.authed) {
    if (now.inAuthGroup) return null;
    // Ended by the server: the person comes back to the same screen after signing in.
    return now.loginEnded ? 'login on top' : 'login';
  }
  // Someone else signed in: nothing opened before may stay.
  if (now.screensOf && now.deviceId !== now.screensOf) return 'home';
  if (now.inAuthGroup) return now.canGoBack ? 'back' : 'home';
  return null;
}
