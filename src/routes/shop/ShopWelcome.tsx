import { useEffect } from 'react';
import { useCollection } from '../../lib/hooks/useFirestore.js';
import { queuesOf } from '../../lib/firestore/queries.js';
import { LocalizedLink, useLocalizedNavigate } from '../../lib/i18n/LocalizedLink.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { Spinner } from '../../components/Spinner.js';
import { canTrack } from '../../lib/adConsent.js';
import { useShopContext } from './ShopHome.js';

/**
 * Standalone `/shop/welcome` route, landed on right after CreateShop
 * succeeds — acknowledges that it worked before sending the owner on to the
 * solo queue createShop/createQueue made together with the shop. A real,
 * addressable URL rather than a flag-gated screen: reloading, sharing or
 * bookmarking it does the sensible thing instead of silently vanishing into
 * the ordinary queue list.
 */
export function ShopWelcome() {
  const { t } = useT();
  const navigate = useLocalizedNavigate();
  const { shopId, shopName } = useShopContext();
  // The one queue createQueue made alongside the shop — there is nothing
  // else it could be yet.
  const { data: queues } = useCollection(queuesOf(shopId), `${shopId}/queues`);
  const soloQueueId = queues?.[0]?.id ?? null;

  // Google Ads "Tilmelding" conversion: this screen only ever shows once,
  // right after a shop is actually created, so its mount is itself the
  // conversion event — the same moment the Google-provided snippet would
  // fire pasted into a page's own head. Checked here, not just at load
  // time: withdrawing consent (see src/lib/adConsent.ts) must stop this even
  // if gtag.js already loaded earlier in the same visit.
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
        <button
          type="button"
          disabled={!soloQueueId}
          onClick={() => {
            if (soloQueueId) navigate(`/shop/q/${soloQueueId}/serve`);
          }}
        >
          {!soloQueueId && <Spinner />} {t('shop.created.continue')}
        </button>
        <LocalizedLink className="button secondary" to="/intro">
          {t('shop.welcome.video')}
        </LocalizedLink>
      </div>
    </main>
  );
}
