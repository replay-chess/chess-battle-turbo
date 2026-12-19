/**
 * The socket → web internal tournament routes on a real Postgres (phase-12 plan §7.4 INT-9/10/11a/11b, §8.3, §8.7,
 * §7.8 "Daily backstop", §9.2 statement budgets, §11.1 internal rows, §12.2 "INT-10", "Lifecycle", "Authz matrix"):
 *
 *   auth      the socket's own HMAC (kid `ws`): unsigned, the web's kid, a forged body, a stale timestamp and a replayed
 *             signature are all 401 (lib/auth/internal-socket.ts)
 *   INT-9     engine tournaments only (slug set, D-E): LOBBY within 7 days and ACTIVE; never a legacy row
 *   INT-10    a batch writes games + both game_players rows (colours, `tournamentPositionOrder`, `meta.clientPairId`)
 *             and answers P2's LiveGameRecord exactly as `loadLiveGame()` reads it; `in_game`, `not_participant`,
 *             `not_member` (a lapsed participant), `ended` after `endsAt`; the retry path returns the same game
 *   INT-11a   started / noop (too early, second call) / delayed (reminders moved + their drain row) / cancelled
 *             (reminders skipped)
 *   INT-11b   409 before `endsAt`; the frozen standings equal the final SQL order, `finalRank` 1…n, a deleted player
 *             keeps the name snapshot with a null ref, the podium MILESTONES_EVALUATE jobs (P10) and the swapped podium
 *             source (`finalRank` ≤ 3 once finalized); a second call returns the stored result
 *   backstop  the daily cron task finalizes an overdue arena and cancels a stale lobby; a legacy row is never touched
 *
 * Tournaments are created by ADM-8b, joined through TOU-4a, games paired by INT-10 and finished by P2's real finish
 * statement after legal moves (tournaments-world.ts). Skipped unless TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { InternalFinalizeData, InternalStartData, PairingsData, ScheduleData } from "@repo/contracts/internal/tournaments";
import { ResultsData, StandingsData } from "@repo/contracts/http/tournaments";
import { loadLiveGame } from "@repo/db/live";
import { maxGameSec } from "@repo/domain/tournaments/limits";
import { toLiveGameWire } from "@repo/domain/tournaments/pairing";
import { routeStatements } from "../helpers/query-counter";
import { installTestDeps } from "../helpers/route-harness";
import { E2E_TOKEN, ENV, TEST_URL, tournamentsWorld, type TournamentsWorld, type U } from "./tournaments-world";

const MIN = 60_000;

describe("P12 internal tournament routes (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  const legacyIds: bigint[] = [];

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 7; i += 1) m.push(await w.user("member", `Player${i}`));
  });
  after(async () => {
    if (legacyIds.length) await w?.db.tournament.deleteMany({ where: { id: { in: legacyIds } } });
    await w?.teardown();
  });

  const P = (slug: string) => ({ params: { slug } });
  const pairPath = (slug: string) => `/api/internal/tournaments/${slug}/pairings`;
  const startPath = (slug: string) => `/api/internal/tournaments/${slug}/start`;
  const finalizePath = (slug: string) => `/api/internal/tournaments/${slug}/finalize`;

  /** A tournament with these players joined, started by the admin at `t0`. */
  async function liveArena(players: U[], over: Record<string, unknown> = {}) {
    const created = await w.createTournament(admin, over);
    for (const u of players) {
      const j = await w.join(created.slug, u);
      assert.equal(j.res.status, 201, JSON.stringify(j.json));
    }
    const t0 = Date.now();
    const s = await w.call(w.routes.start, "POST", `/api/tournaments/${created.slug}/start`, admin, { body: {}, ...P(created.slug), now: t0 });
    assert.equal(s.res.status, 200, JSON.stringify(s.json));
    await w.runAfter(s.recorded);
    return { ...created, t0, endsAt: Date.parse(s.json.data.endsAt as string) };
  }

  /** A legacy tournament row (no slug: created by the legacy admin pages, run by hand). */
  async function legacy(status: "LOBBY" | "ACTIVE", startsAt: Date, endsAt: Date | null) {
    const t = await w.db.tournament.create({
      data: {
        name: `Legacy ${w.run} ${legacyIds.length}`,
        mode: "FREE",
        status,
        initialTimeSeconds: 300,
        incrementSeconds: 3,
        durationMinutes: 60,
        scheduledStartAt: startsAt,
        startedAt: status === "ACTIVE" ? startsAt : null,
        endsAt,
      },
      select: { id: true, referenceId: true },
    });
    legacyIds.push(t.id);
    return t;
  }

  it("auth: only the socket's own signature on the exact request passes (unsigned, web kid, forged, stale, replayed → 401)", async () => {
    const { slug } = await liveArena([m[0]!, m[1]!]);
    const body = { v: 1, pairs: [{ whiteRef: m[0]!.ref, blackRef: m[1]!.ref, clientPairId: `auth-${w.run}-1` }] };
    const text = JSON.stringify(body);

    const unsigned = await w.call(w.routes.pairings, "POST", pairPath(slug), null, { raw: text, ...P(slug) });
    assert.equal(unsigned.res.status, 401);
    const webKid = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, { kid: "web", ...P(slug) });
    assert.equal(webKid.res.status, 401, "the web's own key is not the socket's");
    const forged = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, {
      raw: JSON.stringify({ ...body, pairs: [{ ...body.pairs[0]!, clientPairId: `auth-${w.run}-X` }] }),
      ...P(slug),
    });
    assert.equal(forged.res.status, 401, "a body that is not the signed one");
    const stale = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, { tsOffsetSec: -120, ...P(slug) });
    assert.equal(stale.res.status, 401, "a timestamp outside ±60 s");
    const anyGame = await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM games WHERE "tournamentId" = (SELECT id FROM tournaments WHERE slug = $1)`, slug);
    assert.equal(anyGame.length, 0, "no refused call wrote anything");

    const headers = w.signedHeaders("POST", pairPath(slug), text);
    const first = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, { headers, ...P(slug) });
    assert.equal(first.res.status, 200, JSON.stringify(first.json));
    const replay = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, { headers, ...P(slug) });
    assert.equal(replay.res.status, 401, "the same signature twice is a replay");
    const game = PairingsData.parse(first.json.data).results[0]!;
    assert.ok(game.ok);
    await w.playAndFinish(game.game.ref, "draw");

    const sched = await w.call(w.routes.schedule, "GET", "/api/internal/tournaments/schedule", null);
    assert.equal(sched.res.status, 401);
  });

  it("INT-9: engine tournaments only (LOBBY within 7 days, ACTIVE), never a legacy row or one starting later", async () => {
    const lobby = await w.createTournament(admin);
    const far = await w.createTournament(admin, { startsAt: new Date(Date.now() + 8 * 24 * 60 * MIN).toISOString() });
    const live = await liveArena([m[0]!, m[1]!]);
    const old = await legacy("LOBBY", new Date(Date.now() + 60 * MIN), null);
    const r = await w.signed(w.routes.schedule, "GET", "/api/internal/tournaments/schedule", undefined);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const items = ScheduleData.parse(r.json.data).items;
    const bySlug = new Map(items.map((i) => [i.slug, i]));
    assert.equal(bySlug.get(lobby.slug)?.status, "lobby");
    assert.equal(bySlug.get(live.slug)?.status, "active");
    assert.equal(bySlug.has(far.slug), false, "starts in 8 days: outside the 7-day horizon");
    assert.ok(!items.some((i) => i.ref === old.referenceId), "a legacy tournament (no slug) is never handed to the socket");
    const item = bySlug.get(live.slug)!;
    assert.equal(item.v, 1);
    assert.equal(item.positions.length, 2);
    assert.deepEqual(item.clock, { preset: "5+3", initialSeconds: 300, incrementSeconds: 3 });
    assert.equal(item.maxGameSec, maxGameSec({ initialSeconds: 300, incrementSeconds: 3 }));
    assert.equal(item.participantCount, 2);
    assert.equal(Date.parse(item.endsAt!), live.endsAt);
    assert.ok(JSON.stringify(r.json).length <= 20_000, "INT-9 ≤ 20 KB (§9.4)");
  });

  it("INT-10: a batch → games + game_players with colours, slot and clientPairId; refusals in order; LiveGameRecord = loadLiveGame(); retries return the same game", async () => {
    const arena = await liveArena(m.slice(0, 6));
    const slug = arena.slug;
    const cp = (n: string) => `p-${w.run}-${n}`;
    const body = {
      v: 1,
      pairs: [
        { whiteRef: m[0]!.ref, blackRef: m[1]!.ref, clientPairId: cp("a") },
        { whiteRef: m[2]!.ref, blackRef: m[3]!.ref, clientPairId: cp("b") },
        { whiteRef: m[0]!.ref, blackRef: m[4]!.ref, clientPairId: cp("c") },
        { whiteRef: m[6]!.ref, blackRef: m[5]!.ref, clientPairId: cp("d") },
      ],
    };
    const r = await w.signed(w.routes.pairings, "POST", pairPath(slug), body, P(slug));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const results = PairingsData.parse(r.json.data).results;
    assert.deepEqual(
      results.map((x) => [x.clientPairId, x.ok ? "ok" : x.code]),
      [
        [cp("a"), "ok"],
        [cp("b"), "ok"],
        [cp("c"), "in_game"],
        [cp("d"), "not_participant"],
      ],
    );
    const a = results[0]!;
    assert.ok(a.ok);
    assert.equal(a.game.white?.ref, m[0]!.ref);
    assert.equal(a.game.black?.ref, m[1]!.ref);
    assert.equal(a.game.tournament?.ref, (await w.tRow(slug)).referenceId);

    const { rawDb } = await import("@/lib/games/snapshot.server");
    const loaded = await loadLiveGame(rawDb(w.db), a.game.ref);
    assert.deepEqual(a.game, JSON.parse(JSON.stringify(toLiveGameWire(loaded!))), "the wire record is loadLiveGame()'s record");

    const rows = await w.db.$queryRawUnsafe<{ mode: string; order: number; cpid: string; players: number; tagged: number; white: bigint }[]>(
      `SELECT g.mode::text AS mode, g."tournamentPositionOrder" AS "order", g.meta ->> 'clientPairId' AS cpid, g."whitePlayerId" AS white,
              (SELECT count(*)::int FROM game_players gp WHERE gp."gameId" = g.id) AS players,
              (SELECT count(*)::int FROM game_players gp WHERE gp."gameId" = g.id AND gp."tournamentId" = g."tournamentId") AS tagged
         FROM games g WHERE g."referenceId" = $1`,
      a.game.ref,
    );
    assert.deepEqual(
      { ...rows[0]!, white: String(rows[0]!.white) },
      { mode: "TOURNAMENT", order: 0, cpid: cp("a"), players: 2, tagged: 2, white: String(m[0]!.id) },
      "slot 0 right after the start; both game_players rows carry the tournament",
    );
    // §9.2: one transaction — the tournament row, the participant locks, the live-game lock + checks, the ratings, then
    // per game P2's createLiveGame statement and the LiveGameRecord read the socket needs.
    const statements = routeStatements(r.recorded);
    assert.equal(statements, 5 + 2 * 2, "INT-10 for 2 games: 5 shared statements + 2 per game");

    // Retries: the same clientPairId, and exactly this pair under a new id within 120 s, answer the existing game.
    const again = await w.signed(w.routes.pairings, "POST", pairPath(slug), { v: 1, pairs: [body.pairs[0]!] }, P(slug));
    const ar = PairingsData.parse(again.json.data).results[0]!;
    assert.ok(ar.ok && ar.game.ref === a.game.ref, "a retry with the same clientPairId returns the same game");
    const samePair = await w.signed(w.routes.pairings, "POST", pairPath(slug), { v: 1, pairs: [{ ...body.pairs[1]!, clientPairId: cp("b2") }] }, P(slug));
    const sr = PairingsData.parse(samePair.json.data).results[0]!;
    assert.ok(sr.ok && results[1]!.ok && sr.game.ref === results[1]!.game.ref, "the same pair moments later is the retry path");
    const count = await w.db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM games WHERE "tournamentId" = (SELECT id FROM tournaments WHERE slug = $1)`, slug);
    assert.equal(count[0]!.n, 2, "no duplicate game was created");

    // A participant whose membership lapsed after joining is refused (isEntitled() on the locked row, no provider call).
    await w.db.$executeRawUnsafe(
      `UPDATE users SET "subscriptionStatus" = 'expired', "currentPeriodEnd" = now() - interval '1 day' WHERE id = $1`,
      m[5]!.id,
    );
    const lapsed = await w.signed(w.routes.pairings, "POST", pairPath(slug), { v: 1, pairs: [{ whiteRef: m[4]!.ref, blackRef: m[5]!.ref, clientPairId: cp("e") }] }, P(slug));
    assert.deepEqual(PairingsData.parse(lapsed.json.data).results.map((x) => (x.ok ? "ok" : x.code)), ["not_member"]);

    // After endsAt every pair is `ended`.
    const ended = await w.signed(
      w.routes.pairings,
      "POST",
      pairPath(slug),
      { v: 1, pairs: [{ whiteRef: m[4]!.ref, blackRef: m[2]!.ref, clientPairId: cp("f") }] },
      { ...P(slug), now: arena.endsAt },
    );
    assert.deepEqual(PairingsData.parse(ended.json.data).results.map((x) => (x.ok ? "ok" : x.code)), ["ended"]);

    const missing = await w.signed(w.routes.pairings, "POST", pairPath("no-such-arena-000"), { v: 1, pairs: [body.pairs[0]!] }, P("no-such-arena-000"));
    assert.equal(missing.res.status, 404);
  });

  it("INT-11a: noop before the start window, started at startsAt, noop again; delayed once (reminders moved), then cancelled (reminders skipped)", async () => {
    const full = await w.createTournament(admin);
    await w.join(full.slug, m[0]!);
    await w.join(full.slug, m[1]!);
    const startsAt = new Date((await w.tRow(full.slug)).scheduledStartAt).getTime();
    const early = await w.signed(w.routes.intStart, "POST", startPath(full.slug), { v: 1, at: new Date(startsAt - 2 * MIN).toISOString() }, { ...P(full.slug), now: startsAt - 2 * MIN });
    assert.deepEqual(InternalStartData.parse(early.json.data), { outcome: "noop", status: "lobby" });
    const started = await w.signed(w.routes.intStart, "POST", startPath(full.slug), { v: 1, at: new Date(startsAt).toISOString() }, { ...P(full.slug), now: startsAt });
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    const s = InternalStartData.parse(started.json.data);
    assert.equal(s.outcome, "started");
    if (s.outcome === "started") {
      assert.equal(Date.parse(s.startedAt), startsAt);
      assert.equal(Date.parse(s.endsAt) - startsAt, 60 * MIN);
      assert.equal(Date.parse(s.endsAt) - Date.parse(s.lateJoinUntil), 10 * MIN);
    }
    assert.equal(routeStatements(started.recorded), 2, "INT-11a: the row lock + the conditional update");
    await w.runAfter(started.recorded);
    assert.ok(w.rec.events.some((e) => e.event === "tournament_started" && e.props.slug === full.slug && e.props.by === "schedule"));
    const audit = await w.db.$queryRawUnsafe<{ actorKind: string }[]>(
      `SELECT "actorKind"::text AS "actorKind" FROM audit_logs WHERE action = 'tournament.started' AND "targetId" = $1`,
      full.slug,
    );
    assert.deepEqual(audit, [{ actorKind: "SYSTEM" }]);
    const second = await w.signed(w.routes.intStart, "POST", startPath(full.slug), { v: 1, at: new Date(startsAt).toISOString() }, { ...P(full.slug), now: startsAt + 1_000 });
    assert.deepEqual(InternalStartData.parse(second.json.data), { outcome: "noop", status: "active" });

    // One player: the start moves 10 minutes once (the reminder moves with it), then the arena is cancelled.
    const thin = await w.createTournament(admin);
    await w.join(thin.slug, m[2]!);
    const t = await w.tRow(thin.slug);
    const at = new Date(t.scheduledStartAt).getTime();
    const key = `tstart:${t.referenceId}:${m[2]!.ref}`;
    const delayed = await w.signed(w.routes.intStart, "POST", startPath(thin.slug), { v: 1, at: new Date(at).toISOString() }, { ...P(thin.slug), now: at });
    const d = InternalStartData.parse(delayed.json.data);
    assert.deepEqual(d, { outcome: "delayed", startsAt: new Date(at + 10 * MIN).toISOString() });
    await w.runAfter(delayed.recorded);
    const moved = await w.tRow(thin.slug);
    assert.equal(new Date(moved.scheduledStartAt).getTime(), at + 10 * MIN);
    assert.equal(moved.startDelays, 1);
    assert.equal(new Date(moved.lobbyOpensAt).getTime(), new Date(t.lobbyOpensAt).getTime(), "the lobby opening does not move");
    const note = await w.db.$queryRawUnsafe<{ runAt: Date }[]>(`SELECT "runAt" FROM notifications WHERE "dedupeKey" = $1`, key);
    assert.equal(note[0]!.runAt.getTime(), at + 5 * MIN, "the reminder moved to the new start − 5 min");
    const drain = await w.db.$queryRawUnsafe<{ runAt: Date }[]>(
      `SELECT "runAt" FROM jobs WHERE kind = 'NOTIFY_DISPATCH' AND payload ->> 'minute' = $1 AND status = 'QUEUED'`,
      note[0]!.runAt.toISOString().slice(0, 16),
    );
    assert.equal(drain.length, 1, "a drain row for the moved minute");
    assert.ok(drain[0]!.runAt.getTime() <= note[0]!.runAt.getTime(), "it runs no later than the moved reminder");
    const delayAudit = await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM audit_logs WHERE action = 'tournament.delayed' AND "targetId" = $1`, thin.slug);
    assert.equal(delayAudit.length, 1);

    const cancelled = await w.signed(w.routes.intStart, "POST", startPath(thin.slug), { v: 1, at: new Date(at + 10 * MIN).toISOString() }, { ...P(thin.slug), now: at + 10 * MIN });
    assert.deepEqual(InternalStartData.parse(cancelled.json.data), { outcome: "cancelled", reason: "not_enough_players" });
    await w.runAfter(cancelled.recorded);
    const gone = await w.tRow(thin.slug);
    assert.deepEqual([gone.status, gone.cancelledReason], ["CANCELLED", "not_enough_players"]);
    const skipped = await w.db.$queryRawUnsafe<{ p: string; e: string }[]>(
      `SELECT "pushStatus"::text AS p, "emailStatus"::text AS e FROM notifications WHERE "dedupeKey" = $1`,
      key,
    );
    assert.deepEqual(skipped[0], { p: "SKIPPED", e: "SKIPPED" });
    assert.ok(w.rec.events.some((e) => e.event === "tournament_cancelled" && e.props.slug === thin.slug && e.props.reason === "not_enough_players"));
    const after2 = await w.signed(w.routes.intStart, "POST", startPath(thin.slug), { v: 1, at: new Date(at + 11 * MIN).toISOString() }, { ...P(thin.slug), now: at + 11 * MIN });
    assert.deepEqual(InternalStartData.parse(after2.json.data), { outcome: "noop", status: "cancelled" });
  });

  it("INT-11b: 409 before endsAt; frozen standings = the final order, finalRank, a deleted player kept by name; podium jobs; the stored result on a retry", async () => {
    // Players of their own: the earlier tests leave games of m0…m5 in progress (a member is never in two live games).
    const players: U[] = [];
    for (let i = 0; i < 4; i += 1) players.push(await w.user("member", `Final${i}`));
    const [f0, f1, f2, f3] = players as [U, U, U, U];
    const arena = await liveArena(players);
    const slug = arena.slug;
    const pr = await w.signed(w.routes.pairings, "POST", pairPath(slug), {
      v: 1,
      pairs: [
        { whiteRef: f0.ref, blackRef: f1.ref, clientPairId: `f-${w.run}-1` },
        { whiteRef: f2.ref, blackRef: f3.ref, clientPairId: `f-${w.run}-2` },
      ],
    }, P(slug));
    const [g1, g2] = PairingsData.parse(pr.json.data).results;
    assert.ok(g1?.ok && g2?.ok);
    await w.playAndFinish(g1.game.ref, "b");
    await w.playAndFinish(g2.game.ref, "w");

    // P10's account deletion keeps the participant row with userId NULL and the display-name snapshot (C3).
    const t = await w.tRow(slug);
    const snap = await w.db.$queryRawUnsafe<{ name: string }[]>(
      `UPDATE tournament_participants SET "userId" = NULL WHERE "tournamentId" = $1 AND "userId" = $2 RETURNING "displayName" AS name`,
      t.id,
      f3.id,
    );
    assert.ok(snap[0]?.name, "the join wrote the display-name snapshot");
    const live = await w.call(w.routes.standings, "GET", `/api/tournaments/${slug}/standings?limit=50`, null, P(slug));
    const liveRows = StandingsData.parse(live.json.data).rows;
    const deleted = liveRows.find((r) => r.player.ref === null);
    assert.equal(deleted?.player.displayName, snap[0]!.name, "a deleted player reads as their snapshot, ref null");

    const tooSoon = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt - MIN).toISOString(), forced: false }, { ...P(slug), now: arena.endsAt - MIN });
    assert.equal(tooSoon.res.status, 409);
    assert.equal(tooSoon.json.error.details.reason, "not_finished");
    // A forced finalize armed from stale times (a socket booted on an old cached schedule) is refused while the row's
    // own endsAt + maxGameSec is ahead, before and after endsAt (regression: stale-schedule-forced-finalize).
    for (const at of [arena.endsAt - 19 * MIN, arena.endsAt + MIN]) {
      const early = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(at).toISOString(), forced: true }, { ...P(slug), now: at });
      assert.equal(early.res.status, 409, JSON.stringify(early.json));
      assert.equal(early.json.error.details.reason, "not_finished");
      const still = await w.tRow(slug);
      assert.equal(still.status, "ACTIVE", "the arena stays live");
      assert.equal(still.finalizedAt, null);
    }

    const order = await w.db.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT id FROM tournament_participants WHERE "tournamentId" = $1 ORDER BY score DESC, "gamesPlayed", "joinOrder"`,
      t.id,
    );
    const fin = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt).toISOString(), forced: false }, { ...P(slug), now: arena.endsAt });
    assert.equal(fin.res.status, 200, JSON.stringify(fin.json));
    const data = InternalFinalizeData.parse(fin.json.data);
    assert.equal(data.finalVersion, 2, "two scored finishes");
    assert.equal(data.podium.length, 3);
    assert.deepEqual(data.podium.map((r) => r.rank), [1, 2, 3]);
    const statements = routeStatements(fin.recorded);
    assert.equal(statements, 5, "INT-11b: the row lock, COMPLETED, the ranks, the rows, the document");

    const row = await w.tRow(slug);
    assert.equal(row.status, "COMPLETED");
    assert.ok(row.finalizedAt && row.completedAt);
    const ranks = await w.db.$queryRawUnsafe<{ id: bigint; rank: number; userId: bigint | null }[]>(
      `SELECT id, "finalRank" AS rank, "userId" FROM tournament_participants WHERE "tournamentId" = $1 ORDER BY "finalRank"`,
      t.id,
    );
    assert.deepEqual(ranks.map((r) => r.rank), [1, 2, 3, 4]);
    assert.deepEqual(ranks.map((r) => String(r.id)), order.map((r) => String(r.id)), "finalRank follows score DESC, gamesPlayed, joinOrder");

    await w.runAfter(fin.recorded);
    const results = await w.call(w.routes.results, "GET", `/api/tournaments/${slug}/results`, null, P(slug));
    assert.equal(results.res.status, 200, JSON.stringify(results.json));
    const res = ResultsData.parse(results.json.data);
    assert.equal(res.standings.length, 4);
    assert.deepEqual(res.podium, data.podium);
    assert.ok(res.standings.some((r) => r.player.ref === null && r.player.displayName === snap[0]!.name), "the frozen document keeps the deleted player's name");
    assert.equal(routeStatements(results.recorded), 1, "TOU-11 is one read");

    // P10's podium milestone: one MILESTONES_EVALUATE per podium member with an account, a kick; the swapped source
    // (finalRank ≤ 3 once finalizedAt is set) now reports them.
    const podiumUsers = ranks.filter((r) => r.rank <= 3 && r.userId !== null).map((r) => String(r.userId));
    const jobs = await w.db.$queryRawUnsafe<{ key: string }[]>(
      `SELECT "dedupeKey" AS key FROM jobs WHERE kind = 'MILESTONES_EVALUATE' AND "dedupeKey" = ANY($1::text[])`,
      podiumUsers.map((id) => `ms:${id}`),
    );
    assert.equal(jobs.length, podiumUsers.length);
    assert.ok((w.rec.kicks as { reason?: string }[]).some((k) => k.reason === "milestones"));
    const { podiumFinishes } = await import("@/lib/milestones/tournament-standings");
    const podium = await podiumFinishes(w.db, players.map((u) => u.id));
    const mine = podium.filter((p) => p.tournamentKey === row.referenceId);
    assert.deepEqual(
      mine.map((p) => [p.userId, p.rank]).sort(),
      ranks.filter((r) => r.rank <= 3 && r.userId !== null).map((r) => [String(r.userId), r.rank]).sort(),
    );
    assert.ok(w.rec.events.some((e) => e.event === "tournament_finalized" && e.props.slug === slug && e.props.forced === false));
    assert.equal(w.rec.events.filter((e) => e.event === "tournament_finished" && e.props.slug === slug).length, 3, "one per player with an account who played");

    const again = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt + MIN).toISOString(), forced: true }, { ...P(slug), now: arena.endsAt + MIN });
    assert.equal(again.res.status, 200);
    assert.deepEqual(InternalFinalizeData.parse(again.json.data), data, "a second call returns the stored result");
    const audits = await w.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM audit_logs WHERE action = 'tournament.finalized' AND "targetId" = $1`, slug);
    assert.equal(audits.length, 1, "the retry writes nothing");
  });

  it("INT-11b not forced: 409 while a game paired just before endsAt is still IN_PROGRESS; after its finish the game is scored and frozen (verify-1 correctness 1)", async () => {
    const players: U[] = [];
    for (let i = 0; i < 2; i += 1) players.push(await w.user("member", `Race${i}`));
    const [r0, r1] = players as [U, U];
    const arena = await liveArena(players);
    const slug = arena.slug;
    // INT-10 half a second before endsAt (the web accepts the pair); its answer reaches the socket after its close timer.
    const pr = await w.signed(w.routes.pairings, "POST", pairPath(slug), { v: 1, pairs: [{ whiteRef: r0.ref, blackRef: r1.ref, clientPairId: `race-${w.run}` }] }, { ...P(slug), now: arena.endsAt - 500 });
    assert.equal(pr.res.status, 200, JSON.stringify(pr.json));
    const [g] = PairingsData.parse(pr.json.data).results;
    assert.ok(g?.ok, JSON.stringify(g));
    const early = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt + 200).toISOString(), forced: false }, { ...P(slug), now: arena.endsAt + 200 });
    assert.equal(early.res.status, 409, JSON.stringify(early.json));
    assert.equal(early.json.error.details.reason, "not_finished");
    const still = await w.tRow(slug);
    assert.deepEqual([still.status, still.finalizedAt], ["ACTIVE", null], "nothing written");

    await w.playAndFinish(g.game.ref, "w");
    const pts = await w.db.$queryRawUnsafe<{ color: string; pts: number | null }[]>(
      `SELECT color::text AS color, "tournamentPoints" AS pts FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE g."referenceId" = $1 ORDER BY color`,
      g.game.ref,
    );
    assert.deepEqual(pts.map((p) => [p.color, p.pts]), [["b", 0], ["w", 2]], "the game paired before endsAt is scored");
    const fin = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt + 5_000).toISOString(), forced: false }, { ...P(slug), now: arena.endsAt + 5_000 });
    assert.equal(fin.res.status, 200, JSON.stringify(fin.json));
    const data = InternalFinalizeData.parse(fin.json.data);
    assert.deepEqual(data.podium.map((r) => [r.player.ref, r.rank, r.score, r.games]), [[r0.ref, 1, 2, 1], [r1.ref, 2, 0, 1]], "the late-paired game counts");
    assert.equal(routeStatements(fin.recorded), 5, "INT-11b: the probe rides in the COMPLETED update (no extra statement)");
  });

  it("INT-11b: a player with no game is ranked but gets no podium milestone (D-P12-22; verify-1 tests-quality 2b)", async () => {
    const players: U[] = [];
    for (let i = 0; i < 3; i += 1) players.push(await w.user("member", `Pod${i}`));
    const [p0, p1, idle] = players as [U, U, U];
    const arena = await liveArena(players);
    const slug = arena.slug;
    const pr = await w.signed(w.routes.pairings, "POST", pairPath(slug), { v: 1, pairs: [{ whiteRef: p0.ref, blackRef: p1.ref, clientPairId: `pod-${w.run}` }] }, P(slug));
    const [g] = PairingsData.parse(pr.json.data).results;
    assert.ok(g?.ok);
    await w.playAndFinish(g.game.ref, "w");
    const fin = await w.signed(w.routes.finalize, "POST", finalizePath(slug), { v: 1, at: new Date(arena.endsAt).toISOString(), forced: false }, { ...P(slug), now: arena.endsAt });
    assert.equal(fin.res.status, 200, JSON.stringify(fin.json));
    const data = InternalFinalizeData.parse(fin.json.data);
    // score DESC, gamesPlayed ASC: the idle member (0 points, 0 games) ranks 2nd, ahead of the loser (0 points, 1 game).
    assert.deepEqual(data.podium.map((r) => [r.player.ref, r.rank, r.games]), [[p0.ref, 1, 1], [idle.ref, 2, 0], [p1.ref, 3, 1]]);
    await w.runAfter(fin.recorded);
    const jobs = await w.db.$queryRawUnsafe<{ key: string }[]>(
      `SELECT "dedupeKey" AS key FROM jobs WHERE kind = 'MILESTONES_EVALUATE' AND "dedupeKey" = ANY($1::text[]) ORDER BY 1`,
      players.map((u) => `ms:${u.id}`),
    );
    assert.deepEqual(jobs.map((j) => j.key).sort(), [`ms:${p0.id}`, `ms:${p1.id}`].sort(), "no MILESTONES_EVALUATE for the member without a game");
    const { podiumFinishes } = await import("@/lib/milestones/tournament-standings");
    const row = await w.tRow(slug);
    const mine = (await podiumFinishes(w.db, players.map((u) => u.id))).filter((p) => p.tournamentKey === row.referenceId);
    assert.deepEqual(mine.map((p) => [String(p.userId), p.rank]).sort(), [[String(p0.id), 1], [String(p1.id), 3]].sort(), "the podium source leaves out the 0-game rank");
  });

  it("daily backstop: finalizes an overdue arena (forced) and cancels a stale lobby; a legacy row is never touched", async () => {
    const overdue = await liveArena([m[0]!, m[1]!]);
    const stale = await w.createTournament(admin);
    await w.join(stale.slug, m[2]!);
    const th = (slug: string, body: Record<string, number>) =>
      w.call(w.routes.thTime, "POST", `/api/test/tournaments/${slug}/time`, null, { body, headers: { "x-e2e-token": E2E_TOKEN }, params: { slug } });
    const late = maxGameSec({ initialSeconds: 300, incrementSeconds: 3 }) + 11 * 60;
    assert.equal((await th(overdue.slug, { endsInSec: -late })).res.status, 200);
    assert.equal((await th(stale.slug, { startsInSec: -2 * 3600 })).res.status, 200);
    const legacyRow = await legacy("ACTIVE", new Date(Date.now() - 26 * 60 * MIN), new Date(Date.now() - 25 * 60 * MIN));

    const { tournamentsBackstop } = await import("@/lib/cron/tasks/tournaments");
    const pushesBefore = w.rec.pushes.length;
    const deps = installTestDeps({ env: ENV, clock: Date.now() });
    const out = await tournamentsBackstop
      .run({ now: new Date(), clock: Date.now, sleep: async () => undefined, after: () => undefined, deadlineMs: Date.now() + 60_000 })
      .finally(() => deps.restore());
    const warned = deps.recorded.messages.map((x) => x.message);
    assert.ok(warned.includes("tournament.backstop_finalized") && warned.includes("tournament.backstop_cancelled"), "a Sentry warning when it acts");
    assert.ok(out.count >= 2 && (out.detail?.finalized ?? 0) >= 1 && (out.detail?.cancelled ?? 0) >= 1, JSON.stringify(out));

    const done = await w.tRow(overdue.slug);
    assert.equal(done.status, "COMPLETED");
    assert.ok(done.finalizedAt, "forced finalize");
    const cancelled = await w.tRow(stale.slug);
    assert.deepEqual([cancelled.status, cancelled.cancelledReason], ["CANCELLED", "stale"]);
    const untouched = await w.db.tournament.findUnique({ where: { id: legacyRow.id }, select: { status: true } });
    assert.equal(untouched?.status, "ACTIVE", "legacy tournaments are run by hand (D-E)");
    const removed = w.rec.pushes.slice(pushesBefore).flatMap((p) => (p.body.removed as { slug: string; reason: string }[] | undefined) ?? []);
    assert.ok(removed.some((x) => x.slug === overdue.slug && x.reason === "finalized"), "WS-7 told the socket the arena is gone");
    assert.ok(removed.some((x) => x.slug === stale.slug && x.reason === "cancelled"));
    const audits = await w.db.$queryRawUnsafe<{ action: string; actorKind: string }[]>(
      `SELECT action, "actorKind"::text AS "actorKind" FROM audit_logs WHERE "targetId" = ANY($1::text[]) AND action IN ('tournament.finalized', 'tournament.cancelled') ORDER BY action`,
      [overdue.slug, stale.slug],
    );
    assert.deepEqual(audits, [
      { action: "tournament.cancelled", actorKind: "SYSTEM" },
      { action: "tournament.finalized", actorKind: "SYSTEM" },
    ]);
  });
});
