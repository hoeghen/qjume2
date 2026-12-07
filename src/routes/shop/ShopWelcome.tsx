import { useEffect } from 'react';
import { LocalizedLink } from '../../lib/i18n/LocalizedLink.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { Spinner } from '../../components/Spinner.js';
import { canTrack } from '../../lib/adConsent.js';

const JUST_CREATED_KEY = 'qjume.justCreatedShop';

export function rememberJustCreated(): void {
  try {
    window.localStorage.setItem(JUST_CREATED_KEY, '1');
  } catch {
    // Storage blocked: the owner just sees the ordinary queue list instead.
  }
}

export function justCreated(): boolean {
  try {
    return window.localStorage.getItem(JUST_CREATED_KEY) === '1';
  } catch {
    return false;
  }
}

export function forgetJustCreated(): void {
  try {
    window.localStorage.removeItem(JUST_CREATED_KEY);
  } catch {
    // Nothing to clean up.
  }
}

/**
 * Shown exactly once, right after a shop is created — acknowledges that it
 * worked before dropping the owner into the ordinary (and, for a brand new
 * shop, still-empty) queue list.
 */
export function ShopWelcome({
  shopName,
  disabled = false,
  onContinue,
}: {
  shopName: string;
  /** True until the solo queue created alongside the shop has shown up — see ShopHome. */
  disabled?: boolean;
  onContinue: () => void;
}) {
  const { t } = useT();
  // Google Ads "Tilmelding" conversion: this screen only ever shows once,
  // right after a shop is actually created (see the flag functions above),
  // so its mount is itself the conversion event — the same moment the
  // Google-provided snippet would fire pasted into a page's own head.
  // Checked here, not just at load time: withdrawing consent (see
  // src/lib/adConsent.ts) must stop this even if gtag.js already loaded
  // earlier in the same visit.
  useEffect(() => {
    if (!canTrack()) return;
    window.gtag?.('event', 'conversion', {
      send_to: 'AW-18611166531/kqySCP7DvcQdEMO6v6pF',
      value: 1.0,
      currency: 'DKK',
    });
  }, []);
  return (
    <main className="panel business-welcome">
      <h1>{t('shop.created.title', { name: shopName })}</h1>
      <p className="muted">{t('shop.created.body')}</p>
      <div className="business-welcome-actions">
        <button type="button" disabled={disabled} onClick={onContinue}>
          {disabled && <Spinner />} {t('shop.created.continue')}
        </button>
        <LocalizedLink className="button secondary" to="/intro">
          {t('shop.welcome.video')}
        </LocalizedLink>
      </div>
    </main>
  );
}
