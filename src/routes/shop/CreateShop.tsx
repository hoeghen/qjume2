import { useState, type FormEvent } from 'react';
import { createShop, setQueueStatus } from '../../lib/firestore/writes.js';
import { createQueue, messageOf, updateShopAddress } from '../../lib/functions.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { useLocalizedNavigate } from '../../lib/i18n/LocalizedLink.js';
import { AddressField } from '../../components/AddressField.js';
import { Spinner } from '../../components/Spinner.js';
import { QUEUE_DEFAULTS, type Shop } from '../../types/index.js';

export function CreateShop({
  ownerUid,
  onCreatingChange,
}: {
  ownerUid: string;
  /**
   * The shop doc (and its owned-shops listener in ShopHome) can resolve
   * well before the rest of this form's work — address geocoding, the solo
   * queue, opening it — does. Without this, ShopHome would already switch
   * from this component to the ordinary queue list the instant the shop doc
   * lands, flashing it before the eventual navigate to /shop/welcome.
   * ShopHome holds off on that switch for as long as this stays true.
   */
  onCreatingChange?: (creating: boolean) => void;
}) {
  const { t } = useT();
  const navigate = useLocalizedNavigate();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    const address = String(new FormData(event.currentTarget).get('address') ?? '').trim();
    if (!trimmedName || !address) return;

    setBusy(true);
    setError(null);
    onCreatingChange?.(true);
    void (async () => {
      try {
        const shop: Shop = {
          name: trimmedName,
          ownerUid,
          plan: 'free',
          suspended: false,
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          // Plain text only — the rules refuse coordinates on creation.
          // `updateShopAddress`, right below, does the actual geocoding.
          address,
          lat: null,
          lng: null,
          geohash: null,
        };
        // The shop doc's id is the owner's uid (see createShop), so it's
        // already known here — no round trip to find it before the first
        // queue can be created under it.
        await createShop(ownerUid, shop);
        // Geocodes unconditionally: the address just written has no geohash
        // yet, which `updateShopAddress` itself treats as "never placed"
        // even though the text already matches.
        await updateShopAddress({ shopId: ownerUid, address });
        // A new owner with one queue shouldn't have to go create it
        // separately — this is the whole reason a shop can be created at
        // all. Named '' rather than after the shop: a solo queue's name
        // never shows anywhere (see QueueForm's own nameOptionalHint), and
        // the owner can rename it later if a second queue makes a name
        // actually mean something. Its address comes from the shop, just
        // geocoded above — createQueue copies it down, it does not ask again.
        const { queueId } = await createQueue({
          shopId: ownerUid,
          name: '',
          ...QUEUE_DEFAULTS,
        });
        // createQueue always seeds a new queue closed — right for a queue
        // an owner is still configuring (QueueForm's "add another queue"),
        // wrong here: submitting this very form is already the owner's
        // deliberate "set this up now", and ShopWelcome sends them straight
        // to the serve screen right after — it should not say "closed" the
        // moment they land on it.
        await setQueueStatus(ownerUid, queueId, 'open');
        // Order matters: clear the hold before navigating, in the same
        // synchronous stretch, so ShopHome's re-render and the route change
        // land together rather than showing the queue list for a beat.
        onCreatingChange?.(false);
        navigate('/shop/welcome');
      } catch (e) {
        onCreatingChange?.(false);
        setError(messageOf(e));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <main className="panel">
      <h1>{t('shop.createShop.title')}</h1>
      <p className="muted">{t('shop.createShop.subtitle')}</p>

      {busy ? (
        <p className="muted" role="status">
          <Spinner /> {t('shop.createShop.creating')}
        </p>
      ) : (
        <form onSubmit={onSubmit} className="stack">
          <label htmlFor="shop-name">{t('shop.createShop.nameLabel')}</label>
          <input
            id="shop-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />

          <label htmlFor="shop-address">{t('shop.createShop.addressLabel')}</label>
          <AddressField id="shop-address" name="address" required />
          <p className="hint">{t('shop.createShop.addressHint')}</p>

          <button type="submit">{t('shop.createShop.submit')}</button>
        </form>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
