// Fix round 7 (staging run 9, item 1 of fix round 6): in the first seconds after a game ended, the opponent's card
// flip-flopped New Challenge → Rematch → New Challenge; when the rematch window closed the button changed with no
// word of why; and "New Challenge with <name>" reached the opponent only if the link was sent by hand.
//   - both cards, sampled from before the resignation (a MutationObserver): once a rematch control shows, it is the
//     same one until the window closes (no flip);
//   - after the window (the client's own 60 s timer), the card shows "New Challenge with <name>" with the one-line
//     reason "The rematch window has closed";
//   - the new challenge from that button reaches the opponent who is still on the page: a toast with Accept, which
//     opens the challenge's join page.
import type { Page } from "@playwright/test";
import { byColor, startSeeded, test, expect } from "../../fixtures/games";
import { clearLiveGames } from "../play/_lib/queue";
import { pageFetch } from "../play/_lib/challenge";
import { p2 } from "./tags";

const WATCH = `(() => {
  const seen = [];
  window.__rmSeen = seen;
  const read = () => {
    const vis = (id) => [...document.querySelectorAll('[data-testid="' + id + '"]')].some((e) => e.getBoundingClientRect().width > 0);
    if (!document.querySelector('[data-testid="game-result"]')) return;
    const v = vis("rematch-button") ? "rematch" : vis("new-challenge") ? "new-challenge" : "none";
    if (seen.at(-1)?.v !== v) seen.push({ t: Math.round(performance.now()), v });
  };
  new MutationObserver(read).observe(document.body, { childList: true, subtree: true, attributes: true });
})();`;

async function seen(page: Page): Promise<{ t: number; v: string }[]> {
  return page.evaluate(() => (window as unknown as { __rmSeen: { t: number; v: string }[] }).__rmSeen);
}

// @p9: "New Challenge with <name>" creates through CHL-1 (POST /api/challenges), which exists only with play-hub-v3 on; with
// the flag off the button is the legacy /play link (fix-r8 A5, already-ended.spec.ts).
test.describe("rematch controls after a game", { tag: p2("@local-only", "@p9") }, () => {
  test.beforeEach(async () => {
    await clearLiveGames(["M", "N"]);
  });
  test.afterEach(async () => {
    await clearLiveGames(["M", "N"]);
  });

  test("steady from the end, the reason when the window closes, and a new challenge reaches the opponent", async ({ seat, seedGame }) => {
    test.setTimeout(240_000);
    const a = await seat("M");
    const b = await seat("N");
    const g = await seedGame("G-THREEFOLD", a, b);
    await startSeeded(a, b, g.ref);
    const s = await byColor(a, b);
    await s.w.move("e2e4");
    await s.b.move("e7e5");
    await s.w.waitPly(2);
    await s.w.page.evaluate(WATCH);
    await s.b.page.evaluate(WATCH);
    await s.b.board.resign();
    await s.w.waitPhase("over_resign_win");
    await s.b.page.waitForTimeout(8_000);
    for (const [who, p] of [["winner", s.w.page], ["resigner", s.b.page]] as const) {
      const v = (await seen(p)).filter((x) => x.v !== "none");
      expect(v.length, `${who}: a rematch control showed`).toBeGreaterThan(0);
      expect(v.map((x) => x.v), `${who}: no flip in the first seconds: ${JSON.stringify(v)}`).toEqual([v[0]!.v]);
      expect(v[0]!.v, `${who}: both players are on the page, inside the window`).toBe("rematch");
    }

    // The client's 60 s window closes: the card swaps and says why.
    const fresh = s.w.page.getByTestId("new-challenge").filter({ visible: true }).first();
    await expect(fresh).toBeVisible({ timeout: 70_000 });
    await expect(s.w.page.getByTestId("rematch-closed-reason").filter({ visible: true }).first()).toHaveText("The rematch window has closed");

    // The new challenge reaches the opponent still on the page.
    await fresh.click();
    await s.w.page.waitForURL(/\/play\/friend\/[A-Z0-9]+/, { timeout: 60_000 });
    const code = new URL(s.w.page.url()).pathname.split("/").pop()!;
    const toast = s.b.page.getByTestId("rechallenge-toast");
    await expect(toast).toBeVisible({ timeout: 20_000 });
    await expect(toast).toContainText(/challenges you to a new game/);
    await toast.getByRole("button", { name: "Accept" }).click();
    await s.b.page.waitForURL(new RegExp(`/(join|play/friend)/${code}`), { timeout: 60_000 });
    await pageFetch(s.w.page, `/api/challenges/${code}`, { method: "DELETE" });
  });
});
