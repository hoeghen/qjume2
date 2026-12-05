import { useEffect, useRef, useState } from 'react';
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
import { Spinner } from '../../../components/Spinner.js';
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
  // Which specific button is mid-request, so the spinner lands on the one
  // actually clicked rather than every disabled button at once.
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const busy = activeAction !== null;
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmTakeover, setConfirmTakeover] = useState<string | null>(null);

  // Paired to a different queue, with a customer there right now: claiming
  // it here would orphan that customer, so it needs the takeover
  // confirmation instead of a plain claim. Idle or between customers on the
  // other queue, it claims directly — the server reassigns it in one step.
  const busyElsewhereWithCustomer = (s: Station & WithId) =>
    s.queueId !== queueId && s.currentTicketId != null;

  // The create-first-till call is tried automatically exactly once per
  // mount — without this, a failure would flip `busy` back to false, which
  // would retrigger the very same effect below and silently retry forever.
  const autoClaimAttempted = useRef(false);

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
    if (stations.length === 0 && !autoClaimAttempted.current) {
      autoClaimAttempted.current = true;
      void claim();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPick, stationId, stations, busy, onPick, queueId]);

  if (stationId) return null;

  // Nothing to actually choose, and it is about to resolve itself above —
  // showing the full "which till?" screen (with its "Open the first"
  // button) for the one frame before that happens would be a flash on
  // every brand new queue's very first visit. A failed attempt falls
  // through to the real picker below instead of spinning forever.
  const soleStation = stations?.length === 1 ? stations[0] : undefined;
  const resolvingItself =
    autoPick &&
    !notice &&
    !error &&
    (!stations ||
      stations.length === 0 ||
      (soleStation !== undefined && !busyElsewhereWithCustomer(soleStation)));
  if (resolvingItself) {
    return (
      <main className="panel">
        <p className="loading-row">
          <Spinner /> {t('common.loading')}
        </p>
      </main>
    );
  }

  async function claim(existingId?: string) {
    setActiveAction(`claim:${existingId ?? 'new'}`);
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
      setActiveAction(null);
    }
  }

  async function takeover(s: Station & WithId) {
    setActiveAction(`takeover:${s.id}`);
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
      setActiveAction(null);
    }
  }

  async function remove(id: string, force: boolean) {
    setActiveAction(`delete:${id}`);
    setError(null);
    try {
      await deleteStation({ shopId, stationId: id, deviceId: deviceId(), force });
      setConfirmDelete(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setActiveAction(null);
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
                  {activeAction === `takeover:${s.id}` && <Spinner />}{' '}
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
                  {activeAction === `delete:${s.id}` && <Spinner />}{' '}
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
                {activeAction === `claim:${s.id}` && <Spinner />} {name}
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
          {activeAction === 'claim:new' && <Spinner />}{' '}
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
