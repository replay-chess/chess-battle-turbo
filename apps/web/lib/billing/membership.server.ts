// The membership view for a viewer (phase-10 plan §5.2 "Membership", §7.3 BIL-3, §8.1): `deriveMembershipView` over
// the billing columns the viewer statement already read (lib/auth/viewer.ts MEMBERSHIP_COLUMNS), so the page's first
// paint and `GET /api/billing/membership` cost 0 extra statements and never reach the payment provider.
import "server-only";
import type { MembershipView } from "@repo/contracts/http/billing";
import { Prisma } from "@repo/db";
import type { Viewer, ViewerBillingRow } from "@/lib/auth/viewer";
import { isPaywallEnabled } from "@/lib/auth/membership";
import { p10WebEnv } from "@/lib/p10/env.server";
import { deriveMembershipView, type MembershipRow } from "./membership-view";
import { parsePauseMode, type PauseMode } from "./pause-rules";
import { getProductCatalog } from "./products";
import { DEFAULT_MEMBERSHIP_LOCALE } from "./format";

type Env = Readonly<Record<string, string | undefined>>;

/** `PAUSE_MODE` through the P10 env module (an unrelated P10 env problem never breaks the membership page). */
export function pauseModeOf(env: Env = process.env): PauseMode {
  try {
    return p10WebEnv(env).pauseMode;
  } catch {
    return parsePauseMode(env.PAUSE_MODE);
  }
}

/** The view's input row from the viewer (or a users row read by a billing route after a write). */
export function membershipRowOf(row: ViewerBillingRow): MembershipRow {
  return {
    plan: row.plan,
    planInterval: row.planInterval,
    subscriptionId: row.subscriptionId,
    subscriptionStatus: row.subscriptionStatus,
    subscriptionProductId: row.subscriptionProductId,
    currentPeriodEnd: row.currentPeriodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    subscriptionUpdatedAt: row.subscriptionUpdatedAt,
    trialStartedAt: row.trialStartedAt,
    trialEndsAt: row.trialEndsAt,
    role: row.role,
    billingCustomerId: row.billingCustomerId,
    scheduledPlanKey: row.scheduledPlanKey ?? null,
    scheduledChangeAt: row.scheduledChangeAt ?? null,
    pausedAt: row.pausedAt ?? null,
    pausedFrom: row.pausedFrom ?? null,
    pausedUntil: row.pausedUntil ?? null,
    lastPausedAt: row.lastPausedAt ?? null,
    lastPaymentFailedAt: row.lastPaymentFailedAt ?? null,
    lastPaymentFailureReason: row.lastPaymentFailureReason ?? null,
    membershipEndedAt: row.membershipEndedAt ?? null,
  };
}

/** The users columns a billing route re-reads after a write (the same set as the viewer's billing row). */
export const MEMBERSHIP_ROW_SELECT = {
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
  role: true,
  billingCustomerId: true,
  timeZone: true,
  pausedFrom: true,
  pausedUntil: true,
  scheduledPlanKey: true,
  scheduledChangeAt: true,
  pausedAt: true,
  lastPausedAt: true,
  lastPaymentFailedAt: true,
  lastPaymentFailureReason: true,
  membershipEndedAt: true,
} as const;

/** §8.1 for one billing row at `now`. */
export function membershipViewOf(row: ViewerBillingRow, now: Date, env: Env = process.env, cancelledAt: Date | null = null): MembershipView {
  return deriveMembershipView(membershipRowOf(row), now, {
    catalog: getProductCatalog(),
    pauseMode: pauseModeOf(env),
    paywallOff: !isPaywallEnabled(env),
    locale: DEFAULT_MEMBERSHIP_LOCALE,
    timeZone: row.timeZone || "UTC",
    cancelledAt,
  });
}

/** The viewer's membership view (0 statements: the viewer row carries every column). */
export function getMembership(viewer: Viewer, now: Date, env: Env = process.env): MembershipView {
  const row = viewer.billing.row;
  if (!row) throw new Error("getMembership: the viewer carries no billing row (hand-built viewer)");
  return membershipViewOf(row, now, env);
}

/** The audit action the cancel flow writes (BIL-10); its `at` is "You cancelled on {date}" (§4.15 cancelling). */
export const CANCEL_AUDIT_ACTION = "billing.cancel_scheduled";

type RawReader = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

/**
 * The view with the cancellation date (FIX-1, verify-1 m14): only a `cancelling` member costs one more statement, the
 * latest `billing.cancel_scheduled` audit row of their subscription (`audit_logs (targetType, targetId)` index).
 */
export async function getMembershipWithFacts(viewer: Viewer, now: Date, db: RawReader, env: Env = process.env): Promise<MembershipView> {
  const view = getMembership(viewer, now, env);
  const row = viewer.billing.row;
  if (view.state !== "cancelling" || !row?.subscriptionId) return view;
  const [hit] = await db.$queryRaw<{ at: Date }[]>(Prisma.sql`
    SELECT at FROM audit_logs WHERE "targetType" = 'subscription' AND "targetId" = ${row.subscriptionId} AND action = ${CANCEL_AUDIT_ACTION}
     ORDER BY at DESC LIMIT 1`);
  return hit ? membershipViewOf(row, now, env, new Date(hit.at)) : view;
}

/**
 * BIL-3's ETag (`"<state>.<subscriptionUpdatedAt>"`, plan §7.1) plus the time-driven parts of the view (the trial day
 * and the pause phase), so a 304 never keeps "DAY 3 OF 7" past midnight.
 */
export function membershipEtag(view: MembershipView): string {
  const at = view.freshness.subscriptionUpdatedAt ? Date.parse(view.freshness.subscriptionUpdatedAt).toString(36) : "0";
  return `${view.state}.${at}.${view.trial.day ?? "-"}.${view.pause?.phase ?? "-"}`;
}
