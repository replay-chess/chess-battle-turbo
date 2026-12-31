// Fix round 7 (staging run 9, item 6 of fix round 6 "fixed, with a new issue"): at 700 × 440 the result card showed
// TWICE, in the side panel and in the Result sheet over the board, even after a reload; the player name read
// "TestPool2…" there. A short side-mode stage opens the Result sheet by itself (fix-r5 F2), and the panel's own copy
// stayed on screen behind it. One card at a time: while the sheet is open the panel's copy is not shown; closed, the
// panel's card is the one. And the bars keep the whole name (the result tag gives way on a bar too narrow for both).
// The devices matrix (e2e/devices/layout/result-cards.spec.ts) runs the same rule at every size; this is the real
// production-build reload case on chromium.
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/games";
import { p2 } from "./tags";

async function visibleTitles(page: Page): Promise<number> {
  return page.getByTestId("game-result-title").filter({ visible: true }).count();
}

async function cutNames(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".g-pchip .g-nm__name")]
      .filter((n) => n.getBoundingClientRect().width > 0)
      .filter((n) => n.scrollWidth > n.clientWidth + 1)
      .map((n) => n.textContent ?? ""),
  );
}

test.describe("one result card at a time", { tag: p2("@local-only") }, () => {
  test("bot game over at 700 × 440 and 600 × 440, after a reload: one card, whole names", async ({ seat }) => {
    test.setTimeout(240_000);
    const me = await seat("K");
    const page = me.page;
    const res = await page.request.post("/api/games", {
      data: { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 800, tc: { initialSeconds: 300, incrementSeconds: 0 } },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(res.status(), await res.text()).toBe(201);
    const ref = ((await res.json()) as { data: { game: { ref: string } } }).data.game.ref;
    await me.open(ref);
    await me.waitPhase("bot", 120_000);
    await me.board.playValidMove("w");
    await expect(page.getByTestId("game-board-container")).toHaveAttribute("data-current-turn", "w", { timeout: 60_000 });
    const completed = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/games\/[^/]+\/complete$/.test(new URL(r.url()).pathname), { timeout: 60_000 });
    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
    expect((await completed).status()).toBe(200);

    for (const size of [
      { width: 700, height: 440 },
      { width: 600, height: 440 },
    ]) {
      const label = `${size.width}×${size.height}`;
      await page.setViewportSize(size);
      await page.reload({ timeout: 120_000 });
      await expect(page.getByTestId("game-result-title").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
      // The sheet opens by itself on this short side-mode stage; give it its frame.
      await expect(page.getByTestId("result-sheet")).toBeVisible({ timeout: 5_000 });
      await page.waitForTimeout(500);
      expect(await visibleTitles(page), `${label}: one result card with the sheet open`).toBe(1);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("result-sheet")).toHaveCount(0);
      await page.waitForTimeout(300);
      expect(await visibleTitles(page), `${label}: one result card with the sheet closed`).toBe(1);
      expect(await cutNames(page), `${label}: no player name is cut`).toEqual([]);
    }
  });
});
