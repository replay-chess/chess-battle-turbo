// Phase 8 switched off (phase-08 plan §13.4, §7.8): the surfaces of Phases 1–5 that P8 touches, walked on a web with
// the earlier phases' flags on, `learn-v3` off and `LEARN_PUBLIC_V3` off — the dev site as it is before the owner turns
// Learn on. Everything must look and link as before P8 (base b81a763): the legacy Learn pages at the old URLs, no lesson
// step or Learn rows on /train, Home's Opera Game on the legacy position page, ⌘K on the legacy legend URL, and no
// lesson card on a bank summary or the caught-up page. One screenshot per step (see _lib/owner-script.ts).
//
// Runs only with E2E_OWNER_SCRIPT=learn-off, against such a web (stack.sh start web without P8_EXTRA_FLAGS_ON and with
// LEARN_PUBLIC_V3 unset; Playwright reuses it): the PR suite's web has `learn-v3` on. Data: the catalogue rows the
// pipelines wrote, P8's `learn-fresh` (the same account state the lit walk starts from), P5's `outbox` and
// `learn-caughtup-fork`, all on the stack's database.
import type { PrismaClient } from "@repo/db";
import { refreshSessionClaims } from "../../fixtures/auth";
import { poolSlot } from "../../fixtures/users";
import { DEVICES, type DeviceName } from "../review/_lib/devices";
import { e2eDatabaseUrl } from "../review/_lib/review";
import {
  expect,
  gotoOk,
  itemsById,
  openSummary,
  poolUserEmail,
  serverClock,
  sessionPayload,
  solveAndGradeAll,
  test,
  waitForSession,
} from "../train/_lib/train";
import { shot, visible } from "./_lib/owner-script";

test.describe.configure({ mode: "serial" });

const CAUGHT_UP_AT = new Date("2026-11-10T12:00:00Z");

async function morphyRef(): Promise<string> {
  const { PrismaClient: Client } = await import("@repo/db");
  const db: PrismaClient = new Client({ datasourceUrl: e2eDatabaseUrl() });
  try {
    const [row] = await db.$queryRaw<{ ref: string }[]>`SELECT "referenceId" AS ref FROM legends WHERE slug = 'paul-morphy'`;
    if (!row) throw new Error("no Paul Morphy row");
    return row.ref;
  } finally {
    await db.$disconnect();
  }
}

for (const device of ["desktop-1440", "android"] as DeviceName[]) {
  test.describe(`Phase 8 off: P1–P5 surfaces unchanged (${device})`, { tag: ["@p8", "@owner-script-off", "@local-only"] }, () => {
    test.use({ ...DEVICES[device], timezoneId: "UTC", serviceWorkers: "block" });

    test("signed out: the legacy Learn pages answer the old URLs; no P8 redirect fires", async ({ page, request }, testInfo) => {
      test.setTimeout(300_000);
      const catalogue = await request.get("/legends/positions", { maxRedirects: 0 });
      expect(catalogue.status(), "LEARN_PUBLIC_V3 is off on this web (the new positions catalogue does not answer)").not.toBe(200);
      for (const url of ["/legends", "/openings", "/learn/legends", "/learn/openings", `/legends/${await morphyRef()}`, "/openings?eco=C"]) {
        const res = await page.goto(url, { timeout: 120_000 });
        expect(res?.status(), url).toBe(200);
        expect(new URL(page.url()).pathname + new URL(page.url()).search, `${url}: no redirect`).toBe(url);
        await expect(page.getByTestId("learn-subnav"), `${url}: no P8 Learn sub-nav`).toHaveCount(0);
        await expect(page.getByTestId("mkt-nav"), `${url}: no P8 marketing header`).toHaveCount(0);
        await page.waitForLoadState("networkidle", { timeout: 60_000 });
        await shot(page, testInfo, device, `off-${url.slice(1).replace(/[/?=]/g, "_")}`);
      }
      const tryRes = await request.get("/try", { maxRedirects: 0 });
      expect(tryRes.status(), "/try stays P1's permanent redirect").toBe(308);
      expect(new URL(tryRes.headers().location ?? "", "http://localhost").pathname).toBe("/pricing");
      expect((await request.get("/learn", { maxRedirects: 0 })).status(), "/learn stays a 404").toBe(404);
    });

    test("member: /train, Home and the command palette as before P8", async ({ page, persona }, testInfo) => {
      test.setTimeout(420_000);
      await persona("learn-fresh");
      await refreshSessionClaims(page);

      await gotoOk(page, "/train");
      await expect(visible(page, "train-plan-steps")).toBeVisible({ timeout: 120_000 });
      await expect(page.locator('a[href^="/learn/lessons/"]'), "no lesson step or row").toHaveCount(0);
      await expect(page.getByTestId("train-all-lessons")).toHaveCount(0);
      await expect(page.getByTestId("train-all-openings")).toHaveCount(0);
      await expect(visible(page, "train-plan-progress")).toHaveText(/\d of 2 done/);
      await shot(page, testInfo, device, "off-train");

      await gotoOk(page, "/home");
      const cta = visible(page, "home-start-legend");
      await expect(cta).toHaveAttribute("href", /^\/position\/c[a-z0-9]+$/, { timeout: 120_000 });
      await shot(page, testInfo, device, "off-home");

      await gotoOk(page, "/train");
      await expect(page.getByTestId("train-hub")).toBeVisible({ timeout: 120_000 });
      const palette = page.getByTestId("command-palette");
      await expect(async () => {
        if (!(await palette.isVisible())) {
          const search = page.locator('[data-testid="shell-search-button"]:visible').first();
          if (await search.isVisible().catch(() => false)) await search.click();
          else await page.keyboard.press("ControlOrMeta+K");
        }
        await expect(palette).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
      await page.keyboard.type("morphy");
      const item = palette.locator('[data-testid^="palette-item-legend-"]').filter({ hasText: "Paul Morphy" }).first();
      await expect(item).toBeVisible({ timeout: 30_000 });
      await shot(page, testInfo, device, "off-palette-morphy");
      await item.click();
      await page.waitForURL(/\/legends\/c[a-z0-9]{20,31}$/, { timeout: 120_000, waitUntil: "commit" });
    });

    test("member: a bank session's summary has no lesson card", async ({ page, persona }, testInfo) => {
      test.setTimeout(600_000);
      await persona("outbox");
      await refreshSessionClaims(page);
      await gotoOk(page, "/train/bank/session");
      const ref = await waitForSession(page);
      const payload = await sessionPayload(page.request, ref);
      expect(await solveAndGradeAll(page, itemsById(payload), 10)).toBe(payload.items.length);
      await openSummary(page);
      await expect(page.getByTestId("lesson-card")).toHaveCount(0);
      await shot(page, testInfo, device, "off-bank-summary");
    });

    test("member: the caught-up page has no lesson card", async ({ page, member, baseURL }, testInfo) => {
      test.setTimeout(300_000);
      await member(poolUserEmail(testInfo));
      const { resetPersona } = await import("../../../scripts/dev/personas");
      await resetPersona(String(poolSlot(testInfo.parallelIndex, 0)), "learn-caughtup-fork", { now: CAUGHT_UP_AT, log: () => undefined });
      await refreshSessionClaims(page);
      const clock = await serverClock(page, baseURL!);
      clock.set(CAUGHT_UP_AT);
      await gotoOk(page, "/train/bank");
      await expect(page.locator('[data-testid="train-bank"][data-state="caughtup"]')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId("lesson-card")).toHaveCount(0);
      await shot(page, testInfo, device, "off-caughtup");
      clock.clear();
    });
  });
}
