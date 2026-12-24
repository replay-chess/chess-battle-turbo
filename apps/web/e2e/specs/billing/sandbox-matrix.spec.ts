// The payment provider's real SANDBOX, end to end on localhost (stage 2 of the provider move; SANDBOX-RUNBOOK.md §6).
// @provider-hosted — left out of every run unless PROVIDER_HOSTED=1 with the POLAR_SANDBOX_* env (playwright.config.ts
// providerSandboxEnv points the local web at the sandbox instead of the fake). Webhooks reach localhost through the
// provider's CLI forwarder (`webhook listen`), started by the operator next to this run; its secret is the web's
// webhook secret. Every row records what the provider really sent (event types, order, outcomes, timings) into
// SANDBOX_REPORT_DIR/<row>.json for the fake-versus-reality comparison.
//
// Rows (one serial chain per persona): monthly with the trial → cancel → uncancel → lifetime bought by the subscriber
// (the one-subscription rule versus a one-time product; the subscription ends, unused days refunded); yearly without
// a trial (trial used) → guarantee refund; lifetime first; a declined card stays on the provider's page.
import { mkdirSync, writeFileSync } from "node:fs";
import type { Frame, Locator, Page } from "@playwright/test";
import { withE2eDb } from "../../fixtures/db";
import { DEVICES, expect, expectStep, gotoStep, stage, test } from "../onboarding/_lib/p04";
import { billingRow, expectRow, startCheckout, type BillingRow } from "./_lib/billing";

test.describe.configure({ mode: "serial" });
test.use(DEVICES["desktop-1440"]);

const ON = process.env.PROVIDER_HOSTED === "1" && !!process.env.POLAR_SANDBOX_ACCESS_TOKEN;
const REPORT_DIR = process.env.SANDBOX_REPORT_DIR ?? "test-results/sandbox";

type EventRow = { type: string; status: string | null; error: string | null; eventTime: Date | null; receivedAt: Date };

/** The billing deliveries recorded since `since` (newest last). Our own effect claims are left out. */
async function eventsSince(since: Date): Promise<EventRow[]> {
  return withE2eDb((db) =>
    db.$queryRaw<EventRow[]>`SELECT type, status, error, "eventTime", "receivedAt" FROM webhook_events
      WHERE provider NOT IN ('clerk', 'effect') AND "receivedAt" >= ${since} ORDER BY "receivedAt", "eventTime"`,
  );
}

function record(name: string, data: unknown): void {
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(`${REPORT_DIR}/${name}.json`, JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? String(v) : v), 2));
}

const rowView = (r: BillingRow) => ({
  status: r.subscriptionStatus,
  provider: r.providerSubscriptionStatus,
  planInterval: r.planInterval,
  periodEnd: r.currentPeriodEnd,
  trialEnds: r.trialEndsAt,
  cancelAtPeriodEnd: r.cancelAtPeriodEnd,
  linked: !!r.billingCustomerId,
  failure: r.lastPaymentFailureReason,
  moneyBack: !!r.moneyBackRefundedAt,
});

async function field(page: Page, name: RegExp): Promise<Locator> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const scopes: (Page | Frame)[] = [page, ...page.frames()];
    for (const scope of scopes) {
      for (const loc of [scope.getByLabel(name), scope.getByPlaceholder(name)]) {
        if ((await loc.count()) > 0 && (await loc.first().isVisible().catch(() => false))) return loc.first();
      }
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error(`hosted checkout: no field matching ${name}`);
}

async function fillIfPresent(page: Page, name: RegExp, value: string): Promise<void> {
  const loc = await field(page, name).catch(() => null);
  if (loc && !(await loc.inputValue().catch(() => ""))) await loc.fill(value);
}

/**
 * The provider validates email domains and the e2e personas' domain does not resolve, so the checkout is created
 * without the prefill (adapter retry) and the buyer types an address on a real domain here: a per-run alias.
 */
const RUN = Date.now().toString(36);
let aliasN = 0;
const buyerEmail = () => `replaychess007+sbx-${RUN}-${++aliasN}@gmail.com`;

/** Pays on the provider's hosted page with `card`, then waits to be back on our origin (unless `stay`). */
async function payOnHostedPage(page: Page, appOrigin: string, card: string, opts: { stay?: boolean } = {}): Promise<void> {
  await page.waitForURL((url) => url.origin !== appOrigin, { timeout: 60_000 });
  await fillIfPresent(page, /^email$|email address/i, buyerEmail());
  // A returning customer (the provider keeps customers by our reference across leases) gets a "Saved" card tab: the
  // good card is the saved one; any other card is typed on the "Card" tab.
  await page.waitForTimeout(3_000);
  let savedTab: Locator | null = null;
  let cardTab: Locator | null = null;
  for (const f of page.frames()) {
    const saved = f.getByRole("tab", { name: "Saved" });
    if ((await saved.count()) > 0) {
      savedTab = saved.first();
      cardTab = f.getByRole("tab", { name: "Card" }).first();
    }
  }
  const useSaved = !!savedTab && card.startsWith("4242");
  if (!useSaved) {
    if (cardTab) await cardTab.click();
    await (await field(page, /card number/i)).fill(card);
    await (await field(page, /expir|MM ?\/ ?YY/i)).fill("12 / 34");
    await (await field(page, /cvc|cvv|security code/i)).fill("123");
    await fillIfPresent(page, /cardholder|name on card|full name|billing name/i, "Replay Chess Sandbox");
  }
  // Billing country (required; outside the US no address is asked). Germany: VAT is included in the price. The
  // provider's country picker is a combobox without an accessible name whose text reads "Country".
  const country = page.getByRole("combobox").filter({ hasText: /^Country$/ }).first();
  if (await country.isVisible().catch(() => false)) {
    await country.click();
    await page.getByRole("listbox").getByRole("option", { name: "Germany", exact: true }).click({ timeout: 15_000 });
  }
  await page.getByRole("button", { name: /^(pay|subscribe|start trial|confirm|buy)/i }).first().click();
  if (opts.stay) return;
  await page.waitForURL((url) => url.origin === appOrigin, { timeout: 120_000 });
}

/**
 * After the provider's redirect: where did the browser land (path only)? A Clerk DEVELOPMENT instance may answer a
 * return from a third-party site with its sign-in page (its dev-browser handshake); the session itself survives, so the
 * activation page is then opened directly with the checkout id. Returns the landing path for the report.
 */
async function landAndActivate(page: Page, activationPath: string): Promise<string> {
  const landed = new URL(page.url());
  const path = landed.pathname;
  if (!path.endsWith("/activating") || !landed.searchParams.get("checkout_id")) await page.goto(activationPath);
  return path + (landed.searchParams.get("checkout_id") ? "?checkout_id=<id>" : "");
}

/**
 * The provider keeps a customer per persona reference across leases (the lease resets only our row), and its
 * one-active-subscription rule then refuses the next purchase ("You already have an active subscription"). Before a
 * row, the persona's live sandbox subscriptions are revoked through the API. Sandbox host only.
 */
async function revokeSandboxSubscriptions(ref: string): Promise<number> {
  const host = "https://sandbox-api.polar.sh";
  const headers = { authorization: `Bearer ${process.env.POLAR_SANDBOX_ACCESS_TOKEN}`, "polar-version": "2027-01", accept: "application/json" };
  const c = await fetch(`${host}/v1/customers/external/${encodeURIComponent(ref)}`, { headers });
  if (c.status === 404) return 0;
  const customer = (await c.json()) as { id: string };
  const list = (await (await fetch(`${host}/v1/subscriptions/?customer_id=${customer.id}&active=true&limit=100`, { headers })).json()) as { items?: { id: string }[] };
  let n = 0;
  for (const sub of list.items ?? []) {
    const r = await fetch(`${host}/v1/subscriptions/${sub.id}`, { method: "DELETE", headers });
    if (r.ok) n++;
  }
  return n;
}

async function waitForEvents(since: Date, wanted: string[], timeoutMs = 90_000): Promise<EventRow[]> {
  let last: EventRow[] = [];
  await expect
    .poll(async () => {
      last = await eventsSince(since);
      const types = new Set(last.map((e) => e.type));
      return wanted.every((t) => types.has(t));
    }, { timeout: timeoutMs, intervals: [1_000, 2_000, 3_000] })
    .toBe(true)
    .catch(() => undefined);
  return last;
}

test.describe("provider sandbox matrix", () => {
  test.skip(!ON, "PROVIDER_HOSTED=1 with POLAR_SANDBOX_* in the env (the local web on the sandbox)");

  test("monthly with the trial → cancel → uncancel → lifetime bought by the subscriber", { tag: ["@p4", "@provider-hosted"] }, async ({ page, leasePersona }) => {
    test.setTimeout(900_000);
    const me = await leasePersona("onboarding-plan");
    record("0-cleanup-a", { revoked: await revokeSandboxSubscriptions(me.ref) });
    const t0 = new Date();
    await gotoStep(page, "plan");
    await expectStep(page, "plan");
    const appOrigin = new URL(page.url()).origin;
    const first = await startCheckout(page.request, { plan: "monthly", source: "onboarding", returnPath: "/onboarding/done" });
    expect(first.status, first.code ?? "").toBe(200);
    record("0-trial-offer", { appOfferedTrial: first.data!.trial });
    await page.goto(first.data!.checkoutUrl);
    await payOnHostedPage(page, appOrigin, "4242 4242 4242 4242");
    const back = await landAndActivate(page, `/onboarding/activating?plan=monthly&checkout_id=${first.data!.sessionId}`);
    await expect(stage(page, "activating")).toHaveAttribute("data-state", "success", { timeout: 120_000 });
    // The provider may refuse the trial our app offered (its trial-abuse prevention knows this card/email from earlier runs).
    const trial = await expectRow(me.email, (r) => r.subscriptionStatus === "active" && r.planInterval === "month", "the monthly subscription is on the row", 120_000);
    const trialEvents = await waitForEvents(t0, ["subscription.created", "subscription.active", "order.paid"]);
    record("1-monthly-trial", { landedOn: back, row: rowView(trial), events: trialEvents });

    const t1 = new Date();
    const cancel = await page.request.post("/api/subscription/cancel", { data: { feedback: "too_expensive", offerShown: "none" } });
    const cancelled = await expectRow(me.email, (r) => r.cancelAtPeriodEnd === true, "cancel at period end", 60_000).catch(() => null);
    const cancelEvents = await waitForEvents(t1, ["subscription.canceled"], 60_000);
    record("2-cancel", { http: cancel.status(), row: cancelled && rowView(cancelled), events: cancelEvents });

    const t2 = new Date();
    const resume = await page.request.post("/api/subscription/resume", { data: {} });
    const resumed = await expectRow(me.email, (r) => r.cancelAtPeriodEnd === false, "uncancelled", 60_000).catch(() => null);
    const resumeEvents = await waitForEvents(t2, ["subscription.uncanceled"], 60_000);
    record("3-uncancel", { http: resume.status(), row: resumed && rowView(resumed), events: resumeEvents });

    const t3 = new Date();
    const started = await startCheckout(page.request, { plan: "lifetime", source: "pricing" });
    record("4a-lifetime-checkout", { http: started.status, code: started.code, trial: started.data?.trial ?? null });
    expect(started.status, "a subscriber may start a lifetime checkout").toBe(200);
    await page.goto(started.data!.checkoutUrl);
    await payOnHostedPage(page, appOrigin, "4242 4242 4242 4242");
    const lifetime = await expectRow(me.email, (r) => r.planInterval === "lifetime" && r.subscriptionStatus === "active", "lifetime granted", 120_000).catch(() => null);
    const lifetimeEvents = await waitForEvents(t3, ["order.paid", "subscription.revoked"], 120_000);
    record("4b-lifetime-by-subscriber", { row: lifetime && rowView(lifetime), events: lifetimeEvents });
    expect(lifetime, "the lifetime purchase is on the row").not.toBeNull();

    // Refund burst (the 500s seen on 2026-12-23 when several refunds landed at once): every paid charge of this customer
    // refunded in parallel, as the guarantee script does. Every delivery must end applied/ignored/stale, none in error;
    // the lifetime refund revokes lifetime.
    const t4 = new Date();
    const customerId = (await billingRow(me.email)).billingCustomerId;
    const headers = { authorization: `Bearer ${process.env.POLAR_SANDBOX_ACCESS_TOKEN}`, "polar-version": "2027-01", "content-type": "application/json" };
    const orders = (await (await fetch(`https://sandbox-api.polar.sh/v1/orders/?customer_id=${customerId}&limit=20`, { headers })).json()) as {
      items: { id: string; refundable_amount: number; status: string }[];
    };
    const refundable = orders.items.filter((o) => o.refundable_amount > 0);
    const refunds = await Promise.all(
      refundable.map((o) => fetch("https://sandbox-api.polar.sh/v1/refunds/", { method: "POST", headers, body: JSON.stringify({ order_id: o.id, reason: "customer_request", amount: o.refundable_amount }) }).then((r) => r.status)),
    );
    const revoked = await expectRow(me.email, (r) => r.planInterval === "lifetime" && r.subscriptionStatus !== "active", "the lifetime refund revoked lifetime", 120_000).catch(() => null);
    await new Promise((r) => setTimeout(r, 20_000));
    const burstEvents = await eventsSince(t4);
    record("8-refund-burst", { refunds, row: revoked ? rowView(revoked) : rowView(await billingRow(me.email)), events: burstEvents });
    expect(refunds.every((s) => s === 201 || s === 200), `refunds created: ${refunds.join(",")}`).toBe(true);
    // A sibling that met a shared effect still in flight answers 503 (stored as WebhookInFlightError): Polar retries it,
    // the CLI forwarder does not. Anything else in error is a real failure.
    expect(
      burstEvents.filter((e) => e.status === "error" && e.error !== "WebhookInFlightError").map((e) => `${e.type}:${e.error}`),
      "no delivery left in error (other than in flight)",
    ).toEqual([]);
  });

  test("yearly without a trial (trial used) → guarantee refund ends access", { tag: ["@p4", "@provider-hosted"] }, async ({ page, leasePersona }) => {
    test.setTimeout(600_000);
    const me = await leasePersona("onboarding-trial-used");
    record("0-cleanup-b", { revoked: await revokeSandboxSubscriptions(me.ref) });
    const t0 = new Date();
    await page.goto("/pricing");
    const appOrigin = new URL(page.url()).origin;
    const started = await startCheckout(page.request, { plan: "yearly", source: "pricing" });
    expect(started.status).toBe(200);
    expect(started.data!.trial).toBe(false);
    await page.goto(started.data!.checkoutUrl);
    await payOnHostedPage(page, appOrigin, "4242 4242 4242 4242");
    const paid = await expectRow(me.email, (r) => r.subscriptionStatus === "active" && r.planInterval === "year", "yearly active", 120_000);
    const events = await waitForEvents(t0, ["subscription.active", "order.paid"]);
    record("5-yearly-no-trial", { row: rowView(paid), events });

    // The 15-day guarantee as support issues it (the dashboard's reason "satisfaction guarantee"): a full refund of the
    // first charge. The webhook ends the subscription now and records the one money-back.
    const t1 = new Date();
    const headers = { authorization: `Bearer ${process.env.POLAR_SANDBOX_ACCESS_TOKEN}`, "polar-version": "2027-01", "content-type": "application/json" };
    const orders = (await (await fetch(`https://sandbox-api.polar.sh/v1/orders/?subscription_id=${paid.subscriptionId}&limit=10`, { headers })).json()) as { items: { id: string; refundable_amount: number }[] };
    const first = orders.items[0]!;
    const refund = await fetch("https://sandbox-api.polar.sh/v1/refunds/", { method: "POST", headers, body: JSON.stringify({ order_id: first.id, reason: "satisfaction_guarantee", amount: first.refundable_amount }) });
    const ended = await expectRow(me.email, (r) => r.subscriptionStatus === "cancelled" && !!r.moneyBackRefundedAt, "refund ended access and recorded the money-back", 120_000).catch(() => null);
    const refundEvents = await waitForEvents(t1, ["refund.updated", "order.refunded", "subscription.revoked"], 60_000);
    record("5b-guarantee-refund", { http: refund.status, row: ended ? rowView(ended) : rowView(await billingRow(me.email)), events: refundEvents });
    record("5-ref", { ref: me.ref });
    expect(ended, "the refund ended access and recorded the money-back").not.toBeNull();
  });

  test("lifetime first; then a declined card stays on the provider's page", { tag: ["@p4", "@provider-hosted"] }, async ({ page, leasePersona }) => {
    test.setTimeout(600_000);
    const me = await leasePersona("onboarding-trial-used");
    record("0-cleanup-c", { revoked: await revokeSandboxSubscriptions(me.ref) });
    const t0 = new Date();
    await page.goto("/pricing");
    const appOrigin = new URL(page.url()).origin;
    const declinedStart = await startCheckout(page.request, { plan: "monthly", source: "pricing" });
    expect(declinedStart.status).toBe(200);
    await page.goto(declinedStart.data!.checkoutUrl);
    await payOnHostedPage(page, appOrigin, "4000 0000 0000 0002", { stay: true });
    await page.waitForTimeout(15_000);
    const declinedUrl = new URL(page.url());
    const declinedRow = await billingRow(me.email);
    record("6-declined", { stayedOnProvider: declinedUrl.origin !== appOrigin, row: rowView(declinedRow), events: await eventsSince(t0) });

    const t1 = new Date();
    const started = await startCheckout(page.request, { plan: "lifetime", source: "pricing" });
    expect(started.status).toBe(200);
    await page.goto(started.data!.checkoutUrl);
    await payOnHostedPage(page, appOrigin, "4242 4242 4242 4242");
    const row = await expectRow(me.email, (r) => r.planInterval === "lifetime" && r.subscriptionStatus === "active", "lifetime granted", 120_000);
    const events = await waitForEvents(t1, ["order.paid"]);
    record("7-lifetime-first", { row: rowView(row), events, ref: me.ref });
  });

  // Non-member pass (tester 6c9fb11e): the plan chosen on /pricing reaches the plan step; an abandoned checkout never
  // reads as a saved card; Lifetime from /pricing reaches the provider and returns through onboarding.
  test("non-member: yearly from /pricing preselected; an abandoned yearly checkout reads 'not finished', never a saved card", { tag: ["@p4", "@provider-hosted"] }, async ({ page, leasePersona }) => {
    test.setTimeout(600_000);
    const me = await leasePersona("onboarding-plan");
    record("9-cleanup", { revoked: await revokeSandboxSubscriptions(me.ref) });
    await page.goto("/onboarding?plan=yearly");
    await expectStep(page, "plan");
    const planUrl = new URL(page.url());
    expect(planUrl.searchParams.get("plan")).toBe("yearly");
    await expect(page.locator('[data-testid="onb-plan-period"] [role="radio"][aria-checked="true"]').first()).toContainText(/year/i);
    const appOrigin = planUrl.origin;
    await page.locator('[data-testid="onb-start-checkout"]:visible').first().click();
    await page.waitForURL((url) => url.origin !== appOrigin, { timeout: 60_000 });
    const hosted = new URL(page.url());
    const pending = await withE2eDb((db) => db.$queryRaw<{ id: string | null }[]>`SELECT "pendingCheckoutSessionId" AS id FROM users WHERE email = ${me.email}`);
    const checkoutId = pending[0]?.id ?? "";
    // Abandoned at the card form: the member comes back by hand (the provider never redirects an unpaid checkout).
    const seen: Record<string, unknown> = { hostedHasClientSecret: /polar_c_/.test(hosted.pathname), checkoutIdIsUuid: /^[0-9a-f-]{36}$/.test(checkoutId) };
    for (const path of [`/checkout/activating?checkout_id=${checkoutId}`, `/onboarding/activating?checkout=success&plan=yearly&checkout_id=${checkoutId}`, "/checkout/activating"]) {
      await page.goto(path);
      const card = page.locator('[data-testid="activation-card"]:visible, [data-testid="onb-activating"]:visible').first();
      const first = await card.innerText().catch(() => "");
      await expect(card).toHaveAttribute("data-state", "unpaid", { timeout: 45_000 });
      const later = await card.innerText();
      const resume = await page.locator('[data-testid="activation-resume"]:visible, [data-testid="onb-activating-resume"]:visible').first().getAttribute("href").catch(() => null);
      seen[path.replace(checkoutId, "<id>")] = { firstClaimsCard: /card (was )?saved/i.test(first), laterClaimsCard: /card (was )?saved/i.test(later), notFinished: /wasn.t finished/i.test(later), resumeToProvider: !!resume && new URL(resume).origin !== appOrigin };
      expect(first, `${path}: first paint`).not.toMatch(/card (was )?saved/i);
      expect(later, `${path}: unpaid`).toMatch(/wasn.t finished/i);
      expect(later).not.toMatch(/card (was )?saved/i);
    }
    record("9-abandoned-yearly", seen);
  });

  test("non-member: Lifetime from /pricing reaches the provider and returns through onboarding (the return carries the checkout UUID)", { tag: ["@p4", "@provider-hosted"] }, async ({ page, leasePersona }) => {
    test.setTimeout(600_000);
    const me = await leasePersona("onboarding-plan");
    await page.goto("/pricing");
    const appOrigin = new URL(page.url()).origin;
    const returns: string[] = [];
    // The provider's success redirect, wherever it lands: with the Clerk DEVELOPMENT instance it can arrive wrapped in a
    // sign-in `redirect_url`, so the whole (decoded) URL is searched.
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.origin !== appOrigin) return;
      const m = /[?&]checkout_id=([^&#]+)/.exec(decodeURIComponent(decodeURIComponent(u.search)));
      if (m) returns.push(m[1]!);
    });
    await expect(page.locator('[data-testid="pricing-lifetime-cta"]:visible').first()).toHaveAttribute("href", "/onboarding?plan=lifetime", { timeout: 60_000 });
    await page.goto("/onboarding?plan=lifetime");
    await expectStep(page, "plan");
    await expect(page.locator('[data-testid="onb-plan-period"] [role="radio"][aria-checked="true"]').first()).toHaveText("Lifetime");
    const t0 = new Date();
    await page.locator('[data-testid="onb-start-checkout"]:visible').first().click();
    await payOnHostedPage(page, appOrigin, "4242 4242 4242 4242");
    const landed = new URL(page.url());
    const row = await expectRow(me.email, (r) => r.planInterval === "lifetime" && r.subscriptionStatus === "active", "lifetime granted", 120_000);
    const events = await waitForEvents(t0, ["order.paid"]);
    record("10-lifetime-from-pricing", {
      landedOn: landed.pathname,
      returnIds: returns.map((id) => (/^[0-9a-f-]{36}$/.test(id) ? "uuid" : /^polar_c_/.test(id) ? "client_secret" : "other")),
      row: rowView(row),
      events,
    });
    expect(returns.length, "the provider's success URL reached the app with a checkout_id").toBeGreaterThan(0);
    expect(returns.every((id) => /^[0-9a-f-]{36}$/.test(id)), "{CHECKOUT_ID} is the checkout UUID").toBe(true);
  });
});
