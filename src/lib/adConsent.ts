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

function rememberAdConsent(value: AdConsent): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, value);
  } catch {
    // Not fatal: the banner just asks again next visit.
  }
}

let loaded = false;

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
  window.gtag = function gtag(...args: unknown[]) {
    window.dataLayer!.push(args);
  };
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
