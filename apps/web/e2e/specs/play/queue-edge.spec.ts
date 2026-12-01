// Queue edges (phase-09 plan §1.3 step 10, §4.2 `error` (moved) / `offline` / `cancelling`, §4.10, §12.4
// `queue-edge.spec.ts`): G searches in two tabs → the first says "Searching in Another Tab" and Search Here Instead
// takes the search back; the network drops → "You're Offline" (no "Play vs Bot Offline" until P11 passes
// `offlineAction`); back online → searching again with the timer continuing; Esc → the hub's Online tab. On the app's
// own socket (real timings: the search must outlive the steps). Invalid params go to the hub. The states a member
// cannot be put in on demand (already in a game, the abort cooldown, the generic error) are checked on the demo route.
// Data: the run's database (user G), the main socket; the demo route renders the contract fixtures.
import { expect, test } from "../../fixtures/games";
import { clearLiveGames, queueLog, queueUrl, recordQueue } from "./_lib/queue";

const elapsedSeconds = (text: string | null): number => {
  const m = /(\d+):(\d\d)/.exec(text ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

test.describe("queue edges @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["G"]);
  });

  test(
    "another tab, then Esc; offline and back with the timer continuing",
    { tag: ["@state:V3Queue.error", "@state:V3Queue.offline", "@state:V3Queue.cancelling"] },
    async ({ seat, telemetry }, testInfo) => {
      testInfo.setTimeout(testInfo.timeout + 120_000);
      const g = await seat("G");
      await recordQueue(g.context);
      const url = queueUrl("10+0", "start", "random");
      const tab1 = g.page;
      await tab1.goto(url, { timeout: 180_000 });
      const s1 = tab1.getByTestId("queue-screen");
      await expect(s1).toHaveAttribute("data-state", "searching", { timeout: 90_000 });
      await expect(tab1.getByTestId("queue-cancel")).toBeVisible();

      // A second tab takes the search over; the first offers it back.
      const tab2 = await g.context.newPage();
      await tab2.goto(url, { timeout: 180_000 });
      const s2 = tab2.getByTestId("queue-screen");
      await expect(s2).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
      await expect(s1).toHaveAttribute("data-state", "error", { timeout: 30_000 });
      await expect(tab1.getByTestId("queue-card")).toHaveAttribute("data-variant", "moved");
      await expect(tab1.getByRole("heading", { level: 1 })).toHaveText("Searching in Another Tab");
      await tab1.bringToFront();
      await tab1.getByTestId("queue-search-here").click();
      await expect(s1).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 30_000 });
      await expect(s2).toHaveAttribute("data-state", "error", { timeout: 30_000 });
      await tab2.close();
      await telemetry.expect("queue_error", { code: "moved" }, { source: "client" });

      // Esc = Cancel Search: the hub's Online tab with the same selections.
      await tab1.locator("body").press("Escape");
      // The hub may compile on a busy `next dev` first.
      await tab1.waitForURL(/\/play\?tab=online&tc=10%2B0&pos=start$/, { timeout: 180_000 });
      await telemetry.expect("queue_cancelled", {}, { source: "client", count: 1 });

      // A new search; the network drops (the socket link and the browser's online state) and comes back.
      await tab1.goto(url, { timeout: 180_000 });
      await expect(s1).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
      await expect(tab1.getByTestId("queue-elapsed")).toContainText(/Searching · \d+:\d\d/);
      const before = elapsedSeconds(await tab1.getByTestId("queue-elapsed").textContent());
      await g.link.setDown(true);
      await g.context.setOffline(true);
      await expect(s1).toHaveAttribute("data-state", "offline", { timeout: 15_000 });
      await expect(tab1.getByRole("heading", { level: 1 })).toHaveText("You’re Offline");
      await expect(tab1.getByTestId("queue-offline-action")).toHaveCount(0);
      await g.context.setOffline(false);
      await g.link.setDown(false);
      try {
        await expect(s1).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 60_000 });
      } catch (err) {
        // Say what the screen went through and what its socket did after the network came back.
        const log = (await queueLog(tab1)).map((e) => `${e.state}`).join(">");
        const tail = g.link.frames().slice(-6).map((f) => f.slice(0, 120)).join(" | ");
        throw new Error(`states ${log}; socket ${await s1.getAttribute("data-socket")}; variant ${await tab1.getByTestId("queue-card").getAttribute("data-variant")}; last frames ${tail}\n${String(err)}`);
      }
      // The rejoin carried `since`: the server kept the original join time, so the clock did not restart.
      const after = elapsedSeconds(await tab1.getByTestId("queue-elapsed").textContent());
      expect(after).toBeGreaterThan(before);
    },
  );

  test("invalid params go to the hub's Online tab", async ({ seat }) => {
    const g = await seat("G");
    await g.page.goto("/play/online?tc=4%2B2&pos=legend", { timeout: 180_000 });
    await g.page.waitForURL(/\/play\?tab=online$/, { timeout: 60_000 });
  });

  test(
    "states reached only on the demo route",
    {
      tag: [
        // A member with a live game is sent to it by the page itself; the socket's already_in_game needs a game the
        // database no longer calls live. The abort cooldown needs three aborted queue games in ten minutes, and the
        // generic error a socket that does not answer: none can be produced on demand on the shared stack.
        "@demo:V3Queue.error",
      ],
    },
    async ({ page }) => {
      await page.goto("/dev/ui/play/queue?state=error&variant=in_game", { timeout: 180_000 });
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("You Have a Game in Progress");
      await expect(page.getByTestId("queue-return-game")).toHaveAttribute("href", /^\/game\/c[a-z0-9]+$/);
      await page.goto("/dev/ui/play/queue?state=error&variant=rate_limited");
      await expect(page.getByTestId("queue-rate-limited")).toHaveText("You aborted several games. You can queue again in 4:32.");
      await expect(page.getByTestId("queue-retry")).toBeDisabled();
      await page.goto("/dev/ui/play/queue?state=error");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Couldn’t Join Matchmaking");
      await expect(page.getByTestId("queue-card")).toContainText("The game server didn’t answer. No game was started.");
      await page.goto("/dev/ui/play/queue?state=offline&offline_action=1");
      await expect(page.getByTestId("queue-offline-action")).toHaveText("Play vs Bot Offline");
      await page.goto("/dev/ui/play/queue?state=creating");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Setting Up the Engine");
      await page.goto("/dev/ui/play/match?state=ready&pos=start");
      await expect(page.getByTestId("match-found")).toHaveAttribute("data-match", "ready");
      await expect(page.getByTestId("match-found")).toContainText("White moves first. Clocks start once both sides have moved.");
    },
  );
});
