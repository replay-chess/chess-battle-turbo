/**
 * The game screen's arena data on a real Postgres (phase-12 plan §5.5, §13 WP-F acceptance "the game-over values equal
 * the game_players row"; §4.8 "Review My Games"): arenas created by ADM-8b, joined through TOU-4a, started by the host
 * route, paired by INT-10, games played with legal moves and finished by P2's real finish statement with the P12
 * scoring clause (tests/api/tournaments-world.ts). Checked here:
 * - `GameState.tournament` of the snapshot (the RSC read and GET /api/games/[ref], response-validated against the
 *   contract): the arena place and totals while a game runs (0 points before the first scored game), this game's
 *   `game_players."tournamentPoints"`/`"tournamentFire"` and the rank once it has ended, nothing for spectators'
 *   points, and the statement count (one extra read on tournament games only; non-tournament snapshots are covered,
 *   unchanged, by P2's lib/games/games.int.test.ts);
 * - the archive's `?tournament=<slug>` filter over the same rows.
 * Skipped unless TEST_DATABASE_URL is set; loopback hosts only.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { GameSnapshot } from "@repo/contracts/http/games";
import { GameTournamentInfo } from "@repo/contracts/socket/game";
import { routeStatements } from "../helpers/query-counter";
import { TEST_URL, tournamentsWorld, type Handlers, type TournamentsWorld, type U } from "./tournaments-world";

describe("P12 game screen data (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: TournamentsWorld;
  let admin!: U;
  const m: U[] = [];
  let gameRoute!: Handlers;

  before(async () => {
    w = await tournamentsWorld();
    admin = await w.user("admin");
    for (let i = 0; i < 5; i += 1) m.push(await w.user("member", `Strip${i}`));
    gameRoute = (await import("@/app/api/games/[ref]/route")) as unknown as Handlers;
  });
  after(async () => {
    await w?.teardown();
  });

  const P = (slug: string) => ({ params: { slug } });

  async function arena(players: U[]) {
    const { slug } = await w.createTournament(admin);
    for (const u of players) await w.join(slug, u);
    const started = await w.call(w.routes.start, "POST", `/api/tournaments/${slug}/start`, admin, { body: {}, ...P(slug), now: Date.now() });
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    return slug;
  }

  async function pair(slug: string, white: U, black: U, tag: string): Promise<string> {
    const pr = await w.signed(w.routes.pairings, "POST", `/api/internal/tournaments/${slug}/pairings`, {
      v: 1,
      pairs: [{ whiteRef: white.ref, blackRef: black.ref, clientPairId: `gs-${w.run}-${tag}` }],
    }, P(slug));
    assert.equal(pr.res.status, 200, JSON.stringify(pr.json));
    const [res] = pr.json.data.results as { ok: boolean; game: { ref: string } }[];
    assert.ok(res?.ok, JSON.stringify(pr.json.data));
    return res!.game.ref;
  }

  async function snapshotOf(ref: string, who: U) {
    const r = await w.call(gameRoute, "GET", `/api/games/${ref}`, who, { params: { ref } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    return { snap: GameSnapshot.parse(r.json.data.snapshot), statements: routeStatements(r.recorded) };
  }

  async function gpRow(ref: string, who: U) {
    const rows = await w.db.$queryRawUnsafe<{ points: number | null; fire: boolean; tournamentId: bigint | null }[]>(
      `SELECT gp."tournamentPoints"::int AS points, gp."tournamentFire" AS fire, gp."tournamentId"
         FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE g."referenceId" = $1 AND gp."userId" = $2`,
      ref,
      who.id,
    );
    return rows[0]!;
  }

  async function rankOf(slug: string, who: U): Promise<number> {
    const rows = await w.db.$queryRawUnsafe<{ ref: string }[]>(
      `SELECT u."referenceId" AS ref FROM tournament_participants p JOIN users u ON u.id = p."userId" JOIN tournaments t ON t.id = p."tournamentId"
        WHERE t.slug = $1 AND p."withdrawnAt" IS NULL ORDER BY p.score DESC, p."gamesPlayed", p."joinOrder"`,
      slug,
    );
    return rows.findIndex((r) => r.ref === who.ref) + 1;
  }

  it("the snapshot's arena block: totals while playing, this game's game_players values once ended, spectators without points", async () => {
    const slug = await arena(m.slice(0, 4));
    const t = await w.tRow(slug);
    const g1 = await pair(slug, m[0]!, m[1]!, "1");
    const g2 = await pair(slug, m[2]!, m[3]!, "2");

    // Before anyone has scored: every player has a place (the join order breaks the 0-point tie) and 0 points.
    const first = await snapshotOf(g1, m[0]!);
    const b0 = GameTournamentInfo.parse(first.snap.tournament);
    assert.deepEqual(b0, {
      slug,
      name: t.name,
      endsAt: new Date(t.endsAt).getTime(),
      arenaClosed: false,
      place: await rankOf(slug, m[0]!),
      of: 4,
      points: 0,
      fire: false,
    });
    assert.equal(first.statements, 2, "the game row and ONE arena read (tournament games only; the viewer comes from the harness)");
    // The header names the arena's position (verify-1 UI finding 15).
    const label = (await w.db.$queryRawUnsafe<{ label: string }[]>(
      `SELECT tp.label FROM tournament_positions tp JOIN games g ON g."tournamentId" = tp."tournamentId" AND g."tournamentPositionOrder" = tp."order" WHERE g."referenceId" = $1`,
      g1,
    ))[0]!.label;
    assert.ok(label.trim().length > 0);
    assert.equal(first.snap.header.left, label.trim().slice(0, 80));

    // m0 beats m1; m2 and m3 draw after 24 plies (a scored draw: 1 point each).
    await w.playAndFinish(g1, "w");
    await w.playAndFinish(g2, "draw", 24);

    // Ended: the card's values are this game's game_players row and the rank after it.
    for (const [ref, who] of [
      [g1, m[0]!],
      [g1, m[1]!],
      [g2, m[2]!],
      [g2, m[3]!],
    ] as const) {
      const { snap } = await snapshotOf(ref, who);
      const block = GameTournamentInfo.parse(snap.tournament);
      const gp = await gpRow(ref, who);
      assert.equal(gp.tournamentId, BigInt(t.id), "game_players carries the arena");
      assert.equal(block.points, gp.points, `${who.name}: points = game_players.tournamentPoints`);
      assert.equal(block.fire, gp.fire, `${who.name}: fire = game_players.tournamentFire`);
      assert.equal(block.place, await rankOf(slug, who), `${who.name}: place = the rank window`);
      assert.equal(block.of, 4);
    }
    assert.deepEqual([(await gpRow(g1, m[0]!)).points, (await gpRow(g1, m[1]!)).points, (await gpRow(g2, m[2]!)).points], [2, 0, 1]);

    // A second game for m0 while it runs: the arena totals (2 points, 1st of 4).
    const g3 = await pair(slug, m[0]!, m[2]!, "3");
    const playing = GameTournamentInfo.parse((await snapshotOf(g3, m[0]!)).snap.tournament);
    assert.deepEqual([playing.place, playing.points, playing.fire, playing.of], [1, 2, false, 4]);
    const p2 = GameTournamentInfo.parse((await snapshotOf(g3, m[2]!)).snap.tournament);
    assert.deepEqual([p2.place, p2.points], [await rankOf(slug, m[2]!), 1]);

    // A member who is not in this game watches it: the block without place and points.
    const watching = await snapshotOf(g3, m[4]!);
    assert.equal(watching.snap.you.role, "spectator");
    const sb = GameTournamentInfo.parse(watching.snap.tournament);
    assert.deepEqual([sb.place, sb.points, sb.fire, sb.slug], [null, null, false, slug]);

    // Wins on fire: m0 beats m2, then m1 → the third win is doubled (+4) and the row says so.
    await w.playAndFinish(g3, "w");
    const g4 = await pair(slug, m[0]!, m[1]!, "4");
    await w.playAndFinish(g4, "w");
    const fired = await gpRow(g4, m[0]!);
    assert.deepEqual([fired.points, fired.fire], [4, true]);
    const card = GameTournamentInfo.parse((await snapshotOf(g4, m[0]!)).snap.tournament);
    assert.deepEqual([card.points, card.fire, card.place], [4, true, 1]);
  });

  it("an early draw scores 0 and the snapshot says so", async () => {
    const slug = await arena([m[1]!, m[3]!]);
    const g = await pair(slug, m[1]!, m[3]!, "e");
    await w.playAndFinish(g, "draw", 10);
    const gp = await gpRow(g, m[1]!);
    assert.equal(gp.points, 0, "a draw before ply 20 scores nothing");
    const block = GameTournamentInfo.parse((await snapshotOf(g, m[1]!)).snap.tournament);
    assert.equal(block.points, 0);
  });

  it("the archive's ?tournament=<slug> keeps one arena's games", async () => {
    const { listMyGames, parseGamesFilter } = await import("@/lib/services/analysis/archive");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const slugA = await arena([m[0]!, m[4]!]);
    const a = await pair(slugA, m[0]!, m[4]!, "aa");
    await w.playAndFinish(a, "b");
    const slugB = await arena([m[0]!, m[4]!]);
    const b = await pair(slugB, m[4]!, m[0]!, "bb");
    await w.playAndFinish(b, "draw", 30);

    const viewer = { id: m[0]!.id, user: { timeZone: "UTC" } };
    const list = (sp: Record<string, string>) =>
      listMyGames(rawDb(w.db), viewer, { filter: parseGamesFilter(sp), cursor: null, limit: 30 }, Date.now());
    const onlyA = await list({ tournament: slugA });
    assert.deepEqual(onlyA.rows.map((r) => r.ref), [a]);
    assert.equal(onlyA.meta.filteredTotal, 1);
    const onlyB = await list({ tournament: slugB, result: "draw" });
    assert.deepEqual(onlyB.rows.map((r) => r.ref), [b]);
    const all = await list({});
    assert.ok(all.rows.some((r) => r.ref === a) && all.rows.some((r) => r.ref === b));
    assert.ok((all.meta.filteredTotal ?? 0) > 1);
    const unknown = await list({ tournament: "no-such-arena-zzz" });
    assert.deepEqual([unknown.rows.length, unknown.meta.filteredTotal], [0, 0]);
  });
});
