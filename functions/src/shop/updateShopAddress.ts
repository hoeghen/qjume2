import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import {
  type DocumentReference,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { db } from '../lib/admin.js';
import { fail } from '../lib/errors.js';
import { requireCaller } from '../lib/auth.js';
import { GEOCODING_SECRETS } from '../lib/secrets.js';
import { geocodeAddress, type GeocodedAddress } from '../geocoding/index.js';
import type { Shop } from '../../../src/types/index.js';

export interface UpdateShopAddressRequest {
  shopId: string;
  address: string;
}

export interface UpdateShopAddressResult {
  /**
   * Null when the address text was unchanged (no lookup ran at all) or could
   * not be placed.
   */
  geocoded: { lat: number; lng: number; formatted: string } | null;
}

/**
 * Write a new address, and its geocoded coordinates, everywhere it lives,
 * inside the caller's transaction: the shop itself, and every queue
 * beneath it. One location per shop — every queue shares it — denormalised
 * onto each exactly the way `renameShopInTransaction` denormalises
 * `shopName`, because discovery is one collection-group query over queues
 * and cannot afford a read per shop.
 */
export async function updateShopAddressInTransaction(
  tx: Transaction,
  shopRef: DocumentReference,
  address: string,
  located: GeocodedAddress | null,
): Promise<void> {
  const queues = await tx.get(shopRef.collection('queues'));
  const fields = {
    address,
    lat: located?.lat ?? null,
    lng: located?.lng ?? null,
    geohash: located?.geohash ?? null,
  };
  tx.update(shopRef, fields);
  for (const queue of queues.docs) tx.update(queue.ref, fields);
}

/** The owner changing their own shop's address. */
export async function performUpdateShopAddress(
  firestore: Firestore,
  callerUid: string,
  input: UpdateShopAddressRequest,
): Promise<UpdateShopAddressResult> {
  const shopId = input.shopId?.trim();
  const address = input.address?.trim();
  if (!shopId || !address) {
    throw fail(
      'invalid-argument',
      'shop-not-found',
      'shopId and address are required.',
    );
  }

  const shopRef = firestore.doc(`shops/${shopId}`);
  const shop = (await shopRef.get()).data() as Shop | undefined;
  if (!shop) throw fail('not-found', 'shop-not-found', 'Shop not found.');
  if (shop.ownerUid !== callerUid) {
    throw fail(
      'permission-denied',
      'not-shop-owner',
      'Only the shop owner can do that.',
    );
  }

  // Only pay for a geocode when the address actually changed, or when a
  // previous attempt (or the shop's own creation) left it unplaced.
  const needsGeocode = shop.address !== address || shop.geohash == null;
  if (!needsGeocode) return { geocoded: null };

  // Geocode before opening the transaction: it is a network call, and a
  // transaction body can be retried on contention.
  const located = await geocodeAddress(address).catch(() => null);

  await firestore.runTransaction(async (tx: Transaction) => {
    const fresh = await tx.get(shopRef);
    if (!fresh.exists) throw fail('not-found', 'shop-not-found', 'Shop not found.');
    await updateShopAddressInTransaction(tx, shopRef, address, located);
  });

  return {
    geocoded: located
      ? { lat: located.lat, lng: located.lng, formatted: located.formatted }
      : null,
  };
}

export const updateShopAddress = onCall<
  UpdateShopAddressRequest,
  Promise<UpdateShopAddressResult>
>(
  { secrets: GEOCODING_SECRETS },
  (request: CallableRequest<UpdateShopAddressRequest>) =>
    performUpdateShopAddress(db, requireCaller(request).uid, request.data),
);
