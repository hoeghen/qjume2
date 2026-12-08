import { useState, type FormEvent } from 'react';
import { useCollection, useDoc } from '../../lib/hooks/useFirestore.js';
import { allStationsOf, staffOf } from '../../lib/firestore/queries.js';
import { shopDoc, shopOwnerDoc } from '../../lib/firestore/paths.js';
import { setExclusiveQueues } from '../../lib/firestore/writes.js';
import {
  addStaff,
  addStation,
  deleteStation,
  messageOf,
  removeStaff,
} from '../../lib/functions.js';
import { deviceId } from '../../lib/device.js';
import { LocalizedLink } from '../../lib/i18n/LocalizedLink.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { tillLabel } from '../../lib/tills.js';
import { RenameShop } from './components/RenameShop.js';
import { ShopAddress } from './components/ShopAddress.js';
import { DeleteShopDialog } from './components/DeleteShopDialog.js';
import { useShopContext } from './ShopHome.js';

/**
 * The shop's own settings, owner only: its name, who may serve, and deleting
 * it. Staff used to live on the billing page, which made adding a colleague
 * look like a payment question; queue settings stay with each queue.
 */
export function ShopSettings() {
  const { t, locale } = useT();
  const { shopId, shopName, isOwner } = useShopContext();
  const shop = useDoc(isOwner ? shopDoc(shopId) : null);
  const { data: staff } = useCollection(
    isOwner ? staffOf(shopId) : null,
    `${shopId}/staff`,
  );
  const { data: tills } = useCollection(
    isOwner ? allStationsOf(shopId) : null,
    `${shopId}/all-stations`,
  );
  const owner = useDoc(isOwner ? shopOwnerDoc(shopId) : null);
  // Hidden until "Tilføj medarbejder" is tapped, the same reveal-on-click
  // shape as RenameShop's own link-then-form.
  const [addingStaff, setAddingStaff] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  // 'add', or `remove:${uid}` — so the spinner lands on whichever one is
  // actually running, not both the form and every remove button at once.
  const [staffAction, setStaffAction] = useState<string | null>(null);
  const busy = staffAction !== null;
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [exclusiveBusy, setExclusiveBusy] = useState(false);
  const [exclusiveError, setExclusiveError] = useState<string | null>(null);
  // 'add', or `delete:${stationId}` — same reasoning as staffAction above.
  const [tillAction, setTillAction] = useState<string | null>(null);
  const tillBusy = tillAction !== null;
  const [tillError, setTillError] = useState<string | null>(null);
  const [confirmDeleteTill, setConfirmDeleteTill] = useState<string | null>(null);

  if (!isOwner) {
    return (
      <main className="panel">
        <p>{t('shop.settings.ownerOnly')}</p>
        <LocalizedLink to="/shop">{t('shop.settings.back')}</LocalizedLink>
      </main>
    );
  }

  function add(event: FormEvent) {
    event.preventDefault();
    setStaffAction('add');
    setError(null);
    void addStaff({ shopId, name: name.trim(), email: email.trim() })
      .then(() => {
        setName('');
        setEmail('');
      })
      .catch((e: unknown) => setError(messageOf(e)))
      .finally(() => setStaffAction(null));
  }

  function remove(uid: string) {
    setStaffAction(`remove:${uid}`);
    setError(null);
    void removeStaff({ shopId, uid })
      .then(() => setConfirmRemove(null))
      .catch((e: unknown) => setError(messageOf(e)))
      .finally(() => setStaffAction(null));
  }

  function toggleExclusive(checked: boolean) {
    setExclusiveBusy(true);
    setExclusiveError(null);
    void setExclusiveQueues(shopId, checked)
      .catch((e: unknown) => setExclusiveError(messageOf(e)))
      .finally(() => setExclusiveBusy(false));
  }

  function addTill() {
    setTillAction('add');
    setTillError(null);
    void addStation({ shopId })
      .catch((e: unknown) => setTillError(messageOf(e)))
      .finally(() => setTillAction(null));
  }

  function removeTill(stationId: string, force: boolean) {
    setTillAction(`delete:${stationId}`);
    setTillError(null);
    void deleteStation({ shopId, stationId, deviceId: deviceId(), force })
      .then(() => setConfirmDeleteTill(null))
      .catch((e: unknown) => setTillError(messageOf(e)))
      .finally(() => setTillAction(null));
  }

  return (
    <main className="panel">
      <p>
        <LocalizedLink className="link" to="/shop">
          {t('shop.settings.back')}
        </LocalizedLink>
      </p>
      <h1>{t('shop.settings.title')}</h1>

      <section className="stack">
        <RenameShop shopId={shopId} shopName={shopName} heading="h2" />
        {owner.data?.email && (
          <p className="muted">{t('shop.settings.owner', { email: owner.data.email })}</p>
        )}
      </section>

      <section className="stack">
        <h2>{t('shop.settings.staffTitle')}</h2>
        <p className="hint">{t('shop.settings.staffHint')}</p>
        {staff && staff.length === 0 && <p className="muted">{t('shop.settings.noStaff')}</p>}
        <ul className="queue-list">
          {staff?.map((member) => {
            const label = member.name || member.email || member.id;
            return (
              <li key={member.id}>
                <div>
                  <strong>{label}</strong>
                  {member.name && member.email && <p className="muted">{member.email}</p>}
                </div>
                {confirmRemove === member.id ? (
                  <span className="row tight">
                    <span>{t('shop.settings.confirmRemove', { name: label })}</span>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => remove(member.id)}
                    >
                      {t('shop.settings.remove')}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => setConfirmRemove(null)}
                    >
                      {t('common.cancel')}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link danger"
                    disabled={busy}
                    aria-label={t('shop.settings.removeNamed', { name: label })}
                    onClick={() => setConfirmRemove(member.id)}
                  >
                    {t('shop.settings.remove')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {!addingStaff ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              setName('');
              setEmail('');
              setError(null);
              setAddingStaff(true);
            }}
          >
            {t('shop.settings.addTitle')}
          </button>
        ) : (
          <form onSubmit={add} className="stack">
            <label htmlFor="staff-name">{t('shop.settings.nameLabel')}</label>
            <input
              id="staff-name"
              value={name}
              maxLength={40}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
              required
            />
            <label htmlFor="staff-email">{t('shop.settings.emailLabel')}</label>
            <input
              id="staff-email"
              type="email"
              value={email}
              autoComplete="off"
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <p className="hint">{t('shop.settings.addHint')}</p>
            <div className="row tight">
              <button type="submit" disabled={busy}>
                {t('shop.settings.add')}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setAddingStaff(false)}
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>

      <details className="advanced-settings">
        <summary>{t('shop.queueForm.advanced')}</summary>
        <div className="stack">
          <div className="settings-section">
            {shop.data && <ShopAddress shopId={shopId} address={shop.data.address} />}
          </div>

          <div className="settings-section">
            <h3>{t('shop.settings.queuesTitle')}</h3>
            <LocalizedLink className="button secondary" to="/shop/q/new">
              {t('shop.queueList.newQueue')}
            </LocalizedLink>
          </div>

          <div className="settings-section stack">
            <h3>{t('shop.settings.tillsTitle')}</h3>
            {tills && tills.length === 0 && (
              <p className="muted">{t('shop.queueList.noTills')}</p>
            )}
            <ul className="queue-list">
              {tills?.map((s) => {
                const name = tillLabel(s.label, locale);
                const deletable = !s.serving && !s.currentTicketId;
                const heldElsewhere =
                  Boolean(s.activeDeviceId) && s.activeDeviceId !== deviceId();
                if (confirmDeleteTill === s.id) {
                  return (
                    <li key={s.id} className="till-row till-confirm">
                      <span>
                        {t(
                          heldElsewhere
                            ? 'shop.stationPicker.confirmDeleteHeld'
                            : 'shop.stationPicker.confirmDelete',
                          { name },
                        )}
                      </span>
                      <button
                        type="button"
                        className="danger"
                        disabled={tillBusy}
                        onClick={() => removeTill(s.id, heldElsewhere)}
                      >
                        {t(
                          heldElsewhere
                            ? 'shop.stationPicker.deleteAnyway'
                            : 'shop.stationPicker.delete',
                        )}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={tillBusy}
                        onClick={() => setConfirmDeleteTill(null)}
                      >
                        {t('common.cancel')}
                      </button>
                    </li>
                  );
                }
                return (
                  <li key={s.id} className="till-row">
                    <div>
                      <strong>{name}</strong>
                      <span className="badge">
                        {t(
                          s.queueId
                            ? 'shop.settings.tillAssigned'
                            : 'shop.settings.tillUnassigned',
                        )}
                      </span>
                    </div>
                    {deletable && (
                      <button
                        type="button"
                        className="link danger"
                        disabled={tillBusy}
                        aria-label={t('shop.stationPicker.deleteNamed', { name })}
                        onClick={() => setConfirmDeleteTill(s.id)}
                      >
                        {t('shop.stationPicker.delete')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              className="secondary"
              disabled={tillBusy}
              onClick={addTill}
            >
              {t('shop.settings.addTill')}
            </button>
            {tillError && (
              <p className="error" role="alert">
                {tillError}
              </p>
            )}
          </div>

          <div className="settings-section">
            <h3>{t('shop.settings.ticketingTitle')}</h3>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={shop.data?.exclusiveQueues ?? true}
                disabled={exclusiveBusy || shop.loading}
                onChange={(e) => toggleExclusive(e.target.checked)}
              />
              <span>
                {t('shop.settings.exclusiveLabel')}
              </span>
            </label>
            {exclusiveError && (
              <p className="error" role="alert">
                {exclusiveError}
              </p>
            )}
          </div>
        </div>
      </details>

      <div className="danger-zone">
        <button type="button" className="link danger" onClick={() => setShowDelete(true)}>
          {t('shop.deleteShop.button')}
        </button>
      </div>

      {showDelete && (
        <DeleteShopDialog
          shopId={shopId}
          shopName={shopName}
          admin={false}
          onClose={() => setShowDelete(false)}
          onDeleted={() => {
            // ShopHome's own query falls through to CreateShop once the shop
            // is gone; nothing here needs to navigate.
          }}
        />
      )}
    </main>
  );
}
