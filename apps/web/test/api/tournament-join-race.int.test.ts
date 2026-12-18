/**
 * The join race on a real Postgres (phase-12 plan §11.3 "Capacity and double join", §12.2 "Join", D12-13; fixes ADB
 * §8.6 and AA F-24): 50 members join a cap-32 arena at the same moment through the join use case the route runs
 * (@repo/domain/tournaments/join over lib/prisma's pool, with P10's reminder writer of each member):
 *
 *   capacity   exactly 32 rows, `participantCount` = 32, the other 18 answered `tournament_full`
 *   order      `joinOrder` is 1…32 without gaps or repeats and equals commit order (the tournament row lock), and the
 *              `joinSeq` counter ends at 32 (the refused joins rolled their increments back)
 *   reminders  one TOURNAMENT_STARTING row per joined member, none for a refused one
 *   double     the same member joining 6 times at once → one row, five `already`, the count +1 only
 *   churn      a member's own leave and join racing (double click, two tabs), 8 members × 12 rounds at once: no
 *              deadlock (40P01) and no error, `participantCount` = the rows, joinOrder unique (verify-1 C4)
 *
 * The tournament comes from ADM-8b (tournaments-world.ts). Skipped unless TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { joinTournament, leaveTournament, type JoinOutcome } from "@repo/domain/tournaments/join";
import { installTestDeps } from "../helpers/route-harness";
import { ENV, TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "./tournaments-world";

describe("P12 join race (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const racers: U[] = [];

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 50; i += 1) racers.push(await w.user("member", `Racer${i}`));
  });
  after(async () => {
    await w?.teardown();
  });

  async function joinAll(slug: string, who: U[]): Promise<JoinOutcome[]> {
    const deps = installTestDeps({ env: ENV, clock: Date.now() });
    try {
      const [{ tournamentDb, tournamentTx }, { reminderWriterFor }] = await Promise.all([
        import("@/lib/data/tournaments"),
        import("@/lib/data/tournament-reminders"),
      ]);
      const db = await tournamentDb();
      const now = new Date();
      // Each member's reminder writer is read before the race, as the route reads it before its transaction.
      const writers = await Promise.all(who.map((u) => reminderWriterFor(w.viewerOf(u), now, db)));
      const tx = await tournamentTx();
      return await Promise.all(
        who.map((u, i) =>
          joinTournament(
            tx,
            { slug, userId: u.id, userRef: u.ref, name: u.name, ratingFor: () => 1500 + i, inviteCode: null, now },
            writers[i] ? { reminder: writers[i] } : {},
          ),
        ),
      );
    } finally {
      deps.restore();
    }
  }

  it("50 concurrent joins on a cap-32 arena: exactly 32 rows, joinOrder 1…32, 18 tournament_full, 32 reminders", async () => {
    const { slug } = await w.createTournament(admin, { maxParticipants: 32 });
    const out = await joinAll(slug, racers);
    const joined = out.filter((o) => o.kind === "joined");
    const full = out.filter((o) => o.kind === "refused" && o.refusal.code === "conflict" && o.refusal.reason === "tournament_full");
    assert.equal(joined.length, 32);
    assert.equal(full.length, 18);

    const t = await w.tRow(slug);
    assert.equal(t.participantCount, 32);
    assert.equal(t.joinSeq, 32, "refused joins rolled their increments back");
    const rows = await w.db.$queryRawUnsafe<{ joinOrder: number; userId: bigint }[]>(
      `SELECT "joinOrder", "userId" FROM tournament_participants WHERE "tournamentId" = $1 ORDER BY "joinOrder"`,
      t.id,
    );
    assert.deepEqual(rows.map((r) => r.joinOrder), Array.from({ length: 32 }, (_, i) => i + 1), "unique, gap-free join order");
    const orders = joined.map((o) => (o.kind === "joined" ? o.joinOrder : 0)).sort((a, b) => a - b);
    assert.deepEqual(orders, Array.from({ length: 32 }, (_, i) => i + 1), "each winner was told its own join order");
    const counts = joined.map((o) => (o.kind === "joined" ? o.tournament.count : 0));
    assert.deepEqual(
      [...counts].sort((a, b) => a - b),
      orders,
      "the count each join saw equals its join order: the row lock serialised the joins",
    );

    const notes = await w.db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM notifications WHERE "dedupeKey" LIKE $1 AND kind = 'TOURNAMENT_STARTING'`,
      `tstart:${t.referenceId}:%`,
    );
    assert.equal(notes[0]!.n, 32, "one reminder per joined member, none for a refused join");
  });

  it("the same member joining 6 times at once: one row, five `already`, the count up by one", async () => {
    const { slug } = await w.createTournament(admin, { maxParticipants: 32 });
    const me = racers[0]!;
    const out = await joinAll(slug, Array.from({ length: 6 }, () => me));
    assert.equal(out.filter((o) => o.kind === "joined").length, 1);
    assert.equal(out.filter((o) => o.kind === "already").length, 5);
    const t = await w.tRow(slug);
    assert.deepEqual([t.participantCount, t.joinSeq], [1, 1]);
  });

  it("a member's own leave and join racing never deadlock; the counter stays equal to the rows (verify-1 C4)", async () => {
    const { slug } = await w.createTournament(admin, { maxParticipants: 32 });
    const churners = racers.slice(10, 18);
    await joinAll(slug, churners);
    const deps = installTestDeps({ env: ENV, clock: Date.now() });
    try {
      const { tournamentTx } = await import("@/lib/data/tournaments");
      const tx = await tournamentTx();
      const errors: string[] = [];
      for (let round = 0; round < 12; round += 1) {
        const now = new Date();
        const ops = churners.flatMap((u, i) => [
          leaveTournament(tx, { slug, userId: u.id, userRef: u.ref, now }),
          joinTournament(tx, { slug, userId: u.id, userRef: u.ref, name: u.name, ratingFor: () => 1500 + i, inviteCode: null, now }),
        ]);
        const settled = await Promise.allSettled(ops);
        for (const r of settled) if (r.status === "rejected") errors.push(String((r.reason as Error)?.message ?? r.reason).slice(0, 160));
      }
      assert.deepEqual(errors, [], "no deadlock or other error");
    } finally {
      deps.restore();
    }
    const t = await w.tRow(slug);
    const rows = await w.db.$queryRawUnsafe<{ n: number; orders: number }[]>(
      `SELECT count(*)::int AS n, count(DISTINCT "joinOrder")::int AS orders FROM tournament_participants WHERE "tournamentId" = $1`,
      t.id,
    );
    assert.equal(t.participantCount, rows[0]!.n);
    assert.equal(rows[0]!.orders, rows[0]!.n, "joinOrder unique");
  });

  it("joinOrder follows the join counter past the old SMALLINT range (verify-1 C6: churn no longer ends in a 500)", async () => {
    const { slug } = await w.createTournament(admin, { maxParticipants: 32 });
    await w.db.$executeRawUnsafe(`UPDATE tournaments SET "joinSeq" = 32767 WHERE slug = $1`, slug);
    const out = (await joinAll(slug, [racers[20]!]))[0]!;
    assert.equal(out.kind, "joined", out.kind === "refused" ? JSON.stringify(out.refusal) : out.kind);
    assert.equal(out.kind === "joined" ? out.joinOrder : null, 32768);
    const rows = await w.db.$queryRawUnsafe<{ o: number }[]>(
      `SELECT p."joinOrder" AS o FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId" WHERE t.slug = $1`,
      slug,
    );
    assert.deepEqual(rows.map((r) => r.o), [32768]);
  });
});
