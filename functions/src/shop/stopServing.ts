import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { type Firestore, type Transaction } from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { requireServeAccess } from '../lib/access.js';
import { nextStatusForServing } from '../../../src/lib/queue/presence.js';
import type { Queue, Station } from '../../../src/types/index.js';

export interface StopServingRequest {
  shopId: string;
  queueId: string;
  stationId: string;
}

/**
 * Mark a station as no longer serving.
 *
 * The queue only goes `unavailable` once every station has stopped — one
 * till closing for a break must not turn away customers a second, still-open
 * till could serve. See `startServing` for why this is explicit rather than
 * tied to the tab or connection.
 */
export async function performStopServing(
  firestore: Firestore,
  callerUid: string,
  input: StopServingRequest,
): Promise<void> {
  const { shopId, queueId, stationId } = input;
  if (!shopId || !queueId || !stationId) {
    throw fail(
      'invalid-argument',
      'station-not-found',
      'shopId, queueId and stationId are required.',
    );
  }

  await requireServeAccess(firestore, shopId, callerUid);

  const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);
  const stationsRef = firestore.doc(`shops/${shopId}`).collection('stations');
  const stationRef = stationsRef.doc(stationId);

  await firestore.runTransaction(async (tx: Transaction) => {
    const [queueSnap, stationDoc, stationsSnap] = await Promise.all([
      tx.get(queueRef),
      tx.get(stationRef),
      tx.get(stationsRef.where('queueId', '==', queueId)),
    ]);

    const queue = queueSnap.data() as Queue | undefined;
    if (!queue) throw fail('not-found', 'queue-not-found', 'Queue not found.');

    const station = stationDoc.data() as Station | undefined;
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

    tx.update(stationRef, { serving: false });

    const stillServingCount = stationsSnap.docs.filter(
      (d) => d.id !== stationId && (d.data() as Station).serving,
    ).length;
    // The wait estimate's divisor (`src/lib/queue/waitTime.ts`).
    const queueUpdate: Record<string, unknown> = {
      servingStations: stillServingCount,
    };
    const next = nextStatusForServing(queue.status, stillServingCount > 0);
    if (next) queueUpdate['status'] = next;
    tx.update(queueRef, queueUpdate);
  });
}

export const stopServing = onCall<StopServingRequest, Promise<void>>(
  (request: CallableRequest<StopServingRequest>) =>
    performStopServing(db, requireCaller(request).uid, request.data),
);
