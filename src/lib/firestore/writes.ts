import { doc, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase.js';
import { shopConverter, shopOwnerConverter } from './converters.js';
import { track } from '../activity.js';
import type { QueueStatus, Shop, ShopOwner } from '../../types/index.js';

/**
 * The few writes a client is allowed to make directly.
 *
 * Everything else about a queue goes through a Cloud Function, because it
 * needs a query, a secret, or trust the client does not have. These do not:
 * reopening, toggling online joining, and the exclusive-queues toggle are
 * single fields simple enough for the rules to check directly, and creating
 * a shop is the one document an owner brings into existence themselves.
 */

/**
 * Open a queue — reopening a closed one, or opening the one `createQueue`
 * always seeds closed right after a brand new shop's own creation (see
 * CreateShop). Closing itself always goes through `closeQueue` (it needs to
 * clear the waiting list and send a notice), so this is only ever called
 * with `'open'`.
 */
export async function setQueueStatus(
  shopId: string,
  queueId: string,
  status: QueueStatus,
): Promise<void> {
  await track(updateDoc(doc(db, 'shops', shopId, 'queues', queueId), { status }));
}

/**
 * Block or unblock self-service joining (the app and the monitor's scan
 * code) — independent of `status`, and never touched automatically by
 * anything. Never affects a staff-added walk-in.
 */
export async function setBlockOnline(
  shopId: string,
  queueId: string,
  blockOnline: boolean,
): Promise<void> {
  await track(
    updateDoc(doc(db, 'shops', shopId, 'queues', queueId), { blockOnline }),
  );
}

export async function createShop(ownerUid: string, shop: Shop): Promise<void> {
  await track(setDoc(doc(db, 'shops', ownerUid).withConverter(shopConverter), shop));
}

/** Whether a customer may hold a ticket in more than one of this shop's
 * queues at once. Lives in settings, not the create-shop form — it's a
 * detail most shops never need to think about, and the common case (one
 * ticket per customer) is the default. */
export async function setExclusiveQueues(
  shopId: string,
  exclusiveQueues: boolean,
): Promise<void> {
  await track(updateDoc(doc(db, 'shops', shopId), { exclusiveQueues }));
}

/**
 * Record the owner's sign-in email beside their shop, for the platform admin
 * (`ShopOwner`). The rules accept only the caller's own token email, so this
 * cannot name anyone else. Not tracked as user activity: it runs by itself.
 */
export async function recordShopOwner(shopId: string, owner: ShopOwner): Promise<void> {
  await setDoc(doc(db, 'shopOwners', shopId).withConverter(shopOwnerConverter), owner);
}
