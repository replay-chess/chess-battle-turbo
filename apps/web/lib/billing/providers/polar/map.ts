// Pure mappers: Polar objects (API 2027-01, polar-api-notes §2-§7, §11) → the neutral snapshots of ../types.ts. Every
// field is read defensively (a missing or mistyped field gives null, never a throw), and anything that identifies a
// person (email) is kept only where the neutral type asks for it.
//
// Status mapping (polar-api-notes §4 "Status meanings", §15 dunning):
//   incomplete              → pending   (never entitled; never replaces a held subscription)
//   incomplete_expired      → failed
//   trialing                → active    trial = [trial_start, trial_end]; access until current_period_end
//   active                  → active    cancel_at_period_end kept (a scheduled cancel stays active to the period end)
//   past_due                → past_due  access until min(current_period_end, (past_due_at ?? current_period_start) + PAST_DUE_GRACE_DAYS):
//                                       Polar moves the period forward when it renews, so the period end alone would
//                                       hand a failing card a whole free period (the previous provider kept the failed date)
//   paused                  → paused    until resumes_at ?? current_period_end
//   trial_ended             → expired   (card-less trials only; we always take the card)
//   canceled, ended at/after the period end (− 1 h)  → expired   (natural end)
//   canceled, ended earlier (revoke, refund, dunning exhausted, dispute) → cancelled (access ends now)
//   unpaid                  → expired
import type {
  BillingStatus,
  RefundReason,
  CheckoutSnapshot,
  DisputeSnapshot,
  OrderKind,
  OrderSnapshot,
  PaymentMethodSnapshot,
  RefundSnapshot,
  SubscriptionSnapshot,
} from "../types";

/** Days of access a past-due member keeps after the failed renewal (match Polar's benefit revocation grace, runbook). */
export const PAST_DUE_GRACE_DAYS = 7;
const DAY_MS = 86_400_000;
const NATURAL_END_SLACK_MS = 3_600_000;

type Obj = Record<string, unknown>;

export function obj(v: unknown): Obj | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
}
export function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function int(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
}
export function date(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
function stringRecord(v: unknown): Record<string, string> {
  const o = obj(v);
  if (!o) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(o)) if (typeof val === "string") out[k] = val;
  return out;
}

function customerOf(o: Obj): { customerId: string | null; customerRef: string | null; customerEmail: string | null } {
  const c = obj(o.customer);
  return {
    customerId: str(o.customer_id) ?? str(c?.id),
    customerRef: str(c?.external_id) ?? str(o.external_customer_id),
    customerEmail: str(c?.email),
  };
}

export function mapStatus(o: Obj): BillingStatus {
  const status = str(o.status) ?? "";
  switch (status) {
    case "incomplete":
      return "pending";
    case "incomplete_expired":
      return "failed";
    case "trialing":
    case "active":
      return "active";
    case "past_due":
      return "past_due";
    case "paused":
      return "paused";
    case "canceled": {
      const ended = date(o.ended_at);
      const periodEnd = date(o.current_period_end);
      if (ended && periodEnd && ended.getTime() >= periodEnd.getTime() - NATURAL_END_SLACK_MS) return "expired";
      return "cancelled";
    }
    case "trial_ended":
    case "unpaid":
      return "expired";
    default:
      // An unknown future status grants nothing.
      return "failed";
  }
}

function accessUntil(o: Obj, status: BillingStatus): Date | null {
  const periodEnd = date(o.current_period_end);
  if (status === "past_due") {
    // The grace runs from the first failed charge: past_due_at, else the period start (Polar moves the period forward
    // when it renews, so the period start is the failed renewal and stays put through dunning). Never modified_at: it
    // moves with every dunning update and would stretch the grace to the end of the retries (security review L1).
    const since = date(o.past_due_at) ?? date(o.current_period_start);
    const cap = since ? new Date(since.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS) : null;
    if (!periodEnd) return cap;
    if (!cap) return periodEnd;
    return cap.getTime() < periodEnd.getTime() ? cap : periodEnd;
  }
  if (status === "paused") return date(o.resumes_at) ?? periodEnd;
  if (status === "cancelled" || status === "expired") return date(o.ended_at) ?? periodEnd;
  return periodEnd;
}

function intervalOf(o: Obj): "month" | "year" | null {
  const i = str(o.recurring_interval) ?? str(obj(o.product)?.recurring_interval);
  return i === "month" || i === "year" ? i : null;
}

/** A Polar Subscription → SubscriptionSnapshot; null when the object lacks an id, customer or product. */
export function mapSubscription(raw: unknown): SubscriptionSnapshot | null {
  const o = obj(raw);
  if (!o) return null;
  const subscriptionId = str(o.id);
  const productId = str(o.product_id) ?? str(obj(o.product)?.id);
  const { customerId, customerRef, customerEmail } = customerOf(o);
  if (!subscriptionId || !productId || !customerId) return null;
  const status = mapStatus(o);
  const trialStart = date(o.trial_start);
  const trialEnd = date(o.trial_end);
  const pending = obj(o.pending_update);
  const pendingProduct = str(pending?.product_id);
  const pendingAt = date(pending?.applies_at);
  return {
    subscriptionId,
    customerId,
    customerRef,
    customerEmail,
    productId,
    status,
    providerStatus: (str(o.status) ?? "unknown").slice(0, 32),
    currentPeriodEnd: accessUntil(o, status),
    currentPeriodStart: date(o.current_period_start),
    cancelAtPeriodEnd: (status === "active" || status === "past_due") && o.cancel_at_period_end === true,
    createdAt: date(o.created_at) ?? date(o.started_at),
    endedAt: date(o.ended_at),
    interval: intervalOf(o),
    trial: trialStart && trialEnd ? { start: trialStart, end: trialEnd } : null,
    // Polar always sends pending_update (null when nothing is scheduled), so "none" is reliable here.
    scheduledChange: pendingProduct && pendingAt ? { productId: pendingProduct, effectiveAt: pendingAt } : null,
    pausedAt: date(o.paused_at),
    providerTime: date(o.modified_at) ?? date(o.created_at),
    metadata: stringRecord(o.metadata),
  };
}

const ORDER_KINDS: Record<string, OrderKind> = {
  purchase: "purchase",
  subscription_create: "subscription_create",
  subscription_cycle: "subscription_cycle",
  subscription_update: "subscription_update",
};

/** A Polar Order → OrderSnapshot; null without an id or customer. */
export function mapOrder(raw: unknown): OrderSnapshot | null {
  const o = obj(raw);
  if (!o) return null;
  const orderId = str(o.id);
  const { customerId, customerRef, customerEmail } = customerOf(o);
  const createdAt = date(o.created_at);
  if (!orderId || !customerId || !createdAt) return null;
  const rawStatus = str(o.status);
  const status: OrderSnapshot["status"] =
    rawStatus === "paid" || rawStatus === "refunded" || rawStatus === "partially_refunded" || rawStatus === "void"
      ? rawStatus
      : "pending";
  const total = int(o.total_amount);
  const tax = int(o.tax_amount);
  const net = o.net_amount !== undefined ? int(o.net_amount) : total - tax;
  return {
    orderId,
    customerId,
    customerRef,
    customerEmail,
    productId: str(o.product_id) ?? str(obj(o.product)?.id),
    subscriptionId: str(o.subscription_id),
    kind: ORDER_KINDS[str(o.billing_reason) ?? ""] ?? "other",
    status,
    totalCents: total,
    taxCents: tax,
    netCents: net,
    refundedCents: int(o.refunded_amount),
    refundableCents: o.refundable_amount !== undefined ? int(o.refundable_amount) : Math.max(0, net - int(o.refunded_amount)),
    currency: (str(o.currency) ?? "usd").toLowerCase(),
    createdAt,
    providerTime: date(o.modified_at) ?? createdAt,
    metadata: stringRecord(o.metadata),
  };
}

export function mapRefund(raw: unknown): RefundSnapshot | null {
  const o = obj(raw);
  if (!o) return null;
  const refundId = str(o.id);
  const orderId = str(o.order_id);
  const createdAt = date(o.created_at);
  if (!refundId || !orderId || !createdAt) return null;
  const s = str(o.status);
  const r = str(o.reason);
  const reason: RefundReason =
    r === "satisfaction_guarantee" ? "guarantee" : r === "customer_request" || r === "duplicate" || r === "dispute_prevention" ? r : "other";
  return {
    refundId,
    reason,
    orderId,
    customerId: str(o.customer_id),
    subscriptionId: str(o.subscription_id),
    amountCents: int(o.amount),
    status: s === "succeeded" || s === "failed" || s === "canceled" ? s : "pending",
    createdAt,
    providerTime: date(o.modified_at) ?? createdAt,
  };
}

export function mapDispute(raw: unknown): DisputeSnapshot | null {
  const o = obj(raw);
  if (!o) return null;
  const disputeId = str(o.id);
  if (!disputeId) return null;
  const s = str(o.status);
  return {
    disputeId,
    orderId: str(o.order_id),
    customerId: str(o.customer_id),
    status: s === "won" || s === "lost" || s === "prevented" ? s : "open",
    providerTime: date(o.modified_at) ?? date(o.created_at),
  };
}

export function mapCheckout(raw: unknown): CheckoutSnapshot | null {
  const o = obj(raw);
  if (!o) return null;
  const sessionId = str(o.id);
  if (!sessionId) return null;
  const s = str(o.status);
  const state: CheckoutSnapshot["state"] =
    s === "succeeded" ? "paid" : s === "failed" ? "failed" : s === "expired" ? "expired" : s === "confirmed" ? "processing" : "open";
  return {
    sessionId,
    state,
    customerId: str(o.customer_id),
    customerRef: str(o.external_customer_id),
    productId: str(o.product_id),
    metadata: stringRecord(o.metadata),
    subscriptionId: null,
    orderId: null,
    providerTime: date(o.modified_at) ?? date(o.created_at),
    url: str(o.url),
    expiresAt: date(o.expires_at),
  };
}

export function mapPaymentMethod(raw: unknown): PaymentMethodSnapshot | null {
  const o = obj(raw);
  const id = str(o?.id);
  if (!o || !id) return null;
  const card = obj(o.method_metadata) ?? obj(o.card) ?? o;
  const month = card.exp_month;
  const year = card.exp_year;
  return {
    id,
    network: str(card.brand),
    last4: str(card.last4),
    expMonth: month === undefined || month === null ? null : String(month),
    expYear: year === undefined || year === null ? null : String(year),
    lastUsedAt: str(o.modified_at) ?? str(o.created_at),
  };
}

/** The items of a Polar list response (`{ items, pagination }`). */
export function itemsOf(raw: unknown): unknown[] {
  const items = obj(raw)?.items;
  return Array.isArray(items) ? items : [];
}

/** Our refund reason → Polar's RefundCreate.reason (polar-api-notes §7). */
export function polarRefundReason(reason: Exclude<RefundReason, "dispute_prevention">): string {
  return reason === "guarantee" ? "satisfaction_guarantee" : reason;
}

/** Polar's cancellation reasons (polar-api-notes §4); anything else becomes `other`. */
const CANCEL_REASONS = new Set(["customer_service", "low_quality", "missing_features", "switched_service", "too_complex", "too_expensive", "unused", "other"]);

/** Our cancel-flow feedback value → Polar's `customer_cancellation_reason`. */
export function cancellationReason(feedback: string | null | undefined): string | null {
  if (!feedback) return null;
  const mapped: Record<string, string> = {
    too_expensive: "too_expensive",
    not_using: "unused",
    unused: "unused",
    missing_features: "missing_features",
    switching: "switched_service",
    switched_service: "switched_service",
    too_complex: "too_complex",
    low_quality: "low_quality",
    customer_service: "customer_service",
  };
  const v = mapped[feedback] ?? feedback;
  return CANCEL_REASONS.has(v) ? v : "other";
}
