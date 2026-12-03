import { useState, type FormEvent } from 'react';
import { createShop } from '../../lib/firestore/writes.js';
import { createQueue, messageOf } from '../../lib/functions.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { AddressField } from '../../components/AddressField.js';
import { rememberJustCreated } from './ShopWelcome.js';
import { QUEUE_DEFAULTS, type Shop } from '../../types/index.js';

export function CreateShop({ ownerUid }: { ownerUid: string }) {
  const { t } = useT();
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
    void (async () => {
      try {
        const shop: Shop = {
          name: trimmedName,
          ownerUid,
          plan: 'free',
          // Most shops never think about this; the one-ticket-per-customer
          // default is right for the common case, and it's changeable later
          // in shop settings for the shop that actually needs otherwise.
          exclusiveQueues: true,
          suspended: false,
          stripeCustomerId: null,
          stripeSubscriptionId: null,
        };
        // Set before the write, not after: Firestore's local cache applies
        // the new doc (and fires ShopHome's shopsOwnedBy listener) the moment
        // the write is issued, well before this await resolves with the
        // server's ack — setting the flag afterwards would always lose that
        // race.
        rememberJustCreated();
        // The shop doc's id is the owner's uid (see createShop), so it's
        // already known here — no round trip to find it before the first
        // queue can be created under it.
        await createShop(ownerUid, shop);
        // A new owner with one queue shouldn't have to go create it
        // separately — this is the whole reason a shop can be created at
        // all. Named '' rather than after the shop: a solo queue's name
        // never shows anywhere (see QueueForm's own nameOptionalHint), and
        // the owner can rename it later if a second queue makes a name
        // actually mean something.
        await createQueue({
          shopId: ownerUid,
          name: '',
          address,
          ...QUEUE_DEFAULTS,
        });
      } catch (e) {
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

        <button type="submit" disabled={busy}>
          {t('shop.createShop.submit')}
        </button>
      </form>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
