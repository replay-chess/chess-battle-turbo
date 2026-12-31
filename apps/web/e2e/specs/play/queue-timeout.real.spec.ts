// No opponent with the real timings (phase-09 plan §1.3 step 4, §12.4 `queue-timeout.real.spec.ts`, nightly @slow):
// F queues alone for Blitz 3+2 on the app's own socket (real timing profile): the card widens at about 20 s, accepts
// any rating from about 60 s and gives up at about 120 s (fix-r25; was 60 s), and the timer the card shows is the server's. Data: the run's database (user F), the main socket.
import { expect, test } from "../../fixtures/games";
import { QUEUE_CONFIG_REAL } from "@repo/game-core/matchmaking/config";
import { clearLiveGames, queueLog, queueUrl, recordQueue } from "./_lib/queue";

test.describe("queue timeout, real timings @slow @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["F"]);
  });

  test("widened at about 20 s, any rating at about 60 s, no opponent at about 120 s", { tag: ["@state:V3Queue.widened", "@state:V3NoOpponent.timeout"] }, async ({ seat }, testInfo) => {
    testInfo.setTimeout(testInfo.timeout + QUEUE_CONFIG_REAL.TIMEOUT_MS + 60_000);
    const f = await seat("F");
    await recordQueue(f.context);
    await f.page.goto(queueUrl("3+2", "start"), { timeout: 180_000 });
    const screen = f.page.getByTestId("queue-screen");
    await expect(screen).toHaveAttribute("data-state", "searching", { timeout: 90_000 });
    await expect(f.page.getByTestId("queue-elapsed")).toContainText(/Searching · 0:0\d/);
    await expect(f.page.getByTestId("queue-row-rating")).toHaveText(/ · ±100$/);
    await expect(screen).toHaveAttribute("data-state", "widened", { timeout: QUEUE_CONFIG_REAL.WIDEN_AT_MS + 10_000 });
    await expect(f.page.getByTestId("queue-row-rating")).toHaveText(/ · ±200$/);
    await expect(f.page.getByTestId("queue-row-rating")).toHaveText("Any rating", { timeout: QUEUE_CONFIG_REAL.RANGE_ANY_AT_MS + 10_000 });
    await expect(screen).toHaveAttribute("data-state", "timeout", { timeout: QUEUE_CONFIG_REAL.TIMEOUT_MS + 10_000 });
    await expect(f.page.getByTestId("queue-card")).toContainText(/Searched for 2:0\d/);

    const log = await queueLog(f.page);
    const at = (s: string) => log.find((x) => x.state === s)?.t ?? NaN;
    const widenedAfter = at("widened") - at("searching");
    const timeoutAfter = at("timeout") - at("searching");
    // ±3 s: the searching entry is recorded after the ack (the server's joinedAt is a little earlier).
    expect(Math.abs(widenedAfter - QUEUE_CONFIG_REAL.WIDEN_AT_MS)).toBeLessThan(3_000);
    expect(Math.abs(timeoutAfter - QUEUE_CONFIG_REAL.TIMEOUT_MS)).toBeLessThan(3_000);

    // Back to Play leaves for the hub's Online tab with the same selections.
    await f.page.getByTestId("queue-back").first().click();
    // The hub may compile on a busy `next dev` first.
    await f.page.waitForURL(/\/play\?tab=online&tc=3%2B2&pos=start$/, { timeout: 180_000 });
  });
});
