import { useState } from 'react';
import { acceptAdConsent, adConsent, declineAdConsent } from '../lib/adConsent.js';
import { LocalizedLink } from '../lib/i18n/LocalizedLink.js';
import { useT } from '../lib/i18n/LanguageContext.js';

/**
 * Shown once, until answered — a visitor who has already accepted or
 * declined (see src/lib/adConsent.ts) never sees it again.
 */
export function AdConsentBanner() {
  const { t } = useT();
  const [answered, setAnswered] = useState(() => adConsent() !== null);

  if (answered) return null;

  return (
    <div className="ad-consent-banner" role="status">
      <p>
        {t('adConsent.body')}{' '}
        <LocalizedLink to="/privacy">{t('adConsent.privacyLink')}</LocalizedLink>
      </p>
      <div className="row tight">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            declineAdConsent();
            setAnswered(true);
          }}
        >
          {t('adConsent.decline')}
        </button>
        <button
          type="button"
          onClick={() => {
            acceptAdConsent();
            setAnswered(true);
          }}
        >
          {t('adConsent.accept')}
        </button>
      </div>
    </div>
  );
}
