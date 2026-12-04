// Reopening a finished game links to the review that exists (fix-r3, staging 2026-12-04 minor 6: an analysed game said
// "This game has already ended" with "Analyse Game"). G-ENDED (the main line to mate, long enough to review), ten
// minutes old: never analysed → "Open Review"; the review page enqueues it, the e2e worker (fake engine) analyses it,
// and the same game reopened → the review CTA ("See What the Coach Thinks" with the coach on, "See Your Review" off).
import { expect, test } from "../../fixtures/games";
import { gameTags, p2 } from "./tags";

test.describe("already ended: the review link", { tag: p2("@local-only") }, () => {
  test("never analysed → Open Review; analysed → the review CTA", { tag: gameTags("state", ["already_ended"]) }, async ({ seat, seedGame }) => {
    test.setTimeout(180_000);
    const a = await seat("F");
    const b = await seat("G");
    const g = await seedGame("G-ENDED", a, b, { endedMinutesAgo: 10 });
    await a.open(g.ref);
    await a.waitPhase("already_ended");
    const link = a.page.getByTestId("ended-review").filter({ visible: true });
    // The same moves may already have an analysis on a persistent database (a previous run of this spec): then the
    // first open is already the analysed state, checked below.
    const before = await a.page.request.get(`/api/review/${g.ref}/status`);
    const analysedAlready = before.ok() && ((await before.json()) as { data: { analysis: { status: string } } }).data.analysis.status === "done";
    if (!analysedAlready) {
      await expect(link).toHaveText(/^Open Review( · analysing \d+%)?$/);
      await expect(link).toHaveAttribute("href", `/review/${g.ref}?from=game_over`);
    }

    // The review page enqueues the analysis (A3 on mount); the e2e worker grades the game.
    await link.click();
    await a.page.waitForURL(new RegExp(`/review/${g.ref}`));
    await expect
      .poll(
        async () => {
          const res = await a.page.request.get(`/api/review/${g.ref}/status`);
          return res.ok() ? ((await res.json()) as { data: { analysis: { status: string } } }).data.analysis.status : `http ${res.status()}`;
        },
        { timeout: 120_000, intervals: [1_000, 2_000] },
      )
      .toBe("done");

    await a.open(g.ref);
    await a.waitPhase("already_ended");
    await expect(a.page.getByTestId("ended-review").filter({ visible: true })).toHaveAttribute("data-review", "analysed");
    await expect(a.page.getByTestId("ended-review").filter({ visible: true })).toHaveText(/^(See What the Coach Thinks|See Your Review)$/);
    await expect(a.page.getByTestId("zone-ended")).not.toContainText("Analyse Game");
  });
});
