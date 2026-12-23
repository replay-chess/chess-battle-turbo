// Puts a leased persona into the billing fake (P10 / the billing matrix): the persona writers give the users row a
// subscription state but no provider objects; this seeds the provider side (a customer whose external id is the row's
// referenceId, its subscription and its paid orders) and writes the fake's ids back to the row, so the routes reach the
// fake through the provider seam and the fake's webhooks map back to this member.
import { BILLING_PROVIDER_INFO } from "../../lib/billing/providers/info";
import { upstream } from "../mocks/upstream-client";
import { withE2eDb } from "./db";

type Row = {
  id: bigint;
  referenceId: string;
  subscriptionStatus: string | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
};

/** Our stored status → the provider's (the fake's) status. */
function providerStatus(ours: string | null, trialing: boolean): "active" | "trialing" | "past_due" | "canceled" {
  if (ours === "past_due" || ours === "on_hold") return "past_due";
  if (ours === "cancelled" || ours === "expired" || ours === "failed") return "canceled";
  return trialing ? "trialing" : "active";
}

export type SeedBillingOptions = {
  /** Default: the row's status (trialing while trialEndsAt is ahead). */
  status?: "active" | "trialing" | "past_due" | "canceled";
  product?: "monthly" | "yearly";
  /** Default: the row's currentPeriodEnd (or trialEndsAt), else 20 days ahead. */
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd?: boolean;
  /** Paid orders of this subscription (default: one $5/$50 charge 10 days ago; none while trialing). */
  orders?: { totalCents?: number; createdAt?: Date; product?: "monthly" | "yearly" | "lifetime" }[];
  /** Deliver the fake's webhooks for this member (default false: the spec reads the fake's state instead). */
  webhook?: boolean;
};

export type SeededMember = { userId: bigint; referenceId: string; customerId: string; subscriptionId: string; orderIds: string[] };

export async function seedBillingMember(email: string, opts: SeedBillingOptions = {}): Promise<SeededMember> {
  const r = await withE2eDb(async (db) => {
    const rows = await db.$queryRaw<Row[]>`SELECT id, "referenceId", "subscriptionStatus", "currentPeriodEnd", "trialEndsAt" FROM users WHERE email = ${email}`;
    if (!rows[0]) throw new Error("seedBillingMember: no users row for this email");
    return rows[0];
  });
  const trialing = !!r.trialEndsAt && r.trialEndsAt.getTime() > Date.now();
  const status = opts.status ?? providerStatus(r.subscriptionStatus, trialing);
  // A trial's period ends when the trial does (the row's recorded trial end); a paid period at the row's period end.
  const end = opts.currentPeriodEnd ?? (status === "trialing" && r.trialEndsAt ? r.trialEndsAt : null) ?? r.currentPeriodEnd ?? new Date(Date.now() + 20 * 86_400_000);
  const product = opts.product ?? "monthly";
  const start = new Date(Math.min(Date.now() - 86_400_000, end.getTime() - (product === "yearly" ? 365 : 30) * 86_400_000));
  const orders =
    opts.orders ?? (status === "trialing" ? [] : [{ totalCents: product === "yearly" ? 5000 : 500, createdAt: new Date(Date.now() - 10 * 86_400_000) }]);
  // A pool user is leased under the same email and reference again and again: start from no provider past.
  await upstream.billing.forget(email);
  const seeded = await upstream.billing.seed({
    customer: { email, externalId: r.referenceId },
    subscription: {
      product,
      status,
      currentPeriodStart: start.toISOString(),
      currentPeriodEnd: end.toISOString(),
      ...(status === "trialing" ? { trialStart: start.toISOString(), trialEnd: end.toISOString() } : {}),
      cancelAtPeriodEnd: opts.cancelAtPeriodEnd ?? false,
      startedAt: new Date(Date.now() - 60 * 86_400_000).toISOString(),
    },
    orders: orders.map((o) => ({ totalCents: o.totalCents, createdAt: o.createdAt?.toISOString(), product: o.product })),
  });
  await withE2eDb(
    (db) =>
      db.$executeRaw`UPDATE users SET "billingCustomerId" = ${seeded.customerId}, "billingProvider" = ${BILLING_PROVIDER_INFO.id},
        "subscriptionId" = ${seeded.subscriptionId} WHERE id = ${r.id}`,
  );
  await upstream.billingFor(email, { webhook: opts.webhook ?? false });
  return { userId: r.id, referenceId: r.referenceId, customerId: seeded.customerId, subscriptionId: seeded.subscriptionId!, orderIds: seeded.orderIds };
}
