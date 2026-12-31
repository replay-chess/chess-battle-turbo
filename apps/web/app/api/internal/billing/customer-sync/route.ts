// INT-P3 `POST /api/internal/billing/customer-sync` (phase-10 plan §7.1, §7.5 Clerk `user.updated`, §7.8
// BILLING_CUSTOMER_SYNC): the worker retries a failed email push to the payment provider's customer; the provider key
// lives on the web, so the worker (kid `wk`, lib/auth/internal-worker.ts) asks here. `done`, or `skipped` without a
// billing customer; 502 when the provider fails (the job retries, 5 attempts).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { requireWorkerSignature } from "@/lib/auth/internal-worker";
import { requireBillingApi, syncCustomerEmail } from "@/lib/billing/membership-actions.server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route(accountEndpoints.internalCustomerSync, async (ctx) => {
  requireWorkerSignature(ctx.req, ctx.body);
  // An internal hop: not counted against the members' provider-call budget (security review M4).
  const [{ prisma }, api] = await Promise.all([import("@/lib/prisma"), requireBillingApi({ budget: false })]);
  return syncCustomerEmail(ctx.body.userRef, { api, db: prisma as never });
});
