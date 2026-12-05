import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useDoc } from '../../lib/hooks/useFirestore.js';
import { shopDoc } from '../../lib/firestore/paths.js';
import {
  completeCheckout,
  createBillingPortalSession,
  messageOf,
  startCheckout,
} from '../../lib/functions.js';
import { SUBSCRIPTION_PRICE_DKK } from '../../types/index.js';
import {
  freeServicesGranted,
  freeServicesRemaining,
  servicesUsed,
} from '../../lib/freeServices.js';
import { LocalizedLink } from '../../lib/i18n/LocalizedLink.js';
import { Spinner } from '../../components/Spinner.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { useShopContext } from './ShopHome.js';

export function Billing() {
  const { t } = useT();
  const { shopId } = useShopContext();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const shop = useDoc(shopDoc(shopId));

  // 'portal', 'subscribe' or 'cancel' — the view-invoices link, the two
  // plan-change buttons and the completeCheckout effect below all share one
  // disabled-while-busy gate, but each needs its own spinner.
  const [action, setAction] = useState<'portal' | 'subscribe' | 'cancel' | 'return' | null>(
    null,
  );
  const busy = action !== null;
  // Subscribing needs the terms ticked; the server checks it too.
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What just finished, shown as a confirmation until the owner leaves.
  const [completed, setCompleted] = useState<'paid' | 'free' | null>(null);

  // Returning from the provider. The session id is a lookup key, not proof —
  // the server asks the provider whether it was really paid.
  const session = params.get('session');
  // A cancellation comes back the same way as a payment; its id says which.
  const cancelling = !!session && (session.startsWith('cancelled_') || session.includes('_free_'));
  useEffect(() => {
    if (!session) return;
    setAction('return');
    setError(null);
    completeCheckout({ sessionId: session })
      .then(({ plan }) => {
        setCompleted(plan);
        // An acceptance belongs to one subscription; a new one asks again.
        setAcceptedTerms(false);
        navigate('/shop/billing', { replace: true });
      })
      .catch((e: unknown) => setError(messageOf(e)))
      .finally(() => setAction(null));
  }, [session, navigate]);

  if (shop.loading) return <p className="panel">{t('common.loading')}</p>;
  if (!shop.data) return <p className="panel">{t('shop.billing.shopNotFound')}</p>;

  // Back from paying, the shop still reads "free" until the server has asked
  // Stripe and changed the plan — a few seconds. Say so, instead of showing
  // the plan the owner just paid to leave.
  // Keyed on the session still being in the address, not on `busy`, so the
  // very first render after the redirect already shows it.
  if (session && !error) {
    return (
      <main className="panel">
        <h1>{t('shop.billing.title')}</h1>
        <div className="notice billing-confirming" role="status">
          <Spinner />
          <div>
            <strong>
              {cancelling ? t('shop.billing.confirmingCancel') : t('shop.billing.confirmingPayment')}
            </strong>
            <p className="muted">{t('shop.billing.confirmingHint')}</p>
          </div>
        </div>
      </main>
    );
  }

  const paid = shop.data.plan === 'paid';

  function changePlan(plan: 'free' | 'paid') {
    setAction(plan === 'paid' ? 'subscribe' : 'cancel');
    setError(null);
    void (async () => {
      try {
        const { url } = await startCheckout({
          shopId,
          plan,
          ...(plan === 'paid' ? { acceptedTerms } : {}),
        });
        // An absolute URL is a real provider's own hosted page — the whole
        // page is about to unload, so nothing here needs to run again. A
        // relative one (the stub, or a cancellation, which has no
        // checkout page to send anyone to) stays on this route, same path or
        // not, and nothing else is left to flip `busy` back.
        if (url.startsWith('http')) {
          window.location.assign(url);
        } else {
          navigate(url.replace('/shop/billing/return', '/shop/billing'));
          setAction(null);
        }
      } catch (e) {
        setError(messageOf(e));
        setAction(null);
      }
    })();
  }

  function openPortal() {
    setAction('portal');
    setError(null);
    void (async () => {
      try {
        const { url } = await createBillingPortalSession({ shopId });
        window.location.assign(url);
      } catch (e) {
        setError(messageOf(e));
        setAction(null);
      }
    })();
  }

  return (
    <main className="panel">
      <h1>{t('shop.billing.title')}</h1>
      {completed && (
        <p className="notice billing-done" role="status">
          {completed === 'paid' ? t('shop.billing.donePaid') : t('shop.billing.doneFree')}
        </p>
      )}
      {paid ? (
        <div className="plan-active" role="status">
          <span className="plan-active-check" aria-hidden="true">✓</span>
          <div>
            <strong>{t('shop.billing.activeTitle')}</strong>
            <p>
              {t('shop.billing.paidSummary', {
                price: SUBSCRIPTION_PRICE_DKK,
                served: servicesUsed(shop.data),
              })}
            </p>
          </div>
        </div>
      ) : (
        <p className="muted">
          {t('shop.billing.onPlanBefore')}
          <strong>{t('shop.billing.planFree')}</strong>
          {t('shop.billing.onPlanAfter')}
        </p>
      )}

      {/* Only once there is a Stripe customer to show a portal for — never
          for a shop that has never checked out. */}
      {shop.data.stripeCustomerId && (
        <button type="button" className="link" disabled={busy} onClick={openPortal}>
          {action === 'portal' && <Spinner />} {t('shop.billing.viewInvoices')}
        </button>
      )}

      {!paid && (
        <>
          {/* The free plan is the whole app, for a number of services. */}
          <p>
            {t('shop.billing.freeLeft', {
              left: freeServicesRemaining(shop.data),
              of: freeServicesGranted(shop.data),
            })}
          </p>
          {freeServicesRemaining(shop.data) === 0 && (
            <p className="notice warn" role="status">
              {t('shop.billing.usedUp')}
            </p>
          )}
          <h2>{t('shop.billing.subscriptionTitle')}</h2>
          <p>{t('shop.billing.subscriptionBody', { price: SUBSCRIPTION_PRICE_DKK })}</p>
          <p className="hint">{t('shop.billing.subscriptionHint')}</p>
          {/* The terms open in a new tab, so reading them never loses the
              tick or the page. */}
          <div className="subscribe-confirm">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms(e.target.checked)}
              />
              <span>
                {t('shop.billing.acceptBefore')}
                <LocalizedLink to="/terms" target="_blank" rel="noopener">
                  {t('shop.billing.terms')}
                </LocalizedLink>
                {t('shop.billing.acceptAfter')}
              </span>
            </label>
            <button
              type="button"
              disabled={busy || !acceptedTerms}
              onClick={() => changePlan('paid')}
            >
              {action === 'subscribe' && <Spinner />}{' '}
              {t('shop.billing.subscribe', { price: SUBSCRIPTION_PRICE_DKK })}
            </button>
          </div>
        </>
      )}


      {paid && (
        <>
          <h2>{t('shop.billing.leavingTitle')}</h2>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => changePlan('free')}
          >
            {action === 'cancel' && <Spinner />} {t('shop.billing.moveToFree')}
          </button>
        </>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
