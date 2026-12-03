/**
 * The P12 podium adapter on a real Postgres (phase-10 plan §8.9 TOURNAMENT_PODIUM; interface check §2.1): until P12
 * freezes `tournament_participants."finalRank"`, `podiumFinishes` ranks COMPLETED tournaments by points, then wins
 * (dense rank, so equal points and wins share a place):
 *
 *   ranks      5 / 4.5 (6 wins) / 4.5 (5 wins) / 4.5 (5 wins) / 2 → places 1, 2, 3, 3 and none for the last
 *   status     a LOBBY or ACTIVE tournament the member leads gives nothing (no podium before the end)
 *   window     `from`/`to` bound the completion time (the p10-milestones backstop asks for the last 26 h)
 *   members    only the asked members' finishes come back, ordered by member then completion
 *
 * The rows are written with the Prisma models the legacy tournament code writes (P12 is not built). Skipped unless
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

describe("podiumFinishes: the TOURNAMENT_PODIUM adapter (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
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

  async function tournament(name: string, status: "LOBBY" | "ACTIVE" | "COMPLETED", completedAt: Date | null, rows: { user: number; points: number; wins: number }[]) {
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
        participants: { create: rows.map((r) => ({ userId: users[r.user]!, points: r.points, wins: r.wins, gamesPlayed: 6, displayName: `Podium ${r.user}` })) },
      },
      select: { id: true, referenceId: true },
    });
    tournaments.push(t.id);
    return t.referenceId;
  }

  it("dense rank by points then wins; equal points and wins share a place; the last gets nothing", async () => {
    const done = new Date(Date.now() - HOUR);
    const key = await tournament(`Arena ${run}`, "COMPLETED", done, [
      { user: 0, points: 5, wins: 5 },
      { user: 1, points: 4.5, wins: 6 },
      { user: 2, points: 4.5, wins: 5 },
      { user: 3, points: 4.5, wins: 5 },
      { user: 4, points: 2, wins: 2 },
    ]);
    const got = await podiumFinishes(db, users);
    const ranks = Object.fromEntries(got.filter((p) => p.tournamentKey === key).map((p) => [p.userId, p.rank]));
    assert.deepEqual(ranks, { [String(users[0])]: 1, [String(users[1])]: 2, [String(users[2])]: 3, [String(users[3])]: 3 });
    const first = got.find((p) => p.userId === String(users[0]))!;
    assert.equal(first.tournamentName, `Arena ${run}`);
    assert.equal(first.at.getTime(), done.getTime());
  });

  it("no podium before the end, a completion window, and only the asked members", async () => {
    await tournament(`Lobby ${run}`, "LOBBY", null, [{ user: 4, points: 0, wins: 0 }]);
    await tournament(`Live ${run}`, "ACTIVE", null, [
      { user: 4, points: 6, wins: 6 },
      { user: 0, points: 1, wins: 1 },
    ]);
    const old = await tournament(`Old ${run}`, "COMPLETED", new Date(Date.now() - 72 * HOUR), [
      { user: 4, points: 3, wins: 3 },
      { user: 3, points: 1, wins: 1 },
    ]);
    assert.deepEqual(
      (await podiumFinishes(db, [users[4]!])).map((p) => [p.tournamentKey, p.rank]),
      [[old, 1]],
      "user 4 is on a podium only in the finished tournament",
    );
    const recent = await podiumFinishes(db, [users[4]!, users[3]!], { from: new Date(Date.now() - 26 * HOUR) });
    assert.ok(recent.every((p) => p.tournamentKey !== old), "the 26-hour window leaves the 3-day-old tournament out");
    assert.deepEqual(recent.map((p) => [p.userId, p.rank]), [[String(users[3]), 3]]);
    const before = await podiumFinishes(db, [users[4]!], { to: new Date(Date.now() - 48 * HOUR) });
    assert.deepEqual(before.map((p) => p.tournamentKey), [old]);
    assert.deepEqual(await podiumFinishes(db, []), []);
  });
});
