// Maintenance (phase-11 plan S20, §7.3, §7.4 step 3, D10; §12.3 `maintenance.spec.ts`; WP-F) on a DEDICATED local web
// server started by this spec with `MAINTENANCE_MODE=active` (the env fallback of getOps(), as a deployment without
// Edge Config runs it) and a fixed window (13:00–14:00 UTC on 2026-11-20). The browser clock is fixed at 13:18 UTC in
// India, so the board's moment reads "42:00" and "Back around 14:00 UTC (19:30 your time)".
//   - /home (signed out, and as member A signed in through Clerk's development instance) → the maintenance page:
//     status 503 + `x-rc-maintenance: 1` + Retry-After, URL unchanged, countdown, bar, footnote; no indexing;
//   - /, /pricing, /sign-in stay up (200, no maintenance header);
//   - POST /api/webhook/dodo-payments reaches its handler: an unsigned delivery is 400/401, never 503; health and the
//     notice itself answer; a non-exempt public API (/api/openings) and member A's GET /api/me answer 503 maintenance
//     with `details.notice` and Retry-After;
//   - /maintenance itself (direct) renders the same page with 200;
//   - one viewport at desktop and phone sizes, touch targets ≥ 44 px, axe clean.
// Data: member A is a real row of the rc-p11 database (P11-FOUNDATION load); the notice comes from the server's env.
// The in-game restart chip and the socket's pairing refusal are in ./game/serial/maintenance-in-game.spec.ts (they need
// the restartable socket of the game-serial project).
//
// The server: `MAINTENANCE_BASE_URL` when given (an already running maintenance server), else this spec starts one on
// MAINTENANCE_PORT (default 3031 + E2E_PORT_OFFSET): `next start` of the e2e build when the run serves a build
// (CI / E2E_WEB_BUILD=1, NEXT_DIST_DIR), else `next dev` with its own dist dir (tsconfig.json is restored afterwards).
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import type { APIRequestContext } from "@playwright/test";
import { test as base, expect } from "../../fixtures/console-guard";
import { allowLocalhostDomainCookies } from "../../fixtures/auth";
import { recordContextEvents } from "../../fixtures/telemetry";
import { E2E_PORT_OFFSET } from "../../fixtures/socket-server";
import { letterEmail } from "../../fixtures/users";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const PORT = Number(process.env.MAINTENANCE_PORT ?? 3031 + E2E_PORT_OFFSET);
const STARTS_AT = "2026-11-20T13:00:00.000Z";
const ENDS_AT = "2026-11-20T14:00:00.000Z";
const BOARD_MOMENT = new Date("2026-11-20T13:18:00.000Z");

type Site = { baseURL: string };

async function waitUp(url: string, timeoutMs: number, child: ChildProcess | null, log: string[]): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child && child.exitCode !== null) throw new Error(`maintenance server exited (${child.exitCode}):\n${log.slice(-40).join("")}`);
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return;
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`maintenance server on ${url} did not come up:\n${log.slice(-40).join("")}`);
}

const test = base.extend<{ site: Site }, { maintenanceSite: Site }>({
  maintenanceSite: [
    // eslint-disable-next-line no-empty-pattern -- a worker fixture with no dependencies
    async ({}, provide) => {
      if (process.env.MAINTENANCE_BASE_URL) {
        await provide({ baseURL: process.env.MAINTENANCE_BASE_URL.replace(/\/+$/, "") });
        return;
      }
      for (const k of ["DATABASE_URL", "DIRECT_URL"]) {
        const v = process.env[k];
        if (v && (/neon\.tech/.test(v) || !/@(127\.0\.0\.1|localhost):/.test(v))) throw new Error(`refusing to start the maintenance server: ${k} is not a local database`);
      }
      const build = Boolean(process.env.CI) || process.env.E2E_WEB_BUILD === "1";
      const tsconfigPath = path.join(WEB_DIR, "tsconfig.json");
      const tsconfig = readFileSync(tsconfigPath, "utf8");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PORT: String(PORT),
        NEXT_DIST_DIR: build ? (process.env.NEXT_DIST_DIR ?? ".next") : ".next-maint",
        NEXT_PUBLIC_APP_ENV: "test",
        ALLOW_TEST_HOOKS: "1",
        NEXT_TELEMETRY_DISABLED: "1",
        // As the suite's own web servers: no React Scan / react-grab dev widgets.
        NEXT_PUBLIC_DEV_WIDGETS: "0",
        EDGE_CONFIG: "",
        MAINTENANCE_SOURCE: "env",
        MAINTENANCE_MODE: "active",
        MAINTENANCE_STARTS_AT: STARTS_AT,
        MAINTENANCE_ENDS_AT: ENDS_AT,
        MAINTENANCE_AFFECTS: "",
        OPS_OVERRIDE: JSON.stringify({ flags: { auth_custom_flows: true } }),
      };
      const log: string[] = [];
      const child = spawn("pnpm", ["exec", "next", build ? "start" : "dev", "--port", String(PORT)], { cwd: WEB_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
      const keep = (b: Buffer) => {
        log.push(b.toString());
        if (log.length > 400) log.splice(0, 200);
      };
      child.stdout?.on("data", keep);
      child.stderr?.on("data", keep);
      try {
        await waitUp(`http://localhost:${PORT}`, build ? 60_000 : 240_000, child, log);
        await provide({ baseURL: `http://localhost:${PORT}` });
      } finally {
        child.kill("SIGTERM");
        await new Promise((r) => setTimeout(r, 1_000));
        if (child.exitCode === null) child.kill("SIGKILL");
        if (readFileSync(tsconfigPath, "utf8") !== tsconfig) writeFileSync(tsconfigPath, tsconfig);
      }
    },
    { scope: "worker", timeout: 300_000 },
  ],
  site: async ({ maintenanceSite }, provide) => provide(maintenanceSite),
});

test.describe.configure({ mode: "serial" });

test.describe("maintenance window (S20) @p11", () => {
  test.use({ timezoneId: "Asia/Kolkata", consoleGuard: "report" });

  async function expectUp(request: APIRequestContext, url: string) {
    const res = await request.get(url, { headers: { accept: "text/html", "sec-fetch-dest": "document" }, maxRedirects: 0 });
    expect(res.status(), url).toBeLessThan(400);
    expect(res.headers()["x-rc-maintenance"], url).toBeUndefined();
  }

  test("signed out: /home is the maintenance page (503, countdown, headers); marketing, pricing and auth stay up @state:V3Maintenance.page", async ({ page, site, request }) => {
    test.setTimeout(240_000);
    await page.clock.setFixedTime(BOARD_MOMENT);
    // The client sink with analytics consent (plan §10.1): the page reports maintenance_viewed once.
    const sink = await recordContextEvents(page.context(), site.baseURL);
    const res = await page.goto(`${site.baseURL}/home`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(res, "a response").not.toBeNull();
    // Next serves the rewrite's status (checked on `next dev` and `next start`, 2026-11-19).
    expect(res!.status()).toBe(503);
    const headers = res!.headers();
    expect(headers["x-rc-maintenance"]).toBe("1");
    expect(Number(headers["retry-after"])).toBeGreaterThanOrEqual(60);
    expect(headers["cache-control"]).toContain("no-store");
    expect(headers["x-robots-tag"] ?? "").toContain("noindex");
    expect(new URL(page.url()).pathname).toBe("/home");

    const view = page.getByTestId("maintenance-page");
    await expect(view).toHaveAttribute("data-state", "countdown", { timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("ReplayChess Is Getting an Upgrade");
    await expect(page.getByTestId("maintenance-countdown")).toHaveText("42:00");
    await expect(page.getByTestId("maintenance-lead")).toContainText("Back around 14:00 UTC (19:30 your time). Nothing you’ve played or saved is affected.");
    await expect(page.getByRole("progressbar", { name: "Maintenance window elapsed" })).toHaveAttribute("aria-valuenow", "30");
    await expect(page.getByRole("timer")).toHaveAttribute("aria-live", "off");
    // A device with no stored snapshots: no "Still works" rows, no Play vs bot; no status link without a status URL.
    await expect(page.getByTestId("maintenance-rows")).toHaveCount(0);
    await expect(page.getByTestId("maintenance-play-bot")).toHaveCount(0);
    await expect
      .poll(() => sink.events.filter((e) => e.event === "maintenance_viewed").map((e) => e.props.mode))
      .toEqual(["active"]);
    expect(sink.problems(), "registry and PII audit of the client events").toEqual([]);

    for (const p of ["/", "/pricing", "/sign-in", "/about"]) await expectUp(request, `${site.baseURL}${p}`);
  });

  test("APIs: webhooks reach their handler, health and the notice answer, gated APIs say 503 maintenance", async ({ request, site }) => {
    const hook = await request.post(`${site.baseURL}/api/webhook/dodo-payments`, {
      data: JSON.stringify({ type: "payment.succeeded", data: {} }),
      headers: { "content-type": "application/json", "webhook-id": "msg_maint", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" },
    });
    expect([400, 401]).toContain(hook.status());

    expect((await request.get(`${site.baseURL}/api/health`)).status()).toBe(200);
    const notice = await request.get(`${site.baseURL}/api/system/notice`);
    expect(notice.status()).toBe(200);
    const body = (await notice.json()) as { data: { notice: { mode: string; affects: string[]; startsAt: string; endsAt: string } } };
    expect(body.data.notice).toMatchObject({ mode: "active", affects: ["all"], startsAt: STARTS_AT, endsAt: ENDS_AT });

    const openings = await request.get(`${site.baseURL}/api/openings`);
    expect(openings.status()).toBe(503);
    expect(Number(openings.headers()["retry-after"])).toBeGreaterThanOrEqual(60);
    const err = ((await openings.json()) as { error: { code: string; details: { retryAt: string; notice: { id: string } } } }).error;
    expect(err.code).toBe("maintenance");
    expect(err.details.notice.id).toBe("env-maintenance");
  });

  test("member A: /home is the maintenance page, GET /api/me answers 503 maintenance (the open-tab path)", async ({ page, site }) => {
    test.setTimeout(240_000);
    await allowLocalhostDomainCookies(page);
    await setupClerkTestingToken({ page });
    await page.goto(`${site.baseURL}/pricing`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForFunction(() => Boolean((window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded), null, { timeout: 60_000 });
    await clerk.signIn({ page, emailAddress: letterEmail("A") });

    const me = await page.evaluate(async () => {
      const r = await fetch("/api/me", { headers: { accept: "application/json" } });
      return { status: r.status, retryAfter: r.headers.get("retry-after"), body: (await r.json()) as { error?: { code: string; details?: { notice?: { mode: string } } } } };
    });
    expect(me.status).toBe(503);
    expect(me.body.error?.code).toBe("maintenance");
    expect(me.body.error?.details?.notice?.mode).toBe("active");
    expect(Number(me.retryAfter)).toBeGreaterThanOrEqual(60);

    const res = await page.goto(`${site.baseURL}/home`, { waitUntil: "domcontentloaded" });
    expect(res!.status()).toBe(503);
    await expect(page.getByTestId("maintenance-page")).toBeVisible();
  });

  // regression: sw-navigate-gate (INTEGRATE-FULL F3). Chromium sends a service worker's fetch of a navigation with
  // Sec-Fetch-Dest: empty + Sec-Fetch-Mode: navigate; the gate once read that as "not a document" and let members whose
  // tab the v3 worker controls into the live app. Production builds only (next dev serves no worker).
  test("member A with the v3 service worker in control: /games is still the maintenance page @prod-build", async ({ page, site }) => {
    test.setTimeout(240_000);
    await allowLocalhostDomainCookies(page);
    await setupClerkTestingToken({ page });
    await page.goto(`${site.baseURL}/pricing`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForFunction(() => Boolean((window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded), null, { timeout: 60_000 });
    await clerk.signIn({ page, emailAddress: letterEmail("A") });
    // The root registers the worker on every page; the first install does not claim this load, the next one is controlled.
    await page.waitForFunction(() => navigator.serviceWorker?.ready.then((r) => r.active?.state === "activated"), null, { timeout: 60_000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30_000 });

    const res = await page.goto(`${site.baseURL}/games`, { waitUntil: "domcontentloaded" });
    expect(res, "a response").not.toBeNull();
    expect(res!.fromServiceWorker(), "the controlled tab's navigation went through the worker").toBe(true);
    expect(res!.status()).toBe(503);
    await expect(page.getByTestId("maintenance-page")).toBeVisible({ timeout: 60_000 });
    expect(new URL(page.url()).pathname).toBe("/games");
  });

  test("/maintenance direct: one viewport at desktop and phone sizes, 44 px targets, axe clean", async ({ page, site }) => {
    test.setTimeout(180_000);
    await page.clock.setFixedTime(BOARD_MOMENT);
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1180, height: 820 },
      { width: 820, height: 1180 },
      { width: 390, height: 844 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(size);
      const res = await page.goto(`${site.baseURL}/maintenance`, { waitUntil: "domcontentloaded", timeout: 120_000 });
      expect(res!.status()).toBe(200);
      await expect(page.getByTestId("maintenance-page")).toHaveAttribute("data-state", "countdown", { timeout: 60_000 });
      const fit = await page.evaluate(() => ({ h: document.documentElement.scrollHeight, vh: window.innerHeight, w: document.documentElement.scrollWidth, vw: window.innerWidth }));
      expect(fit.h, `${size.width}x${size.height} page height`).toBeLessThanOrEqual(fit.vh);
      expect(fit.w, `${size.width}x${size.height} page width`).toBeLessThanOrEqual(fit.vw);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll("main a, main button, header a")]
          .map((el) => ({ name: (el.textContent ?? "").trim() || el.getAttribute("aria-label"), r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0 && r.height < 44)
          .map(({ name, r }) => `${name} ${Math.round(r.height)}px`),
      );
      expect(small, `${size.width}x${size.height} targets`).toEqual([]);
    }
    // `nextjs-portal`: Next's own dev-mode indicator (absent from production builds), not this page.
    const axe = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
    expect(axe.violations.map((v) => `${v.id} ${JSON.stringify(v.nodes.map((n) => n.target).slice(0, 3))}`)).toEqual([]);
  });
});
