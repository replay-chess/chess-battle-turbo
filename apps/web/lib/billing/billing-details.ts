// BIL-4 billing details (phase-10 plan §4.15 "Billing card", §7.3 BIL-4, §9.2): the card on file and the last 12
// payments from the payment provider, in Next's data cache for 300 s under the tag `billing:{customerId}` (the
// webhook and the billing actions purge it). Both provider calls run in parallel and abort after 4 s; a timeout or a
// provider error answers the degraded body `{card:null, invoices:[], degraded:true}` (still 200, never cached) and
// the `billing_degraded` event. Provider-neutral: the calls are seam methods (lib/billing/dodo-api.ts).
//
// `assembleBillingDetails` is pure (unit-tested); `fetchBillingDetails` adds the seam, the cache and the timeout.
import type { BillingDetails } from "@repo/contracts/http/billing";
import { BILLING_DETAILS_REVALIDATE_SEC, BILLING_DETAILS_TIMEOUT_MS, BILLING_INVOICE_MAX } from "@repo/contracts/http/billing.plain";
import type { BillingProviderApi, ProviderPayment, ProviderPaymentMethod } from "./dodo-api";
import { BILLING_PLANS, LEGACY_PLAYER_PRICE_CENTS, PLAN_NAME } from "./plans";

/** The synthetic invoice row of a trial with no payment yet ("Trial started · card saved · $0.00 · No charge"). */
export const TRIAL_ROW_ID = "trial-start";

/** The cache tag of one customer's billing details (purged by the webhook and the billing actions). */
export function billingTag(customerId: string): string {
  return `billing:${customerId}`;
}

/** What the provider answered for a customer (the cached part). */
export type ProviderBilling = { methods: ProviderPaymentMethod[]; payments: ProviderPayment[] };

/** The invoice description from the amount (the provider's payment list carries no product): plan names, never ids. */
export function invoiceDescription(amountCents: number): string {
  if (amountCents === BILLING_PLANS.yearly.priceCents) return `${PLAN_NAME} · yearly`;
  if (amountCents === BILLING_PLANS.monthly.priceCents) return `${PLAN_NAME} · monthly`;
  if (amountCents === LEGACY_PLAYER_PRICE_CENTS) return "Original plan";
  if (amountCents === 0) return "Trial started · card saved";
  return PLAN_NAME;
}

const FINAL_PAID = new Set(["succeeded"]);
const FINAL_FAILED = new Set(["failed", "cancelled"]);

function statusOf(p: ProviderPayment): BillingDetails["invoices"][number]["status"] | null {
  if (p.refunded) return "refunded";
  if (p.totalAmount === 0 && (p.status === null || FINAL_PAID.has(p.status))) return "no_charge";
  if (p.status !== null && FINAL_PAID.has(p.status)) return "paid";
  if (p.status !== null && FINAL_FAILED.has(p.status)) return "failed";
  // processing / requires_* : not a finished charge yet, not shown.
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
  for (const p of [...provider.payments].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const status = statusOf(p);
    const date = iso(p.createdAt);
    if (!status || !date || !/^[A-Za-z0-9_-]{1,80}$/.test(p.paymentId)) continue;
    invoices.push({
      paymentId: p.paymentId,
      date,
      description: invoiceDescription(p.totalAmount),
      amountCents: p.totalAmount,
      currency: p.currency.slice(0, 3).toUpperCase(),
      status,
      invoiceUrl: null,
    });
    if (invoices.length >= BILLING_INVOICE_MAX) break;
  }
  if (invoices.length === 0 && facts.trialActive && facts.trialStartedAt) {
    invoices.push({
      paymentId: TRIAL_ROW_ID,
      date: facts.trialStartedAt.toISOString(),
      description: "Trial started · card saved",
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
  api: BillingProviderApi;
  /** `cachedData` (Next's data cache through the route seam). */
  cache: <T>(fn: () => Promise<T>, keyParts: string[], options: { revalidate: number; tags: string[] }) => () => Promise<T>;
  now: () => number;
  onDegraded: (ms: number) => void;
};

/** BIL-4 for one customer (null: no billing account yet → only the trial row, if any). */
export async function fetchBillingDetails(
  customerId: string | null,
  facts: { pastDue: boolean; trialStartedAt: Date | null; trialActive: boolean },
  deps: DetailsDeps,
): Promise<BillingDetails> {
  if (!customerId) return assembleBillingDetails({ methods: [], payments: [] }, facts);
  const started = deps.now();
  const read = deps.cache(
    async (): Promise<ProviderBilling> => {
      const signal = AbortSignal.timeout(BILLING_DETAILS_TIMEOUT_MS);
      const [methods, payments] = await Promise.all([
        deps.api.listPaymentMethods(customerId, { signal, timeoutMs: BILLING_DETAILS_TIMEOUT_MS }),
        deps.api.listPayments(customerId, { signal, timeoutMs: BILLING_DETAILS_TIMEOUT_MS, limit: BILLING_INVOICE_MAX }),
      ]);
      return { methods, payments };
    },
    ["billing-details", customerId],
    { revalidate: BILLING_DETAILS_REVALIDATE_SEC, tags: [billingTag(customerId)] },
  );
  try {
    return assembleBillingDetails(await read(), facts);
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
