import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { type Firestore, type Transaction } from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import {
  QUEUE_CATEGORIES,
  type NoShowPenalty,
  type Queue,
  type QueueCategory,
  type QueueSchedule,
  type Shop,
} from '../../../src/types/index.js';

export interface UpdateQueueRequest {
  shopId: string;
  queueId: string;
  name: string;
  category: QueueCategory;
  maxSize: number;
  avgServiceTimeSeconds: number;
  noShowPenalty: NoShowPenalty;
  schedule?: QueueSchedule | null;
  description?: string | null;
}

export type UpdateQueueResult = Record<string, never>;

const PENALTIES: NoShowPenalty[] = ['back', 'back3', 'back5'];

/**
 * The validated write, shared by the owner's `updateQueue` and the platform
 * admin's `adminUpdateQueue`.
 *
 * `authorize` is the only difference between the two callers: the owner path
 * checks `shop.ownerUid`, the admin path has already been authorized by
 * `requirePlatformAdmin` and does nothing here. Everything else — field
 * validation, the transaction — must not answer that question twice in two
 * places that could drift.
 */
async function applyQueueUpdate(
  firestore: Firestore,
  input: UpdateQueueRequest,
  authorize: (shop: Shop) => void,
): Promise<{ before: Queue; result: UpdateQueueResult }> {
  const { shopId, queueId, category, maxSize, avgServiceTimeSeconds } = input;
  const name = input.name?.trim() ?? '';

  if (!shopId || !queueId) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'shopId and queueId are required.',
    );
  }
  if (!QUEUE_CATEGORIES.includes(category)) {
    throw fail('invalid-argument', 'queue-not-found', 'Unknown category.');
  }
  if (!PENALTIES.includes(input.noShowPenalty)) {
    throw fail('invalid-argument', 'queue-not-found', 'Unknown no-show penalty.');
  }
  if (!Number.isInteger(maxSize) || maxSize < 1) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'Maximum queue size must be a positive whole number.',
    );
  }
  if (!Number.isFinite(avgServiceTimeSeconds) || avgServiceTimeSeconds <= 0) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'Average service time must be greater than zero.',
    );
  }

  const shopRef = firestore.doc(`shops/${shopId}`);
  const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);

  const [shopSnap, queueSnap] = await Promise.all([
    shopRef.get(),
    queueRef.get(),
  ]);
  const shop = shopSnap.data() as Shop | undefined;
  if (!shop) throw fail('not-found', 'shop-not-found', 'Shop not found.');
  authorize(shop);

  const existing = queueSnap.data() as Queue | undefined;
  if (!existing) {
    throw fail('not-found', 'queue-not-found', 'Queue not found.');
  }

  await firestore.runTransaction(async (tx: Transaction) => {
    const fresh = await tx.get(queueRef);
    if (!fresh.exists) {
      throw fail('not-found', 'queue-not-found', 'Queue not found.');
    }

    if (!name) {
      // A name only tells two queues apart, so it is only required once
      // there is a sibling to tell apart from. limit(2) is enough to know
      // whether any queue besides this one exists without reading the
      // whole collection.
      const siblings = await tx.get(
        queueRef.parent.limit(2),
      );
      const hasSibling = siblings.docs.some((doc) => doc.id !== queueId);
      if (hasSibling) {
        throw fail(
          'invalid-argument',
          'queue-not-found',
          'Queue name is required once a shop has more than one queue.',
        );
      }
    }

    const update: Record<string, unknown> = {
      name,
      category,
      maxSize,
      avgServiceTimeSeconds,
      noShowPenalty: input.noShowPenalty,
      schedule: input.schedule ?? null,
      description: input.description?.trim() || null,
    };

    // A new service time from the owner is a fresh starting point: forget
    // what was learned, or the learned figure would go on overriding it
    // (CLAUDE.md decision 18). Re-saving the same figure leaves it alone.
    const before = fresh.data() as Queue;
    if (before.avgServiceTimeSeconds !== avgServiceTimeSeconds) {
      update['observedServiceTimeSeconds'] = null;
      update['servedSampleCount'] = 0;
    }

    tx.update(queueRef, update);
  });

  return {
    before: existing,
    result: {},
  };
}

/**
 * Edit a queue's settings.
 *
 * Server-side so the owner-only check and the free-tier name rule live in
 * one place, not duplicated in the security rules and here. Address lives on
 * the shop now (`updateShopAddress`) — this never touches it. The security
 * rules let a client change only `status`/`blockOnline` directly.
 */
export async function performUpdateQueue(
  firestore: Firestore,
  callerUid: string,
  input: UpdateQueueRequest,
): Promise<UpdateQueueResult> {
  const { result } = await applyQueueUpdate(firestore, input, (shop) => {
    if (shop.ownerUid !== callerUid) {
      throw fail(
        'permission-denied',
        'not-shop-owner',
        'Only the shop owner can edit this queue.',
      );
    }
  });
  return result;
}

export { applyQueueUpdate };

export const updateQueue = onCall<UpdateQueueRequest, Promise<UpdateQueueResult>>(
  (request: CallableRequest<UpdateQueueRequest>) =>
    performUpdateQueue(db, requireCaller(request).uid, request.data),
);
