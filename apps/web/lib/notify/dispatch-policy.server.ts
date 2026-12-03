// The web side of the dispatch policy (phase-10 plan §8.11 "Dispatch rules", §11 build-plan rule 4): who a web producer
// may notify and how. One statement loads what every producer needs about its member (ref, role, entitlement, zone,
// the `notifications` prefs section, whether an enabled push device exists, the trial and plan columns), the per-user
// `account-v3` flag decides whether anything is written at all, and @repo/domain/notify/dispatch-rules decides the
// initial delivery statuses. The worker re-applies quiet hours, the budget and the failure policy at send time.
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import type { NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { entitledSql } from "@repo/db/billing/entitled-sql";
import { Prisma } from "@repo/db";
import { initialDelivery, type DeliveryStatusName } from "@repo/domain/notify/dispatch-rules";
import type { RawQueryClient } from "./jobs.server";

export const ACCOUNT_V3 = "account-v3" as const;

/** What a producer knows about the member it notifies. */
export interface NotifyUser {
  id: bigint;
  ref: string;
  role: "user" | "admin";
  isActive: boolean;
  /** isEntitled (the SQL twin) at the producer's clock. */
  member: boolean;
  timeZone: string | null;
  notifications: NotificationPrefs;
  hasDevice: boolean;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  planInterval: string | null;
  scheduledPlanKey: string | null;
}

interface Row {
  id: bigint;
  ref: string;
  role: string;
  isActive: boolean;
  member: boolean;
  timeZone: string | null;
  notifications: unknown;
  hasDevice: boolean;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean | null;
  planInterval: string | null;
  scheduledPlanKey: string | null;
}

/** One statement: the producers' view of these members (missing ids are simply absent). */
export function notifyUsersSql(ids: readonly bigint[], now: Date): Prisma.Sql {
  return Prisma.sql`SELECT u.id, u."referenceId" AS ref, u.role::text AS role, u."isActive", ${entitledSql("u", now)} AS member,
       u."timeZone", s.prefs -> 'notifications' AS notifications,
       EXISTS (SELECT 1 FROM push_subscriptions p WHERE p."userId" = u.id AND p."disabledAt" IS NULL) AS "hasDevice",
       u."trialStartedAt", u."trialEndsAt", u."cancelAtPeriodEnd", u."planInterval", u."scheduledPlanKey"
  FROM users u LEFT JOIN user_settings s ON s."userId" = u.id
 WHERE u.id = ANY(${ids.map((i) => i.toString())}::bigint[])`;
}

/** Prisma maps `timestamp(3)` to a Date read as UTC; values pass through. */
export async function loadNotifyUsers(db: RawQueryClient, ids: readonly bigint[], now: Date): Promise<Map<bigint, NotifyUser>> {
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<Row[]>(notifyUsersSql(ids, now));
  const out = new Map<bigint, NotifyUser>();
  for (const r of rows) {
    out.set(BigInt(r.id), {
      id: BigInt(r.id),
      ref: r.ref,
      role: r.role === "ADMIN" ? "admin" : "user",
      isActive: r.isActive === true,
      member: r.member === true,
      timeZone: r.timeZone,
      notifications: NotificationPrefs.parse(r.notifications && typeof r.notifications === "object" ? r.notifications : {}),
      hasDevice: r.hasDevice === true,
      trialStartedAt: r.trialStartedAt,
      trialEndsAt: r.trialEndsAt,
      cancelAtPeriodEnd: r.cancelAtPeriodEnd === true,
      planInterval: r.planInterval,
      scheduledPlanKey: r.scheduledPlanKey,
    });
  }
  return out;
}

export async function loadNotifyUser(db: RawQueryClient, id: bigint, now: Date): Promise<NotifyUser | null> {
  return (await loadNotifyUsers(db, [id], now)).get(id) ?? null;
}

export type FlagCheck = (user: Pick<NotifyUser, "ref" | "role" | "member">) => Promise<boolean>;

/** The real check: the member's flags as the web evaluates them for that member (PostHog, FLAGS_OVERRIDE in tests). */
export const accountV3For: FlagCheck = async (user) => {
  const { getFlags } = await import("@/lib/flags");
  const flags = await getFlags({ user: { ref: user.ref, role: user.role }, entitlement: { member: user.member } });
  return flags[ACCOUNT_V3] === true;
};

let flagCheck: FlagCheck = accountV3For;

/** Test seam: replaces the flag check (returns the restore function). Integration tests use the real one. */
export function setAccountV3Check(next: FlagCheck): () => void {
  const previous = flagCheck;
  flagCheck = next;
  return () => {
    flagCheck = previous;
  };
}

/** `account-v3` for this member (every producer asks before it writes anything). */
export function accountV3On(user: Pick<NotifyUser, "ref" | "role" | "member">): Promise<boolean> {
  return flagCheck(user);
}

/** The initial statuses of a new row for this member, or null when neither medium would send it. */
export function plannedDelivery(
  kind: NotificationKindName,
  user: Pick<NotifyUser, "notifications" | "hasDevice">,
): { pushStatus: DeliveryStatusName; emailStatus: DeliveryStatusName } | null {
  const d = initialDelivery(kind, user.notifications.channels, user.hasDevice);
  return d.pushStatus === "PENDING" || d.emailStatus === "PENDING" ? d : null;
}

/** route() `gate` of every P10 notification route: 404 while `account-v3` is off for the viewer. */
export function accountV3Gate(viewer: { ref: string; role: "user" | "admin"; entitlement: { member: boolean } }): Promise<boolean> {
  return accountV3On({ ref: viewer.ref, role: viewer.role, member: viewer.entitlement.member });
}
