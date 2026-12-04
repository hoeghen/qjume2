import { beforeEach, describe, expect, it } from 'vitest';
import { performCreateQueue } from './createQueue.js';
import { performUpdateQueue } from './updateQueue.js';
import { performDeleteQueue } from './deleteQueue.js';
import { performDeleteShop } from './deleteShop.js';
import { performClaimStation } from './claimStation.js';
import { performDeleteStation } from './deleteStation.js';
import { performReleaseStation } from './releaseStation.js';
import { performCloseQueue } from './closeQueue.js';
import { performAddWalkIn } from '../queue/addWalkIn.js';
import { performRelinkTicket } from '../queue/relinkTicket.js';
import { performJoinQueue } from '../queue/joinQueue.js';
import { hashResumeCode } from '../queue/resumeCode.js';
import {
  OWNER_UID,
  clearFirestore,
  getQueue,
  makeQueue,
  makeShop,
  seedQueue,
  seedStation,
  testDb,
  ticketContact,
  waitingOrder,
  type Fixture,
} from '../test/harness.js';
import type { Queue, Ticket } from '../../../src/types/index.js';

beforeEach(clearFirestore);

async function seedShop(plan: 'free' | 'paid' = 'paid'): Promise<string> {
  const ref = testDb.collection('shops').doc();
  await ref.set(makeShop({ plan }));
  return ref.id;
}

const settings = {
  name: 'Prescriptions',
  address: '1 Test Street',
  category: 'health-and-medical',
  maxSize: 50,
  avgServiceTimeSeconds: 300,
  noShowPenalty: 'back3',
} as const;

describe('createQueue', () => {
  it('creates a queue closed, with counters zeroed', async () => {
    const shopId = await seedShop();
    const { queueId } = await performCreateQueue(testDb, OWNER_UID, {
      shopId,
      ...settings,
    });

    const snap = await testDb.doc(`shops/${shopId}/queues/${queueId}`).get();
    const queue = snap.data() as Queue;
    // A new queue must not silently start taking joiners.
    expect(queue.status).toBe('closed');
    expect(queue.waitingCount).toBe(0);
    expect(queue.lastIssuedNumber).toBe(0);
    expect(queue.lastPosition).toBe(0);
  });

  it('lets a free shop create several queues — the free plan is the whole app', async () => {
    const shopId = await seedShop('free');
    await performCreateQueue(testDb, OWNER_UID, { shopId, ...settings });
    await expect(
      performCreateQueue(testDb, OWNER_UID, { shopId, ...settings }),
    ).resolves.toHaveProperty('queueId');
  });

  it('lets a paid shop create several queues', async () => {
    const shopId = await seedShop('paid');
    await performCreateQueue(testDb, OWNER_UID, { shopId, ...settings });
    await expect(
      performCreateQueue(testDb, OWNER_UID, { shopId, ...settings }),
    ).resolves.toHaveProperty('queueId');
  });

  it('geocodes the address at save time', async () => {
    const shopId = await seedShop();
    const { queueId, geocoded } = await performCreateQueue(testDb, OWNER_UID, {
      shopId,
      ...settings,
    });

    expect(geocoded).not.toBeNull();
    const snap = await testDb.doc(`shops/${shopId}/queues/${queueId}`).get();
    const queue = snap.data() as Queue;
    expect(queue.lat).toBeCloseTo(geocoded!.lat, 6);
    expect(queue.lng).toBeCloseTo(geocoded!.lng, 6);
    // The geohash is what radius queries index on; without it the queue is
    // invisible to distance search.
    expect(queue.geohash).toMatch(/^[0-9a-z]{10}$/);
  });

  it('rejects a non-owner', async () => {
    const shopId = await seedShop();
    await expect(
      performCreateQueue(testDb, 'someone-else', { shopId, ...settings }),
    ).rejects.toThrow(/shop owner/i);
  });

  it.each([
    ['an unknown category', { category: 'nonsense' as never }],
    ['a zero max size', { maxSize: 0 }],
    ['a negative service time', { avgServiceTimeSeconds: -1 }],
  ])('rejects %s', async (_label, override) => {
    const shopId = await seedShop();
    await expect(
      performCreateQueue(testDb, OWNER_UID, {
        shopId,
        ...settings,
        ...override,
      }),
    ).rejects.toThrow();
  });

  it('allows a blank name for a shop’s first queue', async () => {
    const shopId = await seedShop();
    const { queueId } = await performCreateQueue(testDb, OWNER_UID, {
      shopId,
      ...settings,
      name: '   ',
    });
    const queue = await getQueue({ shopId, queueId });
    expect(queue.name).toBe('');
  });

  it('rejects a blank name once the shop already has a queue', async () => {
    const shopId = await seedShop('paid');
    await performCreateQueue(testDb, OWNER_UID, { shopId, ...settings });
    await expect(
      performCreateQueue(testDb, OWNER_UID, {
        shopId,
        ...settings,
        name: '   ',
      }),
    ).rejects.toThrow(/name is required/i);
  });
});

const ids = (fx: Fixture) => ({ shopId: fx.shopId, queueId: fx.queueId });
const stationPath = (fx: Fixture, id: string) => `shops/${fx.shopId}/stations/${id}`;

/** A second queue in the same shop, for cross-queue till reassignment tests. */
async function seedSecondQueue(fx: Fixture, overrides: Partial<Queue> = {}): Promise<string> {
  const ref = testDb.doc(`shops/${fx.shopId}`).collection('queues').doc();
  await ref.set(makeQueue(overrides));
  return ref.id;
}

describe('deleteStation', () => {
  it('deletes a till nobody is using', async () => {
    const fx = await seedQueue();
    const id = await seedStation(fx, 'Till 2', { serving: false });

    await performDeleteStation(testDb, OWNER_UID, { ...ids(fx), stationId: id });

    expect((await testDb.doc(stationPath(fx, id)).get()).exists).toBe(false);
  });

  it('refuses a till that is serving or has a customer', async () => {
    const fx = await seedQueue();
    const serving = await seedStation(fx, 'Till 1', { serving: true });
    const busy = await seedStation(fx, 'Till 2', { serving: false, currentTicketId: 'someone' });

    for (const stationId of [serving, busy]) {
      await expect(
        performDeleteStation(testDb, OWNER_UID, { ...ids(fx), stationId }),
      ).rejects.toMatchObject({ code: 'failed-precondition' });
      expect((await testDb.doc(stationPath(fx, stationId)).get()).exists).toBe(true);
    }
  });

  it('refuses someone with no serving access', async () => {
    const fx = await seedQueue();
    const id = await seedStation(fx, 'Till 2');
    await expect(
      performDeleteStation(testDb, 'a-stranger', { ...ids(fx), stationId: id }),
    ).rejects.toThrow(/not serving this shop/i);
  });

  it('asks before deleting a till another device has open, and deletes when told to', async () => {
    const fx = await seedQueue();
    const id = await seedStation(fx, 'Till 2', { activeDeviceId: 'pc' });

    await expect(
      performDeleteStation(testDb, OWNER_UID, { ...ids(fx), stationId: id, deviceId: 'phone' }),
    ).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'station-held' } });

    await performDeleteStation(testDb, OWNER_UID, {
      ...ids(fx),
      stationId: id,
      deviceId: 'phone',
      force: true,
    });
    expect((await testDb.doc(stationPath(fx, id)).get()).exists).toBe(false);
  });

  it('lets a device delete a till it holds itself', async () => {
    const fx = await seedQueue();
    const id = await seedStation(fx, 'Till 2', { activeDeviceId: 'pc' });
    await performDeleteStation(testDb, OWNER_UID, { ...ids(fx), stationId: id, deviceId: 'pc' });
    expect((await testDb.doc(stationPath(fx, id)).get()).exists).toBe(false);
  });

  it('numbers the next till after the gap a deletion left', async () => {
    const fx = await seedQueue();
    await seedStation(fx, 'Till 1');
    const second = await seedStation(fx, 'Till 2');
    await seedStation(fx, 'Till 3');
    await performDeleteStation(testDb, OWNER_UID, { ...ids(fx), stationId: second });

    const opened = await performClaimStation(testDb, OWNER_UID, ids(fx));
    expect(opened.label).toBe('Till 2');
  });
});

describe('till holds', () => {
  it('holds the claimed till for the device, and lets go of the one it held before', async () => {
    const fx = await seedQueue();
    const first = await seedStation(fx, 'Till 1', { activeDeviceId: 'pc' });
    const second = await seedStation(fx, 'Till 2');

    await performClaimStation(testDb, OWNER_UID, { ...ids(fx), stationId: second, deviceId: 'pc' });

    const held = async (id: string) =>
      (await testDb.doc(stationPath(fx, id)).get()).data()?.activeDeviceId;
    expect(await held(second)).toBe('pc');
    expect(await held(first)).toBeNull();
  });

  it('releases only this device’s own hold', async () => {
    const fx = await seedQueue();
    const mine = await seedStation(fx, 'Till 1', { activeDeviceId: 'pc' });
    const theirs = await seedStation(fx, 'Till 2', { activeDeviceId: 'phone' });

    await performReleaseStation(testDb, OWNER_UID, { ...ids(fx), stationId: mine, deviceId: 'pc' });
    await performReleaseStation(testDb, OWNER_UID, { ...ids(fx), stationId: theirs, deviceId: 'pc' });

    expect((await testDb.doc(stationPath(fx, mine)).get()).data()?.activeDeviceId).toBeNull();
    expect((await testDb.doc(stationPath(fx, theirs)).get()).data()?.activeDeviceId).toBe('phone');
  });
});

describe('claimStation', () => {
  it('opens a station and labels it', async () => {
    const fx = await seedQueue();
    const result = await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      label: 'Till 2',
    });
    expect(result.label).toBe('Till 2');
  });

  it('lets a free shop open several tills — the free plan is the whole app', async () => {
    const fx = await seedQueue({ plan: 'free' });
    await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
    });
    await expect(
      performClaimStation(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
      }),
    ).resolves.toHaveProperty('stationId');
  });

  it('lets a free-tier shop reclaim its existing station', async () => {
    // Coming back after a reload must not count as opening a second station.
    const fx = await seedQueue({ plan: 'free' });
    const first = await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
    });
    await expect(
      performClaimStation(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
        stationId: first.stationId,
      }),
    ).resolves.toMatchObject({ stationId: first.stationId });
  });

  it('lets a paid shop run parallel stations', async () => {
    const fx = await seedQueue({ plan: 'paid' });
    await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
    });
    await expect(
      performClaimStation(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
      }),
    ).resolves.toHaveProperty('stationId');
  });

  it('reassigns an idle till to a different queue', async () => {
    const fx = await seedQueue();
    const otherQueueId = await seedSecondQueue(fx);
    const stationId = await seedStation(fx, 'Till 1', { queueId: otherQueueId });

    await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      stationId,
    });

    const station = (await testDb.doc(stationPath(fx, stationId)).get()).data();
    expect(station?.['queueId']).toBe(fx.queueId);
  });

  it('reassigns a till that is serving but between customers, and decrements the old queue', async () => {
    const fx = await seedQueue();
    const otherQueueId = await seedSecondQueue(fx, { servingStations: 1 });
    const stationId = await seedStation(fx, 'Till 1', {
      queueId: otherQueueId,
      serving: true,
      currentTicketId: null,
    });

    await performClaimStation(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      stationId,
    });

    const station = (await testDb.doc(stationPath(fx, stationId)).get()).data();
    expect(station?.['queueId']).toBe(fx.queueId);
    expect(station?.['serving']).toBe(false);
    const otherQueue = (await testDb.doc(`shops/${fx.shopId}/queues/${otherQueueId}`).get()).data();
    expect(otherQueue?.['servingStations']).toBe(0);
  });

  it('refuses to reassign a till that is mid-ticket on a different queue', async () => {
    const fx = await seedQueue();
    const otherQueueId = await seedSecondQueue(fx);
    const stationId = await seedStation(fx, 'Till 1', {
      queueId: otherQueueId,
      currentTicketId: 'some-ticket',
    });

    await expect(
      performClaimStation(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
        stationId,
      }),
    ).rejects.toMatchObject({ details: { reason: 'station-in-use' } });

    const station = (await testDb.doc(stationPath(fx, stationId)).get()).data();
    expect(station?.['queueId']).toBe(otherQueueId);
  });

  it('still lets a till reassert its own queue while serving and mid-ticket', async () => {
    const fx = await seedQueue();
    const stationId = await seedStation(fx, 'Till 1', {
      serving: true,
      currentTicketId: 'some-ticket',
    });

    await expect(
      performClaimStation(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
        stationId,
      }),
    ).resolves.toMatchObject({ stationId });

    const station = (await testDb.doc(stationPath(fx, stationId)).get()).data();
    expect(station?.['serving']).toBe(true);
    expect(station?.['currentTicketId']).toBe('some-ticket');
  });
});

describe('closeQueue', () => {
  const join = (fx: Fixture, n: number) =>
    performJoinQueue(
      testDb,
      { uid: `customer-${n}`, isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: `Customer ${n}` },
    );

  it('drains without turning anyone away', async () => {
    const fx = await seedQueue();
    await join(fx, 1);
    await join(fx, 2);

    const result = await performCloseQueue(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      mode: 'drain',
    });

    expect(result.clearedCount).toBe(0);
    const queue = await getQueue(fx);
    expect(queue.status).toBe('drainMode');
    // Everyone already waiting keeps their place.
    expect(queue.waitingCount).toBe(2);
    expect(await waitingOrder(fx)).toHaveLength(2);
  });

  it('refuses remote joiners once draining, but not walk-ins', async () => {
    const fx = await seedQueue();
    await join(fx, 1);
    await performCloseQueue(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      mode: 'drain',
    });

    await expect(join(fx, 2)).rejects.toThrow(/not accepting/i);
    await expect(
      performAddWalkIn(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
        displayName: 'At the counter',
      }),
    ).resolves.toHaveProperty('ticketId');
  });

  it('clears the queue on a hard close', async () => {
    const fx = await seedQueue();
    await join(fx, 1);
    await join(fx, 2);

    const result = await performCloseQueue(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      mode: 'hard',
    });

    expect(result.clearedCount).toBe(2);
    const queue = await getQueue(fx);
    expect(queue.status).toBe('closed');
    expect(queue.waitingCount).toBe(0);
    expect(await waitingOrder(fx)).toEqual([]);
  });

  it('rejects a non-owner', async () => {
    const fx = await seedQueue();
    await expect(
      performCloseQueue(testDb, 'someone-else', {
        shopId: fx.shopId,
        queueId: fx.queueId,
        mode: 'hard',
      }),
    ).rejects.toThrow(/not serving this shop/i);
  });
});

describe('addWalkIn', () => {
  it('places a walk-in in the same queue, in turn', async () => {
    const fx = await seedQueue();
    await performJoinQueue(
      testDb,
      { uid: 'customer-1', isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: 'Remote joiner' },
    );
    const walkIn = await performAddWalkIn(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      displayName: 'Walk-in',
    });

    // No separate walk-in line and no preferential treatment: one queue, one
    // order. The walk-in joined second, so they are second.
    expect(walkIn.number).toBe(2);
    expect(await waitingOrder(fx)).toEqual(['Remote joiner', 'Walk-in']);
    expect((await getQueue(fx)).waitingCount).toBe(2);
  });

  it('issues a resume code the walk-in can claim later', async () => {
    const fx = await seedQueue();
    const walkIn = await performAddWalkIn(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      displayName: 'Walk-in',
    });

    const snap = await testDb
      .doc(`shops/${fx.shopId}/queues/${fx.queueId}/tickets/${walkIn.ticketId}`)
      .get();
    const ticket = snap.data() as Ticket;
    // Nobody holds it on a device, so there is no account to key it to.
    expect(ticket.holderKey).toBeNull();

    const contact = await ticketContact(fx, walkIn.ticketId);
    expect(contact.customerUid).toBeNull();
    expect(contact.anonymousId).toBeNull();
    expect(contact.resumeCodeHash).toBe(
      hashResumeCode(fx.queueId, walkIn.resumeCode),
    );
    expect(contact.resumeCode).toBe(walkIn.resumeCode);
  });

  it('still admits a walk-in while the queue is draining', async () => {
    // Drain stops remote joiners; someone at the counter can still be added.
    const fx = await seedQueue({}, { status: 'drainMode' });
    await expect(
      performAddWalkIn(testDb, OWNER_UID, {
        shopId: fx.shopId,
        queueId: fx.queueId,
        displayName: 'Late arrival',
      }),
    ).resolves.toHaveProperty('number', 1);
    expect(await waitingOrder(fx)).toEqual(['Late arrival']);
  });

  it.each(['paused', 'closed', 'unavailable'] as const)(
    'refuses a walk-in while %s',
    async (status) => {
      const fx = await seedQueue({}, { status });
      await expect(
        performAddWalkIn(testDb, OWNER_UID, {
          shopId: fx.shopId,
          queueId: fx.queueId,
          displayName: 'Walk-in',
        }),
      ).rejects.toThrow(/not accepting/i);
    },
  );

  it('rejects a non-owner', async () => {
    const fx = await seedQueue();
    await expect(
      performAddWalkIn(testDb, 'someone-else', {
        shopId: fx.shopId,
        queueId: fx.queueId,
        displayName: 'Walk-in',
      }),
    ).rejects.toThrow(/not serving this shop/i);
  });
});

describe('relinkTicket', () => {
  it('issues a fresh code and invalidates the old one', async () => {
    const fx = await seedQueue();
    const joined = await performJoinQueue(
      testDb,
      { uid: 'customer-1', isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: 'Marta' },
    );

    const relinked = await performRelinkTicket(testDb, OWNER_UID, {
      shopId: fx.shopId,
      queueId: fx.queueId,
      ticketId: joined.ticketId,
    });

    expect(relinked.displayName).toBe('Marta');
    expect(relinked.resumeCode).not.toBe(joined.resumeCode);

    const contact = await ticketContact(fx, joined.ticketId);
    expect(contact.resumeCodeHash).toBe(
      hashResumeCode(fx.queueId, relinked.resumeCode),
    );
    // The serve screen shows the new code, not the one it replaced.
    expect(contact.resumeCode).toBe(relinked.resumeCode);
    // Whoever held the old code can no longer claim this ticket.
    expect(contact.resumeCodeHash).not.toBe(
      hashResumeCode(fx.queueId, joined.resumeCode),
    );
  });

  it('rejects a non-owner', async () => {
    const fx = await seedQueue();
    const joined = await performJoinQueue(
      testDb,
      { uid: 'customer-1', isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: 'Marta' },
    );
    await expect(
      performRelinkTicket(testDb, 'someone-else', {
        shopId: fx.shopId,
        queueId: fx.queueId,
        ticketId: joined.ticketId,
      }),
    ).rejects.toThrow(/not serving this shop/i);
  });
});

describe('updateQueue', () => {
  async function createdQueue() {
    const shopId = await seedShop();
    const { queueId } = await performCreateQueue(testDb, OWNER_UID, {
      shopId,
      ...settings,
    });
    return { shopId, queueId };
  }

  async function read(shopId: string, queueId: string): Promise<Queue> {
    const snap = await testDb.doc(`shops/${shopId}/queues/${queueId}`).get();
    return snap.data() as Queue;
  }

  it('forgets the learned service time when the owner sets a new one', async () => {
    const { shopId, queueId } = await createdQueue();
    await testDb
      .doc(`shops/${shopId}/queues/${queueId}`)
      .update({ observedServiceTimeSeconds: 156, servedSampleCount: 62 });

    await performUpdateQueue(testDb, OWNER_UID, {
      shopId,
      queueId,
      ...settings,
      avgServiceTimeSeconds: 600,
    });

    const queue = await read(shopId, queueId);
    expect(queue.avgServiceTimeSeconds).toBe(600);
    expect(queue.observedServiceTimeSeconds).toBeNull();
    expect(queue.servedSampleCount).toBe(0);
  });

  it('keeps the learned service time when the setting is saved unchanged', async () => {
    const { shopId, queueId } = await createdQueue();
    await testDb
      .doc(`shops/${shopId}/queues/${queueId}`)
      .update({ observedServiceTimeSeconds: 156, servedSampleCount: 62 });

    await performUpdateQueue(testDb, OWNER_UID, { shopId, queueId, ...settings });

    const queue = await read(shopId, queueId);
    expect(queue.observedServiceTimeSeconds).toBe(156);
    expect(queue.servedSampleCount).toBe(62);
  });

  it('re-geocodes when the address changes', async () => {
    const { shopId, queueId } = await createdQueue();
    const before = await read(shopId, queueId);

    const result = await performUpdateQueue(testDb, OWNER_UID, {
      shopId,
      queueId,
      ...settings,
      address: '99 Somewhere Else',
    });

    expect(result.geocoded).not.toBeNull();
    const after = await read(shopId, queueId);
    expect(after.address).toBe('99 Somewhere Else');
    // The coordinates must move with the address, never lag behind it.
    expect(after.geohash).not.toBe(before.geohash);
    expect(after.lat).toBeCloseTo(result.geocoded!.lat, 6);
  });

  it('does not re-geocode when the address is unchanged', async () => {
    const { shopId, queueId } = await createdQueue();
    const before = await read(shopId, queueId);

    const result = await performUpdateQueue(testDb, OWNER_UID, {
      shopId,
      queueId,
      ...settings,
      name: 'Renamed',
    });

    expect(result.geocoded).toBeNull();
    const after = await read(shopId, queueId);
    expect(after.name).toBe('Renamed');
    expect(after.geohash).toBe(before.geohash);
  });

  it('leaves the counters alone', async () => {
    const { shopId, queueId } = await createdQueue();
    await testDb
      .doc(`shops/${shopId}/queues/${queueId}`)
      .update({ waitingCount: 4, lastPosition: 4000, status: 'open' });

    await performUpdateQueue(testDb, OWNER_UID, {
      shopId,
      queueId,
      ...settings,
      name: 'Renamed',
    });

    const after = await read(shopId, queueId);
    expect(after.waitingCount).toBe(4);
    expect(after.lastPosition).toBe(4000);
    expect(after.status).toBe('open');
  });

  it('rejects a non-owner', async () => {
    const { shopId, queueId } = await createdQueue();
    await expect(
      performUpdateQueue(testDb, 'someone-else', {
        shopId,
        queueId,
        ...settings,
      }),
    ).rejects.toThrow(/shop owner/i);
  });

  it('allows clearing the name of the shop’s only queue', async () => {
    const { shopId, queueId } = await createdQueue();
    await performUpdateQueue(testDb, OWNER_UID, {
      shopId,
      queueId,
      ...settings,
      name: '   ',
    });
    const after = await read(shopId, queueId);
    expect(after.name).toBe('');
  });

  it('rejects a blank name once the shop has another queue', async () => {
    const { shopId, queueId } = await createdQueue();
    await performCreateQueue(testDb, OWNER_UID, { shopId, ...settings });
    await expect(
      performUpdateQueue(testDb, OWNER_UID, {
        shopId,
        queueId,
        ...settings,
        name: '   ',
      }),
    ).rejects.toThrow(/name is required/i);
  });
});

describe('deleteQueue', () => {
  it('removes the queue and everyone waiting in it', async () => {
    const fx = await seedQueue();
    await performJoinQueue(
      testDb,
      { uid: 'customer-1', isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: 'Waiting customer' },
    );

    await performDeleteQueue(testDb, OWNER_UID, fx);

    const queueSnap = await testDb
      .doc(`shops/${fx.shopId}/queues/${fx.queueId}`)
      .get();
    expect(queueSnap.exists).toBe(false);
    const tickets = await testDb
      .collection(`shops/${fx.shopId}/queues/${fx.queueId}/tickets`)
      .get();
    expect(tickets.empty).toBe(true);
  });

  it('unpairs, rather than deletes, a till paired to the deleted queue', async () => {
    const fx = await seedQueue();
    const stationId = await seedStation(fx, 'Till 1', {
      serving: true,
      currentTicketId: 'some-ticket',
    });

    await performDeleteQueue(testDb, OWNER_UID, fx);

    const station = await testDb.doc(`shops/${fx.shopId}/stations/${stationId}`).get();
    expect(station.exists).toBe(true);
    expect(station.data()).toMatchObject({
      queueId: null,
      serving: false,
      currentTicketId: null,
    });
  });

  it('rejects a non-owner', async () => {
    const fx = await seedQueue();
    await expect(
      performDeleteQueue(testDb, 'someone-else', fx),
    ).rejects.toThrow(/shop owner/i);
  });

  it('rejects an unknown queue', async () => {
    const shopId = await seedShop();
    await expect(
      performDeleteQueue(testDb, OWNER_UID, { shopId, queueId: 'nonexistent' }),
    ).rejects.toThrow(/not found/i);
  });
});

describe('deleteShop', () => {
  it('removes the shop, its queues and everyone waiting in them', async () => {
    const fx = await seedQueue();
    await testDb.doc(`shopOwners/${fx.shopId}`).set({ uid: OWNER_UID, email: 'o@example.com' });
    await performJoinQueue(
      testDb,
      { uid: 'customer-1', isAnonymous: true },
      { shopId: fx.shopId, queueId: fx.queueId, displayName: 'Waiting customer' },
    );

    await performDeleteShop(testDb, OWNER_UID, { shopId: fx.shopId });

    const shopSnap = await testDb.doc(`shops/${fx.shopId}`).get();
    expect(shopSnap.exists).toBe(false);
    const queueSnap = await testDb
      .doc(`shops/${fx.shopId}/queues/${fx.queueId}`)
      .get();
    expect(queueSnap.exists).toBe(false);
    // Top-level, so the recursive delete would not reach it on its own.
    expect((await testDb.doc(`shopOwners/${fx.shopId}`).get()).exists).toBe(false);
  });

  it('rejects a non-owner', async () => {
    const shopId = await seedShop();
    await expect(
      performDeleteShop(testDb, 'someone-else', { shopId }),
    ).rejects.toThrow(/shop owner/i);
  });

  it('rejects an unknown shop', async () => {
    await expect(
      performDeleteShop(testDb, OWNER_UID, { shopId: 'nonexistent' }),
    ).rejects.toThrow(/not found/i);
  });
});
