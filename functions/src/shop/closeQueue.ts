import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { type Firestore, type Transaction } from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { requireServeAccess } from '../lib/access.js';
import { EMAIL_SECRETS } from '../lib/secrets.js';
import { channelsFromEnv } from '../notifications/dispatch.js';
import { notifyQueueClosed } from '../notifications/events.js';
import { baseUrl } from '../lib/config.js';
import type { Channels } from '../notifications/channels.js';
import type { Queue, Shop, Ticket } from '../../../src/types/index.js';

/**
 * Close a queue outright: clears everyone still waiting and lets them know,
 * then shuts the queue. There is no non-destructive variant — staff who want
 * to stop new joiners without turning anyone away reach for `blockOnline`
 * (`setBlockOnline` / the rules' `changesOnlyBlockOnline`) instead, which
 * leaves the queue `open` and the waiting list untouched. See CLAUDE.md
 * invariant 4.
 */
export interface CloseQueueRequest {
  shopId: string;
  queueId: string;
}

export interface CloseQueueResult {
  /** How many waiting customers were turned away by a hard close. */
  clearedCount: number;
}

/** Firestore caps a transaction at 500 writes; stay well clear of it. */
const MAX_CLEARED_PER_PASS = 400;

export async function performCloseQueue(
  firestore: Firestore,
  callerUid: string,
  input: CloseQueueRequest,
  /** Overridden by tests so nothing is actually sent. */
  channels: Channels = channelsFromEnv(),
): Promise<CloseQueueResult> {
  const { shopId, queueId } = input;
  if (!shopId || !queueId) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'shopId and queueId are required.',
    );
  }

  const shopRef = firestore.doc(`shops/${shopId}`);
  const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);
  const ticketsRef = queueRef.collection('tickets');

  // Closing up is running the counter, not changing a setting.
  await requireServeAccess(firestore, shopId, callerUid);

  const result = await firestore.runTransaction(async (tx: Transaction) => {
    const [shopSnap, queueSnap] = await Promise.all([
      tx.get(shopRef),
      tx.get(queueRef),
    ]);

    const shop = shopSnap.data() as Shop | undefined;
    if (!shop) throw fail('not-found', 'shop-not-found', 'Shop not found.');
    if (!queueSnap.exists) {
      throw fail('not-found', 'queue-not-found', 'Queue not found.');
    }

    const waiting = await tx.get(
      ticketsRef
        .where('state', '==', 'waiting')
        .orderBy('position')
        .limit(MAX_CLEARED_PER_PASS),
    );

    for (const doc of waiting.docs) {
      const ticket = doc.data() as Ticket;
      if (ticket.state !== 'waiting') continue;
      // Phase 5 sends these customers a "queue closed" notification; the state
      // change is what that dispatch will key off.
      tx.update(doc.ref, { state: 'removed', station: null });
    }

    tx.update(queueRef, {
      status: 'closed',
      waitingCount: 0,
      currentNumber: 0,
    });

    return {
      clearedCount: waiting.size,
      cleared: waiting.docs.map((d) => d.id),
      shopName: (queueSnap.data() as Queue).shopName,
    };
  });

  // After the commit, never inside it: a retried transaction body would send
  // the same apology twice.
  if (result.cleared.length > 0) {
    try {
      await notifyQueueClosed(
        firestore,
        result.cleared.map((ticketId) => ({ shopId, queueId, ticketId })),
        result.shopName,
        baseUrl(),
        channels,
      );
    } catch {
      // The queue is closed either way; a failed apology must not undo it.
    }
  }

  return { clearedCount: result.clearedCount };
}

export const closeQueue = onCall<CloseQueueRequest, Promise<CloseQueueResult>>(
  { secrets: EMAIL_SECRETS },
  (request: CallableRequest<CloseQueueRequest>) =>
    performCloseQueue(db, requireCaller(request).uid, request.data),
);
