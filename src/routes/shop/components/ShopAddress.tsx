import { useState, type FormEvent } from 'react';
import { messageOf, updateShopAddress } from '../../../lib/functions.js';
import { useT } from '../../../lib/i18n/LanguageContext.js';
import { AddressField } from '../../../components/AddressField.js';
import { Spinner } from '../../../components/Spinner.js';

/**
 * The shop's one address, with a quiet way to change it — the same
 * reveal-on-click shape as `RenameShop`. Every queue beneath this shop
 * shares it, so there is exactly one place to edit it.
 *
 * Goes through `updateShopAddress` rather than a direct write: changing the
 * address has to re-geocode and propagate to every queue, or a queue would
 * be listed where the shop no longer is. It skips the lookup entirely when
 * the text saved back is the one already stored.
 */
export function ShopAddress({
  shopId,
  address,
}: {
  shopId: string;
  address: string;
}) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!editing) {
    return (
      <div className="shop-address">
        <h3>{t('shop.shopAddress.heading')}</h3>
        <p>{address}</p>
        <button
          type="button"
          className="link"
          onClick={() => {
            setError(null);
            setEditing(true);
          }}
        >
          {t('shop.shopAddress.edit')}
        </button>
        {notice && (
          <p className="hint" role="status">
            {notice}
          </p>
        )}
      </div>
    );
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = String(new FormData(event.currentTarget).get('address') ?? '').trim();
    if (!trimmed) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    void updateShopAddress({ shopId, address: trimmed })
      .then(({ geocoded }) => {
        setNotice(
          geocoded
            ? t('shop.shopAddress.placedAt', { address: geocoded.formatted })
            : trimmed === address
              ? null
              : t('shop.shopAddress.placementFailed'),
        );
        setEditing(false);
      })
      .catch((e: unknown) => setError(messageOf(e)))
      .finally(() => setBusy(false));
  }

  return (
    <form className="shop-address stack" onSubmit={onSubmit}>
      <h3>{t('shop.shopAddress.heading')}</h3>
      <label htmlFor="shop-address-input">{t('shop.shopAddress.label')}</label>
      <AddressField id="shop-address-input" name="address" defaultValue={address} required />
      <div className="row tight">
        <button type="submit" disabled={busy}>
          {busy && <Spinner />} {t('shop.shopAddress.save')}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => setEditing(false)}
        >
          {t('shop.shopAddress.cancel')}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
