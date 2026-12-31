// No opponent (phase-09 plan §1.3 step 4, §4.2 `widened` / `timeout` / `creating`, §8.11, §12.4 `queue-timeout.spec.ts`):
// F queues alone for Blitz 3+2 on the fast socket. From the fast profile's widen time the card says the range widened
// (fix-r25: ±200, then +100 every step, then any rating) and other Blitz time controls can match; at its timeout
// (fast: 12 s) "No opponent found"; Play Against Bot creates a bot
// game (POST /api/games) from the same position the queue showed, at the nearest ladder step. Data: the run's
// database (user F; the bot game written by P2's create route), the fast fixture socket.
import { expect, snapshot, test } from "../../fixtures/games";
import { QUEUE_CFG, QUEUE_SOCKET, clearLiveGames, gameRefOf, queueLog, queueUrl, recordQueue } from "./_lib/queue";

test.use({ socketKind: QUEUE_SOCKET });

test.describe("queue timeout @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["F"]);
  });

  test(
    "widened, then no opponent, then a bot game from the same position",
    { tag: ["@state:V3Queue.widened", "@state:V3NoOpponent.timeout", "@state:V3Queue.timeout", "@state:V3Queue.creating"] },
    async ({ seat, telemetry }, testInfo) => {
      testInfo.setTimeout(testInfo.timeout + QUEUE_CFG.TIMEOUT_MS + 30_000);
      const f = await seat("F");
      await recordQueue(f.context);
      await f.page.goto(queueUrl("3+2", "legend"), { timeout: 180_000 });
      const screen = f.page.getByTestId("queue-screen");
      await expect(screen).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
      const fen = await f.page.locator(".qu-board").getAttribute("data-fen");

      // fix-r25: the range keeps widening (a fast step lasts 1 s, so the exact ± value is not pinned), then any rating.
      await expect(f.page.getByTestId("queue-widened")).toContainText(/We widened the range to ±[2-5]00|matched with a player of any rating/, { timeout: QUEUE_CFG.WIDEN_AT_MS + 15_000 });
      await expect(f.page.getByTestId("queue-widened")).toContainText("Other Blitz time controls can match you now.");
      await expect(f.page.getByTestId("queue-row-time")).toHaveText("Blitz · 3+2 or similar");
      await expect(f.page.getByTestId("queue-row-rating")).toHaveText(/ · ±[2-5]00$|^Any rating$/);
      await expect(f.page.getByTestId("queue-row-rating")).toHaveText("Any rating", { timeout: QUEUE_CFG.RANGE_ANY_AT_MS + 15_000 });
      await expect(f.page.getByTestId("queue-widened")).toContainText("You can now be matched with a player of any rating.");

      await expect(screen).toHaveAttribute("data-state", "timeout", { timeout: QUEUE_CFG.TIMEOUT_MS + 15_000 });
      await expect(f.page.getByRole("heading", { level: 1 })).toHaveText("No Opponent Found");
      const shown = /Searched for (\d+):(\d\d)/.exec((await f.page.getByTestId("queue-card").textContent()) ?? "");
      expect(shown).not.toBeNull();
      const searched = Number(shown![1]) * 60 + Number(shown![2]);
      expect(searched).toBeGreaterThanOrEqual(QUEUE_CFG.TIMEOUT_MS / 1000);
      expect(searched).toBeLessThanOrEqual(QUEUE_CFG.TIMEOUT_MS / 1000 + 3);
      await expect(f.page.getByTestId("queue-card")).toContainText("Nobody else is queuing for Blitz right now.");
      const log = await queueLog(f.page);
      const at = (s: string) => log.find((x) => x.state === s)?.t ?? NaN;
      expect(at("widened") - at("searching")).toBeLessThan(QUEUE_CFG.TIMEOUT_MS);
      expect(at("timeout")).toBeGreaterThan(at("widened"));

      const creates: string[] = [];
      f.page.on("response", (r) => {
        if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games") {
          void r.text().then(
            (t) => creates.push(`${r.status()} ${r.request().postData() ?? ""} → ${t.slice(0, 300)}`),
            () => creates.push(String(r.status())),
          );
        }
      });
      await f.page.getByTestId("queue-play-bot").click();
      try {
        await f.page.waitForURL(/\/game\//, { timeout: 120_000 });
      } catch (err) {
        const detail = await f.page.getByTestId("queue-card").getAttribute("data-detail").catch(() => null);
        throw new Error(`POST /api/games: ${creates.join(" ; ") || "none"}; card detail ${detail}\n${String(err)}`);
      }
      expect(log.length).toBeGreaterThan(0);
      expect((await queueLog(f.page)).some((x) => x.state === "creating")).toBe(true);
      const ref = gameRefOf(f.page.url());
      await f.waitPhase("bot", 120_000);
      const snap = await snapshot(f, ref);
      expect(snap.startFen).toBe(fen);
      expect(snap.mode).toBe("BOT");

      await telemetry.expect("queue_widened", {}, { source: "client", count: 1 });
      await telemetry.expect("queue_timeout", { pool: "blitz", tc: "3+2" }, { source: "client", count: 1 });
      await telemetry.expect("queue_fallback_bot", { pool: "blitz" }, { source: "client", count: 1 });
    },
  );
});
