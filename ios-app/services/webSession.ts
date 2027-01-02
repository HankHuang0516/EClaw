/**
 * The embedded pages keep their own signed-in session (an httpOnly cookie the
 * app cannot read). These helpers ask a page for it, and hand a page the login
 * the app has.
 */
import * as Crypto from 'expo-crypto';

const PORTAL_ORIGIN = 'https://eclawbot.com';
const ANSWER_TIMEOUT_MS = 15000;

/** `status` is the HTTP status the page got, 0 when it could not reach the server. */
export type WebSession = { status: number; deviceId?: string; deviceSecret?: string; authToken?: string };

export interface WebPage {
  /** null when the page did not answer. */
  ask: () => Promise<WebSession | null>;
  sync: (deviceId: string, deviceSecret: string) => void;
}

const pages = new Set<WebPage>();
export function registerWebPage(page: WebPage): () => void {
  pages.add(page);
  return () => { pages.delete(page); };
}
export const openWebPages = () => [...pages];

export const isPortalUrl = (url?: string) => !!url && url.startsWith(`${PORTAL_ORIGIN}/`);
export const isPortalLoginUrl = (url?: string) => !!url && /^https:\/\/eclawbot\.com\/portal\/(index\.html)?([?#]|$)/.test(url);

const askScript = (id: string) => `
(async function () {
  if (location.origin !== '${PORTAL_ORIGIN}') return;
  var out = { type: 'eclaw:web-session', id: ${JSON.stringify(id)}, status: 0 };
  try {
    var me = await fetch('/api/auth/me', { credentials: 'include' });
    out.status = me.status;
    var user = me.ok ? (await me.json()).user : null;
    if (user && user.deviceId && user.deviceSecret && user.deviceSecretCurrent === true) {
      out.deviceId = user.deviceId;
      out.deviceSecret = user.deviceSecret;
      try {
        var fresh = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
        if (fresh.ok) out.authToken = (await fresh.json()).token;
      } catch (_) {}
    }
  } catch (_) {}
  window.ReactNativeWebView.postMessage(JSON.stringify(out));
})(); true;`;

/**
 * Pages that already show this login are left alone, so nothing typed is lost.
 * Others sign in and load the same address again.
 */
export const syncScript = (deviceId: string, deviceSecret: string) => `
(async function () {
  if (location.origin !== '${PORTAL_ORIGIN}') return;
  var id = ${JSON.stringify(deviceId)}, secret = ${JSON.stringify(deviceSecret)};
  var shown = function () { return window.currentUser && window.currentUser.deviceId === id && window.currentUser.deviceSecret === secret; };
  try {
    var me = await fetch('/api/auth/me', { credentials: 'include' });
    var user = me.ok ? (await me.json()).user : null;
    var signedIn = !!user && user.deviceId === id;
    if (signedIn && !shown() && window._refreshDeviceSecret) await window._refreshDeviceSecret();
    if (signedIn && shown()) return;
    if (!signedIn) {
      var login = await fetch('/api/auth/device-login', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: id, deviceSecret: secret })
      });
      if (!login.ok) return;
    }
    localStorage.setItem('deviceId', id);
    localStorage.setItem('deviceSecret', secret);
    localStorage.removeItem('authToken');
    var address = new URL(location.href);
    ['deviceId', 'deviceSecret', 'authToken'].forEach(function (key) { address.searchParams.delete(key); });
    history.replaceState(null, '', address.toString());
    location.reload();
  } catch (_) {}
})(); true;`;

/** One embedded page: runs scripts in it and matches the answers. */
export function createWebPage(run: (script: string) => void, currentUrl: () => string | undefined, onSignedIn?: () => void) {
  const waiting = new Map<string, (answer: WebSession | null) => void>();
  const page: WebPage = {
    ask: () => new Promise((resolve) => {
      if (!isPortalUrl(currentUrl())) return resolve(null);
      const id = Crypto.randomUUID(); // a frame inside the page must not be able to answer for it
      const timer = setTimeout(() => finish(null), ANSWER_TIMEOUT_MS);
      const finish = (answer: WebSession | null) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(answer);
      };
      waiting.set(id, finish);
      run(askScript(id));
    }),
    sync: (deviceId, deviceSecret) => {
      if (isPortalUrl(currentUrl())) run(syncScript(deviceId, deviceSecret));
    },
  };
  /** True when the message was about the login. An answer holds it: never log it. */
  const receive = (message: any, fromUrl?: string) => {
    if (message?.type === 'eclaw:signed-in') {
      if (isPortalUrl(fromUrl)) onSignedIn?.();
      return true;
    }
    if (message?.type !== 'eclaw:web-session') return false;
    if (isPortalUrl(fromUrl)) waiting.get(message.id)?.(message);
    return true;
  };
  return { page, receive };
}
