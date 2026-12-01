// Preset merging (phase-09 plan §1.3 step 5, §8.2, owner decision D20, §12.4 `queue-merge.spec.ts`): D queues Blitz
// 5+3 first, E queues Blitz 3+2. Nothing pairs them before the merge time (fast profile: 2 s of waiting each); just
// after it they are matched on 5+3 (D joined first, so D's preset wins) and E's card says "Matched on your
// opponent's time control". Data: the run's database (users D and E; the game written by the socket), the fast socket.
import { expect, test } from "../../fixtures/games";
import { QUEUE_CFG, QUEUE_SOCKET, clearLiveGames, gameRefOf, queueLog, queueUrl, recordQueue, viewerName } from "./_lib/queue";

test.use({ socketKind: QUEUE_SOCKET });

test.describe("queue merge @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["D", "E"]);
  });

  test("5+3 and 3+2 meet only after the merge time, on the first player's preset", { tag: ["@state:V3Queue.widened", "@state:V3MatchFound.countdown"] }, async ({ seat, telemetry }) => {
    const d = await seat("D");
    const e = await seat("E");
    const dName = await viewerName(d.page);
    await recordQueue(d.context);
    await recordQueue(e.context);

    await d.page.goto(queueUrl("5+3", "legend", "random"), { timeout: 180_000 });
    await expect(d.page.getByTestId("queue-screen")).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
    await e.page.goto(queueUrl("3+2", "legend", "random"), { timeout: 180_000 });
    // E does not wait for the countdown: Go to the Board opens the game early (match_go_clicked_early, §10.1).
    await e.page.getByTestId("match-go").click({ timeout: 90_000 });
    await Promise.all([d.page.waitForURL(/\/game\//, { timeout: 60_000 }), e.page.waitForURL(/\/game\//, { timeout: 60_000 })]);
    expect(gameRefOf(e.page.url())).toBe(gameRefOf(d.page.url()));

    const dLog = await queueLog(d.page);
    const eLog = await queueLog(e.page);
    const firstSearch = (log: typeof dLog) => log.find((x) => x.state === "searching" || x.state === "widened")!;
    const firstMatch = (log: typeof dLog) => log.find((x) => x.state === "matched")!;
    expect(firstSearch(eLog), JSON.stringify(eLog)).toBeTruthy();
    expect(firstMatch(eLog), JSON.stringify(eLog)).toBeTruthy();
    // Not paired before E (the later one) had waited the merge time. The searching entry is recorded after the ack
    // came back, so allow the ack's round trip (≤ 500 ms on the local stack).
    const waited = firstMatch(eLog).t - firstSearch(eLog).t;
    expect(waited).toBeGreaterThanOrEqual(QUEUE_CFG.MERGE_PRESETS_AT_MS! - 500);

    // The game is 5+3; E (whose preset was not used) is told so, D is not.
    expect(firstMatch(eLog).line).toMatch(/· Blitz 5\+3 · rated$/);
    expect(firstMatch(eLog).merged).toBe(true);
    expect(firstMatch(eLog).opponent).toContain(`vs ${dName}`);
    expect(firstMatch(dLog).line).toMatch(/· Blitz 5\+3 · rated$/);
    expect(firstMatch(dLog).merged).toBe(false);
    // E's search widened (with the merged copy) before the match.
    expect(eLog.some((x) => x.state === "widened")).toBe(true);
    const early = await telemetry.expect("match_go_clicked_early", {}, { source: "client", count: 1 });
    expect(Number(early[0]!.props.remaining_ms)).toBeGreaterThan(0);
  });
});
