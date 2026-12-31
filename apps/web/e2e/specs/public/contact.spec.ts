// The v3 contact page end to end (phase-11 plan §12.3 `contact.spec.ts`, S9, §5.3 contact, D9, D20; board V3Contact).
// Every send goes through the real `POST /api/contact` into support_requests on rc-p11 (the local Postgres the
// server uses) with the dry-run email hook (CONTACT_EMAIL_DRY_RUN=1, the only stand-in: Resend is an outside party).
// Each run uses its own email addresses and client IPs (x-forwarded-for, honoured by the local server) so reruns and
// parallel workers never share the durable hourly limits. The database is read (and this test's own burst buckets deleted) only
// through a loopback URL. @p11 @public
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/telemetry";
import { ipKey, resolveIpPepper } from "../../../lib/rate-limit-db";

test.beforeEach(() => test.slow());

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const addr = (n: string) => `contact-e2e-${RUN}-${n}@example.test`;
let ipSeq = 0;
const freshIp = () => `203.0.${(Number.parseInt(RUN.slice(-2), 36) % 250) + 1}.${(ipSeq += 1)}`;

async function withDb<T>(fn: (db: import("@repo/db").PrismaClient) => Promise<T>): Promise<T> {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (env/e2e.env)");
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error(`refusing a non-local database (${host})`);
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/**
 * BotID is an outside party (Vercel; build plan "only outside parties are faked"). Off Vercel there is no BotID
 * service: the server skips its check (lib/support/contact-deps.server.ts) and the client must not wrap the fetch
 * either (WP-B request `WP-B-botid-client-gate.patch` gates `initBotId` on Vercel). Until that gate is in, this stands
 * in for "not on Vercel" by failing the lazy BotID client chunk (its dynamic import is caught: no wrapper). With the
 * gate applied the chunk is never requested and this does nothing.
 */
async function noBotIdClient(page: Page): Promise<void> {
  // `*.js*`: a chunk retry asks for `…js?rc-retry=<n>` (lib/pwa/chunk-retry.ts, fix-r21 B), which must be cut too.
  await page.route("**/_next/static/chunks/**/*.js*", async (route) => {
    const res = await route.fetch();
    const body = await res.text();
    if (body.includes("x-is-human") && body.includes("a-4-a")) await route.abort();
    else await route.fulfill({ response: res, body });
  });
}

/** Every request of this page carries one client IP of its own (the durable per-IP limit is 5 an hour). */
async function pinIp(page: Page, ip = freshIp()): Promise<string> {
  await noBotIdClient(page);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  return ip;
}

async function fill(page: Page, v: { name?: string; email: string; topic?: string; message?: string }) {
  await page.getByLabel("Name", { exact: true }).fill(v.name ?? "Ana Example");
  await page.getByLabel("Email", { exact: true }).fill(v.email);
  if (v.topic) await page.getByLabel("Topic", { exact: true }).selectOption(v.topic);
  await page.getByLabel("Message", { exact: true }).fill(v.message ?? "My membership still says activating after checkout.");
}

// `next dev` compiles /api/contact on its first request (tens of seconds on a loaded machine), longer than the form's
// 15 s request timeout (the product's own limit, as api()'s): warm the route with a refused body first.
test.beforeAll(async ({ request, baseURL }) => {
  test.setTimeout(240_000);
  const res = await request.post("/api/contact", { headers: { origin: new URL(baseURL!).origin }, data: {}, timeout: 230_000 });
  expect([400, 429]).toContain(res.status());
});

test.afterAll(async () => {
  await withDb((db) => db.supportRequest.deleteMany({ where: { email: { startsWith: `contact-e2e-${RUN}-` } } }));
});

test.describe("contact @p11 @public", () => {
  test("empty submit → three field errors, focus on the first; axe @state:V3Contact.default", async ({ page }) => {
    await pinIp(page);
    await page.goto("/contact", { waitUntil: "load" });
    await expect(page.getByTestId("contact-v3")).toBeVisible();
    await page.getByTestId("contact-submit").click();
    await expect(page.getByText("Enter your name.")).toBeVisible();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByText("Write at least 10 characters.")).toBeVisible();
    await expect(page.getByLabel("Name", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Name", { exact: true })).toHaveAttribute("aria-describedby", "contact-name-err");
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    const r = await new AxeBuilder({ page }).include("main").analyze();
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  });

  test("a valid send → Sending… → Sent with an RC reference; the row is in support_requests and goes out (dry run) @state:V3Contact.sending @state:V3Contact.sent", async ({ page, telemetry }) => {
    await pinIp(page);
    await page.goto("/contact?topic=coach", { waitUntil: "load" });
    await expect(page.getByLabel("Topic", { exact: true })).toHaveValue("coach");
    const email = addr("ok");
    await fill(page, { email });
    // Hold the POST in the browser for a moment (it then reaches the real route unchanged) so `sending` can be read.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/contact", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await page.getByTestId("contact-submit").click();
    await expect(page.getByTestId("contact-submit")).toHaveText("Sending…");
    await expect(page.getByTestId("contact-submit")).toBeDisabled();
    await expect(page.getByLabel("Email", { exact: true })).toBeDisabled();
    release();
    await expect(page.getByTestId("contact-sent")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: `Thanks. We'll reply to ${email}.` })).toBeFocused();
    const reference = (await page.getByTestId("contact-reference").innerText()).replace("#", "");
    expect(reference).toMatch(/^RC-\d{5,}$/);
    await expect
      .poll(() => withDb((db) => db.supportRequest.findFirst({ where: { email }, select: { status: true, topic: true, id: true } })), { timeout: 30_000 })
      .toMatchObject({ status: "SENT", topic: "COACH" });
    const row = await withDb((db) => db.supportRequest.findFirstOrThrow({ where: { email }, select: { id: true } }));
    expect(reference).toBe(`RC-${20000n + row.id}`);
    telemetry.forbid(email);
    await telemetry.expect("contact_submitted", { topic: "coach", signed_in: false }, { source: "client" });
    // fix-r28: the server's own count of the stored message (no consent needed; the topic only, never the text).
    await telemetry.expect("contact_received", { topic: "coach", signed_in: false, delivery: "sent" }, { source: "server", timeout: 15_000 });
    expect(await page.evaluate(() => sessionStorage.getItem("rc.draft.contact"))).toBeNull();
  });

  test("offline → the error banner with every value kept; back online the retry sends the same Idempotency-Key @state:V3Contact.error", async ({ page, context, telemetry }) => {
    await pinIp(page);
    await page.goto("/contact", { waitUntil: "load" });
    const email = addr("offline");
    await fill(page, { email, message: "Sent while the train was in a tunnel." });
    const keys: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/contact") && r.method() === "POST") keys.push(r.headers()["idempotency-key"] ?? "");
    });
    await context.setOffline(true);
    await page.getByTestId("contact-submit").click();
    await expect(page.getByTestId("contact-error")).toHaveText(/Your message didn't send\. Check your connection and try again; nothing was lost\./);
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(email);
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Sent while the train was in a tunnel.");
    const draftKey = await page.evaluate(() => (JSON.parse(sessionStorage.getItem("rc.draft.contact") ?? "{}") as { key?: string }).key);
    expect(draftKey).toMatch(/^[0-9a-f-]{36}$/);
    await context.setOffline(false);
    await page.getByTestId("contact-submit").click();
    await expect(page.getByTestId("contact-sent")).toBeVisible({ timeout: 30_000 });
    expect(keys.at(-1)).toBe(draftKey);
    expect(await withDb((db) => db.supportRequest.count({ where: { email } }))).toBe(1);
    await telemetry.expect("contact_viewed", { topic_param: "none" }, { source: "client", count: 1 });
    await telemetry.expect("contact_failed", {}, { source: "client", count: 1 });
    telemetry.forbid(email);
  });

  test("the 4th message from one email in an hour → the 429 copy, even with this test's burst buckets cleared", async ({ page, request, baseURL }) => {
    const email = addr("limit");
    const ips: string[] = [];
    for (let i = 0; i < 3; i++) {
      // Same-origin like the page's own request (the P1 CSRF rule), each from its own IP (the burst bucket is per IP).
      const ip = freshIp();
      ips.push(ip);
      const res = await request.post("/api/contact", {
        headers: { origin: new URL(baseURL!).origin, "x-forwarded-for": ip, "idempotency-key": crypto.randomUUID() },
        data: { name: "Ana Example", email, topic: "billing", message: `Message number ${i + 1} about billing.` },
      });
      expect(res.status(), await res.text()).toBe(202);
    }
    // Only this test's own burst buckets go (FIX-1, verify-1 tests M6: a TRUNCATE of the shared table reset every
    // limiter of the parallel workers and of the dev stack). The limit below comes from support_requests (durable, D20).
    const pinned = freshIp();
    const pepper = resolveIpPepper(process.env);
    const keys = [...ips, pinned].map((ip) => ipKey("contact-burst", ip, pepper));
    await withDb((db) => db.$executeRawUnsafe(`DELETE FROM rate_limit_buckets WHERE key = ANY($1::text[])`, keys));
    await pinIp(page, pinned);
    await page.goto("/contact", { waitUntil: "load" });
    await fill(page, { email, message: "The fourth message within the hour." });
    await page.getByTestId("contact-submit").click();
    await expect(page.getByTestId("contact-error")).toHaveText(/You've sent a few messages already\. We'll get back to you; if it's urgent email hello@playchess\.tech\./);
    expect(await withDb((db) => db.supportRequest.count({ where: { email } }))).toBe(3);
  });

  test("a filled honeypot still reads Sent; the row is SPAM and nothing is sent", async ({ page }) => {
    await pinIp(page);
    await page.goto("/contact", { waitUntil: "load" });
    const email = addr("spam");
    await fill(page, { email });
    await page.locator("#contact-website").evaluate((el) => {
      (el as HTMLInputElement).value = "https://spam.example";
    });
    await page.getByTestId("contact-submit").click();
    await expect(page.getByTestId("contact-sent")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("contact-reference")).toHaveText(/^#RC-\d{5,}$/);
    const row = await withDb((db) => db.supportRequest.findFirstOrThrow({ where: { email }, select: { status: true, sentAt: true } }));
    expect(row).toEqual({ status: "SPAM", sentAt: null });
  });
});
