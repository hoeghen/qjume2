import { beforeEach, describe, expect, it } from 'vitest';
import { performUpdateShopAddress } from './updateShopAddress.js';
import { performCreateQueue } from './createQueue.js';
import {
  OWNER_UID,
  clearFirestore,
  seedQueue,
  testDb,
  type Fixture,
} from '../test/harness.js';
import type { Queue, Shop } from '../../../src/types/index.js';

beforeEach(clearFirestore);

const readShop = async (fx: Fixture): Promise<Shop> =>
  (await testDb.doc(`shops/${fx.shopId}`).get()).data() as Shop;
const readQueue = async (fx: Fixture): Promise<Queue> =>
  (await testDb.doc(`shops/${fx.shopId}/queues/${fx.queueId}`).get()).data() as Queue;

async function twoQueues(): Promise<Fixture> {
  const fx = await seedQueue();
  await testDb
    .collection(`shops/${fx.shopId}/queues`)
    .doc('second')
    .set((await testDb.doc(`shops/${fx.shopId}/queues/${fx.queueId}`).get()).data()!);
  return fx;
}

describe('updating a shop’s address', () => {
  it('geocodes a real change and propagates it to every queue', async () => {
    // Discovery reads address/lat/lng/geohash off the queues; a change
    // that missed them would leave every listing at the old place.
    const fx = await twoQueues();

    const result = await performUpdateShopAddress(testDb, OWNER_UID, {
      shopId: fx.shopId,
      address: '221B Baker Street',
    });

    expect(result.geocoded).not.toBeNull();
    const shop = await readShop(fx);
    expect(shop.address).toBe('221B Baker Street');
    expect(shop.lat).toBeCloseTo(result.geocoded!.lat, 6);
    expect(shop.lng).toBeCloseTo(result.geocoded!.lng, 6);
    expect(shop.geohash).toMatch(/^[0-9a-z]{10}$/);

    const second = await testDb.doc(`shops/${fx.shopId}/queues/second`).get();
    for (const q of [await readQueue(fx), second.data() as Queue]) {
      expect(q.address).toBe('221B Baker Street');
      expect(q.lat).toBe(shop.lat);
      expect(q.lng).toBe(shop.lng);
      expect(q.geohash).toBe(shop.geohash);
    }
  });

  it('does not look it up again when the address is unchanged', async () => {
    const fx = await seedQueue();
    // Place it once, so there is a real geohash to compare the second call
    // against.
    await performUpdateShopAddress(testDb, OWNER_UID, {
      shopId: fx.shopId,
      address: '1 Test Street',
    });
    const before = await readShop(fx);

    const result = await performUpdateShopAddress(testDb, OWNER_UID, {
      shopId: fx.shopId,
      address: '1 Test Street',
    });

    expect(result.geocoded).toBeNull();
    const after = await readShop(fx);
    expect(after).toEqual(before);
  });

  it('geocodes even an unchanged address the first time — it has never been placed', async () => {
    const fx = await seedQueue();
    const result = await performUpdateShopAddress(testDb, OWNER_UID, {
      // Same text `makeShop` already seeded, but geohash starts null.
      shopId: fx.shopId,
      address: '1 Test Street',
    });

    expect(result.geocoded).not.toBeNull();
    expect((await readShop(fx)).geohash).not.toBeNull();
  });

  it('is the owner’s alone', async () => {
    const fx = await seedQueue();
    await expect(
      performUpdateShopAddress(testDb, 'someone-else', {
        shopId: fx.shopId,
        address: 'Somewhere else',
      }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await readShop(fx)).address).toBe('1 Test Street');
  });

  it('a new queue copies whatever the shop was last placed at', async () => {
    const fx = await seedQueue();
    await performUpdateShopAddress(testDb, OWNER_UID, {
      shopId: fx.shopId,
      address: '221B Baker Street',
    });
    const shop = await readShop(fx);

    const { queueId } = await performCreateQueue(testDb, OWNER_UID, {
      shopId: fx.shopId,
      name: 'Second',
      category: 'other',
      maxSize: 20,
      avgServiceTimeSeconds: 300,
      noShowPenalty: 'back',
    });

    const queue = (
      await testDb.doc(`shops/${fx.shopId}/queues/${queueId}`).get()
    ).data() as Queue;
    expect(queue.address).toBe(shop.address);
    expect(queue.lat).toBe(shop.lat);
    expect(queue.geohash).toBe(shop.geohash);
  });
});
