// Every string of the Membership page and its two dialogs (phase-10 plan §4.15-4.17; boards V4Membership*,
// V4PlanSwitch, V4CancelSub). Pure: views, dates and amounts in, words out (copy.test.ts walks every state).
//
// Provider-neutral by rule (build plan A7; payments move to another provider after the feature phases): the copy never
// names the payment provider ("Card on file with our payment provider"). The refund wording lives in ONE place,
// `MONEY_BACK`: the owner's 15-day money-back guarantee as the Terms define it (from the first paid charge, once per
// person), read by the cancel flow's `REFUND_POLICY` and the lifetime card.
import type { MembershipView } from "@repo/contracts/http/billing";
import { BILLING_PLANS, PLAN_NAME } from "@/lib/billing/plans";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import {
  DEFAULT_MEMBERSHIP_LOCALE,
  formatCents,
  formatDateLong,
  formatDateShort,
  formatMonthName,
  formatPlanPrice,
  yearlyPerMonthCents,
  yearlySavePercent,
} from "@/lib/billing/format";
import { storeBillingCopy, type StoreBillingCopy } from "@/lib/billing/stores/copy";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { LIFETIME_COPY, MONEY_BACK_DAYS, periodEndPassed, RENEWAL_UNCONFIRMED, SUPPORT_EMAIL } from "@/lib/billing/copy";

/** The guarantee in one phrase (Terms: a full refund within MONEY_BACK_DAYS days of the first paid charge, once per person). */
const MONEY_BACK = `money back within ${MONEY_BACK_DAYS} days of the first payment, once per person: write to ${SUPPORT_EMAIL}.`;

/**
 * The refund sentence of the cancel flow (§4.17 "keep note"). It says what the published Terms and Help say (P11 Q6:
 * a MONEY_BACK_DAYS-day money-back guarantee on new memberships, ask by email; FIX-1 verify-1 m18: the old "No refund
 * for the current month" contradicted them). One string: change it here only.
 */
export const REFUND_POLICY = `Nothing more is charged. A new membership can still get its ${MONEY_BACK}`;

/** The lifetime card's note: nothing renews; the same guarantee covers the one payment. */
export const LIFETIME_REFUND_NOTE = `No renewals, nothing more to pay. Changed your mind? You can get your ${MONEY_BACK}`;

export type DateCtx = { locale?: string; timeZone?: string; now?: Date };

const L = (ctx: DateCtx) => ctx.locale ?? DEFAULT_MEMBERSHIP_LOCALE;
export const longDate = (v: string | null | undefined, ctx: DateCtx) => formatDateLong(v ?? null, L(ctx), ctx.timeZone);
export const shortDate = (v: string | null | undefined, ctx: DateCtx) => formatDateShort(v ?? null, L(ctx), ctx.timeZone, ctx.now);
export const monthName = (v: string | null | undefined, ctx: DateCtx) => formatMonthName(v ?? null, L(ctx), ctx.timeZone);

const MONTHLY = BILLING_PLANS.monthly.priceCents;
const YEARLY = BILLING_PLANS.yearly.priceCents;
export const SAVE_PERCENT = yearlySavePercent();
export const YEARLY_PER_MONTH = formatCents(yearlyPerMonthCents());
export const MONTHLY_PRICE = formatPlanPrice(MONTHLY);
export const YEARLY_PRICE = formatPlanPrice(YEARLY);

export const PAGE = {
  title: "Membership",
  yourPlan: "Your plan",
  billing: "Billing",
  manageBilling: "Manage billing",
  update: "Update",
  cardOnFile: "Card on file with our payment provider",
  noCard: "No card on file yet",
  invoices: "Invoices",
  noInvoices: "No invoices yet",
  degraded: "Billing details are taking a while.",
  openPortal: "Open billing portal",
  loadError: "Couldn't load your membership. Request failed. Your plan is not affected.",
  tryAgain: "Try again",
  refreshFailed: "Your change was saved but we couldn't refresh it yet.",
  reload: "Reload",
  adminNote: "Admin access doesn't need a membership",
  paywallOff: "Billing paywall is off in this environment (BILLING_PAYWALL=off).",
  notConfigured: "Billing is not available right now.",
  portalFailed: "Couldn't open the billing portal. Try again.",
  paymentReturn: "Thanks. We're checking your payment.",
  getSupport: "Get support",
} as const;

export const INCLUDED_ITEMS = [
  "Analysis of your Chess.com and Lichess games",
  "Your Weakness Profile and recurring mistakes",
  "Daily puzzles built from your mistakes",
  "Coach questions (fair use), lessons and tournaments",
] as const;

/** "Included in your membership" (paid states, ✓) / "Your membership includes" (free, expired, +). */
export function includedList(view: Pick<MembershipView, "state">): { title: string; mark: "check" | "plus" } {
  const unpaid = view.state === "free" || view.state === "expired";
  return unpaid ? { title: "Your membership includes", mark: "plus" } : { title: "Included in your membership", mark: "check" };
}

export type PlanCardCopy = { title: string; line: string; sub: string };

/**
 * A member who holds the lifetime purchase (the `lifetime` state, or the lifetime plan on a state that still holds
 * access). A refunded lifetime (expired) reads as any ended membership.
 */
export function isLifetimeView(view: Pick<MembershipView, "state" | "plan">): boolean {
  return view.state === "lifetime" || (view.plan.key === "lifetime" && view.state !== "expired" && view.state !== "free");
}

/** The words for a membership a store bills, or null for ours. */
export function storeCopyOf(view: { managedBy?: MembershipView["managedBy"] }): StoreBillingCopy | null {
  return view.managedBy === "app_store" || view.managedBy === "google_play" ? storeBillingCopy(view.managedBy) : null;
}

/**
 * The plan card of a store-managed membership: who bills it instead of a price (only the store knows it), and nothing
 * promised that is the store's to decide (retries, refunds). An ended one reads like any other.
 */
function storePlanCard(view: MembershipView, store: StoreBillingCopy, ctx: DateCtx): PlanCardCopy | null {
  const title = planTitle(view);
  const end = longDate(view.periodEnd, ctx);
  if (isLifetimeView(view)) return { title, line: "Paid once · yours for life", sub: `Bought with ${store.inSentence}. Your receipt and refunds are there.` };
  switch (view.state) {
    case "active":
    case "active_yearly":
      return { title, line: store.billedBy, sub: renewalSub(view.periodEnd, ctx) };
    case "trial": {
      const days = view.trial.daysLeft;
      const charge = shortDate(view.trial.endsAt, ctx);
      return {
        title,
        line: `Trial · ${days} ${days === 1 ? "day" : "days"} left`,
        sub: `${store.billedBy} from ${charge}. Cancel there at least a day before and you won't be charged.`,
      };
    }
    case "switching":
      return { title, line: store.billedBy, sub: `Changes to ${view.scheduledChange?.planKey ?? "the new plan"} on ${longDate(view.scheduledChange?.effectiveAt ?? view.periodEnd, ctx)}.` };
    case "past_due":
      return { title, line: "Payment issue", sub: `Access until ${end} while ${store.inSentence} retries` };
    default:
      return null;
  }
}

function priceLine(view: MembershipView): string {
  const cents = view.plan.priceCents;
  if (isLifetimeView(view)) return "Paid once · yours for life";
  if (view.plan.interval === "year") return `${formatPlanPrice(cents ?? YEARLY)} a year`;
  return `${formatPlanPrice(cents ?? MONTHLY)} a month`;
}

function planTitle(view: MembershipView): string {
  if (view.state === "free") return "No membership";
  if (isLifetimeView(view)) return `${PLAN_NAME} · lifetime`;
  if (view.state === "trial" || view.state === "trial_cancelled" || view.state === "cancelling" || view.state === "past_due" || view.state === "expired" || view.state === "paused") return PLAN_NAME;
  return view.plan.interval === "year" ? `${PLAN_NAME} · yearly` : PLAN_NAME;
}

/**
 * "Renews on 12 Nov 2026", or for a period end already past (an active plan whose renewal is not confirmed yet; access
 * continues): the plain RENEWAL_UNCONFIRMED line, never a stale date (fix-r8 A8, fix-r9 item 5).
 */
function renewalSub(end: string | null, ctx: DateCtx): string {
  return periodEndPassed(end, (ctx.now ?? new Date()).getTime())
    ? RENEWAL_UNCONFIRMED
    : `Renews on ${longDate(end, ctx)}`;
}

/** The plan card's three lines per state (§4.15 table). */
export function planCardCopy(view: MembershipView, ctx: DateCtx): PlanCardCopy {
  const store = storeCopyOf(view);
  const inStore = store && storePlanCard(view, store, ctx);
  if (inStore) return inStore;
  const title = planTitle(view);
  const end = view.periodEnd;
  if (isLifetimeView(view)) return { title, line: priceLine(view), sub: LIFETIME_REFUND_NOTE };
  switch (view.state) {
    case "active":
    case "active_yearly":
      // fix-r7/fix-r8: a period end already past is not a renewal to come (lib/billing/copy.ts renewalLabel).
      return { title, line: priceLine(view), sub: renewalSub(end, ctx) };
    case "lifetime":
      // No renewal date: nothing renews (DESIGN "Lifetime"); the sub is the guarantee.
      return { title, line: priceLine(view), sub: LIFETIME_REFUND_NOTE };
    case "trial": {
      const first = view.plan.interval === "year" ? YEARLY_PRICE : MONTHLY_PRICE;
      const days = view.trial.daysLeft;
      const charge = shortDate(view.trial.endsAt, ctx);
      return {
        title,
        line: `Trial · ${days} ${days === 1 ? "day" : "days"} left · first charge ${first} on ${charge}`,
        sub: `Cancel before ${charge} and you won't be charged. One free trial per person.`,
      };
    }
    case "trial_cancelled":
      return { title, line: `Your trial ends on ${shortDate(view.trial.endsAt ?? end, ctx)}`, sub: "You won't be charged. Everything works until then." };
    case "cancelling":
      // fix-r9 item 5: a cancelled plan whose period end has passed (the end not processed yet) shows no stale date.
      if (periodEndPassed(end, (ctx.now ?? new Date()).getTime())) return { title, line: "Ending now", sub: "Nothing more is charged." };
      return {
        title,
        line: `Ends on ${longDate(end, ctx)}`,
        sub: view.cancelledAt
          ? `You cancelled on ${shortDate(view.cancelledAt, ctx)}. Everything stays until then; nothing more is charged.`
          : "Everything stays until then; nothing more is charged.",
      };
    case "switching": {
      const at = view.scheduledChange?.effectiveAt ?? end;
      return { title: `${PLAN_NAME} · yearly`, line: `${YEARLY_PRICE} a year until ${longDate(at, ctx)}`, sub: `Then ${MONTHLY_PRICE} a month. The switch happens at renewal.` };
    }
    case "past_due":
      return { title, line: "Payment issue", sub: `Access until ${longDate(end, ctx)} while we retry` };
    case "expired":
      return {
        title,
        line: `Ended on ${longDate(end, ctx)}`,
        sub: view.trial.used
          ? "Your free trial has been used. Your games, reviews and Mistake Bank are all still here"
          : "Your games, reviews and Mistake Bank are all still here",
      };
    case "free":
      return {
        title,
        line: view.trial.used ? "Your free trial has been used" : "Checkout not finished",
        sub: view.actions.startTrial ? `Start your ${TRIAL_DAYS}-day free trial to analyse your games` : "Start a membership to analyse your games",
      };
    case "paused": {
      const p = view.pause;
      if (!p) return { title, line: "Paused", sub: "" };
      const month = monthName(p.from, ctx);
      if (p.phase === "scheduled") {
        return { title, line: `Pause starts ${shortDate(p.from, ctx)} · resumes ${shortDate(p.until, ctx)}`, sub: `Everything works until ${shortDate(p.from, ctx)}. No charge in ${month}.` };
      }
      return {
        title,
        line: `Paused until ${shortDate(p.until, ctx)}`,
        sub: `No charge in ${month}. Everything resumes on ${shortDate(p.until, ctx)}. Your games and Mistake Bank stay as they are.`,
      };
    }
  }
}

/** The trial strip "DAY 3 OF 7 · FIRST CHARGE 21 OCT" and its progressbar label "Day 3 of 7". */
export function trialStrip(view: MembershipView, ctx: DateCtx): { text: string; label: string; day: number; of: number } | null {
  if (view.state !== "trial" && view.state !== "trial_cancelled") return null;
  const day = view.trial.day ?? 1;
  const tail = view.state === "trial" ? `FIRST CHARGE ${shortDate(view.trial.endsAt, ctx).toUpperCase()}` : `ENDS ${shortDate(view.trial.endsAt, ctx).toUpperCase()}`;
  return { text: `DAY ${day} OF ${TRIAL_DAYS} · ${tail}`, label: `Day ${day} of ${TRIAL_DAYS}`, day, of: TRIAL_DAYS };
}

/** The past-due banner (the retry date only when known, inv-acct Q22). */
export function pastDueBanner(view: MembershipView, ctx: DateCtx): string | null {
  if (view.state !== "past_due") return null;
  const store = storeCopyOf(view);
  if (store) return `${store.paymentFailed} Update your payment method there. You keep your membership until ${shortDate(view.periodEnd, ctx)}.`;
  const declined = view.payment.lastFailedAt ? `Your card was declined on ${shortDate(view.payment.lastFailedAt, ctx)}.` : "Your last payment didn't go through.";
  const retry = view.payment.nextRetryAt ? ` We will retry on ${shortDate(view.payment.nextRetryAt, ctx)}.` : " We're retrying it.";
  return `${declined}${retry} You keep your membership until ${shortDate(view.periodEnd, ctx)}.`;
}

/** The plan card's buttons (§4.15 "Actions"), in the board's order. */
export type ActionKey =
  | "switch_plan"
  | "manage"
  | "cancel"
  | "resume"
  | "keep_yearly"
  | "cancel_pause"
  | "resume_now"
  | "update_payment"
  | "support"
  | "renew"
  | "start_trial"
  | "see_included"
  | "history"
  | "get_lifetime"
  | "manage_store";
/** `external`: another site (the store's subscription page), opened in a new tab. */
export type PlanAction = { key: ActionKey; label: string; tone: "primary" | "secondary" | "text"; href?: string; external?: true; to?: "monthly" | "yearly" };

/** States whose card offers the lifetime purchase: an entitled monthly or yearly subscriber (a trial included). */
const LIFETIME_OFFER_STATES: ReadonlySet<MembershipView["state"]> = new Set(["active", "active_yearly", "trial", "switching"]);
const GET_LIFETIME: PlanAction = { key: "get_lifetime", label: LIFETIME_COPY.cta, tone: "secondary" };

/** The note beside "Get lifetime" on a subscriber's card (DESIGN "Lifetime": the subscription ends now, unused days refunded). */
export function lifetimeOfferNote(view: Pick<MembershipView, "state" | "plan"> & Partial<Pick<MembershipView, "managedBy">>): string | null {
  return LIFETIME_OFFER_STATES.has(view.state) && !isLifetimeView(view) && !storeCopyOf(view) ? LIFETIME_COPY.switchNote : null;
}

/** A lifetime member's buttons: paid once, so no switch, no cancel, no pause; the billing portal holds the receipt. */
function lifetimeActions(manage: PlanAction | null): PlanAction[] {
  return manage ? [manage, { key: "history", label: "Billing history", tone: "text" }] : [];
}

export function planActions(view: MembershipView, ctx: DateCtx = {}): PlanAction[] {
  const a = view.actions;
  const out: PlanAction[] = [];
  const store = storeCopyOf(view);
  // An ended store membership can be started again here (renew below); a live one, or one the store still tries to collect,
  // only its store can change.
  if (store && !a.renew && !a.startTrial) return isLifetimeView(view) ? [] : [{ key: "manage_store", label: store.manage, tone: "primary", href: store.href, external: true }];
  const manage: PlanAction | null = a.portal ? { key: "manage", label: PAGE.manageBilling, tone: "secondary" } : null;
  if (isLifetimeView(view)) return lifetimeActions(manage);
  // fix-r10 item 3: no plan switch while the renewal is unconfirmed (the period end has passed, access continues). The
  // billing module would bill an upgrade "prorated today" against a period that has already ended (no credit, the
  // full new price, next to the unconfirmed renewal), and date a switch "at renewal" in the past. It opens again once
  // the renewal lands (a new period end); the server refuses it meanwhile (plan_change_renewal_unconfirmed).
  const unconfirmed = periodEndPassed(view.periodEnd, (ctx.now ?? new Date()).getTime());
  if (unconfirmed && (view.state === "active" || view.state === "active_yearly")) {
    if (manage) out.push(manage);
    out.push({ key: "cancel", label: "Cancel membership", tone: "text" });
    return out;
  }
  switch (view.state) {
    case "active":
      out.push({ key: "switch_plan", label: `Switch to yearly · save ${SAVE_PERCENT}%`, tone: "primary", to: "yearly" });
      break;
    case "active_yearly":
      out.push({ key: "switch_plan", label: "Switch to monthly", tone: "secondary", to: "monthly" });
      break;
    case "lifetime":
      return lifetimeActions(manage);
    case "trial":
      if (a.switchTo[0]) out.push({ key: "switch_plan", label: a.switchTo[0] === "yearly" ? `Switch to yearly · save ${SAVE_PERCENT}%` : "Switch to monthly", tone: "primary", to: a.switchTo[0] });
      break;
    case "trial_cancelled":
      out.push({ key: "resume", label: "Keep my trial", tone: "primary" });
      break;
    case "cancelling":
      out.push({ key: "resume", label: "Resume membership", tone: "primary" });
      break;
    case "switching":
      out.push({ key: "keep_yearly", label: "Keep yearly", tone: "secondary" });
      break;
    case "past_due":
      out.push({ key: "update_payment", label: "Update payment", tone: "primary" });
      out.push({ key: "support", label: PAGE.getSupport, tone: "text", href: "/contact" });
      return out;
    case "paused":
      out.push(a.cancelPause ? { key: "cancel_pause", label: "Cancel pause", tone: "primary" } : { key: "resume_now", label: "Resume now", tone: "primary" });
      break;
    case "expired":
      out.push({ key: "renew", label: `Renew · ${MONTHLY_PRICE} a month`, tone: "primary", href: "/pricing?reason=ended" });
      if (a.portal) out.push({ key: "history", label: "Billing history", tone: "text" });
      return out;
    case "free":
      out.push(
        a.startTrial
          ? { key: "start_trial", label: `Start ${TRIAL_DAYS}-day free trial`, tone: "primary", href: "/pricing" }
          : { key: "renew", label: `Start ${PLAN_NAME} · ${MONTHLY_PRICE} a month`, tone: "primary", href: "/pricing?reason=ended" },
      );
      out.push({ key: "see_included", label: "See what's included", tone: "text", href: "/pricing" });
      return out;
  }
  if (LIFETIME_OFFER_STATES.has(view.state)) out.push(GET_LIFETIME);
  if (manage) out.push(manage);
  if (view.state === "active" || view.state === "active_yearly") out.push({ key: "cancel", label: "Cancel membership", tone: "text" });
  if (view.state === "trial") out.push({ key: "cancel", label: "Cancel trial", tone: "text" });
  return out;
}

/**
 * The analytics enum of a plan-card action (`membership_action_clicked.action`). `get_lifetime` has no value in that
 * enum: the checkout it starts is measured by the checkout hook's own events (plan `lifetime`), so it is null, and so is
 * the link to a store's own page.
 */
export function actionEventName(key: ActionKey): "switch_plan" | "cancel" | "resume" | "keep_yearly" | "pause" | "cancel_pause" | "resume_now" | "update_payment" | "portal" | "renew" | "start_trial" | "support" | null {
  switch (key) {
    case "get_lifetime":
    case "manage_store":
      return null;
    case "manage":
    case "history":
      return "portal";
    case "see_included":
      return "start_trial";
    default:
      return key;
  }
}

/** Toasts after an action (§4.15). */
export function actionToast(key: "resume" | "keep_yearly" | "cancel_pause" | "resume_now", view: MembershipView, ctx: DateCtx): string {
  switch (key) {
    case "resume":
      return view.state === "trial"
        ? `Trial kept. First charge ${view.plan.interval === "year" ? YEARLY_PRICE : MONTHLY_PRICE} on ${shortDate(view.trial.endsAt, ctx)}.`
        : `Membership resumed. Renews ${shortDate(view.periodEnd, ctx)}.`;
    case "keep_yearly":
      return "You stay on yearly";
    case "cancel_pause":
      return `Pause cancelled. Renews ${shortDate(view.periodEnd, ctx)}.`;
    case "resume_now":
      return `Membership resumed. Your next charge stays on ${shortDate(view.periodEnd, ctx)}.`;
  }
}

// ── Billing card ─────────────────────────────────────────────────────────────────────────────────────────────────
export function cardLine(card: { network: string; last4: string; expMonth: string; expYear: string; declined: boolean } | null): string {
  if (!card) return PAGE.noCard;
  const network = card.network ? card.network.charAt(0).toUpperCase() + card.network.slice(1).toLowerCase() : "Card";
  const exp = card.expMonth && card.expYear ? ` · expires ${card.expMonth}/${card.expYear.slice(-2)}` : "";
  return card.declined ? `${network} ending ${card.last4} · declined` : `${network} ending ${card.last4}${exp}`;
}

export const INVOICE_STATUS_LABEL = { paid: "Paid", failed: "Failed", no_charge: "No charge", refunded: "Refunded" } as const;

export function invoiceAmount(cents: number, currency: string): string {
  return currency.toUpperCase() === "USD" ? formatCents(cents) : `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
}

// ── Switch plan dialog (§4.16) ───────────────────────────────────────────────────────────────────────────────────
export const SWITCH = {
  title: "Switch your plan",
  monthlyName: "Monthly",
  monthlyDesc: "Billed every month, cancel any time",
  monthlyPrice: `${MONTHLY_PRICE} / mo`,
  yearlyName: "Yearly",
  yearlyDesc: `Save ${SAVE_PERCENT}% · works out at ${YEARLY_PER_MONTH} a month`,
  yearlyPrice: `${YEARLY_PRICE} / yr`,
  current: "Current",
  keepCurrent: "Keep current plan",
  loading: "Working out what you would pay today…",
  samePlan: "That is your current plan. Pick the other one to see the difference.",
  confirming: "Switching…",
  done: "Done",
  dueToday: "Due today",
  totalToday: "Total today",
  nothingToday: "Nothing to pay today",
  updatePayment: "Update payment",
  tryAgain: "Try again",
  paymentUpdateRequired: "Update your payment method before changing plans.",
} as const;

export function switchDoneTitle(to: "monthly" | "yearly"): string {
  return to === "yearly" ? "Switched to yearly" : "Switch scheduled";
}

export function switchErrorText(currentInterval: "month" | "year" | null): string {
  return `The switch didn't go through. You are still on ${currentInterval === "year" ? "yearly" : "monthly"} and nothing was charged.`;
}

export function switchPreviewNote(nextRenewal: string | null, ctx: DateCtx): string {
  return `The switch happens now. Next renewal ${longDate(nextRenewal, ctx)} at ${YEARLY_PRICE}. ${BILLING_PROVIDER_INFO.pricesIncludeTax ? "Prices include tax." : "Tax is added where it applies."}`;
}

export function switchTrialText(trialEndsAt: string | null, to: "monthly" | "yearly", ctx: DateCtx): { body: string; note: string } {
  const d = shortDate(trialEndsAt, ctx);
  return to === "yearly"
    ? { body: `Your trial continues. On ${d} you pay ${YEARLY_PRICE} for the year instead of ${MONTHLY_PRICE} a month.`, note: `Cancel before ${d} and you won't be charged at all.` }
    : { body: `Your trial continues. On ${d} you pay ${MONTHLY_PRICE} a month instead of ${YEARLY_PRICE} for the year.`, note: `Cancel before ${d} and you won't be charged at all.` };
}

export function switchDowngradeText(until: string | null, ctx: DateCtx): { body: string; note: string } {
  return { body: `You stay on yearly until ${longDate(until, ctx)}, then pay ${MONTHLY_PRICE} a month.`, note: "You can undo this any time before that date." };
}

/**
 * The upgrade's amount without an exact preview: the normal case (the billing provider has no proration preview, so
 * the dialog shows the local estimate, §8.3), and a preview that timed out. `estimateCents`: the estimated charge.
 */
export function switchEstimateText(creditDollars: number, target: "monthly" | "yearly", estimateCents: number | null): { amount: string; body: string } {
  const price = target === "yearly" ? YEARLY_PRICE : MONTHLY_PRICE;
  return {
    amount: estimateCents !== null ? `About ${formatCents(estimateCents)}` : `${price} minus your unused time`,
    body: `${price} for the ${target === "yearly" ? "year" : "month"} minus your unused time${creditDollars > 0 ? ` (about $${creditDollars})` : ""}. The exact amount is on your receipt.`,
  };
}

export function switchCta(kind: "upgrade_preview" | "upgrade_estimate" | "trial" | "downgrade", amount: string | null, to: "monthly" | "yearly"): string {
  if (kind === "upgrade_preview") return amount ? `Confirm and pay ${amount}` : "Confirm switch";
  if (kind === "upgrade_estimate") return "Confirm switch";
  if (kind === "downgrade") return "Switch at renewal";
  return to === "yearly" ? "Switch to yearly" : "Switch to monthly";
}

export function switchDoneText(input: { to: "monthly" | "yearly"; trial: boolean; amount: string | null; card: string | null; nextRenewal: string | null; ctx: DateCtx }): { lead: string; detail: string } {
  if (input.to === "monthly" && !input.trial) {
    return { lead: "You will switch to monthly at renewal.", detail: `You stay on yearly until ${longDate(input.nextRenewal, input.ctx)}. Nothing was charged today.` };
  }
  if (input.trial) return { lead: `You are on ${input.to} now.`, detail: "Nothing was charged today. Your trial continues." };
  const charged = input.amount ? `We charged ${input.amount}${input.card ? ` to ${input.card}` : ""} and emailed the receipt.` : "We emailed the receipt.";
  return { lead: "You are on yearly now.", detail: `${charged} Next renewal ${longDate(input.nextRenewal, input.ctx)}.` };
}

// ── Cancel dialog (§4.17) ────────────────────────────────────────────────────────────────────────────────────────
export const CANCEL = {
  keep: "Keep Membership",
  keepTrial: "Keep my trial",
  continue: "Continue to cancel",
  confirm: "Confirm cancel",
  submitting: "Cancelling…",
  error: "Request failed. You are still a member and nothing changed.",
  tryAgain: "Try again",
  back: "Back to membership",
  reasonLegend: "What is the main reason?",
  required: "Required",
  commentLabel: "Anything we should know?",
  optional: "Optional",
  commentPlaceholder: "What would have kept you?",
  pauseTitle: "Pause for a month",
  pauseCta: "Pause instead",
  yearlyTitle: `Yearly at ${YEARLY_PER_MONTH} a month`,
  yearlyBody: `${YEARLY_PRICE} for the year, ${SAVE_PERCENT}% less than monthly.`,
  yearlyCta: "Switch to yearly",
  pausing: "Pausing…",
} as const;

/** The board's labels, in `CANCEL_FEEDBACK_VALUES` order (the same words as the legacy modal). */
export const CANCEL_REASON_LABELS = {
  too_expensive: "Too expensive",
  missing_features: "Missing features I need",
  switched_service: "Switched to another service",
  unused: "I don't use it enough",
  customer_service: "Customer service",
  low_quality: "Quality was not what I expected",
  too_complex: "Too complicated",
  other: "Other",
} as const;

/** The step eyebrow (board V4CancelSub `X.step`): the trial's "Keep my trial" offer is step 1 of 2 too (verify-2 UI N6). */
export function cancelStepLabel(step: "offer" | "trial_offer" | "reason", hasOffer: boolean): string {
  if (step === "trial_offer" || step === "offer") return "Step 1 of 2";
  return hasOffer ? "Step 2 of 2" : "Step 1 of 1";
}

export function cancelTitle(step: "offer" | "trial_offer" | "reason" | "done" | "trial_done" | "paused", trial: boolean): string {
  switch (step) {
    case "offer":
      return "Before you cancel";
    case "trial_offer":
      return "Cancel your trial?";
    case "reason":
      return trial ? "Cancel your trial" : "Cancel membership";
    case "done":
      return "Membership cancelled";
    case "trial_done":
      return "Trial cancelled";
    case "paused":
      return "Membership paused";
  }
}

export function cancelOfferBody(periodEnd: string | null, mistakes: number | null, ctx: DateCtx): string {
  const saved = mistakes && mistakes > 0 ? `your games and ${mistakes} saved ${mistakes === 1 ? "mistake" : "mistakes"} stay` : "your games and saved mistakes stay";
  return `If you cancel, your membership stays until ${shortDate(periodEnd, ctx)}. After that ${saved}, but new games aren't analysed and puzzles and the coach stop.`;
}

export function trialOfferBody(trialEndsAt: string | null, ctx: DateCtx): string {
  return `Your trial ends on ${shortDate(trialEndsAt, ctx)}. You won't be charged. Your games and saved mistakes stay in your account. This is your one free trial, so you can't start another.`;
}

export function pauseOfferBody(pauseFrom: string | null, pauseUntil: string | null, ctx: DateCtx): string {
  return `No charge in ${monthName(pauseFrom, ctx)}. Everything resumes on ${shortDate(pauseUntil, ctx)}.`;
}

export function cancelKeepNote(view: Pick<MembershipView, "periodEnd" | "trial">, trial: boolean, ctx: DateCtx): string {
  return trial
    ? `Your trial ends on ${shortDate(view.trial.endsAt, ctx)}. You won't be charged.`
    : `You keep your membership until ${longDate(view.periodEnd, ctx)}. ${REFUND_POLICY}`;
}

export function cancelDoneText(view: Pick<MembershipView, "periodEnd" | "trial">, trial: boolean, ctx: DateCtx): string {
  return trial
    ? `Your trial ends on ${shortDate(view.trial.endsAt, ctx)}. You won't be charged. Until then everything works as before. Your one free trial is used; you can start a paid membership any time.`
    : `Your membership ends on ${longDate(view.periodEnd, ctx)}. Until then everything works as before. You can resume with one tap from Membership.`;
}

export function pausedDoneText(pause: { from: string; until: string } | null, ctx: DateCtx): { lead: string; detail: string } {
  if (!pause) return { lead: "Membership paused.", detail: "Your bank and history stay as they are." };
  return { lead: `Paused until ${shortDate(pause.until, ctx)}.`, detail: `No charge in ${monthName(pause.from, ctx)}. Your bank and history stay as they are.` };
}

/** 409 reasons of the pause call, in words. */
export const PAUSE_ERRORS: Record<string, string> = {
  trial_active: "A trial can't be paused.",
  already_cancelling: "Resume your membership before pausing it.",
  already_paused: "Your membership is already paused.",
  paused_recently: "You can pause once a year.",
  not_active: "Only an active membership can be paused.",
};
