import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { queueDoc } from '../../lib/firestore/paths.js';
import { useDoc } from '../../lib/hooks/useFirestore.js';
import {
  adminUpdateQueue,
  createQueue,
  messageOf,
  updateQueue,
  type Geocoded,
} from '../../lib/functions.js';
import {
  QUEUE_CATEGORIES,
  QUEUE_DEFAULTS,
  type NoShowPenalty,
  type QueueCategory,
} from '../../types/index.js';
import { useT } from '../../lib/i18n/LanguageContext.js';
import { AddressField } from '../../components/AddressField.js';
import { DeleteQueueDialog } from './components/DeleteQueueDialog.js';
import { Spinner } from '../../components/Spinner.js';

const PENALTIES: NoShowPenalty[] = ['back', 'back3', 'back5'];

/**
 * The owner's queue settings form, and (via `admin`) the platform admin's
 * edit of any queue.
 *
 * The two differ only in which function they call and where "done" goes —
 * `adminUpdateQueue` bypasses the owner check, and there is no admin path to
 * *create* a queue at all: `createQueue` stays owner-only.
 */
export function QueueForm({
  shopId,
  admin = false,
  onDone,
  soleQueue,
  suggestedAddress,
}: {
  shopId: string;
  admin?: boolean;
  /** Where "Save" and "Cancel" go. Defaults to the owner's `/shop`. */
  onDone?: () => void;
  /**
   * Whether saving this form leaves the shop with exactly one queue — the
   * caller already has to fetch the shop's queues to know this, so it comes
   * in as a prop rather than being refetched here. A name only tells two
   * queues apart, so it is only required once there is a second one.
   */
  soleQueue: boolean;
  /**
   * A sibling queue's address, to default a *new* queue's address field to —
   * most queues at one shop share a location. Never used once editing an
   * existing queue, which already has its own address to show.
   */
  suggestedAddress?: string;
}) {
  const { t } = useT();
  const { queueId } = useParams();
  const navigate = useNavigate();
  const existing = useDoc(queueId ? queueDoc(shopId, queueId) : null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(
    null,
  );
  const [showDelete, setShowDelete] = useState(false);

  if (queueId && existing.loading) return <p className="panel">{t('common.loading')}</p>;

  const q = existing.data;
  const done = onDone ?? (() => navigate('/shop'));

  // How long "Saved" (and the geocoding outcome) stays on screen before
  // moving on — long enough to actually read, short enough that leaving
  // still feels immediate.
  const NOTICE_DELAY_MS = 1400;

  function placementNotice(geocoded: Geocoded | null): {
    text: string;
    warn: boolean;
  } {
    return geocoded
      ? { text: t('shop.queueForm.noticePlacedAt', { address: geocoded.formatted }), warn: false }
      : { text: t('shop.queueForm.noticePlacementFailed'), warn: true };
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = {
      name: String(form.get('name') ?? ''),
      address: String(form.get('address') ?? ''),
      category: String(form.get('category')) as QueueCategory,
      maxSize: Number(form.get('maxSize')),
      avgServiceTimeSeconds: Number(form.get('avgServiceMinutes')) * 60,
      noShowPenalty: String(form.get('noShowPenalty')) as NoShowPenalty,
      description: String(form.get('description') ?? '') || null,
    };

    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        if (admin && queueId) {
          const { geocoded } = await adminUpdateQueue({ shopId, queueId, ...values });
          const { text, warn } = placementNotice(geocoded);
          setNotice({ text: t('shop.queueForm.noticeSaved', { detail: text }), warn });
          setTimeout(done, NOTICE_DELAY_MS);
        } else if (queueId) {
          // Goes through a function, not a direct write: changing the address
          // has to re-geocode, or the queue would be listed where it no
          // longer is.
          const { geocoded } = await updateQueue({ shopId, queueId, ...values });
          const { text, warn } = placementNotice(geocoded);
          setNotice({ text: t('shop.queueForm.noticeSaved', { detail: text }), warn });
          setTimeout(done, NOTICE_DELAY_MS);
        } else {
          const { queueId: created, geocoded } = await createQueue({
            shopId,
            ...values,
          });
          const { text, warn } = placementNotice(geocoded);
          setNotice({ text: t('shop.queueForm.noticeCreated', { detail: text }), warn });
          setTimeout(() => navigate(`/shop/q/${created}/serve`), NOTICE_DELAY_MS);
        }
      } catch (e) {
        setError(messageOf(e));
        setBusy(false);
      }
    })();
  }

  return (
    <main className="panel">
      <h1>{queueId ? t('shop.queueForm.titleSettings') : t('shop.queueForm.titleNew')}</h1>

      <form onSubmit={onSubmit} className="stack">
        <label htmlFor="name">{t('shop.queueForm.nameLabel')}</label>
        <input id="name" name="name" defaultValue={q?.name ?? ''} required={!soleQueue} />
        {soleQueue && <p className="hint">{t('shop.queueForm.nameOptionalHint')}</p>}

        <label htmlFor="address">{t('shop.queueForm.addressLabel')}</label>
        <AddressField
          id="address"
          name="address"
          defaultValue={q?.address ?? suggestedAddress ?? ''}
          required
        />
        <p className="hint">{t('shop.queueForm.addressHint')}</p>

        <details className="advanced-settings">
          <summary>{t('shop.queueForm.advanced')}</summary>
          <div className="stack">
            <label htmlFor="category">{t('shop.queueForm.categoryLabel')}</label>
            <select
              id="category"
              name="category"
              defaultValue={q?.category ?? QUEUE_DEFAULTS.category}
            >
              {QUEUE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`categories.${c}`)}
                </option>
              ))}
            </select>

            <label htmlFor="maxSize">{t('shop.queueForm.maxSizeLabel')}</label>
            <input
              id="maxSize"
              name="maxSize"
              type="number"
              min={1}
              defaultValue={q?.maxSize ?? QUEUE_DEFAULTS.maxSize}
              required
            />

            <label htmlFor="avgServiceMinutes">{t('shop.queueForm.avgServiceLabel')}</label>
            <input
              id="avgServiceMinutes"
              name="avgServiceMinutes"
              type="number"
              min={1}
              defaultValue={(q?.avgServiceTimeSeconds ?? QUEUE_DEFAULTS.avgServiceTimeSeconds) / 60}
              required
            />
            <p className="hint">{t('shop.queueForm.avgServiceHint')}</p>

            <label htmlFor="noShowPenalty">{t('shop.queueForm.noShowLabel')}</label>
            <select
              id="noShowPenalty"
              name="noShowPenalty"
              defaultValue={q?.noShowPenalty ?? QUEUE_DEFAULTS.noShowPenalty}
            >
              {PENALTIES.map((p) => (
                <option key={p} value={p}>
                  {t(`shop.queueForm.penalty.${p}`)}
                </option>
              ))}
            </select>
            <p className="hint">{t('shop.queueForm.noShowHint')}</p>

            <label htmlFor="description">{t('shop.queueForm.descriptionLabel')}</label>
            <textarea
              id="description"
              name="description"
              rows={2}
              defaultValue={q?.description ?? ''}
            />
          </div>
        </details>

        <div className="row">
          <button type="submit" disabled={busy}>
            {busy && <Spinner />} {queueId ? t('shop.queueForm.save') : t('shop.queueForm.create')}
          </button>
          <button type="button" className="secondary" onClick={done}>
            {t('common.cancel')}
          </button>
        </div>
      </form>

      {notice && (
        <p className={`notice${notice.warn ? ' warn' : ''}`} role="status">
          {notice.text}
        </p>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {queueId && q && (
        <div className="danger-zone">
          <button
            type="button"
            className="link danger"
            disabled={busy}
            onClick={() => setShowDelete(true)}
          >
            {t('shop.deleteQueue.button')}
          </button>
        </div>
      )}

      {showDelete && queueId && q && (
        <DeleteQueueDialog
          shopId={shopId}
          queueId={queueId}
          queueName={q.name || q.shopName}
          admin={admin}
          onClose={() => setShowDelete(false)}
          onDeleted={done}
        />
      )}
    </main>
  );
}
