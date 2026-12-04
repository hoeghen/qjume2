import {
  GoogleAuthProvider,
  OAuthProvider,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInAnonymously,
  signInWithEmailLink,
  signInWithPopup,
  signOut as fbSignOut,
  type User,
} from 'firebase/auth';
import { auth } from './firebase.js';
import { track } from './activity.js';
import { detectLocaleFromPath, withLocale } from './i18n/locale.js';
import { deviceId } from './device.js';
import { releaseStation, stopServing } from './functions.js';

const EMAIL_KEY = 'qjume:pending-email';

/**
 * Firebase's native email flow is a sign-in link, not the numeric code the PRD
 * describes. A code would need a custom function plus an email provider; the
 * link is what Auth supports out of the box, and reaches the same place.
 */
export async function sendEmailLink(email: string): Promise<void> {
  await track(sendSignInLinkToEmail(auth, email, {
    // Back in the language they asked in: someone signing in from /en/shop
    // should not land on the Danish page, or the reverse.
    url: `${window.location.origin}${withLocale(
      '/shop',
      detectLocaleFromPath(window.location.pathname),
    )}`,
    handleCodeInApp: true,
  }));
  try {
    window.localStorage.setItem(EMAIL_KEY, email);
  } catch {
    // Private browsing can refuse storage; the user is prompted for the
    // address again when they follow the link.
  }
}

/**
 * A sign-in code is single-use, so a second attempt with the same URL fails.
 * React's development double-mount would do exactly that, so the attempt is
 * made at most once per page load.
 */
let emailLinkAttempted = false;

/** Completes sign-in if the current URL is an email link. */
export async function completeEmailLinkSignIn(): Promise<boolean> {
  if (emailLinkAttempted) return false;
  if (!isSignInWithEmailLink(auth, window.location.href)) return false;
  emailLinkAttempted = true;

  let email: string | null = null;
  try {
    email = window.localStorage.getItem(EMAIL_KEY);
  } catch {
    email = null;
  }
  email ??= window.prompt('Confirm the email address you signed in with');
  if (!email) return false;

  await signInWithEmailLink(auth, email, window.location.href);
  try {
    window.localStorage.removeItem(EMAIL_KEY);
  } catch {
    // Nothing to clean up.
  }
  return true;
}

export async function signInWithGoogle(): Promise<void> {
  await track(signInWithPopup(auth, new GoogleAuthProvider()));
}

/**
 * Included because Apple's App Store guidelines require it wherever
 * third-party sign-in is offered — cheaper now than reworking it if a native
 * wrapper ever ships. See PRD 5.1.
 */
export async function signInWithApple(): Promise<void> {
  await track(signInWithPopup(auth, new OAuthProvider('apple.com')));
}

/** Customers join without an account; anonymous auth still gives them a uid. */
export async function signInAsGuest(): Promise<void> {
  await track(signInAnonymously(auth));
}

/**
 * Whether `user` holds the platform admin claim.
 *
 * The claim lives on the ID token, so it costs a token fetch (cached by the
 * SDK, refreshed roughly hourly) rather than being available synchronously
 * off the `User` object.
 */
export async function isPlatformAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  const token = await user.getIdTokenResult();
  return token.claims['platformAdmin'] === true;
}

/**
 * Same key `ServingScreen.tsx` stores the till it's holding under
 * (`qjume:station:{shopId}:{queueId}` → stationId) — read here, not
 * imported, to avoid a route module depending on this lib.
 */
const STATION_KEY_PREFIX = 'qjume:station:';

/**
 * Best-effort: let go of whatever till this device holds before signing
 * out, so it's immediately free for someone else rather than waiting on the
 * 4-hour abandoned-queue sweep. Scans every remembered shop/queue this
 * device has served, since a device can hold stale entries for more than
 * one if it switched away without a clean "Change station". Never blocks
 * sign-out: a failed release here is exactly what the sweep exists to catch.
 */
async function releaseHeldTills(): Promise<void> {
  let keys: string[];
  try {
    keys = Object.keys(window.localStorage).filter((k) =>
      k.startsWith(STATION_KEY_PREFIX),
    );
  } catch {
    return;
  }

  const me = deviceId();
  await Promise.all(
    keys.map(async (key) => {
      const stationId = window.localStorage.getItem(key);
      if (!stationId) return;
      const [shopId, queueId] = key.slice(STATION_KEY_PREFIX.length).split(':');
      if (!shopId || !queueId) return;
      await stopServing({ shopId, queueId, stationId }).catch(() => {});
      await releaseStation({ shopId, stationId, deviceId: me }).catch(() => {});
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Not fatal: the till itself is released either way.
      }
    }),
  );
}

export async function signOut(): Promise<void> {
  await releaseHeldTills();
  await track(fbSignOut(auth));
}

export function watchAuth(fn: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, fn);
}
