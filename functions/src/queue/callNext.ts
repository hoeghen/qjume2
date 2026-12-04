import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import {
  FieldValue,
  type Firestore,
  type QueryDocumentSnapshot,
  type Transaction,
} from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { EMAIL_SECRETS } from '../lib/secrets.js';
import { assertServeAccessInTransaction } from '../lib/access.js';
import { placesToMoveBack } from '../../../src/lib/queue/penalties.js';
import { foldSample, isUsableSample } from '../../../src/lib/queue/serviceTime.js';
import { staffedTills } from '../../../src/lib/queue/waitTime.js';
import { channelsFromEnv, sweepMilestones } from '../notifications/dispatch.js';
import { freeServicesRemaining } from '../../../src/lib/freeServices.js';
import { syncFreeServicesFlag } from '../lib/freeServices.js';
import {
  notifyBumped,
  notifyCalled,
  notifyRemoved,
} from '../notifications/events.js';
import { baseUrl } from '../lib/config.js';
import type { Channels } from '../notifications/channels.js';
import {
  positionAtBack,
  positionBetween,
  reindexedPositions,
} from '../../../src/lib/queue/positions.js';
import {
  NO_SHOW_REMOVAL_THRESHOLD,
  type Queue,
  type Shop,
  type Station,
  type Ticket,
} from '../../../src/types/index.js';

/** What happened to the customer currently being served at this station. */
export type CurrentOutcome = 'served' | 'noShow';

export interface CallNextRequest {
  shopId: string;
  queueId: string;
  stationId: string;
  /** Defaults to `served`. */
  outcome?: CurrentOutcome;
  /**
   * Resolve the current customer without calling anyone else. Used when
   * staff leave a till mid-service ("Change station"): the customer is
   * finished and counted, and nobody is called to a till nobody stands at.
   */
  finishOnly?: boolean;
}

export interface CallNextResult {
  /** The ticket now being served, or null when nobody was waiting. */
  ticketId: string | null;
  displayName: string | null;
  /** How the previous ticket was resolved, if there was one. */
  resolved: {
    ticketId: string;
    outcome: CurrentOutcome;
    /** Set on a no-show: whether the third strike removed them outright. */
    removed: boolean;
    noShowCount: number;
  } | null;
}

/** Enough of the head of the queue to apply the widest penalty and still call someone. */
const HEAD_LIMIT = 10;

interface WaitingTicket {
  id: string;
  position: number;
  number: number;
  displayName: string;
}

function toWaiting(doc: QueryDocumentSnapshot): WaitingTicket {
  const data = doc.data() as Ticket;
  return {
    id: doc.id,
    position: data.position,
    number: data.number,
    displayName: data.displayName,
  };
}

/**
 * Resolve the ticket currently at this station and assign the next waiting one.
 *
 * The whole read-modify-write runs in a single Firestore transaction, so two
 * staff tapping Next simultaneously get two different customers: both
 * transactions read the same candidate ticket, the first to commit wins, and
 * the second re-reads and takes the following one. There is deliberately no
 * client-side debounce or artificial delay anywhere near this — if one seemed
 * necessary, the transaction would be wrong. See CLAUDE.md invariant 2.
 *
 * Separated from the callable wrapper so tests can drive the transaction
 * directly, including running two of them at once.
 */
/**
 * Contention can leave the SDK holding a transaction handle the server has
 * already closed. It is thrown before anything commits, so the queue has not
 * moved — but the raw message means nothing to someone behind a till.
 */
function isTransientTransactionError(error: unknown): boolean {
  return /Transaction is invalid or closed/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

export async function performCallNext(
  firestore: Firestore,
  callerUid: string,
  input: CallNextRequest,
  /** Overridden by tests so nothing is actually sent. */
  channels: Channels = channelsFromEnv(),
): Promise<CallNextResult> {
  const { shopId, queueId, stationId, outcome = 'served', finishOnly = false } = input;

  if (!shopId || !queueId || !stationId) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'shopId, queueId and stationId are required.',
    );
  }

  const shopRef = firestore.doc(`shops/${shopId}`);
  const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);
  const stationsRef = shopRef.collection('stations');
  const stationRef = stationsRef.doc(stationId);
  const ticketsRef = queueRef.collection('tickets');
  const waitingQuery = ticketsRef.where('state', '==', 'waiting');

  interface TransactionResult extends CallNextResult {
    /** Internal: drives the post-commit notices, not part of the API. */
    bumped: {
      ticketId: string;
      displayName: string;
      removed: boolean;
      noShowCount: number;
    } | null;
    /** Carried out rather than read from an outer variable, which TypeScript
     *  cannot see being assigned inside the transaction body. */
    queue: Queue;
    /** True when this service used the shop's last free one. */
    usedLastFree: boolean;
  }

  let result: TransactionResult;
  try {
    result = await firestore.runTransaction<TransactionResult>(
      async (tx: Transaction) => {
      // ================= reads =================
      // Firestore requires every read to precede every write in a transaction,
      // so all branching data is gathered up front.
      const [shopSnap, queueSnap, stationSnap] = await Promise.all([
        tx.get(shopRef),
        tx.get(queueRef),
        tx.get(stationRef),
      ]);

      const shop = shopSnap.data() as Shop | undefined;
      if (!shop) throw fail('not-found', 'shop-not-found', 'Shop not found.');
      // Uses the shop this transaction has already read, rather than fetching
      // it again — one fewer round-trip on every tap of Next.
      await assertServeAccessInTransaction(
        tx,
        firestore,
        shopId,
        shop,
        callerUid,
      );

      const queue = queueSnap.data() as Queue | undefined;
      if (!queue) throw fail('not-found', 'queue-not-found', 'Queue not found.');

      const station = stationSnap.data() as Station | undefined;
      if (!station) {
        throw fail('not-found', 'station-not-found', 'Station not found.');
      }
      if (station.queueId !== queueId) {
        throw fail(
          'failed-precondition',
          'station-reassigned',
          'This till is no longer paired with this queue.',
        );
      }

      const currentSnap = station.currentTicketId
        ? await tx.get(ticketsRef.doc(station.currentTicketId))
        : null;
      const current =
        currentSnap?.exists === true ? (currentSnap.data() as Ticket) : null;

      const head = (
        await tx.get(waitingQuery.orderBy('position').limit(HEAD_LIMIT))
      ).docs.map(toWaiting);

      const isPenalty =
        current !== null &&
        outcome === 'noShow' &&
        current.noShowCount + 1 < NO_SHOW_REMOVAL_THRESHOLD;

      const places = isPenalty ? placesToMoveBack(queue.noShowPenalty) : 0;

      const placement =
        isPenalty && current
          ? placeAfter(head, places, current.position, queue.lastPosition)
          : null;

      // Splitting the interval can fail only at double precision, which needs
      // roughly sixty penalties landing between the same two neighbours. Rare,
      // but it must not emit a duplicate position, so fall back to a reindex.
      const fullWaiting =
        placement?.kind === 'reindex'
          ? (await tx.get(waitingQuery.orderBy('position'))).docs.map(toWaiting)
          : [];

      // ================= writes =================
      let resolved: CallNextResult['resolved'] = null;
      let penalisedId: string | null = null;
      let penalisedPosition: number | null = null;
      let observed: { averageSeconds: number; sampleCount: number } | null = null;
      let servedOne = false;

      if (current !== null && currentSnap !== null) {
        const currentId = currentSnap.id;

        if (outcome === 'served') {
          tx.update(currentSnap.ref, { state: 'served', station: null });
          // The free-services counter: one per customer marked served, in
          // the same transaction so two taps can never count once. Counted
          // on every plan — a subscription only stops it mattering.
          tx.update(shopRef, { servicesUsed: FieldValue.increment(1) });
          servedOne = true;
          resolved = {
            ticketId: currentId,
            outcome: 'served',
            removed: false,
            noShowCount: current.noShowCount,
          };

          // How long this customer actually took, folded into the queue's
          // average. Only completions count — a no-show resolves in seconds and
          // would drag the estimate down for everyone behind them (PRD 9.5).
          if (current.calledAt !== null) {
            const sample = (Date.now() - current.calledAt) / 1000;
            if (isUsableSample(sample)) {
              observed = foldSample(
                {
                  averageSeconds:
                    queue.observedServiceTimeSeconds ?? queue.avgServiceTimeSeconds,
                  sampleCount: queue.servedSampleCount,
              },
              sample,
            );
          }
        }
      } else {
        const noShowCount = current.noShowCount + 1;
        // Three strikes removes the ticket outright, per ticket per queue.
        const removed = noShowCount >= NO_SHOW_REMOVAL_THRESHOLD;

        if (removed) {
          tx.update(currentSnap.ref, {
            state: 'removed',
            noShowCount,
            station: null,
          });
        } else {
          penalisedId = currentId;
          let position: number;

          if (placement?.kind === 'reindex') {
            const positions = reindexedPositions(fullWaiting.length);
            fullWaiting.forEach((t, i) => {
              tx.update(ticketsRef.doc(t.id), {
                position: positions[i] as number,
              });
            });
            position = placeInReindexed(positions, places);
          } else {
            position = placement?.position ?? current.position;
          }

          penalisedPosition = position;
          tx.update(currentSnap.ref, {
            state: 'waiting',
            noShowCount,
            station: null,
            position,
          });
        }

        resolved = {
          ticketId: currentId,
          outcome: 'noShow',
          removed,
          noShowCount,
        };
      }
    }

    // A ticket just sent back must not be handed straight back to the same
    // station, even when it is still the lowest waiting position.
    const next = finishOnly
      ? null
      : ((placement?.kind === 'reindex' ? fullWaiting : head).find(
          (t) => t.id !== penalisedId,
        ) ?? null);

    if (next) {
      tx.update(ticketsRef.doc(next.id), {
        state: 'serving',
        station: stationId,
        calledAt: Date.now(),
      });
    }

    tx.update(stationRef, { currentTicketId: next?.id ?? null });

    // waitingCount is denormalised onto the queue for list and map views: the
    // called ticket leaves the waiting set, a penalised one rejoins it.
    const waitingDelta = (next ? -1 : 0) + (penalisedId !== null ? 1 : 0);
    const queueUpdate: Record<string, unknown> = {
      // Observed service times feed the wait estimate (PRD 9.5). Writing it on
      // every call also serialises concurrent taps on the same queue.
      lastServedAt: Date.now(),
    };
    if (penalisedPosition !== null && penalisedPosition > queue.lastPosition) {
      queueUpdate['lastPosition'] = penalisedPosition;
    }
    if (waitingDelta !== 0) {
      queueUpdate['waitingCount'] = FieldValue.increment(waitingDelta);
    }
    if (next) queueUpdate['currentNumber'] = next.number;
    if (observed) {
      queueUpdate['observedServiceTimeSeconds'] = observed.averageSeconds;
      queueUpdate['servedSampleCount'] = observed.sampleCount;
    }
    tx.update(queueRef, queueUpdate);

    return {
      ticketId: next?.id ?? null,
      displayName: next?.displayName ?? null,
      resolved,
      bumped:
        resolved?.outcome === 'noShow'
          ? {
              ticketId: resolved.ticketId,
              displayName: current?.displayName ?? '',
              removed: resolved.removed,
              noShowCount: resolved.noShowCount,
            }
          : null,
      queue,
      usedLastFree:
        servedOne &&
        shop.plan !== 'paid' &&
        freeServicesRemaining(shop) === 1,
      };
    },
    );
  } catch (error) {
    if (isTransientTransactionError(error)) {
      // Deliberately not retried here. The error is raised before a commit,
      // so nothing has advanced — but proving that for every path is harder
      // than asking for the tap again, and calling the same customer twice is
      // a worse failure than a repeated tap.
      throw fail(
        'unavailable',
        'contended',
        'That did not go through. Tap Next again.',
      );
    }
    throw error;
  }

  // Out of free services: take the shop's queues out of discovery. Staff go
  // on serving whoever is already waiting; joinQueue refuses new joiners on
  // the live count regardless of whether this lands.
  if (result.usedLastFree) {
    await syncFreeServicesFlag(firestore, shopId).catch((error: unknown) =>
      logger.warn('Free-services flag sync failed', { shopId, reason: String(error) }),
    );
  }

  // Everything below runs only once the transaction has committed. A
  // transaction body can be retried, and a retried send is a duplicate alert.
  const stationDocs = (await stationsRef.where('queueId', '==', queueId).get()).docs;
  const stations = stationDocs.map((d) => d.data() as Station);
  // A till's label is shown whenever the queue has more than one at all; the
  // wait divides only by the tills serving now (`src/lib/queue/waitTime.ts`).
  const manyTills = stations.length > 1;
  const tills = staffedTills(stations);
  const shopName = result.queue.shopName;

  logger.info('callNext advanced', {
    shopId,
    queueId,
    stationId,
    called: result.ticketId,
    resolved: result.resolved,
    bumped: result.bumped
      ? {
          ticketId: result.bumped.ticketId,
          removed: result.bumped.removed,
          noShowCount: result.bumped.noShowCount,
        }
      : null,
    tills,
  });

  try {
    // First, and before any milestone: of everything this advance can send,
    // "it's your turn" is the one that must not wait behind the others.
    if (result.ticketId && result.displayName !== null) {
      const tillLabel =
        manyTills
          ? ((stationDocs.find((d) => d.id === stationId)?.data() as
              | Station
              | undefined)?.label ?? null)
          : null;
      await notifyCalled(
        firestore,
        { shopId, queueId, ticketId: result.ticketId },
        result.displayName,
        shopName,
        tillLabel,
        baseUrl(),
        channels,
      );
    }

    if (result.bumped) {
      const target = {
        shopId,
        queueId,
        ticketId: result.bumped.ticketId,
      };
      if (result.bumped.removed) {
        await notifyRemoved(
          firestore,
          target,
          result.bumped.displayName,
          shopName,
          baseUrl(),
          channels,
          'noShows',
        );
      } else {
        await notifyBumped(
          firestore,
          target,
          result.bumped.displayName,
          shopName,
          baseUrl(),
          channels,
          NO_SHOW_REMOVAL_THRESHOLD - result.bumped.noShowCount,
        );
      }
    }

    await sweepMilestones(firestore, {
      shopId,
      queueId,
      queue: result.queue,
      tills,
      baseUrl: baseUrl(),
      channels,
    });
  } catch (error) {
    // Notifications are an enhancement. The queue has already advanced, and
    // the live position screen is correct whether or not these land.
    logger.warn('Notification dispatch failed after advancing the queue', {
      shopId,
      queueId,
      reason: String(error),
    });
  }

  return {
    ticketId: result.ticketId,
    displayName: result.displayName,
    resolved: result.resolved,
  };
}

export const callNext = onCall<CallNextRequest, Promise<CallNextResult>>(
  { secrets: EMAIL_SECRETS },
  (request: CallableRequest<CallNextRequest>) =>
    performCallNext(db, requireCaller(request).uid, request.data),
);

type Placement =
  | { kind: 'at'; position: number }
  | { kind: 'reindex'; position?: undefined };

/**
 * Where a penalised ticket lands: behind `places` of those waiting, or behind
 * everyone when the queue is shorter than the penalty. With nobody else
 * waiting the penalty has no one to move them behind, so they keep their place.
 */
function placeAfter(
  head: WaitingTicket[],
  places: number,
  currentPosition: number,
  lastPosition: number,
): Placement {
  if (head.length === 0) return { kind: 'at', position: currentPosition };

  // Behind everyone waiting, taken from the queue's monotonic counter rather
  // than the head, which may not reach the back of a long queue.
  if (places >= head.length) {
    return { kind: 'at', position: positionAtBack(lastPosition) };
  }

  const before = (head[places - 1] as WaitingTicket).position;
  const after = (head[places] as WaitingTicket).position;
  const mid = positionBetween(before, after);
  return mid === null ? { kind: 'reindex' } : { kind: 'at', position: mid };
}

/** Slot the penalised ticket into a freshly reindexed waiting list. */
function placeInReindexed(positions: number[], places: number): number {
  if (positions.length === 0) return reindexedPositions(1)[0] as number;
  const idx = Math.min(places, positions.length) - 1;
  const before = positions[idx] as number;
  const after = positions[idx + 1];
  return after === undefined
    ? positionAtBack(before)
    : (positionBetween(before, after) as number);
}
