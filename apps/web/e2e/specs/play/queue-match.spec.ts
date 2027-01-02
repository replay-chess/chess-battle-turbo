// Quick match, end to end (phase-09 plan §1.3 step 2, §4.2, §4.3, §12.4 `queue-match.spec.ts`): B and C both open
// `/play/online?tc=5+3&pos=legend`; both see Searching, then match found with each other's names and the
// countdown from the server's `startsAt`, then land on the same `/game/<ref>` with opposite colours, in the study phase
// (or the first move when the legend pool is too small and the matchmaker uses the standard start). No request ever
// goes to `/api/matchmaking`: matchmaking is in the socket server's memory. Data: the run's database (users B and C,
// their ratings from the viewer read; the game written by the socket's `createMatchedGame`), the fast fixture socket.
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { legendPoolUsable } from "@repo/game-core/matchmaking/position-of-day";
import { expect, expectServerEvents, test } from "../../fixtures/games";
import { QUEUE_SOCKET, clearLiveGames, gameRefOf, queueLog, queueUrl, recordQueue, serverPhases, viewerName, watchMatchmakingRequests } from "./_lib/queue";

// live-banner plays with B and C in the chromium project at the same time: one at a time.
test.use({ socketKind: QUEUE_SOCKET, heldLetters: ["B", "C"] });

test.describe("queue match @smoke @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["B", "C"]);
  });

  test(
    "two members pair on the fast socket: opposite colours, the same game, no /api/matchmaking",
    {
      tag: ["@state:V3Queue.initializing", "@state:V3Queue.searching", "@state:V3MatchFound.countdown", "@state:V3MatchFound.ready"],
    },
    async ({ seat, telemetry }, testInfo) => {
      // Two Clerk sign-ins and two cold routes on a shared `next dev`: the seats alone can take minutes under load.
      testInfo.setTimeout(testInfo.timeout + 120_000);
      const b = await seat("B");
      const c = await seat("C");
      const [bName, cName] = await Promise.all([viewerName(b.page), viewerName(c.page)]);
      const requests = [...watchMatchmakingRequests(b.page), ...watchMatchmakingRequests(c.page)];
      const bDocs: string[] = [];
      b.page.on("request", (r) => {
        if (r.resourceType() === "document" && r.url().includes("/game/")) bDocs.push(r.url());
      });
      await recordQueue(b.context);
      await recordQueue(c.context);

      const url = queueUrl("5+3", "legend");
      await b.page.goto(url, { timeout: 180_000 });
      const bScreen = b.page.getByTestId("queue-screen");
      await expect(bScreen).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
      await expect(b.page.getByTestId("queue-row-time")).toHaveText(/^Blitz (5\+3 · rated|· 5\+3 or similar)$/);
      await expect(b.page.getByTestId("queue-row-rating")).toHaveText(/^\d+–\d+ · ±\d+$/);
      await expect(b.page.getByTestId("queue-cancel")).toBeVisible();

      // B is waiting already, so the matchmaker's next tick (up to 250 ms, or at once) pairs C: on a busy machine C's page got
      // the join's answer and the match together and never rendered Searching (CI run 53246538382). C's match is handed
      // over once C's screen has shown it.
      c.link.holdIncoming("queue:matched", () =>
        c.page.waitForFunction(() => /^(searching|widened)$/.test(document.querySelector('[data-testid="queue-screen"]')?.getAttribute("data-state") ?? ""), undefined, { timeout: 10_000 }),
      );
      await c.page.goto(url, { timeout: 180_000 });
      await Promise.all([b.page.waitForURL(/\/game\//, { timeout: 60_000 }), c.page.waitForURL(/\/game\//, { timeout: 60_000 })]);
      const ref = gameRefOf(b.page.url());
      expect(gameRefOf(c.page.url())).toBe(ref);

      // Both saw match found, with each other's name, counting down and then "Starting".
      for (const [page, other] of [
        [b.page, cName],
        [c.page, bName],
      ] as const) {
        const log = await queueLog(page);
        const found = log.filter((e) => e.state === "matched");
        expect(found.length, JSON.stringify(log)).toBeGreaterThan(0);
        expect(found[0]!.opponent).toContain(`vs ${other}`);
        expect(found[0]!.line).toMatch(/^You play (White|Black) · Blitz 5\+3 · rated$/);
        expect(found.map((e) => e.match)).toContain("countdown");
        expect(found.map((e) => e.match)).toContain("ready");
        expect(log.some((e) => e.state === "searching" || e.state === "widened")).toBe(true);
      }

      // The same game, opposite colours, opened in the study phase from a legend position, as each seat's socket
      // reported it (an unplayed game is aborted a little later). The server's generated pool decides the start: with
      // fewer than 3 balanced positions (the local catalogue today: 2 of 5) the Online tab offers no "Legend Position"
      // and the game starts from the standard position in first_move (plan 8.3 fallback). Never a silent downgrade:
      // a usable pool that did not land in `study` fails here. The legend start itself is proven on Postgres with a
      // pool of real rows (web-socket queue.int "legend start").
      const legendExpected = legendPoolUsable(LEGEND_POOL);
      const legend = (await queueLog(b.page)).some((e) => e.start === "legend");
      expect(legend, "the queue's start follows the server's legend pool").toBe(legendExpected);
      const opening = legendExpected ? "study" : "first_move";
      for (const s of [b, c]) {
        await expect
          .poll(() => serverPhases(s.link.frames(), ref).find((p) => p === "study" || p === "first_move") ?? null, { timeout: 120_000, message: `${s.letter}: ${serverPhases(s.link.frames(), ref).join(",")}` })
          .toBe(opening);
        const phases = serverPhases(s.link.frames(), ref);
        expect(phases.slice(0, phases.indexOf(opening)), phases.join(",")).not.toContain("ended");
      }
      const colors = [await b.color(), await c.color()].sort();
      expect(colors).toEqual(["b", "w"]);

      // Matchmaking never touched the HTTP API, and the game route was reached by a client navigation.
      expect(requests).toEqual([]);
      expect(bDocs).toEqual([]);

      await telemetry.expect("queue_joined", { pool: "blitz", tc: "5+3", color: "random" }, { source: "client", count: 2 });
      await telemetry.expect("match_found_viewed", { pool: "blitz", rated: true }, { source: "client", count: 2 });
      const matched = await expectServerEvents(telemetry, "queue_matched", [b, c], 1);
      expect(matched[0]!.props).toEqual(expect.objectContaining({ pool: "blitz", tc: "5+3", wait_ms_a: expect.any(Number), wait_ms_b: expect.any(Number), rated: true }));
      // The socket's createMatchedGame, once per match (under White's ref): the queue source of game_created (§10.2).
      await expectServerEvents(telemetry, "game_created", [b, c], 1, { mode: "online", rated: true, pool: "blitz", source: "queue" });
    },
  );
});
