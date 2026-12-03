import { LocalizedLink } from '../../lib/i18n/LocalizedLink.js';
import { useT } from '../../lib/i18n/LanguageContext.js';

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
  onContinue,
}: {
  shopName: string;
  onContinue: () => void;
}) {
  const { t } = useT();
  return (
    <main className="panel business-welcome">
      <h1>{t('shop.created.title', { name: shopName })}</h1>
      <p className="muted">{t('shop.created.body')}</p>
      <div className="business-welcome-actions">
        <button type="button" onClick={onContinue}>
          {t('shop.created.continue')}
        </button>
        <LocalizedLink className="button secondary" to="/intro">
          {t('shop.welcome.video')}
        </LocalizedLink>
      </div>
    </main>
  );
}
