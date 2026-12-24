import "server-only";
import type { PrismaClient } from "@repo/db";
import { getRouteDeps } from "@/lib/api/context";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import {
  fieldsFromSnapshot,
  isEntitled,
  p10FieldsFromSnapshot,
  providerTimeOf,
  shouldApplySnapshot,
  summarizeEntitlement,
  type EntitlementRecord,
  type EntitlementSummary,
  type P10SnapshotFields,
  type SnapshotFields,
  type SubscriptionSnapshot,
} from "./entitlement-rules";
import { BILLING_PROVIDER_INFO } from "./providers/info";
import type { OrderSnapshot } from "./providers/types";
import { LIFETIME_INTERVAL } from "./entitlement-rules";
import { getProductCatalog, resolveCatalogPlan } from "./products";
import { isStoreId } from "./stores/ids";
import { earlyTrialEndFromSnapshot, trialFieldsFromSnapshot } from "./trial-rules";

export type { EntitlementRecord, EntitlementSummary, SubscriptionSnapshot };
export { isEntitled } from "./entitlement-rules";

/** Prisma `select` covering everything entitlement needs. */
export const ENTITLEMENT_SELECT = {
  plan: true,
  planInterval: true,
  subscriptionId: true,
  subscriptionStatus: true,
  subscriptionProductId: true,
  currentPeriodEnd: true,
  cancelAtPeriodEnd: true,
  subscriptionUpdatedAt: true,
  trialStartedAt: true,
  trialEndsAt: true,
  // P10 (D6): the pause window removes access (isEntitled), so every entitlement read carries it.
  pausedFrom: true,
  pausedUntil: true,
} as const;

/** What the compare-and-set reads: the entitlement columns plus the match keys and the ordering key. */
export const SNAPSHOT_USER_SELECT = {
  id: true,
  referenceId: true,
  billingCustomerId: true,
  billingProvider: true,
  providerSubscriptionStatus: true,
  subscriptionSourceAt: true,
  ...ENTITLEMENT_SELECT,
  // P10 §7.5: the M10 columns a snapshot also writes (changesAnything compares them).
  scheduledPlanKey: true,
  scheduledChangeAt: true,
  pausedAt: true,
} as const;

export type SnapshotUser = EntitlementRecord & {
  id: bigint;
  /** Public reference id (telemetry distinct id). */
  referenceId: string;
  billingCustomerId: string | null;
  billingProvider: string | null;
  providerSubscriptionStatus?: string | null;
  subscriptionSourceAt: Date | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  scheduledPlanKey?: string | null;
  scheduledChangeAt?: Date | null;
  pausedAt?: Date | null;
};

/** The columns one apply may write (besides `subscriptionUpdatedAt`, the write time). */
export type SnapshotWrite = SnapshotFields & P10SnapshotFields & {
  trialStartedAt?: Date;
  trialEndsAt?: Date;
  billingCustomerId?: string;
  billingProvider?: string;
  providerSubscriptionStatus?: string | null;
  subscriptionSourceAt?: Date;
};

export function summarizeUserEntitlement(
  record: EntitlementRecord & { trialStartedAt?: Date | null; trialEndsAt?: Date | null },
  now?: Date,
): EntitlementSummary {
  return summarizeEntitlement(record, getProductCatalog(), now);
}

/**
 * Result of `applySubscriptionSnapshot` (plan §7.7, §8.11). `changed` is true only when a row was
 * written. The webhook stores `status` and `userId` on its `webhook_events` row; callers sync the
 * Clerk claims only when `changed` is true. `entitlement` is the user's state after the apply.
 */
export type ApplyOutcome =
  | {
      status: "applied";
      changed: boolean;
      userId: bigint;
      userRef: string;
      entitlement: EntitlementSummary;
      /** Phase 4 (8.5.4): the summary of the row the compare-and-set read, i.e. the state before this write. */
      before?: EntitlementSummary;
    }
  | { status: "stale"; changed: false; userId: bigint; userRef: string; entitlement: EntitlementSummary }
  /**
   * FIX-1: a second, different subscription that would grant access while the row holds another entitled one (two
   * checkouts paid at once; FIX-2: trial or paid, from any path). Nothing is written; the webhook cancels it at the
   * provider (a paid one is listed for a refund, webhook-apply.ts). Decided from the compare-and-set's own user read:
   * no extra statement. `entitlement` is the row's (entitled) state.
   */
  | { status: "duplicate"; changed: false; userId: bigint; userRef: string; entitlement: EntitlementSummary; kept: string }
  /**
   * The member holds a lifetime purchase: a subscription snapshot never replaces it (the pipeline cancels a
   * subscription that still bills). `live`: the incoming subscription still grants access (it would charge again).
   */
  | {
      status: "superseded";
      changed: false;
      userId: bigint;
      userRef: string;
      entitlement: EntitlementSummary;
      live: boolean;
      /** The lifetime order the row holds: its creation time decides what the pipeline refunds (security review M3). */
      lifetimeOrderId?: string;
    }
  /** A product we do not sell (another product of the provider account): never grants access. */
  | { status: "foreign_product"; changed: false }
  | { status: "unmatched"; changed: false }
  /** A paid lifetime order with a total of zero (a 100% discount, a manual order): never grants (security review L4). */
  | { status: "zero_amount"; changed: false }
  | { status: "error"; changed: false; userId: bigint; userRef: string; error: "cas_exhausted" };

export interface ApplyOptions {
  /** Provider time of the snapshot (the object's modification time). Null/absent: the snapshot's own providerTime. */
  eventTime?: Date | null;
  /** The adapter id written to users."billingProvider" with a first customer link (default: the configured provider). */
  provider?: string;
  /** Where the snapshot came from, for logs (P10 adds the reconcile task and the dev simulate hook). */
  source: ApplySource;
  /** Prefer this user when the caller already knows them. */
  userId?: bigint;
  /** Write time for `subscriptionUpdatedAt` and the summary clock (tests). Default: now. */
  now?: Date;
}

/** Where an applied snapshot came from. */
export type ApplySource = "webhook" | "api" | "reconcile" | "dev";

/** The two statements the compare-and-set needs. Prisma in production; a fake in unit tests. */
export interface SnapshotStore {
  /** One statement: every row matching the user id, our reference (the provider's external customer id) or the customer id. */
  findCandidates(keys: SnapshotKeys): Promise<SnapshotUser[]>;
  /**
   * `UPDATE users SET … WHERE id = $1 AND "subscriptionSourceAt" IS NOT DISTINCT FROM $2`.
   * Returns the number of rows written (0 when another writer won the race).
   */
  compareAndSet(id: bigint, expectedSourceAt: Date | null, data: SnapshotWrite & { subscriptionUpdatedAt: Date }): Promise<number>;
}

type UserDelegateClient = Pick<PrismaClient, "user">;

/** How a provider object is tied to a member: never by email (customers are created by our checkout with our ref). */
export type SnapshotKeys = { userId?: bigint; customerRef?: string; customerId?: string };

export function createPrismaSnapshotStore(db: UserDelegateClient): SnapshotStore {
  return {
    async findCandidates({ userId, customerRef, customerId }) {
      const or: Array<{ id: bigint } | { referenceId: string } | { billingCustomerId: string }> = [];
      if (userId !== undefined) or.push({ id: userId });
      if (customerRef) or.push({ referenceId: customerRef });
      if (customerId) or.push({ billingCustomerId: customerId });
      if (or.length === 0) return [];
      return db.user.findMany({ where: { OR: or }, select: SNAPSHOT_USER_SELECT, take: 3 });
    },
    async compareAndSet(id, expectedSourceAt, data) {
      const result = await db.user.updateMany({
        // Prisma renders `subscriptionSourceAt: null` as IS NULL, so this is null-safe equality.
        where: { id, subscriptionSourceAt: expectedSourceAt },
        data,
      });
      return result.count;
    },
  };
}

const prismaStore = createPrismaSnapshotStore(prisma);

export type ApplyLog = (level: "debug" | "info" | "warn" | "error", message: string, context: Record<string, string>) => void;
/** Logging must never fail a billing write (a throw here after the UPDATE would report `error`). `error` reaches Sentry. */
const defaultLog: ApplyLog = (level, message, context) => {
  try {
    if (level === "error") logger.error(message, new Error(message), context);
    else logger[level](message, context);
  } catch {
    // ignore
  }
};

/** What the entitlement fan-out (phase-04 plan 8.5.4, lib/billing/fanout.ts) gets after a write that landed. */
export type AppliedChange = {
  userId: bigint;
  userRef: string;
  before: EntitlementSummary;
  after: EntitlementSummary;
  /** The provider time of the snapshot, else the write time. */
  eventTime: Date;
  source: ApplySource;
  /**
   * P10 §5.4: why the client's view changed — `scheduled_change` when only the scheduled plan change moved, else
   * `snapshot`.
   */
  cause: "snapshot" | "scheduled_change";
};

export interface ApplyDeps {
  store: SnapshotStore;
  log: ApplyLog;
  /**
   * Post-CAS hook (phase-04 plan 8.5.4): runs once per write that landed (`applied && changed`), never for a stale,
   * unchanged or lost snapshot. Default: the entitlement fan-out (fanout.ts onEntitlementApplied) queued in
   * route()'s `after()` when the production store is used; a caller that injects its own `store` (tests,
   * scripts) owns its side effects and gets no fan-out unless it passes one.
   */
  afterApplied: (change: AppliedChange) => void;
  /**
   * Drops the member's queued pause edge jobs (security review M3b: a lifetime grant clears the pause window). Default:
   * the jobs statement when the production store is used; a caller with its own store passes one or gets none.
   */
  clearPauseJobs?: (userId: bigint) => Promise<void>;
}

/** The queued MEMBERSHIP_PAUSE_EDGE jobs of a member (what an unpause deletes by dedupe key; a lifetime member has none). */
export const clearPauseJobsSql = async (userId: bigint): Promise<void> => {
  await prisma.$executeRawUnsafe(`DELETE FROM jobs WHERE "userId" = $1 AND kind = 'MEMBERSHIP_PAUSE_EDGE' AND status = 'QUEUED'`, userId);
};

/**
 * The production hook: queues the fan-out in route()'s `after()` SYNCHRONOUSLY (inside the request, so Next keeps the
 * function alive for it); fanout.ts (the socket emit, the import release) loads inside the task. Outside a request
 * scope (a script) the fan-out runs detached.
 */
export const scheduleFanout = (change: AppliedChange): void => {
  const run = async (): Promise<void> => {
    const { onEntitlementApplied } = await import("./fanout");
    await onEntitlementApplied(change);
  };
  try {
    getRouteDeps().after(run);
  } catch {
    void run().catch((err: unknown) => defaultLog("warn", "[billing] entitlement fan-out failed", { error: err instanceof Error ? err.name : "unknown" }));
  }
};

/**
 * The member a provider object belongs to: the known user id (the caller checked ownership), then our reference (the
 * provider customer's external id, set by our checkout), then the stored provider customer id. The pick must also be
 * CONSISTENT with the object: a member whose stored customer id or reference differs from the object's is never
 * written (a forged or crossed object cannot move another member's access).
 */
export function pickSnapshotUser(candidates: readonly SnapshotUser[], keys: SnapshotKeys): SnapshotUser | null {
  const user =
    (keys.userId !== undefined ? candidates.find((c) => c.id === keys.userId) : undefined) ??
    (keys.customerRef ? candidates.find((c) => c.referenceId === keys.customerRef) : undefined) ??
    (keys.customerId ? candidates.find((c) => c.billingCustomerId === keys.customerId) : undefined) ??
    null;
  if (!user) return null;
  if (keys.customerRef && keys.customerRef !== user.referenceId) return null;
  if (keys.customerId && user.billingCustomerId && user.billingCustomerId !== keys.customerId) return null;
  // A crossed pair (our reference names one member, the provider customer is already linked to another) belongs to
  // neither: never write (the unique customer link would refuse it anyway, as a 500 the provider retries forever).
  if (keys.customerId && candidates.some((c) => c.id !== user.id && c.billingCustomerId === keys.customerId)) return null;
  return user;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  return (a ?? null) === (b ?? null);
}

/** True when writing `data` would change any persisted column of `user` (DB-06: no-op snapshots write nothing). */
export function changesAnything(user: object, data: object): boolean {
  const current = user as Record<string, unknown>;
  return Object.entries(data).some(([key, value]) => value !== undefined && !sameValue(current[key], value));
}

/**
 * P10 §5.4 `entitlement:changed.cause` of a write that landed: `scheduled_change` when the entitlement the client shows
 * is the same and only the scheduled plan change moved; `snapshot` otherwise.
 */
export function applyCause(
  user: Pick<SnapshotUser, "scheduledPlanKey" | "scheduledChangeAt">,
  data: P10SnapshotFields,
  before: EntitlementSummary,
  after: EntitlementSummary,
): "snapshot" | "scheduled_change" {
  const scheduledMoved =
    (data.scheduledPlanKey !== undefined && !sameValue(user.scheduledPlanKey ?? null, data.scheduledPlanKey)) ||
    (data.scheduledChangeAt !== undefined && !sameValue(user.scheduledChangeAt ?? null, data.scheduledChangeAt));
  return scheduledMoved && JSON.stringify(before) === JSON.stringify(after) ? "scheduled_change" : "snapshot";
}

/** How many times a lost compare-and-set re-reads before giving up (plan §8.11). */
export const CAS_ATTEMPTS = 3;

/**
 * Writes a subscription snapshot onto the matching user row with an optimistic compare-and-set on
 * `subscriptionSourceAt` (plan §8.11; ADB DB-06/DB-07, CA AP-06).
 *
 * - The user is found by the known id, then our reference (the provider's external customer id), then the stored
 *   provider customer id (one statement); never by email.
 * - A snapshot older than the stored provider time is `stale` and writes nothing.
 * - A snapshot that changes no persisted column is `applied` with `changed: false` and writes nothing.
 * - The write only lands when `subscriptionSourceAt` still holds the value read; otherwise another
 *   writer won, and the row is re-read and the decision made again (up to 3 attempts).
 * - `subscriptionUpdatedAt` is the write time; `subscriptionSourceAt` is only ever a provider time.
 */
export async function applySubscriptionSnapshot(
  snapshot: SubscriptionSnapshot,
  options: ApplyOptions,
  deps: Partial<ApplyDeps> = {},
): Promise<ApplyOutcome> {
  const store = deps.store ?? prismaStore;
  const log = deps.log ?? defaultLog;
  const afterApplied = deps.afterApplied ?? (deps.store ? undefined : scheduleFanout);
  const keys: SnapshotKeys = {
    userId: options.userId,
    customerRef: snapshot.customerRef || undefined,
    customerId: snapshot.customerId || undefined,
  };
  // A product we do not sell never grants the membership (another product of the provider account, a test product).
  const plan = resolveCatalogPlan(snapshot.productId);
  if (!plan || plan.planKey === "lifetime") {
    log("warn", "[billing] snapshot for a product outside the catalogue ignored", { source: options.source, subscription: snapshot.subscriptionId });
    return { status: "foreign_product", changed: false };
  }
  const sourceAt = options.eventTime ?? providerTimeOf(snapshot);
  let firstReadSourceAt: Date | null | undefined;
  let last: SnapshotUser | null = null;

  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const user = pickSnapshotUser(await store.findCandidates(keys), keys);
    if (!user) {
      log("warn", "[billing] no user for subscription snapshot", {
        source: options.source,
        subscription: snapshot.subscriptionId,
      });
      return { status: "unmatched", changed: false };
    }
    last = user;
    const now = options.now ?? new Date();

    // A lifetime member's row is never replaced by a subscription (the webhook pipeline cancels one that still bills).
    if (user.planInterval === LIFETIME_INTERVAL && isEntitled(user, now) && user.subscriptionId !== snapshot.subscriptionId) {
      return {
        status: "superseded",
        changed: false,
        userId: user.id,
        userRef: user.referenceId,
        entitlement: summarizeUserEntitlement(user, now),
        live: isEntitled(fieldsFromSnapshot(snapshot, {}), now),
        ...(user.subscriptionId ? { lifetimeOrderId: user.subscriptionId } : {}),
      };
    }

    // An untimed snapshot (API read) that lost the race to a timed writer (a webhook) yields: the
    // webhook's state is at least as new as what we read from the provider before it landed.
    const storedAt = user.subscriptionSourceAt;
    const lostToTimedWriter =
      !sourceAt &&
      firstReadSourceAt !== undefined &&
      storedAt !== null &&
      (firstReadSourceAt === null || storedAt.getTime() > firstReadSourceAt.getTime());
    if (firstReadSourceAt === undefined) firstReadSourceAt = storedAt;

    // A second entitled subscription next to the entitled one the row holds is a duplicate, trial or paid (an
    // entitled member cannot start a checkout, so it can only come from two checkouts opened at once). It is never
    // applied, whichever path brings it: the webhook (which cancels it at the provider, webhook-apply.ts), the activation
    // self-heal or a refresh. FIX-2 (review round 2): trial snapshots were exempt here because the webhook's
    // duplicate-trial guard runs before the apply, so the self-heal and the refresh (which never pass that guard)
    // replaced the member's entitled trial X with the second trial Y; nothing then cancelled X, which charged on day 8.
    if (
      user.subscriptionId &&
      user.subscriptionId !== snapshot.subscriptionId &&
      isEntitled(user, now) &&
      isEntitled(fieldsFromSnapshot(snapshot, {}), now)
    ) {
      log("warn", "[billing] duplicate subscription not applied", {
        source: options.source,
        subscription: snapshot.subscriptionId,
        kind: snapshot.trial ? "trial" : "paid",
      });
      return {
        status: "duplicate",
        changed: false,
        userId: user.id,
        userRef: user.referenceId,
        entitlement: summarizeUserEntitlement(user, now),
        kept: user.subscriptionId,
      };
    }
    if (lostToTimedWriter || !shouldApplySnapshot(user, snapshot, sourceAt, now)) {
      log("debug", "[billing] stale subscription snapshot ignored", {
        source: options.source,
        subscription: snapshot.subscriptionId,
        status: snapshot.status,
      });
      return { status: "stale", changed: false, userId: user.id, userRef: user.referenceId, entitlement: summarizeUserEntitlement(user, now) };
    }

    const fields = fieldsFromSnapshot(snapshot, getProductCatalog());
    // Record the first (and only) free trial. Never moves once set.
    // …except that a charge before the recorded end ends it there (P13-D28: never extends, never restarts).
    const trial = trialFieldsFromSnapshot(user, snapshot) ?? earlyTrialEndFromSnapshot(user, snapshot);
    const customerId = keys.customerId;
    // P10 §7.5: the scheduled plan change, the provider's paused-at, and the pause window cleared after a renewal.
    const p10 = p10FieldsFromSnapshot(snapshot, getProductCatalog(), user);
    const data: SnapshotWrite = {
      ...fields,
      ...p10,
      ...(trial ?? {}),
      providerSubscriptionStatus: snapshot.providerStatus,
      // Link the provider customer only when the row has none (and only by our own reference or the caller's user id).
      ...(customerId && !user.billingCustomerId ? { billingCustomerId: customerId } : {}),
      // The adapter that bills the row: with its first customer link, and when it takes the row back from a store.
      ...((customerId && !user.billingCustomerId) || isStoreId(user.billingProvider) ? { billingProvider: options.provider ?? BILLING_PROVIDER_INFO.id } : {}),
      // Never move the ordering key backwards (same-subscription stale events returned above; a
      // different subscription that wins on access keeps the newer of the two times).
      ...(sourceAt && (!storedAt || sourceAt.getTime() >= storedAt.getTime()) ? { subscriptionSourceAt: sourceAt } : {}),
    };

    if (!changesAnything(user, data)) {
      return { status: "applied", changed: false, userId: user.id, userRef: user.referenceId, entitlement: summarizeUserEntitlement(user, now) };
    }

    const written = await store.compareAndSet(user.id, storedAt, { ...data, subscriptionUpdatedAt: now });
    if (written === 1) {
      log("info", `[billing] ${options.source}: subscription applied`, {
        user: String(user.id),
        status: fields.subscriptionStatus ?? "none",
        interval: fields.planInterval ?? "none",
      });
      const before = summarizeUserEntitlement(user, now);
      const entitlement = summarizeUserEntitlement({ ...user, ...data, subscriptionUpdatedAt: now }, now);
      const cause = applyCause(user, data, before, entitlement);
      if (afterApplied) {
        try {
          afterApplied({ userId: user.id, userRef: user.referenceId, before, after: entitlement, eventTime: sourceAt ?? now, source: options.source, cause });
        } catch (err) {
          // The write landed; a failing hook must not turn it into an error (the fan-out is best-effort, §8.5.4).
          log("warn", "[billing] post-apply hook failed", { user: String(user.id), error: err instanceof Error ? err.name : "unknown" });
        }
      }
      return { status: "applied", changed: true, userId: user.id, userRef: user.referenceId, entitlement, before };
    }
    // 0 rows: another writer changed subscriptionSourceAt between our read and write. Re-read.
  }

  log("warn", "[billing] compare-and-set exhausted", {
    source: options.source,
    subscription: snapshot.subscriptionId,
  });
  return { status: "error", changed: false, userId: last!.id, userRef: last!.referenceId, error: "cas_exhausted" };
}

/** What a lifetime write replaced: the subscription the member held before (the pipeline cancels and pro-rates it). */
export type ReplacedSubscription = { subscriptionId: string; status: string | null; currentPeriodEnd: Date | null };

export type LifetimeOutcome = ApplyOutcome & { replaced?: ReplacedSubscription | null };

/**
 * A lifetime order onto the member's row (DESIGN "Lifetime"), with the same compare-and-set and fan-out as a
 * subscription snapshot:
 *   - a PAID (or partially refunded) order of the lifetime product with a total above zero grants: status `active`, no
 *     period end, planInterval `lifetime`, subscriptionId = the order id, and any pause window cleared (its queued edge
 *     jobs dropped: paid-for lifetime access is never paused). It replaces whatever subscription the row held (lifetime
 *     beats a subscription); `replaced` names that subscription so the caller ends it at the provider. A paid order
 *     totalling zero is `zero_amount`: nothing written, an error logged (ids only) for an operator (security review L4).
 *   - a FULLY refunded or void order revokes it, but only while the row still holds this order: status `cancelled`,
 *     currentPeriodEnd = the order's provider time (access ends now).
 * Anything else (a pending order, an order of another product) writes nothing. The order's own modification time is
 * the ordering key: an older order event than the stored one is `stale`.
 */
export async function applyLifetimeOrder(order: OrderSnapshot, options: ApplyOptions, deps: Partial<ApplyDeps> = {}): Promise<LifetimeOutcome> {
  const store = deps.store ?? prismaStore;
  const log = deps.log ?? defaultLog;
  const afterApplied = deps.afterApplied ?? (deps.store ? undefined : scheduleFanout);
  const clearPauseJobs = deps.clearPauseJobs ?? (deps.store ? undefined : clearPauseJobsSql);
  const resolved = resolveCatalogPlan(order.productId);
  if (!resolved || resolved.planKey !== "lifetime") return { status: "foreign_product", changed: false };
  const grant = order.status === "paid" || order.status === "partially_refunded";
  if (grant && order.totalCents <= 0) {
    log("error", "[billing] zero-amount lifetime order not granted", { source: options.source, order: order.orderId });
    return { status: "zero_amount", changed: false };
  }
  const revoke = order.status === "refunded" || order.status === "void";
  const keys: SnapshotKeys = { userId: options.userId, customerRef: order.customerRef || undefined, customerId: order.customerId || undefined };
  const sourceAt = options.eventTime ?? order.providerTime;
  let last: SnapshotUser | null = null;

  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const user = pickSnapshotUser(await store.findCandidates(keys), keys);
    if (!user) {
      log("warn", "[billing] no user for lifetime order", { source: options.source, order: order.orderId });
      return { status: "unmatched", changed: false };
    }
    last = user;
    const now = options.now ?? new Date();
    const summary = () => summarizeUserEntitlement(user, now);
    const holdsThis = user.subscriptionId === order.orderId;
    const storedAt = user.subscriptionSourceAt;
    if ((!grant && !revoke) || (revoke && !holdsThis)) {
      return { status: "applied", changed: false, userId: user.id, userRef: user.referenceId, entitlement: summary() };
    }
    if (holdsThis && sourceAt && storedAt && sourceAt.getTime() < storedAt.getTime()) {
      return { status: "stale", changed: false, userId: user.id, userRef: user.referenceId, entitlement: summary() };
    }
    const fields: SnapshotFields = grant
      ? {
          plan: "player",
          planInterval: LIFETIME_INTERVAL,
          subscriptionId: order.orderId,
          subscriptionStatus: "active",
          subscriptionProductId: order.productId,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
        }
      : {
          plan: null,
          planInterval: LIFETIME_INTERVAL,
          subscriptionId: order.orderId,
          subscriptionStatus: "cancelled",
          subscriptionProductId: order.productId,
          currentPeriodEnd: sourceAt ?? now,
          cancelAtPeriodEnd: false,
        };
    const data: SnapshotWrite = {
      ...fields,
      providerSubscriptionStatus: `order:${order.status}`,
      scheduledPlanKey: null,
      scheduledChangeAt: null,
      ...(grant ? { pausedFrom: null, pausedUntil: null } : {}),
      ...(order.customerId && !user.billingCustomerId ? { billingCustomerId: order.customerId } : {}),
      ...((order.customerId && !user.billingCustomerId) || isStoreId(user.billingProvider) ? { billingProvider: options.provider ?? BILLING_PROVIDER_INFO.id } : {}),
      ...(sourceAt && (!storedAt || sourceAt.getTime() >= storedAt.getTime()) ? { subscriptionSourceAt: sourceAt } : {}),
    };
    if (!changesAnything(user, data)) {
      return { status: "applied", changed: false, userId: user.id, userRef: user.referenceId, entitlement: summary() };
    }
    const replaced: ReplacedSubscription | null =
      grant && user.subscriptionId && !holdsThis && user.planInterval !== LIFETIME_INTERVAL && isEntitled(user, now)
        ? { subscriptionId: user.subscriptionId, status: user.subscriptionStatus, currentPeriodEnd: user.currentPeriodEnd }
        : null;
    const written = await store.compareAndSet(user.id, storedAt, { ...data, subscriptionUpdatedAt: now });
    if (written === 1) {
      log("info", `[billing] ${options.source}: lifetime ${grant ? "granted" : "revoked"}`, { user: String(user.id) });
      if (grant && (user.pausedFrom || user.pausedUntil) && clearPauseJobs) {
        // The window is cleared already (an edge job finding none does nothing); a failure here is only logged.
        await clearPauseJobs(user.id).catch((err: unknown) =>
          log("warn", "[billing] pause edge jobs not dropped", { user: String(user.id), error: err instanceof Error ? err.name : "unknown" }),
        );
      }
      const before = summary();
      const entitlement = summarizeUserEntitlement({ ...user, ...data, subscriptionUpdatedAt: now }, now);
      if (afterApplied) {
        try {
          afterApplied({ userId: user.id, userRef: user.referenceId, before, after: entitlement, eventTime: sourceAt ?? now, source: options.source, cause: "snapshot" });
        } catch (err) {
          log("warn", "[billing] post-apply hook failed", { user: String(user.id), error: err instanceof Error ? err.name : "unknown" });
        }
      }
      return { status: "applied", changed: true, userId: user.id, userRef: user.referenceId, entitlement, before, replaced };
    }
  }
  log("warn", "[billing] compare-and-set exhausted", { source: options.source, order: order.orderId });
  return { status: "error", changed: false, userId: last!.id, userRef: last!.referenceId, error: "cas_exhausted" };
}
