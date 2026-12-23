// BIL-4 billing details (phase-10 plan §4.15 "Billing card", §7.3 BIL-4, §9.2): the card on file and the last 12
// orders (charges, and the $0 order a trial starts with) from the payment provider, in Next's data cache for 300 s
// under the tag `billing:{customerId}` (the webhook and the billing actions purge it). Both provider calls run in
// parallel and abort after 4 s; a timeout or a provider error answers the degraded body `{card:null, invoices:[],
// degraded:true}` (still 200, never cached) and the `billing_degraded` event. Provider-neutral: the calls are the
// billing interface's `listPaymentMethods` / `listOrders` (lib/billing/providers/types.ts).
//
// `assembleBillingDetails` is pure (unit-tested); `fetchBillingDetails` adds the provider, the cache and the timeout.
import type { BillingDetails } from "@repo/contracts/http/billing";
import { BILLING_DETAILS_REVALIDATE_SEC, BILLING_DETAILS_TIMEOUT_MS, BILLING_INVOICE_MAX } from "@repo/contracts/http/billing.plain";
import type { BillingProvider, OrderSnapshot, PaymentMethodSnapshot } from "./providers/types";
import { BILLING_PLANS, LIFETIME_PRODUCT, PLAN_NAME, type ProductKey } from "./plans";

/** The synthetic invoice row of a trial with no order yet ("Trial started · card saved · $0.00 · No charge"). */
export const TRIAL_ROW_ID = "trial-start";
const TRIAL_DESCRIPTION = "Trial started · card saved";

/** The cache tag of one customer's billing details (purged by the webhook and the billing actions). */
export function billingTag(customerId: string): string {
  return `billing:${customerId}`;
}

/** One order as the data cache holds it (JSON: dates as ISO strings). */
export type CachedOrder = {
  orderId: string;
  createdAt: string;
  status: OrderSnapshot["status"];
  kind: OrderSnapshot["kind"];
  totalCents: number;
  currency: string;
  productId: string | null;
};

/** What the provider answered for a customer (the cached part). */
export type ProviderBilling = { methods: PaymentMethodSnapshot[]; orders: CachedOrder[] };

export function cachedOrderOf(o: OrderSnapshot): CachedOrder {
  return {
    orderId: o.orderId,
    createdAt: o.createdAt.toISOString(),
    status: o.status,
    kind: o.kind,
    totalCents: o.totalCents,
    currency: o.currency,
    productId: o.productId,
  };
}

/** The provider product id → our product key (the server's catalogue; null for anything else). */
export type ProductKeyOf = (productId: string | null) => ProductKey | null;

/** The invoice description: the plan names, never ids. The product decides; the amount is the fallback. */
export function invoiceDescription(amountCents: number, key: ProductKey | null = null, kind: OrderSnapshot["kind"] | null = null): string {
  if (amountCents === 0 && (kind === null || kind === "subscription_create")) return TRIAL_DESCRIPTION;
  const k =
    key ??
    (amountCents === BILLING_PLANS.yearly.priceCents
      ? "yearly"
      : amountCents === BILLING_PLANS.monthly.priceCents
        ? "monthly"
        : amountCents === LIFETIME_PRODUCT.priceCents
          ? "lifetime"
          : null);
  if (k === "yearly") return `${PLAN_NAME} · yearly`;
  if (k === "monthly") return `${PLAN_NAME} · monthly`;
  if (k === "lifetime") return `${PLAN_NAME} · lifetime`;
  return PLAN_NAME;
}

function statusOf(o: CachedOrder): BillingDetails["invoices"][number]["status"] | null {
  if (o.status === "refunded" || o.status === "partially_refunded") return "refunded";
  if (o.status === "paid") return o.totalCents === 0 ? "no_charge" : "paid";
  if (o.status === "void") return "failed";
  // pending: not a finished charge yet, not shown.
  return null;
}

function iso(value: string): string | null {
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Pure: the BIL-4 body from the provider's answer and the viewer's facts. */
export function assembleBillingDetails(
  provider: ProviderBilling,
  facts: { pastDue: boolean; trialStartedAt: Date | null; trialActive: boolean },
  productKeyOf: ProductKeyOf = () => null,
): BillingDetails {
  const latest = [...provider.methods].sort((a, b) => Date.parse(b.lastUsedAt ?? "") - Date.parse(a.lastUsedAt ?? "") || 0)[0] ?? null;
  const card =
    latest && latest.last4 && /^\d{4}$/.test(latest.last4)
      ? {
          network: (latest.network ?? "Card").slice(0, 40),
          last4: latest.last4,
          expMonth: (latest.expMonth ?? "").padStart(2, "0").slice(-2),
          expYear: (latest.expYear ?? "").slice(-4),
          declined: facts.pastDue,
        }
      : null;
  const invoices: BillingDetails["invoices"] = [];
  for (const o of [...provider.orders].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const status = statusOf(o);
    const date = iso(o.createdAt);
    if (!status || !date || !/^[A-Za-z0-9_-]{1,80}$/.test(o.orderId)) continue;
    invoices.push({
      paymentId: o.orderId,
      date,
      description: invoiceDescription(o.totalCents, productKeyOf(o.productId), o.kind),
      amountCents: o.totalCents,
      currency: o.currency.slice(0, 3).toUpperCase(),
      status,
      invoiceUrl: null,
    });
    if (invoices.length >= BILLING_INVOICE_MAX) break;
  }
  // The trial's $0 order normally lists itself; before it reaches the provider's order list the row is synthetic.
  if (invoices.length === 0 && facts.trialActive && facts.trialStartedAt) {
    invoices.push({
      paymentId: TRIAL_ROW_ID,
      date: facts.trialStartedAt.toISOString(),
      description: TRIAL_DESCRIPTION,
      amountCents: 0,
      currency: "USD",
      status: "no_charge",
      invoiceUrl: null,
    });
  }
  return { card, invoices, degraded: false };
}

export const DEGRADED_DETAILS: BillingDetails = Object.freeze({ card: null, invoices: [], degraded: true }) as BillingDetails;

export type DetailsDeps = {
  api: Pick<BillingProvider, "listPaymentMethods" | "listOrders">;
  /** `cachedData` (Next's data cache through the route seam). */
  cache: <T>(fn: () => Promise<T>, keyParts: string[], options: { revalidate: number; tags: string[] }) => () => Promise<T>;
  now: () => number;
  onDegraded: (ms: number) => void;
  /** The catalogue's product → key (default: by amount only). */
  productKeyOf?: ProductKeyOf;
};

/** BIL-4 for one customer (null: no billing account yet → only the trial row, if any). */
export async function fetchBillingDetails(
  customerId: string | null,
  facts: { pastDue: boolean; trialStartedAt: Date | null; trialActive: boolean },
  deps: DetailsDeps,
): Promise<BillingDetails> {
  if (!customerId) return assembleBillingDetails({ methods: [], orders: [] }, facts);
  const started = deps.now();
  const read = deps.cache(
    async (): Promise<ProviderBilling> => {
      const signal = AbortSignal.timeout(BILLING_DETAILS_TIMEOUT_MS);
      const [methods, orders] = await Promise.all([
        deps.api.listPaymentMethods(customerId, { signal, timeoutMs: BILLING_DETAILS_TIMEOUT_MS }),
        deps.api.listOrders(customerId, { signal, timeoutMs: BILLING_DETAILS_TIMEOUT_MS, limit: BILLING_INVOICE_MAX }),
      ]);
      return { methods, orders: orders.map(cachedOrderOf) };
    },
    ["billing-details", customerId],
    { revalidate: BILLING_DETAILS_REVALIDATE_SEC, tags: [billingTag(customerId)] },
  );
  try {
    return assembleBillingDetails(await read(), facts, deps.productKeyOf);
  } catch {
    deps.onDegraded(Math.max(0, Math.round(deps.now() - started)));
    return { ...DEGRADED_DETAILS };
  }
}

/** Purges a customer's cached details (after a webhook or a billing action). Never throws. */
export async function purgeBillingDetails(customerId: string | null | undefined): Promise<void> {
  if (!customerId) return;
  try {
    const { revalidateTag } = await import("next/cache");
    revalidateTag(billingTag(customerId));
  } catch {
    // Outside a Next request (scripts, tests): nothing is cached there.
  }
}
