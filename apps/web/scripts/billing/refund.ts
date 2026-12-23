/**
 * The 15-day money-back guarantee, for support (docs/runbooks/billing.md). Dry run by default; `--apply` refunds.
 *
 *   cd apps/web && pnpm exec tsx scripts/billing/refund.ts --user <referenceId> [--apply]
 *
 * Needs the app's billing env (the provider adapter's token with the refund scope) and DATABASE_URL (read only, plus
 * nothing written here: the provider's refund webhook ends the access and records the one money-back per person).
 * Eligible when: the member's FIRST paid charge (> 0: a subscription's first charge after the trial or without one, or
 * the lifetime purchase) is at most MONEY_BACK_DAYS old, and neither the member's row nor the trial ledger (email hash,
 * survives account deletion) records a money-back. The refund is the member's money back in full: whatever is still
 * refundable of every paid charge since that first one (a subscription charge, a lifetime purchase, an upgrade
 * charge), each with the reason `guarantee`. Prints ids, amounts and the decision only (no names or emails).
 */
import * as nodeModule from "node:module";
import { MONEY_BACK_DAYS } from "../../lib/billing/copy";
import type { OrderSnapshot } from "../../lib/billing/providers/types";

const SERVER_ONLY_STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: SERVER_ONLY_STUB, shortCircuit: true } : next(specifier, context)),
});

const DAY_MS = 86_400_000;

export type Eligibility =
  | { ok: true; orders: { order: OrderSnapshot; amountCents: number }[] }
  | { ok: false; reason: "no_customer" | "no_paid_charge" | "outside_window" | "already_refunded" | "money_back_used" };

/** Pure: the decision from the member's orders and money-back markers. */
export function guaranteeEligibility(orders: readonly OrderSnapshot[], used: boolean, now: Date): Eligibility {
  if (used) return { ok: false, reason: "money_back_used" };
  const paid = orders.filter((o) => o.totalCents > 0 && o.status !== "pending" && o.status !== "void").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const first = paid[0];
  if (!first) return { ok: false, reason: "no_paid_charge" };
  if (now.getTime() - first.createdAt.getTime() > MONEY_BACK_DAYS * DAY_MS) return { ok: false, reason: "outside_window" };
  const open = paid.filter((o) => o.status !== "refunded" && o.refundableCents > 0).map((order) => ({ order, amountCents: order.refundableCents }));
  if (open.length === 0) return { ok: false, reason: "already_refunded" };
  return { ok: true, orders: open };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const i = args.indexOf("--user");
  const ref = i >= 0 ? args[i + 1] : undefined;
  if (!ref || !/^[a-z0-9]{8,40}$/i.test(ref)) throw new Error("usage: refund.ts --user <referenceId> [--apply]");
  const [{ prisma }, { billingProvider }, { trialLedgerEmailHash }] = await Promise.all([
    import("../../lib/prisma"),
    import("../../lib/billing/providers"),
    import("../../lib/billing/trial-ledger"),
  ]);
  const provider = billingProvider();
  if (!provider) throw new Error("billing is not configured in this environment");
  const user = await prisma.user.findUnique({ where: { referenceId: ref }, select: { id: true, email: true, billingCustomerId: true, moneyBackRefundedAt: true } });
  if (!user) throw new Error("no such member");
  if (!user.billingCustomerId) return void console.log(JSON.stringify({ member: ref, eligible: false, reason: "no_customer" }));
  const ledger = await prisma.trialLedger.findUnique({ where: { emailHash: trialLedgerEmailHash(user.email) }, select: { moneyBackAt: true } });
  const orders = await provider.listOrders(user.billingCustomerId, { limit: 100 });
  const decision = guaranteeEligibility(orders, !!user.moneyBackRefundedAt || !!ledger?.moneyBackAt, new Date());
  if (!decision.ok) return void console.log(JSON.stringify({ member: ref, eligible: false, reason: decision.reason }));
  console.log(JSON.stringify({ member: ref, eligible: true, orders: decision.orders.map((o) => ({ order: o.order.orderId, amountCents: o.amountCents })), mode: apply ? "apply" : "dry-run" }));
  if (!apply) return;
  for (const o of decision.orders) {
    const { refundId } = await provider.refund(o.order.orderId, { amountCents: o.amountCents, reason: "guarantee", comment: "15-day money-back guarantee" });
    console.log(JSON.stringify({ order: o.order.orderId, refund: refundId }));
  }
  await prisma.$disconnect();
}

if (process.argv[1] && /refund\.ts$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "failed");
    process.exit(1);
  });
}
