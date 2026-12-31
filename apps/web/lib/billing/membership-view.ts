/**
 * The membership view model (P10 §8.1): `deriveMembershipView(row, now, options)` turns the billing columns of the
 * viewer row into the state the Membership page, its modals and the Settings row render. DB-only (billing GETs never
 * call the provider), pure (no database, no network, no React), and re-derived on every read, so the server and the
 * tests share it.
 *
 * Server states (first match wins, §8.1): free, lifetime, paused, trial_cancelled, trial, past_due, cancelling,
 * switching, expired, active_yearly, active. `lifetime` is the one-time purchase (users."planInterval" `lifetime`):
 * no renewal date, no switch, cancel, resume or pause; only the billing history and the provider portal. With the client-only `loading` and `error` these are the 13 designed states
 * of §4.15 (the boards' 12 plus `paused`).
 */
import type { MembershipNote } from "@repo/contracts/http/billing.plain";
import type { MembershipView, MembershipViewState } from "@repo/contracts/http/billing";
import type { EntitlementRecord, TrialColumns } from "./entitlement-rules";
import { isEntitled, LIFETIME_INTERVAL } from "./entitlement-rules";
import { DEFAULT_MEMBERSHIP_LOCALE, formatDateShort } from "./format";
import { isPauseEligible, type PauseMode } from "./pause-rules";
import { LIFETIME_PRODUCT, PLAN_NAME, resolvePlanFromProductId, type BillingInterval, type ProductCatalog, type ProductKey } from "./plans";
import { isInTrial, isTrialEligible, NEVER_STARTED_STATUSES, trialDayNumber, trialDaysLeft } from "./trial-rules";

/** The server-derived states (= `MEMBERSHIP_VIEW_STATES` of CT/http/billing.plain.ts; the test asserts they agree). */
export const MEMBERSHIP_VIEW_STATES = [
  "active",
  "active_yearly",
  "trial",
  "trial_cancelled",
  "cancelling",
  "switching",
  "past_due",
  "lifetime",
  "expired",
  "free",
  "paused",
] as const satisfies readonly MembershipViewState[];

/** The two states only the client renders (navigation skeleton, failed fetch). */
export const MEMBERSHIP_CLIENT_STATES = ["loading", "error"] as const;
export type MembershipScreenState = MembershipViewState | (typeof MEMBERSHIP_CLIENT_STATES)[number];

/** Name of the one-time lifetime purchase on every membership surface (= CT billing.plain VIEW_PLAN_NAMES[1]). */
export const LIFETIME_PLAN_NAME = "Coaching Lifetime";

export type { MembershipNote, MembershipView, MembershipViewState };
export type MembershipPlanKey = ProductKey;
export type MembershipActions = MembershipView["actions"];

/** `payment.reason` is at most this long on the wire (contract `max(200)`). */
const PAYMENT_REASON_MAX = 200;

/** The viewer-row columns the view reads (all in the viewer select, §8.1). */
export interface MembershipRow extends EntitlementRecord, TrialColumns {
  role?: "USER" | "ADMIN" | string | null;
  billingCustomerId?: string | null;
  scheduledPlanKey?: string | null;
  scheduledChangeAt?: Date | null;
  /** The provider's own paused-at (D6 fallback `PAUSE_MODE=provider` only). */
  pausedAt?: Date | null;
  pausedFrom?: Date | null;
  pausedUntil?: Date | null;
  lastPausedAt?: Date | null;
  lastPaymentFailedAt?: Date | null;
  lastPaymentFailureReason?: string | null;
  membershipEndedAt?: Date | null;
}

export interface MembershipViewOptions {
  catalog: ProductCatalog;
  /** `PAUSE_MODE` (default `defer`; parse the env with `parsePauseMode`). */
  pauseMode?: PauseMode;
  /** `BILLING_PAYWALL=off` (dev): adds the `paywall_off` note. */
  paywallOff?: boolean;
  /** When the member asked to cancel, if a caller knows it (audit log); else null. */
  cancelledAt?: Date | null;
  /** The provider's next retry of a failed charge, only when known (inv-acct Q22). */
  nextRetryAt?: Date | null;
  /** Locale and `User.timeZone` for the dates inside `summary` (pill dates such as "Cancels 12 Nov"). */
  locale?: string;
  timeZone?: string;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

const GRACE: ReadonlySet<string> = new Set(["on_hold", "past_due"]);

/** Which state (§8.1 table, first match wins) and the pause phase when paused. */
function classify(
  row: MembershipRow,
  now: Date,
  entitled: boolean,
  trialActive: boolean,
  planKey: MembershipPlanKey | null,
  interval: BillingInterval | null,
): { state: MembershipViewState; phase: "scheduled" | "active" | null } {
  const t = now.getTime();
  // 1
  if (!row.subscriptionId) return { state: row.trialStartedAt ? "expired" : "free", phase: null };
  // 2
  if (row.subscriptionStatus === "pending") return { state: "free", phase: null };
  // A lifetime purchase while it grants access (a refunded one is `expired` below, rule 9).
  if (entitled && (row.planInterval === LIFETIME_INTERVAL || planKey === "lifetime")) return { state: "lifetime", phase: null };
  // 3
  if (row.pausedFrom && row.pausedUntil && t < row.pausedUntil.getTime()) {
    return { state: "paused", phase: t < row.pausedFrom.getTime() ? "scheduled" : "active" };
  }
  if (row.subscriptionStatus === "paused") return { state: "paused", phase: "active" };
  // 4, 5
  if (trialActive && row.cancelAtPeriodEnd) return { state: "trial_cancelled", phase: null };
  if (trialActive) return { state: "trial", phase: null };
  // 6
  if (entitled && GRACE.has(row.subscriptionStatus ?? "")) return { state: "past_due", phase: null };
  // 7
  if (entitled && row.cancelAtPeriodEnd) return { state: "cancelling", phase: null };
  // 8
  if (entitled && row.scheduledPlanKey && row.scheduledChangeAt && row.scheduledChangeAt.getTime() > t) {
    return { state: "switching", phase: null };
  }
  // 9
  if (!entitled) return { state: "expired", phase: null };
  // 10, 11 (a held subscription on a product outside the catalogue reads by its stored interval)
  return { state: interval === "year" ? "active_yearly" : "active", phase: null };
}

function pauseWindow(row: MembershipRow, phase: "scheduled" | "active" | null): MembershipView["pause"] {
  if (!phase) return null;
  // D6 window when set; under the provider-pause fallback the provider's paused-at and the period end bound it.
  const from = row.pausedFrom ?? row.pausedAt ?? null;
  const until = row.pausedUntil ?? row.currentPeriodEnd ?? null;
  if (!from || !until) return null;
  return { phase, from: from.toISOString(), until: until.toISOString() };
}

function actionsFor(
  state: MembershipViewState,
  phase: "scheduled" | "active" | null,
  ctx: { pauseEligible: boolean; portal: boolean; trialInterval: BillingInterval | null; trialEligible: boolean; knownPlan: boolean },
): MembershipActions {
  const a: MembershipActions = {
    switchTo: [],
    cancel: false,
    resume: false,
    keepYearly: false,
    pause: false,
    cancelPause: false,
    resumeNow: false,
    updatePayment: false,
    portal: ctx.portal,
    renew: false,
    startTrial: false,
  };
  switch (state) {
    case "active":
      a.switchTo = ctx.knownPlan ? ["yearly"] : [];
      a.cancel = true;
      a.pause = ctx.pauseEligible;
      break;
    case "active_yearly":
      a.switchTo = ctx.knownPlan ? ["monthly"] : [];
      a.cancel = true;
      a.pause = ctx.pauseEligible;
      break;
    case "lifetime":
      // Paid once: nothing to switch, cancel, resume or pause; the portal (receipts) stays.
      break;
    case "trial":
      a.switchTo = ctx.trialInterval === "year" ? ["monthly"] : ["yearly"];
      a.cancel = true;
      break;
    case "trial_cancelled":
    case "cancelling":
      a.resume = true;
      break;
    case "switching":
      a.keepYearly = true;
      break;
    case "past_due":
      a.updatePayment = true;
      break;
    case "paused":
      if (phase === "scheduled") a.cancelPause = true;
      else a.resumeNow = true;
      break;
    case "expired":
      a.renew = true;
      break;
    case "free":
      if (ctx.trialEligible) a.startTrial = true;
      else a.renew = true;
      break;
  }
  return a;
}

export type PillTone = "good" | "warn" | "bad" | "neutral";

/** The pill, the Settings row and the plan card's line while the paywall is off and no plan is held (fix-r23 B). */
export const FREE_FOR_NOW_LABEL = "Free for now";

/**
 * BILLING_PAYWALL=off and no plan held (fix-r23 B): every member page opens for them and nothing is on sale, so the
 * screen says membership is free for now instead of "No membership · Inactive" with a trial to start.
 */
export function isFreeForNow(view: Pick<MembershipView, "state"> & { notes?: readonly MembershipNote[] }): boolean {
  return view.state === "free" && (view.notes?.includes("paywall_off") ?? false);
}

/**
 * The status pill of the plan card (§4.15 "Pill" column). Dates are short ("12 Nov") in the viewer's locale and zone.
 */
export function membershipPill(
  view: Pick<MembershipView, "state" | "periodEnd" | "trial"> & { notes?: readonly MembershipNote[] },
  options: { locale?: string; timeZone?: string; now?: Date } = {},
): { text: string; tone: PillTone } {
  if (isFreeForNow(view)) return { text: FREE_FOR_NOW_LABEL, tone: "good" };
  const locale = options.locale ?? DEFAULT_MEMBERSHIP_LOCALE;
  const short = (value: string | null) => formatDateShort(value, locale, options.timeZone, options.now);
  switch (view.state) {
    case "active":
    case "active_yearly":
      return { text: "Active", tone: "good" };
    case "lifetime":
      return { text: "Lifetime", tone: "good" };
    case "trial":
      return { text: "Trial", tone: "warn" };
    case "trial_cancelled":
      return { text: `Trial ends ${short(view.trial.endsAt ?? view.periodEnd)}`, tone: "warn" };
    case "cancelling":
      return { text: `Cancels ${short(view.periodEnd)}`, tone: "warn" };
    case "switching":
      return { text: "Switching", tone: "warn" };
    case "past_due":
      return { text: "Payment issue", tone: "bad" };
    case "paused":
      return { text: "Paused", tone: "warn" };
    case "expired":
      return { text: "Ended", tone: "neutral" };
    case "free":
      return { text: "Inactive", tone: "neutral" };
  }
}

/** The plan card's title ("Coaching", "Coaching · yearly", "Coaching Lifetime"; boards' `d[0]`). */
export function planDisplayName(view: Pick<MembershipView, "state" | "plan">): string {
  if (view.state === "free") return "No membership";
  if (view.plan.key === "lifetime") return LIFETIME_PLAN_NAME;
  return view.plan.interval === "year" ? `${PLAN_NAME} · yearly` : PLAN_NAME;
}

/**
 * The Settings row summary (§8.1, the boards' `M.summary`): `free` → "No membership"; `trial*` → "Coaching · trial";
 * `paused` → "Coaching · paused"; `lifetime` → "Coaching · lifetime"; else "{plan display name} · {pill}" with the
 * pill's first letter lowercased (the board lowercases the whole pill; a date such as "12 Nov" keeps its casing here).
 */
export function membershipSummary(
  view: Pick<MembershipView, "state" | "plan" | "periodEnd" | "trial"> & { notes?: readonly MembershipNote[] },
  options: { locale?: string; timeZone?: string; now?: Date } = {},
): string {
  if (isFreeForNow(view)) return FREE_FOR_NOW_LABEL;
  if (view.state === "free") return "No membership";
  if (view.state === "trial" || view.state === "trial_cancelled") return `${PLAN_NAME} · trial`;
  if (view.state === "paused") return `${PLAN_NAME} · paused`;
  if (view.state === "lifetime") return `${PLAN_NAME} · lifetime`;
  const pill = membershipPill(view, options).text;
  return `${planDisplayName(view)} · ${pill.charAt(0).toLowerCase()}${pill.slice(1)}`;
}

/** §8.1 `deriveMembershipView(row, now)`. */
export function deriveMembershipView(row: MembershipRow, now: Date, options: MembershipViewOptions): MembershipView {
  const entitled = isEntitled(row, now);
  const trialCols = { trialStartedAt: row.trialStartedAt ?? null, trialEndsAt: row.trialEndsAt ?? null };
  const trialActive = entitled && isInTrial(trialCols, now);

  const resolved = resolvePlanFromProductId(row.subscriptionProductId, options.catalog);
  const rowInterval: BillingInterval | null =
    row.planInterval === "year" || row.planInterval === "month" ? row.planInterval : null;
  const lifetimeRow = row.planInterval === LIFETIME_INTERVAL;
  // A lifetime row is the lifetime plan even when this environment's catalogue does not list its product.
  const planKey: MembershipPlanKey | null = lifetimeRow ? "lifetime" : (resolved?.planKey ?? null);
  const interval = planKey === "lifetime" ? null : (resolved?.interval ?? rowInterval);

  const { state, phase } = classify(row, now, entitled, trialActive, planKey, interval);

  const pauseEligible = isPauseEligible({
    state,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    lastPausedAt: row.lastPausedAt ?? null,
    currentPeriodEnd: row.currentPeriodEnd,
    mode: options.pauseMode ?? "defer",
    knownProduct: !!resolved,
    now,
  });
  // A subscription that never started (pending checkout) is not "held" for the trial rule.
  const heldSubscriptionId = NEVER_STARTED_STATUSES.has(row.subscriptionStatus ?? "") ? null : row.subscriptionId;
  const trialEligible = isTrialEligible({ ...trialCols, subscriptionId: heldSubscriptionId });

  const actions = actionsFor(state, phase, {
    pauseEligible,
    portal: !!row.billingCustomerId,
    trialInterval: interval,
    trialEligible,
    knownPlan: planKey === "monthly" || planKey === "yearly",
  });

  const showPlan = state !== "free";
  const plan: MembershipView["plan"] = {
    key: showPlan ? planKey : null,
    name: !showPlan ? null : planKey === "lifetime" ? LIFETIME_PLAN_NAME : PLAN_NAME,
    priceCents: !showPlan ? null : planKey === "lifetime" ? LIFETIME_PRODUCT.priceCents : (resolved?.priceCents ?? null),
    currency: "USD",
    interval: showPlan ? interval : null,
  };

  const rawScheduled = row.scheduledPlanKey;
  const scheduledKey: "monthly" | "yearly" | null = rawScheduled === "monthly" || rawScheduled === "yearly" ? rawScheduled : null;
  const scheduledChange =
    scheduledKey && row.scheduledChangeAt && row.scheduledChangeAt.getTime() > now.getTime()
      ? { planKey: scheduledKey, effectiveAt: row.scheduledChangeAt.toISOString() }
      : null;

  const notes: MembershipNote[] = [];
  if (row.role === "ADMIN" && (state === "free" || state === "expired")) notes.push("admin_no_membership");
  if (options.paywallOff) notes.push("paywall_off");
  // Free for now (fix-r23 B): no trial to start and nothing to renew while everything is open.
  if (isFreeForNow({ state, notes })) {
    actions.startTrial = false;
    actions.renew = false;
  }

  // An ended membership reports when it ended (P4's membershipEndedAt) where the row has it.
  // Expired: when it ended. A trial that ended without a charge has no period end: its trial end is the date
  // (verify-1 UI 3: "Ended on —" for a used trial).
  const periodEnd =
    state === "lifetime" ? null : state === "expired" ? iso(row.membershipEndedAt ?? row.currentPeriodEnd ?? (row.trialStartedAt ? row.trialEndsAt : null)) : iso(row.currentPeriodEnd);

  const view: Omit<MembershipView, "summary"> = {
    state,
    plan,
    periodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    cancelledAt: row.cancelAtPeriodEnd ? iso(options.cancelledAt) : null,
    trial: {
      active: trialActive,
      used: !!row.trialStartedAt,
      startedAt: iso(row.trialStartedAt),
      endsAt: iso(row.trialEndsAt),
      day: trialActive ? trialDayNumber(row.trialStartedAt ?? null, now) : null,
      daysLeft: trialActive ? trialDaysLeft(row.trialEndsAt ?? null, now) : 0,
    },
    scheduledChange,
    pause: state === "paused" ? pauseWindow(row, phase) : null,
    payment: {
      lastFailedAt: iso(row.lastPaymentFailedAt),
      reason: row.lastPaymentFailureReason ? row.lastPaymentFailureReason.slice(0, PAYMENT_REASON_MAX) : null,
      nextRetryAt: iso(options.nextRetryAt),
    },
    actions,
    notes,
    freshness: { source: "db", subscriptionUpdatedAt: iso(row.subscriptionUpdatedAt) },
  };
  return {
    ...view,
    summary: membershipSummary(view, { locale: options.locale, timeZone: options.timeZone, now }),
  };
}

/** Whether the membership modals may open in this state (§4.16 "Hidden", §8.5). */
export function canOpenSwitchPlan(view: Pick<MembershipView, "actions">): boolean {
  return view.actions.switchTo.length > 0;
}

/** The cancel flow's entry step (§8.5): offers for paid states, `trial_offer` for a trial, closed otherwise. */
export function cancelFlowEntry(
  view: Pick<MembershipView, "state" | "actions" | "plan">,
): { step: "offer" | "reason" | "trial_offer"; offers: { pause: boolean; yearly: boolean }; offerShown: "pause" | "yearly" | "both" | "none" } | null {
  if (view.state === "trial") return { step: "trial_offer", offers: { pause: false, yearly: false }, offerShown: "none" };
  if (view.state !== "active" && view.state !== "active_yearly") return null;
  const pause = view.actions.pause;
  const yearly = view.state === "active" && view.actions.switchTo.includes("yearly");
  const offerShown = pause && yearly ? "both" : pause ? "pause" : yearly ? "yearly" : "none";
  return { step: pause || yearly ? "offer" : "reason", offers: { pause, yearly }, offerShown };
}
