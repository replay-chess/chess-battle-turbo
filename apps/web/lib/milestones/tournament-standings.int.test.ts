/**
 * TOURNAMENT_PODIUM's source on a real Postgres (phase-10 plan §8.9; phase-12 plan §8.7, P12-C2's swap of P10's
 * adapter): `podiumFinishes` reads the rank INT-11b froze, `tournament_participants."finalRank"` ≤ 3, only in a
 * COMPLETED tournament with `finalizedAt` set:
 *
 *   ranks      finalRank 1, 2, 3 are podium places; 4 and 5 are not (ranks are unique, D12-13: no shared places)
 *   finalize   a COMPLETED legacy tournament that was never finalized (no slug, no finalRank) gives nothing; a LOBBY or
 *              ACTIVE tournament the member leads gives nothing (no podium before the end)
 *   window     `from`/`to` bound the completion time (the p10-milestones backstop asks for the last 26 h)
 *   members    only the asked members' finishes come back, ordered by member then completion; a deleted player's row
 *              (userId NULL, P10 C3) is never one
 *
 * The rows are written with the Prisma models in the state INT-11b leaves them (the finalize itself is proven in
 * test/api/internal-tournaments.int.test.ts, which reads this same statement after a real finalize). Skipped unless
 * TEST_DATABASE_URL is set. Loopback hosts only.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { PrismaClient } from "@repo/db";
import { podiumFinishes } from "./tournament-standings";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HOUR = 3_600_000;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;

describe("podiumFinishes: TOURNAMENT_PODIUM from the frozen finalRank (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const users: bigint[] = [];
  const tournaments: bigint[] = [];

  before(async () => {
    assertLocal(TEST_URL!);
    db = new (await import("@repo/db")).PrismaClient({ datasourceUrl: TEST_URL });
    for (let i = 0; i < 5; i++) {
      const u = await db.user.create({
        data: { referenceId: `cp10t${run}${i}`.padEnd(25, "0").slice(0, 25), code: `p10t${run}${i}`.slice(0, 20), googleId: `google-p10t-${run}-${i}`, email: `p10t-${run}-${i}@test.invalid`, name: `Podium ${i}` },
        select: { id: true },
      });
      users.push(u.id);
    }
  });
  after(async () => {
    if (tournaments.length) await db.tournament.deleteMany({ where: { id: { in: tournaments } } });
    if (users.length) await db.user.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });

  async function tournament(
    name: string,
    status: "LOBBY" | "ACTIVE" | "COMPLETED",
    completedAt: Date | null,
    rows: { user: number | null; rank: number | null }[],
    finalized = status === "COMPLETED",
  ) {
    const t = await db.tournament.create({
      data: {
        name,
        mode: "FREE",
        status,
        initialTimeSeconds: 180,
        incrementSeconds: 2,
        durationMinutes: 30,
        startedAt: status === "LOBBY" ? null : new Date(Date.now() - 2 * HOUR),
        completedAt,
        finalizedAt: finalized ? completedAt : null,
        participants: {
          create: rows.map((r, i) => ({
            userId: r.user === null ? null : users[r.user]!,
            finalRank: r.rank,
            joinOrder: i + 1,
            score: 10 - i,
            gamesPlayed: 6,
            displayName: r.user === null ? "Deleted player" : `Podium ${r.user}`,
          })),
        },
      },
      select: { id: true, referenceId: true },
    });
    tournaments.push(t.id);
    return t.referenceId;
  }

  it("finalRank 1-3 are podium places, 4 and 5 are not; a deleted player's row is never one", async () => {
    const done = new Date(Date.now() - HOUR);
    const key = await tournament(`Arena ${run}`, "COMPLETED", done, [
      { user: 1, rank: 1 },
      { user: null, rank: 2 },
      { user: 0, rank: 3 },
      { user: 2, rank: 4 },
      { user: 3, rank: 5 },
    ]);
    const got = await podiumFinishes(db, users);
    const ranks = Object.fromEntries(got.filter((p) => p.tournamentKey === key).map((p) => [p.userId, p.rank]));
    assert.deepEqual(ranks, { [String(users[1])]: 1, [String(users[0])]: 3 });
    const first = got.find((p) => p.userId === String(users[1]))!;
    assert.equal(first.tournamentName, `Arena ${run}`);
    assert.equal(first.at.getTime(), done.getTime());
  });

  it("no podium before the finalize, a completion window, and only the asked members", async () => {
    await tournament(`Lobby ${run}`, "LOBBY", null, [{ user: 4, rank: null }]);
    await tournament(`Live ${run}`, "ACTIVE", null, [
      { user: 4, rank: null },
      { user: 0, rank: null },
    ]);
    const legacy = await tournament(`Legacy ${run}`, "COMPLETED", new Date(Date.now() - 3 * HOUR), [{ user: 4, rank: null }], false);
    const old = await tournament(`Old ${run}`, "COMPLETED", new Date(Date.now() - 72 * HOUR), [
      { user: 4, rank: 1 },
      { user: 3, rank: 2 },
    ]);
    assert.deepEqual(
      (await podiumFinishes(db, [users[4]!])).map((p) => [p.tournamentKey, p.rank]),
      [[old, 1]],
      "user 4 is on a podium only in the finalized tournament",
    );
    assert.ok(!(await podiumFinishes(db, users)).some((p) => p.tournamentKey === legacy), "a never-finalized legacy tournament has no podium");
    const recent = await podiumFinishes(db, [users[4]!, users[3]!], { from: new Date(Date.now() - 26 * HOUR) });
    assert.ok(recent.every((p) => p.tournamentKey !== old), "the 26-hour window leaves the 3-day-old tournament out");
    const before = await podiumFinishes(db, [users[4]!, users[3]!], { to: new Date(Date.now() - 48 * HOUR) });
    assert.deepEqual(before.map((p) => [p.userId, p.tournamentKey, p.rank]), [
      [String(users[3]), old, 2],
      [String(users[4]), old, 1],
    ]);
    assert.deepEqual(await podiumFinishes(db, []), []);
  });
});
