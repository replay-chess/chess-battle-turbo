// Shared helpers of the billing matrix specs (e2e/specs/billing/*; DESIGN.md "Catalogue", "Lifetime", "Refunds",
// "Webhook", "Activation"). The payment provider is the billing fake (e2e/mocks/upstream-client.ts, driven through
// `upstream.billingFor` / `upstream.billing.*`); rows are read from the local e2e database.
import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { withE2eDb } from "../../../fixtures/db";

export type BillingRow = {
  id: bigint;
  referenceId: string;
  subscriptionStatus: string | null;
  providerSubscriptionStatus: string | null;
  subscriptionId: string | null;
  subscriptionProductId: string | null;
  planInterval: string | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean | null;
  subscriptionSourceAt: Date | null;
  billingCustomerId: string | null;
  lastPaymentFailureReason: string | null;
  moneyBackRefundedAt: Date | null;
};

export async function billingRow(email: string): Promise<BillingRow> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRaw<BillingRow[]>`SELECT id, "referenceId", "subscriptionStatus", "providerSubscriptionStatus",
      "subscriptionId", "subscriptionProductId", "planInterval", "currentPeriodEnd", "trialEndsAt", "cancelAtPeriodEnd",
      "subscriptionSourceAt", "billingCustomerId", "lastPaymentFailureReason", "moneyBackRefundedAt"
      FROM users WHERE email = ${email}`;
    if (!rows[0]) throw new Error("no users row for this email");
    return rows[0];
  });
}

/** Polls the member's row until `check` holds (webhooks land asynchronously). */
export async function expectRow(email: string, check: (r: BillingRow) => boolean, message: string, timeout = 30_000): Promise<BillingRow> {
  let last: BillingRow | null = null;
  await expect
    .poll(
      async () => {
        last = await billingRow(email);
        return check(last);
      },
      { timeout, message },
    )
    .toBe(true);
  return last!;
}

/** The member's webhook_events rows for one delivery id (status: applied | stale | duplicate | ignored | …). */
export async function webhookEventStatuses(deliveryIds: string[]): Promise<{ eventId: string; status: string }[]> {
  if (deliveryIds.length === 0) return [];
  return withE2eDb((db) => db.$queryRaw<{ eventId: string; status: string }[]>`SELECT "eventId", status::text AS status FROM webhook_events WHERE "eventId" = ANY(${deliveryIds})`);
}

export type StartedCheckout = { checkoutUrl: string; sessionId: string; trial: boolean; plan: string; priceCents: number; interval: string | null };

/** POST /api/checkout as the signed-in page (the CTA's own call), with a fresh Idempotency-Key. */
export async function startCheckout(
  request: APIRequestContext,
  body: { plan: "monthly" | "yearly" | "lifetime"; source: "pricing" | "onboarding" | "paywall" | "renew"; returnPath?: string },
): Promise<{ status: number; data: StartedCheckout | null; code: string | null }> {
  const res = await request.post("/api/checkout", { data: { returnPath: "/pricing", ...body }, headers: { "Idempotency-Key": randomUUID() } });
  const json = (await res.json().catch(() => ({}))) as { data?: StartedCheckout; error?: { code?: string } };
  return { status: res.status(), data: json.data ?? null, code: json.error?.code ?? null };
}

/** Starts a checkout and walks the hosted page: the fake pays at once and returns to our activation page. */
export async function buyThroughHostedPage(page: Page, plan: "monthly" | "yearly" | "lifetime", source: "pricing" | "onboarding" = "pricing"): Promise<StartedCheckout> {
  const started = await startCheckout(page.request, { plan, source });
  expect(started.status, `checkout ${plan}: ${started.code ?? ""}`).toBe(200);
  await page.goto(started.data!.checkoutUrl, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/(checkout|onboarding)\/activating\?/, { timeout: 60_000 });
  expect(new URL(page.url()).searchParams.get("checkout_id")).toBe(started.data!.sessionId);
  return started.data!;
}

/** The activation card (pricing / paywall / renew sources) or the onboarding stage, whichever this return shows. */
export function activation(page: Page) {
  return page.locator('[data-testid="activation-card"], [data-testid="onb-activating"]').first();
}

export const DAY_MS = 86_400_000;
