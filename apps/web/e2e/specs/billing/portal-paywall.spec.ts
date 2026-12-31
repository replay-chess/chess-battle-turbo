// Billing matrix · the customer portal, the paywall and the lapsed member (DESIGN "Plan switch, cancel, resume, pause,
// portal"; phase-03 plan §11.1). @p10 @local-only @billing
//
//   - POST /api/billing/portal answers the provider's portal URL for the VIEWER's own customer (from the row, never
//     the request), and the portal page names that customer;
//   - an API error from the provider (the fake answers 503, then 429) reaches the member as an upstream error (5xx),
//     never a provider message; the next call works;
//   - a lapsed member: member APIs answer 402, a member page sends them to /pricing?reason=ended, the card offers Renew.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { seedBillingMember } from "../../fixtures/billing-seed";
import { test as leaseTest } from "../../fixtures/lease";
import { upstream } from "../../mocks/upstream-client";

const test = mergeTests(authTest, leaseTest);
test.describe.configure({ mode: "serial" });

test.describe("portal and paywall", { tag: ["@p10", "@local-only", "@billing"] }, () => {
  test("the portal session is the viewer's own customer's", async ({ page, leasePersona }) => {
    test.setTimeout(120_000);
    const me = await leasePersona("p10-paid-monthly");
    const seeded = await seedBillingMember(me.email, { status: "active" });
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    // A customer id in the body is not part of the contract (strict body): the server uses the row's.
    const forged = await page.request.post("/api/billing/portal", { data: { returnPath: "/settings/membership", customerId: "someone-else" } });
    expect(forged.status()).toBe(400);
    const res = await page.request.post("/api/billing/portal", { data: { returnPath: "/settings/membership" } });
    expect(res.status(), await res.text()).toBe(200);
    const { data } = (await res.json()) as { data: { url: string } };
    expect(data.url).toContain(`/portal/${seeded.customerId}?`);
    await page.goto(data.url);
    await expect(page.getByTestId("fake-portal-customer")).toHaveAttribute("data-customer", seeded.customerId);
    await expect(page.getByTestId("fake-portal-back")).toHaveAttribute("href", /\/settings\/membership/);
  });

  test("a provider outage on the portal call is a retryable error without the provider's words; the retry works", async ({ page, leasePersona }) => {
    test.setTimeout(120_000);
    const me = await leasePersona("p10-paid-monthly");
    await seedBillingMember(me.email, { status: "active" });
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    // A write is never retried by the adapter: one 503 reaches the route.
    await upstream.billingFor(me.email, { serverError: 1 });
    const down = await page.request.post("/api/billing/portal", { data: { returnPath: "/settings/membership" } });
    expect(down.status(), await down.text()).toBeGreaterThanOrEqual(500);
    expect(await down.text()).not.toMatch(/Service Unavailable|ResourceNotFound/);
    await upstream.billingFor(me.email, { rateLimit: 1 });
    const limited = await page.request.post("/api/billing/portal", { data: { returnPath: "/settings/membership" } });
    // The route answers a provider rate limit as an upstream failure (502 upstream_unavailable), never the provider's
    // own 429 body.
    expect(limited.status()).toBeGreaterThanOrEqual(500);
    expect(await limited.text()).not.toMatch(/TooManyRequests|Rate limit exceeded/);
    const ok = await page.request.post("/api/billing/portal", { data: { returnPath: "/settings/membership" } });
    expect(ok.status()).toBe(200);
  });

  test("a lapsed member: 402 on member APIs, /pricing?reason=ended from a member page, Renew on the card", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("lapsed");
    await signIn(page, me.email, "", { landing: "/settings/membership" });
    const review = await page.request.get("/api/review/cnotarealgameref00000000aa");
    expect(review.status()).toBe(402);
    await page.goto("/train");
    await expect(page).toHaveURL(/\/pricing\?reason=ended/, { timeout: 30_000 });
    await page.goto("/settings/membership", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "expired", { timeout: 60_000 });
    await expect(page.getByTestId("mb-action-renew")).toContainText("Renew · $5 a month");
  });
});
