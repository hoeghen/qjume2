import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import {
  FieldValue,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { requireServeAccess } from '../lib/access.js';
import { generateResumeCode, hashResumeCode } from './resumeCode.js';
import { contactRef } from './tickets.js';
import { nextPosition } from '../../../src/lib/queue/positions.js';
import { takesNewCustomers } from '../../../src/lib/freeServices.js';
import {
  type Queue,
  type Shop,
  type Ticket,
  type TicketContact,
} from '../../../src/types/index.js';

export interface AddWalkInRequest {
  shopId: string;
  queueId: string;
  displayName: string;
}

export interface AddWalkInResult {
  ticketId: string;
  number: number;
  /** Written down or read out; the customer has no device to show it on. */
  resumeCode: string;
}

/**
 * The owner adding someone who has no smartphone (PRD 4.4). They take the same
 * place in the same queue as everyone else — no separate walk-in line, and no
 * preferential treatment. The in-shop monitor is their notification channel.
 *
 * Permitted while the queue is draining, unlike `joinQueue`. See the decisions
 * section of CLAUDE.md.
 */
export async function performAddWalkIn(
  firestore: Firestore,
  callerUid: string,
  input: AddWalkInRequest,
): Promise<AddWalkInResult> {
  const { shopId, queueId } = input;
  const displayName = input.displayName?.trim();
  if (!shopId || !queueId || !displayName) {
    throw fail(
      'invalid-argument',
      'queue-not-found',
      'shopId, queueId and displayName are required.',
    );
  }

  const shopRef = firestore.doc(`shops/${shopId}`);
  const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);
  const ticketRef = queueRef.collection('tickets').doc();
  // Working the counter, so staff on a paid shop may do this too.
  await requireServeAccess(firestore, shopId, callerUid);

  const resumeCode = generateResumeCode();

  const { number } = await firestore.runTransaction(async (tx: Transaction) => {
    const [shopSnap, queueSnap] = await Promise.all([
      tx.get(shopRef),
      tx.get(queueRef),
    ]);

    const shop = shopSnap.data() as Shop | undefined;
    if (!shop) throw fail('not-found', 'shop-not-found', 'Shop not found.');

    const queue = queueSnap.data() as Queue | undefined;
    if (!queue) throw fail('not-found', 'queue-not-found', 'Queue not found.');

    // Deliberately no `blockOnline` check here: that toggle stops only
    // self-service joining (the app, the monitor's scan code). Adding a
    // walk-in is a staff judgement call, made in the moment, person by
    // person — it is never gated by anything but the queue being open at all.
    if (queue.status !== 'open') {
      throw fail(
        'failed-precondition',
        'queue-not-accepting',
        'This queue is not accepting new joiners.',
      );
    }
    if (queue.waitingCount >= queue.maxSize) {
      throw fail('resource-exhausted', 'queue-full', 'This queue is full.');
    }
    // A walk-in is a new customer too. Staff keep serving whoever is already
    // waiting, but adding anyone needs free services left or a subscription.
    if (!takesNewCustomers(shop)) {
      throw fail(
        'failed-precondition',
        'free-services-used-up',
        'Your free services are used up. Start a subscription to add new customers.',
      );
    }

    const issuedNumber = queue.lastIssuedNumber + 1;
    const position = nextPosition(queue.lastPosition);

    const ticket: Ticket = {
      displayName,
      number: issuedNumber,
      position,
      state: 'waiting',
      noShowCount: 0,
      station: null,
      joinedAt: Date.now(),
      calledAt: null,
      // Nobody holds this ticket on a device, so there is no account to key it
      // to. The resume code is what lets them claim it later if it turns out
      // they do have a phone after all.
      holderKey: null,
    };

    const contact: TicketContact = {
      customerUid: null,
      anonymousId: null,
      resumeCodeHash: hashResumeCode(queueId, resumeCode),
      resumeCode,
      email: null,
      phone: null,
      fcmTokens: [],
      dispatchedPositions: [],
    };

    tx.set(ticketRef, ticket);
    tx.set(contactRef(firestore, shopId, queueId, ticketRef.id), contact);
    tx.update(queueRef, {
      lastIssuedNumber: issuedNumber,
      lastPosition: position,
      waitingCount: FieldValue.increment(1),
    });

    return { number: issuedNumber };
  });

  return { ticketId: ticketRef.id, number, resumeCode };
}

export const addWalkIn = onCall<AddWalkInRequest, Promise<AddWalkInResult>>(
  (request: CallableRequest<AddWalkInRequest>) =>
    performAddWalkIn(db, requireCaller(request).uid, request.data),
);
