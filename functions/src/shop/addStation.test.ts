import { beforeEach, describe, expect, it } from 'vitest';
import { performAddStation } from './addStation.js';
import {
  OWNER_UID,
  clearFirestore,
  seedQueue,
  seedStation,
  testDb,
} from '../test/harness.js';

beforeEach(clearFirestore);

describe('addStation', () => {
  it('lets the owner add an unclaimed till', async () => {
    const fx = await seedQueue();

    const result = await performAddStation(testDb, OWNER_UID, { shopId: fx.shopId });

    expect(result.label).toBe('Till 1');
    const station = (
      await testDb.doc(`shops/${fx.shopId}/stations/${result.stationId}`).get()
    ).data();
    expect(station).toMatchObject({
      label: 'Till 1',
      queueId: null,
      activeStaffUid: null,
      currentTicketId: null,
      serving: false,
    });
  });

  it('numbers a new till after the gap an existing one leaves', async () => {
    const fx = await seedQueue();
    await seedStation(fx, 'Till 1');
    await seedStation(fx, 'Till 3');

    const result = await performAddStation(testDb, OWNER_UID, { shopId: fx.shopId });

    expect(result.label).toBe('Till 2');
  });

  it('rejects a non-owner', async () => {
    const fx = await seedQueue();
    await expect(
      performAddStation(testDb, 'someone-else', { shopId: fx.shopId }),
    ).rejects.toThrow(/shop owner/i);
  });

  it('rejects an unknown shop', async () => {
    await expect(
      performAddStation(testDb, OWNER_UID, { shopId: 'nonexistent' }),
    ).rejects.toThrow(/not found/i);
  });
});
