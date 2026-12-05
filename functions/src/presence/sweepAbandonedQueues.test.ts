import { beforeEach, describe, expect, it } from 'vitest';
import { performSweepAbandonedQueues } from './sweepAbandonedQueues.js';
import {
  clearFirestore,
  getQueue,
  getStation,
  seedQueue,
  seedStation,
  testDb,
} from '../test/harness.js';

beforeEach(clearFirestore);

const HOUR = 60 * 60 * 1000;
const now = Date.now();

describe('sweepAbandonedQueues', () => {
  it('frees a stale till on an open queue, never touching status', async () => {
    const fx = await seedQueue({}, { status: 'open', lastServedAt: now - 5 * HOUR });
    const stationId = await seedStation(fx, 'Till 1', { serving: true, activeDeviceId: 'pc' });

    await performSweepAbandonedQueues(testDb, now);

    expect((await getQueue(fx)).status).toBe('open');
    // Cleared so a returning device shows "Start serving", not a stale toggle.
    expect((await getStation(fx, stationId)).serving).toBe(false);
    expect((await getQueue(fx)).servingStations).toBe(0);
    expect((await getStation(fx, stationId)).activeDeviceId).toBeNull();
    // Fully freed, not just stopped: available for any queue again, not just
    // the one it was last paired to.
    expect((await getStation(fx, stationId)).queueId).toBeNull();
  });

  it('frees a stale till on a closed queue too, status unchanged', async () => {
    const fx = await seedQueue({}, { status: 'closed', lastServedAt: now - 5 * HOUR });
    const stationId = await seedStation(fx, 'Till 1', { serving: true, activeDeviceId: 'pc' });

    await performSweepAbandonedQueues(testDb, now);

    expect((await getQueue(fx)).status).toBe('closed');
    expect((await getStation(fx, stationId)).serving).toBe(false);
    expect((await getStation(fx, stationId)).queueId).toBeNull();
  });

  it('leaves a recently active queue alone', async () => {
    const fx = await seedQueue({}, { status: 'open', lastServedAt: now - 1 * HOUR });
    await seedStation(fx, 'Till 1', { serving: true });

    await performSweepAbandonedQueues(testDb, now);

    expect((await getQueue(fx)).status).toBe('open');
  });

  it('sweeps a queue opened directly that was never actually served', async () => {
    // lastServedAt stays null until a station calls startServing or callNext —
    // a queue opened by the plain "Open queue" toggle has neither yet.
    const fx = await seedQueue({}, { status: 'open', lastServedAt: null });
    const stationId = await seedStation(fx, 'Till 1', { serving: true });

    await performSweepAbandonedQueues(testDb, now);

    expect((await getStation(fx, stationId)).serving).toBe(false);
  });

  it('never writes a status or blockOnline field, on either an open or closed candidate', async () => {
    const open = await seedQueue({}, { status: 'open', lastServedAt: now - 5 * HOUR, blockOnline: true });
    const closed = await seedQueue({}, { status: 'closed', lastServedAt: now - 5 * HOUR, blockOnline: false });

    await performSweepAbandonedQueues(testDb, now);

    expect((await getQueue(open)).status).toBe('open');
    expect((await getQueue(open)).blockOnline).toBe(true);
    expect((await getQueue(closed)).status).toBe('closed');
    expect((await getQueue(closed)).blockOnline).toBe(false);
  });
});
