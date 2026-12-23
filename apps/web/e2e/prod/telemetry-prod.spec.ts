// Production telemetry (phase-13 plan §12.3 `telemetry-prod.spec.ts`, §10.1; P1 PII guard rules).
//
// Consent rejected: no request to /ingest on /, /pricing or a legend page. Consent accepted: the first event the client
// sends carries app_env "production" and a $current_url on the target's host, and no event or person property holds an
// email. Every /ingest request is answered by the spec's stub (e2e/prod/lib/target.ts) and never forwarded, so the
// smoke's own anonymous events never reach the production PostHog project; the smoke account's person carries
// is_synthetic (set by scripts/launch/save-session.ts and posthog-alias.ts) for anything it does signed in.
import { expect, findEmails, targetHost, test } from "./lib/target";

test.use({ deviceConsent: false });

// posthog-js drops every event of an automated browser as a bot (navigator.webdriver, a "HeadlessChrome" UA brand).
// So that the client takes its real capture path here, the page sees a regular browser; this is also why scheduled
// smoke runs never add events to a production project even without the /ingest stub.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false, configurable: true });
    const uad = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[]; mobile: boolean; platform: string; getHighEntropyValues(h: string[]): Promise<unknown> } }).userAgentData;
    if (uad) {
      const brands = uad.brands.filter((b) => !/headless/i.test(b.brand));
      const regular = { brands, mobile: uad.mobile, platform: uad.platform, getHighEntropyValues: (h: string[]) => uad.getHighEntropyValues(h), toJSON: () => ({ brands, mobile: uad.mobile, platform: uad.platform }) };
      Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => regular, configurable: true });
    }
  });
});

const consentBar = (page: import("@playwright/test").Page) => page.getByTestId("consent-bar");

test.describe("telemetry on production", { tag: ["@prod-smoke", "@smoke-public"] }, () => {
  test("consent rejected: nothing is sent to /ingest on /, /pricing and a legend page", async ({ page, ingest }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(consentBar(page)).toBeVisible();
    await page.getByTestId("consent-reject").click();
    await expect(consentBar(page)).toBeHidden();
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await page.goto("/legends", { waitUntil: "domcontentloaded" });
    const href = await page.getByTestId("legend-card").first().locator("xpath=ancestor-or-self::a[1]").getAttribute("href");
    await page.goto(href!, { waitUntil: "domcontentloaded" });
    await page.mouse.move(10, 10);
    // posthog-js batches every 3 s: give a would-be batch time to leave.
    await page.waitForTimeout(6_000);
    expect(ingest.requests, "no /ingest request after Reject").toEqual([]);
  });

  test("consent accepted: app_env production, the target's host, no email anywhere", async ({ page, ingest }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("consent-accept").click();
    await expect(consentBar(page)).toBeHidden();
    await page.mouse.move(10, 10);
    await expect.poll(() => ingest.events.length, { message: "the client sends its first event", timeout: 30_000 }).toBeGreaterThan(0);
    const first = ingest.events[0]!;
    expect(first.properties.app_env, `${first.event}: app_env`).toBe("production");
    const url = String(first.properties.$current_url ?? "");
    expect(new URL(url).hostname, `${first.event}: $current_url host`).toBe(targetHost());
    // Navigate once more so more than the first batch is checked.
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await page.mouse.move(20, 20);
    await page.waitForTimeout(4_000);
    for (const e of ingest.events) {
      expect(e.properties.app_env, `${e.event}: app_env`).toBe("production");
      expect(findEmails({ properties: e.properties, $set: e.$set ?? {} }), `${e.event}: no email in any property`).toEqual([]);
    }
  });
});
