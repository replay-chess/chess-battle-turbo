// Maintenance in a running game (phase-11 plan S20 `in_game`, §7.5, §12.3 `maintenance.spec.ts`; WP-F), in the
// game-serial project (this file sits under a `game/serial/` folder so the project's glob routes it there): the
// restartable socket server is this test's own process, so the ops broadcasts never reach the shared stack.
//   - P2's restart notice in a real game between members A and B (seeded rows in rc-p11): both players see P2's chip
//     with the V3Maintenance `in_game` copy ("Server restarting in m:ss · Games in progress will resume. Keep
//     playing."), and the board still accepts moves while it counts down;
//   - an `online` maintenance notice: every socket of the game receives `system:notice`, the running game keeps
//     accepting moves, and a NEW pairing (the legacy tournament lobby join, acked) is refused with `maintenance`.
import { signedOps } from "../../../../fixtures/socket-server";
import { byColor, expect, playLine, socketCommand, startSeeded, test } from "../../../../fixtures/games";

test.use({ socketKind: "restartable" });

test.describe("maintenance in game @p11", () => {
  test("restart chip copy, moves during the countdown; an online notice reaches the game and refuses new pairings @state:V3Maintenance.in_game", async ({ seat, seedGame, restartable }) => {
    test.setTimeout(240_000);
    const a = await seat("A");
    const b = await seat("B");
    const g = await seedGame("G-THREEFOLD", a, b);
    await startSeeded(a, b, g.ref);
    const s = await byColor(a, b);
    await playLine(s, ["e2e4", "e7e5"]);

    // An `online` window: the notice reaches both players' sockets; moves still land.
    const now = Date.now();
    const notice = {
      v: 1,
      id: "e2e-online-window",
      mode: "active",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 20 * 60_000).toISOString(),
      message: "We’re moving games to faster servers.",
      affects: ["online"],
    };
    const marks = { w: s.w.link.mark(), b: s.b.link.mark() };
    const res = await signedOps(restartable.port, "/internal/broadcast", { v: 1, type: "notice", notice });
    expect(res.status).toBe(202);
    for (const side of ["w", "b"] as const) {
      await expect.poll(() => s[side].link.framesSince(marks[side]).some((f) => f.startsWith('42["system:notice"') && f.includes("e2e-online-window")), { timeout: 10_000 }).toBe(true);
    }
    await playLine(s, ["g1f3", "b8c6"]);
    expect(await s.w.ply()).toBe(4);

    // A new pairing during the window: member A's own socket token, the legacy lobby join with an ack.
    const token = await a.page.evaluate(async () => {
      const r = await fetch("/api/socket-token", { headers: { accept: "application/json" } });
      return ((await r.json()) as { data?: { token?: string } }).data?.token;
    });
    expect(token, "a socket token").toBeTruthy();
    const ack = (await socketCommand(token, "join_tournament_lobby", { tournamentReferenceId: "e2e-maint-lobby" }, { port: restartable.port })) as {
      ok?: boolean;
      code?: string;
      retryAfterMs?: number;
    };
    expect(ack).toMatchObject({ ok: false, code: "maintenance" });
    expect(ack.retryAfterMs ?? 0).toBeGreaterThanOrEqual(60_000);

    // Cleared: the notice is gone for everyone (null), the game is still live.
    const cleared = await signedOps(restartable.port, "/internal/broadcast", { v: 1, type: "notice", notice: null });
    expect(cleared.status).toBe(202);
    await playLine(s, ["f1c4"]);
    expect(await s.b.ply()).toBe(5);

    // Last (it puts the server into draining): P2's restart notice, 60 s: the chip shows the board's copy and the game
    // goes on.
    await restartable.broadcastRestart(60);
    for (const p of [s.w, s.b]) {
      await expect(p.page.getByTestId("chip-restarting")).toHaveText(/^Server restarting in [01]:\d\d · Games in progress will resume\. Keep playing\.$/, { timeout: 15_000 });
    }
    await playLine(s, ["g8f6", "d2d3"]);
    expect(await s.b.ply()).toBe(7);
  });
});
