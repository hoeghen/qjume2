import { useEffect, useState } from 'react';
import { useCollection, type WithId } from '../../../lib/hooks/useFirestore.js';
import { allStationsOf } from '../../../lib/firestore/queries.js';
import {
  callNext,
  claimStation,
  deleteStation,
  messageOf,
} from '../../../lib/functions.js';
import { deviceId } from '../../../lib/device.js';
import { useT } from '../../../lib/i18n/LanguageContext.js';
import { tillLabel } from '../../../lib/tills.js';
import type { Station } from '../../../types/index.js';

interface Props {
  shopId: string;
  queueId: string;
  stationId: string | null;
  /**
   * Take the only open station without asking, or create the first one if
   * there are none yet. Off after "Change station".
   */
  autoPick?: boolean;
  /** Why the picker is showing, when nobody asked for it. */
  notice?: string | null;
  onPick: (stationId: string, label: string) => void;
}

/**
 * Staff pick a serving identity at the start of a shift, so a called customer
 * is told where to go ("Marta, Till 2").
 *
 * With exactly one station already open it is taken without asking — a
 * question with only one possible answer is not worth a tap. With none at
 * all (a brand new queue) the first is created and claimed the same way,
 * same as tapping "Open the first" by hand — there is nothing to choose
 * between yet either.
 */
export function StationPicker({
  shopId,
  queueId,
  stationId,
  autoPick = true,
  notice = null,
  onPick,
}: Props) {
  const { t, locale } = useT();
  const { data: stations } = useCollection(
    allStationsOf(shopId),
    `${shopId}/stations`,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmTakeover, setConfirmTakeover] = useState<string | null>(null);

  // Paired to a different queue, with a customer there right now: claiming
  // it here would orphan that customer, so it needs the takeover
  // confirmation instead of a plain claim. Idle or between customers on the
  // other queue, it claims directly — the server reassigns it in one step.
  const busyElsewhereWithCustomer = (s: Station & WithId) =>
    s.queueId !== queueId && s.currentTicketId != null;

  // Exactly one already open: take it rather than making staff choose from a
  // list of one. None at all: create and claim the first one the same way —
  // a brand new queue has no till to pick between either. `busy` guards
  // against re-firing while a claim is in flight. Never auto-triggers a
  // takeover — that always asks first.
  useEffect(() => {
    if (!autoPick || stationId || !stations || busy) return;
    if (stations.length === 1) {
      const only = stations[0];
      if (only && !busyElsewhereWithCustomer(only)) onPick(only.id, only.label);
      return;
    }
    if (stations.length === 0) void claim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPick, stationId, stations, busy, onPick, queueId]);

  if (stationId) return null;

  async function claim(existingId?: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await claimStation({
        shopId,
        queueId,
        deviceId: deviceId(),
        ...(existingId ? { stationId: existingId } : {}),
      });
      onPick(result.stationId, result.label);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function takeover(s: Station & WithId) {
    setBusy(true);
    setError(null);
    try {
      if (s.queueId) {
        await callNext({
          shopId,
          queueId: s.queueId,
          stationId: s.id,
          finishOnly: true,
        });
      }
      const result = await claimStation({
        shopId,
        queueId,
        stationId: s.id,
        deviceId: deviceId(),
      });
      setConfirmTakeover(null);
      onPick(result.stationId, result.label);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string, force: boolean) {
    setBusy(true);
    setError(null);
    try {
      await deleteStation({ shopId, stationId: id, deviceId: deviceId(), force });
      setConfirmDelete(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="panel">
      <h1>{t('shop.stationPicker.title')}</h1>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <div className="stack">
        {stations?.map((s) => {
          const name = tillLabel(s.label, locale);
          // Only a till nobody is using can go; the server checks it again.
          const deletable = !s.serving && !s.currentTicketId;
          // Open on another device: still deletable — a closed device keeps
          // its hold, and a till must never get stuck — but only once someone
          // has read that it is, since that device then loses its till.
          const heldElsewhere = Boolean(s.activeDeviceId) && s.activeDeviceId !== deviceId();
          if (confirmTakeover === s.id) {
            return (
              <div key={s.id} className="till-row till-confirm" role="group">
                <span>{t('shop.stationPicker.confirmTakeover', { name })}</span>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => void takeover(s)}
                >
                  {t('shop.stationPicker.takeover')}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setConfirmTakeover(null)}
                >
                  {t('common.cancel')}
                </button>
              </div>
            );
          }
          if (confirmDelete === s.id) {
            return (
              <div key={s.id} className="till-row till-confirm" role="group">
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
                  disabled={busy}
                  onClick={() => void remove(s.id, heldElsewhere)}
                >
                  {t(heldElsewhere ? 'shop.stationPicker.deleteAnyway' : 'shop.stationPicker.delete')}
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setConfirmDelete(null)}>
                  {t('common.cancel')}
                </button>
              </div>
            );
          }
          return (
            <div key={s.id} className="till-row">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  busyElsewhereWithCustomer(s) ? setConfirmTakeover(s.id) : void claim(s.id)
                }
              >
                {name}
              </button>
              {deletable && (
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  aria-label={t('shop.stationPicker.deleteNamed', { name })}
                  onClick={() => setConfirmDelete(s.id)}
                >
                  {t('shop.stationPicker.delete')}
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void claim()}
        >
          {stations?.length
            ? t('shop.stationPicker.openAnother')
            : t('shop.stationPicker.openFirst')}
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
