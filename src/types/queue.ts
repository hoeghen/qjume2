/**
 * Six, not the PRD's eleven — see CLAUDE.md decision 7. Institutional and
 * money errands share one bucket, and everything you'd call "an errand" or
 * "a trip out" shares the other two: a filter list is worth less the more of
 * it you have to read before picking one.
 */
export const QUEUE_CATEGORIES = [
  'food-and-drink',
  'health-and-medical',
  'government-and-finance',
  'shopping-and-services',
  'travel-and-leisure',
  'other',
] as const;

export type QueueCategory = (typeof QUEUE_CATEGORIES)[number];

/** Owner-configured penalty applied when a called customer is not present. */
export type NoShowPenalty = 'back' | 'back3' | 'back5';

/**
 * Every queue setting beyond name — the one a queue genuinely cannot do
 * without, address having moved to the shop — defaults to something
 * reasonable. Used both when auto-creating a shop's first queue
 * (CreateShop.tsx) and as QueueForm's own defaults under "Advanced
 * settings", so the two can never drift apart.
 */
export const QUEUE_DEFAULTS = {
  category: 'other' as QueueCategory,
  maxSize: 20,
  avgServiceTimeSeconds: 300,
  noShowPenalty: 'back' as NoShowPenalty,
};

/**
 * Two states, changed only by an explicit action — never automatically, and
 * never by a staffing gap. `open` never auto-closes; `closed` never
 * auto-reopens. See CLAUDE.md invariant 4. See `Queue.blockOnline` for the
 * separate, non-destructive control that sits alongside this.
 */
export type QueueStatus = 'open' | 'closed';

export interface QueueSchedule {
  opensAt: string;
  closesAt: string;
  /** 0 = Sunday, matching `Date.prototype.getDay`. */
  days: number[];
}

export interface Queue {
  /**
   * Can be `''` — required by `createQueue`/`updateQueue` only once a shop
   * has more than one queue, since a name only tells two queues apart.
   * Every place this renders falls back to `shopName` or omits the line
   * entirely, the same way a single-station queue hides its till label.
   */
  name: string;
  /**
   * The owning shop's name, denormalised so a discovery list can render a card
   * — and match a text search — without a second read per queue.
   *
   * Set when the queue is created. Anything that renames a shop must update
   * every queue beneath it, or the two will drift.
   */
  shopName: string;
  /**
   * The owning shop's `suspended` flag, denormalised for the same reason as
   * `shopName`: discovery is one collection-group query over queues, and a
   * per-queue read of the parent shop to check this would defeat that.
   * `joinQueue` does not trust this copy — it reads the real shop doc inside
   * its own transaction — so a moment of staleness here can only ever hide a
   * queue a beat too long, never let a join through it shouldn't.
   */
  shopSuspended: boolean;
  /**
   * The owning shop is on the free plan and has used its free services, so
   * it takes no new customers. Denormalised for discovery exactly like
   * `shopSuspended`, and likewise not trusted by `joinQueue`, which checks
   * the live shop. Absent on queues that predate the counter.
   */
  shopOutOfFreeServices?: boolean;
  description: string | null;
  category: QueueCategory;
  maxSize: number;

  /**
   * The owning shop's address, denormalised exactly like `shopName`:
   * discovery is one collection-group query over queues, and a per-queue
   * read of the parent shop to place it would defeat that. Set when the
   * queue is created (copied from the shop) and kept in step by
   * `updateShopAddress`, which writes the shop and every one of its queues
   * together. Never edited on the queue itself — see `Shop.address`.
   */
  address: string;
  /** The owning shop's coordinates, denormalised for the same reason as `address`. */
  lat: number | null;
  lng: number | null;
  /** The owning shop's geohash, denormalised. For radius queries via `geofire-common`. See PRD 9.3. */
  geohash: string | null;

  /** Seeded by the owner, then refined from observed service times. PRD 9.5. */
  avgServiceTimeSeconds: number;
  noShowPenalty: NoShowPenalty;
  status: QueueStatus;
  /**
   * A staff-flipped toggle, independent of `status`: blocks only
   * self-service joining (the app, and the monitor's scan code — both are
   * "online" in the sense that nobody on staff is involved in the decision).
   * It never affects a staff-added walk-in, which is always the staff's own
   * judgment call. Nothing ever flips this automatically — not closing, not
   * reopening, not starting or stopping serving — only the owner/staff
   * toggle in `ServingScreen.tsx`.
   */
  blockOnline: boolean;
  schedule: QueueSchedule | null;

  currentNumber: number;
  lastIssuedNumber: number;
  /**
   * Highest `position` sort key handed out so far. Monotonic, and the only
   * source of a "back of the queue" position — deriving one from the ticket
   * number instead would let a new joiner land ahead of someone a no-show
   * penalty had just sent to the back.
   */
  lastPosition: number;
  /**
   * When a customer was last called at this queue. Feeds the rolling
   * service-time average behind the wait estimate (PRD 9.5).
   */
  lastServedAt: number | null;
  /**
   * Service time learnt from how long calls actually take, which replaces the
   * owner's seed estimate once there is anything to go on. Null until the
   * first customer has been served.
   */
  observedServiceTimeSeconds: number | null;
  /** How many completions the observed average is built from. */
  servedSampleCount: number;
  /** Denormalised for list and map queries. */
  waitingCount: number;
  /**
   * Tills with `serving` set, denormalised so lists can divide the wait
   * without reading every queue's stations. Server-owned; kept by
   * `startServing`, `stopServing` and `sweepAbandonedQueues`. Absent on queues
   * that predate it, which read as one till. See `src/lib/queue/waitTime.ts`.
   */
  servingStations?: number;
}
