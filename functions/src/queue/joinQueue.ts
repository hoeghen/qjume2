import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import {
  FieldValue,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { generateResumeCode, hashResumeCode } from './resumeCode.js';
import { contactRef, holderKeyFor } from './tickets.js';
import { nextPosition } from '../../../src/lib/queue/positions.js';
import { takesNewCustomers } from '../../../src/lib/freeServices.js';
import { asContactLocale } from '../notifications/messages.js';
import {
  type Queue,
  type Shop,
  type Ticket,
  type TicketContact,
} from '../../../src/types/index.js';

export interface JoinQueueRequest {
  shopId: string;
  queueId: string;
  displayName: string;
  email?: string;
  phone?: string;
  /** The language the customer joined in; notifications are written in it. */
  locale?: string;
}

export interface JoinQueueResult {
  ticketId: string;
  number: number;
  /** Shown to the customer once. Only its hash is stored. */
  resumeCode: string;
}

/**
 * Issue a ticket in a queue.
 *
 * Runs in a transaction because the ticket number and position both derive from
 * the queue document: two people tapping Join at the same instant must not be
 * issued the same number.
 */
export async function performJoinQueue(
  firestore: Firestore,
  caller: { uid: string; isAnonymous: boolean },
  input: JoinQueueRequest,
): Promise<JoinQueueResult> {
  {
    const { shopId, queueId, displayName, email, phone } = input;

    const trimmedName = displayName?.trim();
    if (!shopId || !queueId || !trimmedName) {
      throw fail(
        'invalid-argument',
        'queue-not-found',
        'shopId, queueId and displayName are required.',
      );
    }

    const shopRef = firestore.doc(`shops/${shopId}`);
    const queueRef = firestore.doc(`shops/${shopId}/queues/${queueId}`);
    const ticketsRef = queueRef.collection('tickets');
    const ticketRef = ticketsRef.doc();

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

      // Checked on the live shop doc, not the denormalised copy on the
      // queue — a platform suspension refuses joiners the instant it is
      // set, with nothing for staleness to delay.
      if (shop.suspended) {
        throw fail(
          'failed-precondition',
          'queue-not-accepting',
          'This queue is not accepting new joiners.',
        );
      }

      // A free shop that has used its free services takes no new customers
      // until it subscribes or is granted more. Read off the live shop, so
      // the denormalised queue copy going stale cannot let a join through.
      // Not even a scan at the counter gets past this one.
      if (!takesNewCustomers(shop)) {
        throw fail(
          'failed-precondition',
          'free-services-used-up',
          'This shop is not taking new customers right now.',
        );
      }

      // Self-service joining — the app and the monitor's scan code alike,
      // since nobody on staff is involved in either decision. `blockOnline`
      // never affects a staff-added walk-in (`addWalkIn.ts` has no such
      // check at all); staff keep deciding those case by case.
      if (queue.status !== 'open' || queue.blockOnline) {
        throw fail(
          'failed-precondition',
          'queue-not-accepting',
          'This queue is not accepting new joiners.',
        );
      }

      // One ticket per customer per queue.
      const existing = await tx.get(
        ticketsRef
          .where('holderKey', '==', holderKeyFor(queueId, caller.uid))
          .where('state', 'in', ['waiting', 'serving'])
          .limit(1),
      );
      if (!existing.empty) {
        throw fail(
          'already-exists',
          'already-in-queue',
          'You are already in this queue.',
        );
      }

      const waitingCount = queue.waitingCount;

      if (waitingCount >= queue.maxSize) {
        throw fail('resource-exhausted', 'queue-full', 'This queue is full.');
      }


      const issuedNumber = queue.lastIssuedNumber + 1;
      // Always behind everyone waiting, including anyone a penalty just moved.
      const position = nextPosition(queue.lastPosition);

      const ticket: Ticket = {
        displayName: trimmedName,
        number: issuedNumber,
        position,
        state: 'waiting',
        noShowCount: 0,
        station: null,
        joinedAt: Date.now(),
        calledAt: null,
        holderKey: holderKeyFor(queueId, caller.uid),
      };

      // Contact details and the resume code live in a private subcollection,
      // out of reach of the public reads the monitor and position counting
      // depend on.
      const contact: TicketContact = {
        customerUid: caller.isAnonymous ? null : caller.uid,
        anonymousId: caller.isAnonymous ? caller.uid : null,
        resumeCodeHash: hashResumeCode(queueId, resumeCode),
        resumeCode,
        email: email?.trim() || null,
        phone: phone?.trim() || null,
        fcmTokens: [],
        locale: asContactLocale(input.locale),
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
}

export const joinQueue = onCall<JoinQueueRequest, Promise<JoinQueueResult>>(
  (request: CallableRequest<JoinQueueRequest>) =>
    performJoinQueue(db, requireCaller(request), request.data),
);
