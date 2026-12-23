// DEV-1 `POST /api/dev/billing/simulate?state=past_due|paused|switching|expired` (test hook `dev-billing-simulate`,
// phase-10 plan §7.1, §7.11): puts the signed-in caller's own row into a billing state that a payment provider would
// otherwise need days to reach, through the product's own writers — a synthetic provider-neutral subscription snapshot
// (lib/billing/providers/types.ts) applied with the
// compare-and-set (`applySubscriptionSnapshot(…, {source:"dev"})`), P4's payment-failure write for `past_due`, and
// the pause window for `paused`. Answers `{ membership }`. Only with testHooksEnabled() and `x-e2e-token`; 404 otherwise.
// Never another member's row. Not a route() handler (as the other /api/dev hooks).
import { NextResponse, type NextRequest } from "next/server";
import { SimulateQuery } from "@repo/contracts/http/billing";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";
import type { SubscriptionSnapshot } from "@/lib/billing/providers/types";

export const dynamic = "force-dynamic";

const DAY = 86_400_000;

/** Never a valid method: a GET answers 404 like a missing route (P1 prod-guard probes GET; a 405 would show the path). */
export async function GET(): Promise<NextResponse> {
  return errorResponse("not_found", "Not found.");
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!testHooksEnabled(process.env) || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const parsed = SimulateQuery.safeParse({ state: req.nextUrl.searchParams.get("state") });
  if (!parsed.success) return errorResponse("validation_failed", "state must be past_due, paused, switching or expired.");
  const state = parsed.data.state;
  // route()'s own seams (the request's Clerk session and viewer statement; the tests install them).
  const { getRouteDeps } = await import("@/lib/api/context");
  const deps = getRouteDeps();
  const viewer = (await deps.getAuth()).userId ? await deps.getViewer() : null;
  if (!viewer) return errorResponse("unauthorized", "Sign in first.");

  const [{ resolveNow }, { prisma }, { Prisma }, { applySubscriptionSnapshot }, { getProductCatalog, E2E_FIXTURE_PRODUCT_ID }, actions, pipeline] =
    await Promise.all([
      import("@/lib/api/now"),
      import("@/lib/prisma"),
      import("@repo/db"),
      import("@/lib/billing/entitlement"),
      import("@/lib/billing/products"),
      import("@/lib/billing/membership-actions.server"),
      import("@/lib/billing/webhook-apply"),
    ]);
  const now = resolveNow(req.headers, deps.env, deps.clock);
  const at = (days: number) => new Date(now.getTime() + days * DAY);
  const catalog = getProductCatalog();
  const monthly = catalog.monthly ?? E2E_FIXTURE_PRODUCT_ID;
  const yearly = catalog.yearly ?? monthly;
  // A provider-neutral snapshot as an adapter would map it (lib/billing/providers/types.ts). Its own time is the
  // request clock, so it is newer than anything stored.
  const base: SubscriptionSnapshot = {
    subscriptionId: viewer.billing.subscriptionId ?? `sub_dev_${viewer.ref}`.slice(0, 64),
    customerId: viewer.billing.billingCustomerId ?? `cus_dev_${viewer.ref}`.slice(0, 64),
    customerRef: viewer.ref,
    customerEmail: null,
    productId: monthly,
    status: "active",
    providerStatus: "active",
    currentPeriodEnd: at(28),
    currentPeriodStart: at(-2),
    cancelAtPeriodEnd: false,
    createdAt: at(-60),
    endedAt: null,
    interval: "month",
    trial: null,
    scheduledChange: null,
    providerTime: now,
    metadata: {},
  };
  const snapshot: SubscriptionSnapshot =
    state === "past_due"
      ? { ...base, status: "past_due", providerStatus: "past_due", currentPeriodEnd: at(12) }
      : state === "switching"
        ? { ...base, productId: yearly, interval: "year", currentPeriodEnd: at(200), scheduledChange: { productId: monthly, effectiveAt: at(200) } }
        : state === "expired"
          ? { ...base, status: "expired", providerStatus: "canceled", currentPeriodEnd: at(-2), endedAt: at(-2) }
          : base;
  await applySubscriptionSnapshot(snapshot, { source: "dev", userId: viewer.id, now });
  if (state === "past_due") {
    await prisma.$executeRawUnsafe(pipeline.RECORD_FAILURE_SQL, viewer.id, new Date(now.getTime() - 2 * DAY).toISOString(), "card_declined");
  }
  if (state === "paused") {
    await prisma.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = ${new Date(now.getTime() - 2 * DAY)},
      "pausedUntil" = ${new Date(now.getTime() + 28 * DAY)}, "lastPausedAt" = ${new Date(now.getTime() - 2 * DAY)} WHERE id = ${viewer.id}`);
  } else {
    await prisma.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = NULL, "pausedUntil" = NULL WHERE id = ${viewer.id}`);
  }
  const membership = await actions.membershipFromDb({ db: prisma as never, now, env: process.env }, viewer.id);
  return NextResponse.json({ data: { membership } }, { headers: { "cache-control": "no-store" } });
}
