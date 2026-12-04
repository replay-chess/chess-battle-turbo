// The Play hub's Legend tab on Phase 8's catalogue (fix-b, 2026-12-04; staging pass 8-9-11 "What the Play hub's
// Legend tab does"). Persona `learn-fresh` (an entitled member with no unfinished legend game), on the real stack.
//
//   learn-v3 on  (the default e2e server): the list is P8's verified practice set by P8 slug (KT first), the clock is
//                the position's own (locked), Play This Position opens /play/legend/<slug>?entry=playhub&color=w and
//                lands on P8's practice game with the 30 s study phase and the "Legend practice" strip.
//   learn-v3 off (FLAGS_OVERRIDE=…,learn-v3:off): the pre-P8 list by referenceId, and the CTA creates a bot game from
//                the position (POST /api/games → /game/<ref>), as before.
//   Both: a search that hides the selection (or every position) disables Play This Position with a reason; a visible
//                selection enables it again.
import { expect, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn } from "../../fixtures/auth";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { gotoOk, test } from "./_lib/challenge";

const LEARN_V3_ON = !/(?:^|,)\s*learn-v3:off\b/.test(process.env.FLAGS_OVERRIDE ?? "");
const KT = "kasparov-topalov-1999";
const CUID = /^c[a-z0-9]{20,31}$/;

// Every spec that leases `learn-fresh` runs serial within its file (fixtures/lease.ts, users.test.ts).
test.describe.configure({ mode: "serial" });

async function lease(page: Page, testInfo: TestInfo): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
}

async function openLegendTab(page: Page): Promise<void> {
  await gotoOk(page, "/play?tab=legend");
  await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
  await expect(page.getByTestId("play-hub-skeleton")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("play-hub")).toHaveAttribute("data-tab", "legend");
}

test.describe("play hub Legend tab on the P8 catalogue @p9", () => {
  test("hidden selection disables the CTA; Play This Position plays P8's practice route (learn-v3) or a bot game (off)", async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await lease(page, testInfo);
    await openLegendTab(page);
    const options = page.getByTestId("hub-legend-option");
    const cta = page.getByTestId("hub-cta");
    const note = page.getByTestId("hub-cta-note");
    const slugs = await options.evaluateAll((els) => els.map((e) => e.getAttribute("data-slug") ?? ""));
    expect(slugs.length).toBeGreaterThanOrEqual(5);

    if (LEARN_V3_ON) {
      // P8's practice set in practiceOrder, by P8 slug; the unverified seed positions are not listed.
      expect(slugs.slice(0, 5)).toEqual([KT, "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"]);
      for (const s of slugs) expect(s, "a P8 slug, not a referenceId").not.toMatch(CUID);
      // The practice game is played at the position's clock: KT's 5+3, locked.
      await expect(page.getByTestId("hub-tc-5+3")).toHaveAttribute("data-state", "on");
      await expect(page.getByTestId("hub-tc-3+0")).toBeDisabled();
      await expect(note).toHaveText("Legend practice: study the position, then play it at its own clock.");
    } else {
      for (const s of slugs) expect(s, "the pre-P8 list keys positions by referenceId").toMatch(CUID);
    }
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await expect(cta).toBeEnabled();

    // Nothing in view: the search hides every position → the CTA is disabled with a reason (QA: it started KT).
    await page.getByTestId("hub-legend-search").fill("zzz");
    await expect(page.getByTestId("play-hub")).toHaveAttribute("data-state", "search_empty");
    await expect(cta).toBeDisabled();
    await expect(note).toHaveText("Pick a position from the list to play it.");
    // The selection (KT) hidden by a query that shows another position: still disabled.
    await page.getByTestId("hub-legend-search").fill("Fischer");
    await expect(options.first()).toContainText("Fischer");
    await expect(page.locator('[data-testid="hub-legend-option"][aria-selected="true"]')).toHaveCount(0);
    await expect(cta).toBeDisabled();
    // Back in view: enabled again.
    await page.getByTestId("hub-legend-search").fill("Kasparov");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await expect(cta).toBeEnabled();

    if (LEARN_V3_ON) {
      await cta.click();
      await page.waitForURL((u) => u.pathname === `/play/legend/${KT}` || /^\/game\//.test(u.pathname), { timeout: 60_000, waitUntil: "commit" });
      await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
      await expect(page.getByTestId("legend-study-card")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("legend-game-header")).toContainText("Kasparov vs Topalov");
      await expect(page.getByTestId("legend-game-header")).toContainText("5+3 · vs Engine · game 1");
      await expect(page.getByTestId("legend-practice-strip")).toBeVisible();
      expect(await page.locator('[data-testid="game-board-container"]').getAttribute("data-phase")).toMatch(/^study/);
    } else {
      const created = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games");
      await cta.click();
      const res = await created;
      expect(res.status()).toBe(201);
      const body = (await res.request().postDataJSON()) as { mode: string; start: { kind: string; positionRef?: string } };
      expect(body.mode).toBe("BOT");
      expect(body.start).toEqual({ kind: "position", positionRef: slugs[0] });
      await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
      await expect(page.getByTestId("legend-study-card")).toHaveCount(0);
    }
  });
});
