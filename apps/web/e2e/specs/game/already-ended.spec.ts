// already_ended (phase-02 plan 4.3, 12.6): a finished game (G-ENDED, the main line to mate with a stored PGN) opens on
// the result with the "already ended" note and an Analyse link (the review with review-v3 on); the PGN route serves it to a player, `no-store`.
import { expect, test } from "../../fixtures/games";
import { gameTags, p2 } from "./tags";

test.describe("already ended", { tag: p2("@local-only") }, () => {
  test("opening a finished game", { tag: gameTags("state", ["already_ended"]) }, async ({ seat, seedGame }) => {
    const a = await seat("F");
    const b = await seat("G");
    // Ended ten minutes ago: older than ALREADY_ENDED_AFTER_MS (2 min), so the screen says it ended earlier.
    const g = await seedGame("G-ENDED", a, b, { endedMinutesAgo: 10 });
    await a.open(g.ref);
    await a.waitPhase("already_ended");
    await expect(a.page.getByTestId("zone-ended")).toBeVisible();
    // regression: already-ended-review-link — with review-v3 on (the e2e default) Analyse opens the P3 review, not
    // the legacy /analysis page, and names its source for review_opened.
    await expect(a.page.getByTestId("ended-review").filter({ visible: true })).toHaveAttribute("href", `/review/${g.ref}?from=game_over`);

    // fix-r6 (coach run 8: after a reload "This game has already ended" had no way to play again): a friend game opened
    // later offers a new challenge with the same settings, colours swapped (never a Rematch the server would refuse).
    const again = a.page.getByTestId("ended-new-challenge").filter({ visible: true });
    await expect(again).toBeVisible();
    await expect(again).toHaveText(/New Challenge with .+/);
    await expect(a.page.getByTestId("rematch-button")).toHaveCount(0);
    // fix-r8 A5: with play-hub-v3 off there is no challenge API (CHL-1 answers 404), so the button is the legacy /play
    // link (its friend game), never a create that can only fail with "Couldn't create the challenge".
    const hubOn = /(?:^|,)\s*play-hub-v3:on\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_PLAY_HUB_V3 === "on";
    if (!hubOn) {
      const creates: string[] = [];
      a.page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/challenges") creates.push(r.url());
      });
      await expect(again).toHaveAttribute("href", "/play");
      await again.click();
      await expect(a.page).toHaveURL(/\/play(\?|$)/, { timeout: 60_000 });
      await expect(a.page.getByTestId("ended-new-challenge-error")).toHaveCount(0);
      expect(creates, "no challenge create with the hub off").toEqual([]);
      await a.open(g.ref);
      await a.waitPhase("already_ended");
    }

    const pgn = await a.page.request.get(`/api/games/${g.ref}/pgn`);
    expect(pgn.status()).toBe(200);
    expect(pgn.headers()["cache-control"]).toContain("no-store");
    expect(await pgn.text()).toContain("%clk");
  });
});

// fix-r13 item 2 (staging 6707e9a3: at 600×440 "Back to Play" overflowed its button and the button row ran into the move
// list; fine at 1280, 820 and 360): at each size every button of the view shows its whole label, and the view's rows
// never overlap the move list.
test.describe("already ended · layout", { tag: p2("@local-only") }, () => {
  for (const vp of [
    { width: 1280, height: 800 },
    { width: 820, height: 1180 },
    { width: 600, height: 440 },
    { width: 360, height: 780 },
  ]) {
    test(`the ended view fits at ${vp.width}×${vp.height}`, async ({ seat, seedGame }, testInfo) => {
      const a = await seat("F");
      const b = await seat("G");
      const g = await seedGame("G-ENDED", a, b, { endedMinutesAgo: 10 });
      await a.page.setViewportSize(vp);
      await a.open(g.ref);
      await a.waitPhase("already_ended");
      const zone = a.page.getByTestId("zone-ended").filter({ visible: true }).first();
      await expect(zone).toBeVisible();
      await expect(a.page.getByTestId("ended-review").filter({ visible: true })).toBeVisible();
      const problems = await zone.evaluate((z) => {
        const out: string[] = [];
        for (const el of z.querySelectorAll<HTMLElement>("a, button")) {
          if (el.offsetParent === null) continue;
          if (el.scrollWidth > el.clientWidth + 1) out.push(`label cut: ${el.textContent?.trim()}`);
          const r = el.getBoundingClientRect();
          const zr = z.getBoundingClientRect();
          if (r.right > zr.right + 1 || r.left < zr.left - 1) out.push(`outside the view: ${el.textContent?.trim()}`);
        }
        const list = document.querySelector<HTMLElement>('[data-testid="move-list"]');
        if (list && list.offsetParent !== null) {
          const lr = list.getBoundingClientRect();
          for (const el of z.querySelectorAll<HTMLElement>("a, button, span")) {
            const r = el.getBoundingClientRect();
            if (r.width && r.height && r.bottom > lr.top + 1 && r.top < lr.bottom - 1 && r.right > lr.left && r.left < lr.right) out.push(`over the move list: ${el.textContent?.trim()}`);
          }
        }
        return out;
      });
      await a.page.screenshot({ path: testInfo.outputPath(`ended-${vp.width}x${vp.height}.png`) });
      expect(problems).toEqual([]);
    });
  }
});
