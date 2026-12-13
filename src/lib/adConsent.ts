declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const CONSENT_KEY = 'qjume.adConsent';
const ADS_ID = 'AW-18611166531';

export type AdConsent = 'granted' | 'denied';

/**
 * Null until the visitor has answered the banner (see AdConsentBanner.tsx) —
 * that is what the banner itself checks to decide whether to show at all.
 */
export function adConsent(): AdConsent | null {
  try {
    const v = window.localStorage.getItem(CONSENT_KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
}

function rememberAdConsent(value: AdConsent | null): void {
  try {
    if (value === null) window.localStorage.removeItem(CONSENT_KEY);
    else window.localStorage.setItem(CONSENT_KEY, value);
  } catch {
    // Not fatal: the banner just asks again next visit.
  }
  changed();
}

const listeners = new Set<() => void>();
function changed(): void {
  for (const listener of listeners) listener();
}

/**
 * Re-render when the stored decision changes — including from somewhere
 * other than the banner itself, such as "Privacy settings" in the ☰ menu
 * resetting it. Returns an unsubscribe function.
 */
export function onAdConsentChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let loaded = false;

/**
 * Whether a tracked event (ShopWelcome's conversion call) may actually fire
 * right now — checked at the call site, not just at load time, so
 * withdrawing consent after having accepted stops future events even though
 * the already-loaded script itself cannot be unloaded.
 */
export function canTrack(): boolean {
  return adConsent() === 'granted';
}

/**
 * Loads Google's gtag.js and wires up the Ads conversion tag — never called
 * except once consent exists, so declining (or never answering) means the
 * script is never fetched at all: no request to googletagmanager.com, not
 * even a cookie-less ping. `ShopWelcome`'s `window.gtag?.(...)` conversion
 * call already no-ops safely when this was never called.
 */
function loadGtag(): void {
  if (loaded || typeof document === 'undefined') return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  // Must push the real `arguments` object, exactly as Google's snippet does:
  // gtag.js ignores a plain array (what `...args` would give), so config and
  // every event — the ShopWelcome conversion included — silently did nothing.
  window.gtag = function gtag() {
    window.dataLayer!.push(arguments);
  } as (...args: unknown[]) => void;
  window.gtag('js', new Date());
  window.gtag('config', ADS_ID);
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${ADS_ID}`;
  document.head.appendChild(script);
}

/** Called once at startup — resumes tracking for a visitor who already said yes. */
export function resumeAdConsent(): void {
  if (adConsent() === 'granted') loadGtag();
}

/** The banner's "Allow" button. */
export function acceptAdConsent(): void {
  rememberAdConsent('granted');
  loadGtag();
}

/** The banner's "No thanks" button. Nothing is ever loaded. */
export function declineAdConsent(): void {
  rememberAdConsent('denied');
}

/**
 * "Privacy settings" in the ☰ menu — clears the stored decision so the
 * banner asks again, the same way it did on the very first visit. The
 * already-loaded script (if any) cannot be unloaded, but `canTrack()`
 * going back to false is what actually stops anything further being sent.
 */
export function resetAdConsent(): void {
  rememberAdConsent(null);
}
