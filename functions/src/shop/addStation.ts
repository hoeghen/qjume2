import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { type Firestore, type Transaction } from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { requireOwnerAccess } from '../lib/access.js';
import { nextTillNumber } from '../../../src/lib/tills.js';
import type { Station } from '../../../src/types/index.js';

export interface AddStationRequest {
  shopId: string;
  label?: string;
}

export interface AddStationResult {
  stationId: string;
  label: string;
}

/**
 * The owner adding a till from shop settings, not from the serve floor —
 * distinct from `claimStation`'s create-on-claim, which would wrongly leave
 * the owner as the new till's "active staff" for simply adding it.
 */
export async function performAddStation(
  firestore: Firestore,
  callerUid: string,
  input: AddStationRequest,
): Promise<AddStationResult> {
  const { shopId } = input;
  if (!shopId) {
    throw fail('invalid-argument', 'shop-not-found', 'shopId is required.');
  }
  await requireOwnerAccess(firestore, shopId, callerUid);

  const stationsRef = firestore.doc(`shops/${shopId}`).collection('stations');

  return firestore.runTransaction(async (tx: Transaction) => {
    const existing = await tx.get(stationsRef);
    const label =
      input.label?.trim() ||
      `Till ${nextTillNumber(existing.docs.map((d) => (d.data() as Station).label))}`;
    const ref = stationsRef.doc();
    const station: Station = {
      label,
      queueId: null,
      activeStaffUid: null,
      currentTicketId: null,
      serving: false,
      activeDeviceId: null,
    };
    tx.set(ref, station);
    return { stationId: ref.id, label };
  });
}

export const addStation = onCall<AddStationRequest, Promise<AddStationResult>>(
  (request: CallableRequest<AddStationRequest>) =>
    performAddStation(db, requireCaller(request).uid, request.data),
);
