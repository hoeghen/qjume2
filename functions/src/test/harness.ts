import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  TICKET_CONTACT_DOC,
  type Queue,
  type Shop,
  type Station,
  type TicketContact,
} from '../../../src/types/index.js';

export const PROJECT_ID = 'qjume-local';
export const OWNER_UID = 'owner-uid';

if (getApps().length === 0) initializeApp({ projectId: PROJECT_ID });

export const testDb: Firestore = getFirestore();

/** Wipe the emulator between tests via its own admin endpoint. */
export async function clearFirestore(): Promise<void> {
  const host = process.env['FIRESTORE_EMULATOR_HOST'];
  const res = await fetch(
    `http://${host}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw new Error(`clearFirestore failed: ${res.status}`);
}

export function makeShop(overrides: Partial<Shop> = {}): Shop {
  return {
    name: 'Test Shop',
    ownerUid: OWNER_UID,
    plan: 'paid',
    exclusiveQueues: false,
    suspended: false,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    address: '1 Test Street',
    lat: null,
    lng: null,
    geohash: null,
    ...overrides,
  };
}

export function makeQueue(overrides: Partial<Queue> = {}): Queue {
  return {
    name: 'Test Queue',
    shopName: 'Test Shop',
    shopSuspended: false,
    description: null,
    category: 'other',
    maxSize: 1000,
    address: '1 Test Street',
    lat: null,
    lng: null,
    geohash: null,
    avgServiceTimeSeconds: 300,
    noShowPenalty: 'back',
    status: 'open',
    blockOnline: false,
    schedule: null,
    currentNumber: 0,
    lastIssuedNumber: 0,
    lastPosition: 0,
    lastServedAt: null,
    observedServiceTimeSeconds: null,
    servedSampleCount: 0,
    waitingCount: 0,
    ...overrides,
  };
}

export function makeStation(overrides: Partial<Station> = {}): Station {
  return {
    label: 'Till 1',
    queueId: null,
    activeStaffUid: OWNER_UID,
    currentTicketId: null,
    serving: false,
    ...overrides,
  };
}

/** Stations are shop-level now; `fx.queueId` is only this fixture's own queue. */
export async function getStation(
  fx: Fixture,
  stationId: string,
): Promise<Station> {
  const snap = await testDb.doc(`shops/${fx.shopId}/stations/${stationId}`).get();
  return snap.data() as Station;
}

export interface Fixture {
  shopId: string;
  queueId: string;
}

export async function seedQueue(
  shop: Partial<Shop> = {},
  queue: Partial<Queue> = {},
): Promise<Fixture> {
  const shopRef = testDb.collection('shops').doc();
  await shopRef.set(makeShop(shop));
  const queueRef = shopRef.collection('queues').doc();
  await queueRef.set(makeQueue(queue));
  return { shopId: shopRef.id, queueId: queueRef.id };
}

/** Defaults the till to this fixture's own queue; pass `queueId` to override. */
export async function seedStation(
  fx: Fixture,
  label: string,
  overrides: Partial<Station> = {},
): Promise<string> {
  const ref = testDb.doc(`shops/${fx.shopId}`).collection('stations').doc();
  await ref.set(makeStation({ label, queueId: fx.queueId, ...overrides }));
  return ref.id;
}

/** Display names of the waiting tickets, in serving order. */
export async function waitingOrder(fx: Fixture): Promise<string[]> {
  const snap = await testDb
    .doc(`shops/${fx.shopId}/queues/${fx.queueId}`)
    .collection('tickets')
    .where('state', '==', 'waiting')
    .orderBy('position')
    .get();
  return snap.docs.map((d) => d.data()['displayName'] as string);
}

export async function getQueue(fx: Fixture): Promise<Queue> {
  const snap = await testDb
    .doc(`shops/${fx.shopId}/queues/${fx.queueId}`)
    .get();
  return snap.data() as Queue;
}

/** The private half of a ticket: contact details and the resume code hash. */
export async function ticketContact(
  fx: Fixture,
  ticketId: string,
): Promise<TicketContact> {
  const snap = await testDb
    .doc(
      `shops/${fx.shopId}/queues/${fx.queueId}/tickets/${ticketId}` +
        `/private/${TICKET_CONTACT_DOC}`,
    )
    .get();
  return snap.data() as TicketContact;
}
