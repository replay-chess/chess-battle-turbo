// The synthetic old database's generator (pure parts; P13-D2). The database build itself runs in
// launch-tools.int.test.ts and in the local rehearsal; here: determinism, the real order of magnitude, the constraints
// of the 17-migration schema, the §12.4 legacy shapes (checked with P2's own play-columns rules), no real person's data.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { endMethodOf, replayHistory } from "../backfill-play-columns";
import {
  buildDataset,
  cellText,
  cuidLike,
  datasetCounts,
  datasetDigest,
  INSERT_ORDER,
  loadOpenings,
  loadSourceGames,
  parseArgs,
  parsePgnGames,
  rng,
  STANDARD_FEN,
  SYNTHETIC_PRODUCTS,
  type Dataset,
  type OpeningRow,
  type Row,
  type SourceGame,
} from "./synthetic-old-db";

const ANCHOR = new Date("2026-12-16T00:00:00.000Z");
let openings: OpeningRow[];
let games: SourceGame[];
let ds: Dataset;

before(() => {
  openings = loadOpenings();
  games = loadSourceGames();
  ds = buildDataset({ seed: 13, anchor: ANCHOR }, { openings, games });
});

const ids = (xs: Row[]) => new Set(xs.map((x) => Number(x.id)));

describe("synthetic-old-db sources", () => {
  it("parses the repo's real games and the full opening catalogue", () => {
    assert.equal(openings.length, 3641, "the TSVs hold 3,641 openings");
    assert.ok(games.length >= 250, `real games available (${games.length})`);
    assert.ok(games.some((g) => g.method === "checkmate"));
    assert.ok(games.some((g) => g.source.startsWith("threefold")));
    assert.ok(games.some((g) => g.source.startsWith("fifty-move") && g.startFen !== STANDARD_FEN));
  });

  it("parsePgnGames keeps comments-and-clock PGNs and derives the legacy method", () => {
    const pgn = `[Event "x"]\n[Result "1-0"]\n[Termination "Normal"]\n\n1. e4 { [%clk 0:05:00] } 1... f6 2. d4 g5 3. Qh5# 1-0\n`;
    const [g] = parsePgnGames(pgn, "t");
    assert.equal(g!.moves.length, 5);
    assert.equal(g!.method, "checkmate");
    assert.deepEqual(g!.moves[0], { from: "e2", to: "e4", san: "e4" });
    assert.equal(parsePgnGames("not a pgn", "t").length, 0);
  });
});

describe("synthetic-old-db dataset", () => {
  it("has the real order of magnitude (CLAUDE.md: 104 users, 378 games, 3,641 openings, 51 legends, 18 tournaments)", () => {
    const c = datasetCounts(ds);
    assert.equal(c.users, 104);
    assert.equal(c.games, 378);
    assert.equal(c.openings, 3641);
    assert.equal(c.legends, 51);
    assert.equal(c.tournaments, 18);
    assert.ok(c.chess_positions! >= 100 && c.chess_com_profiles! >= 30 && c.tournament_participants! > 18);
  });

  it("is deterministic per seed and anchor, and another seed gives other rows", () => {
    const again = buildDataset({ seed: 13, anchor: ANCHOR }, { openings, games });
    assert.equal(datasetDigest(again), datasetDigest(ds));
    assert.notEqual(datasetDigest(buildDataset({ seed: 14, anchor: ANCHOR }, { openings, games })), datasetDigest(ds));
    assert.deepEqual([rng(7)(), rng(7)()], [rng(7)(), rng(7)()]);
    assert.match(cuidLike(rng(1)), /^c[0-9a-z]{24}$/);
  });

  it("respects the unique indexes of migration 17 (case-sensitive e-mail, code, googleId, referenceIds, handle, fen)", () => {
    const uniq = (xs: Row[], k: string) => new Set(xs.map((x) => String(x[k]))).size === xs.length;
    for (const k of ["email", "code", "googleId", "referenceId"]) assert.ok(uniq(ds.users, k), `users.${k}`);
    assert.ok(uniq(ds.chess_com_profiles, "chessComHandle"));
    assert.ok(uniq(ds.chess_com_profiles, "userId"));
    assert.ok(uniq(ds.chess_positions, "fen"));
    assert.ok(uniq(ds.legends, "name"));
    assert.ok(uniq(ds.user_stats, "userId"));
    for (const t of INSERT_ORDER) assert.ok(uniq(ds[t] as Row[], "id") && uniq(ds[t] as Row[], "referenceId"), `${t} ids`);
    const subs = ds.users.filter((u) => u.subscriptionId !== null);
    assert.ok(uniq(subs, "subscriptionId"));
    const customers = ds.oldCustomers.map((c) => c.customer);
    assert.equal(new Set(customers).size, customers.length, "old provider customer ids are unique");
    assert.equal(new Set(ds.oldCustomers.map((c) => c.id)).size, ds.oldCustomers.length, "one old customer id per user");
    const tp = new Set(ds.tournament_participants.map((p) => `${p.tournamentId}:${p.userId}`));
    assert.equal(tp.size, ds.tournament_participants.length, "one participant row per (tournament, user)");
  });

  it("every FK the old schema enforces holds; the orphans are only where it has no FK", () => {
    const users = ids(ds.users);
    const legends = ids(ds.legends);
    const positions = ids(ds.chess_positions);
    const tournaments = ids(ds.tournaments);
    const openingIds = ids(ds.openings);
    for (const g of ds.games) {
      assert.ok(users.has(Number(g.creatorId)) && (g.opponentId === null || users.has(Number(g.opponentId))) && (g.winnerId === null || users.has(Number(g.winnerId))));
      assert.ok(g.tournamentId === null || tournaments.has(Number(g.tournamentId)));
      assert.ok(g.openingId === null || openingIds.has(Number(g.openingId)));
    }
    for (const p of ds.chess_positions) assert.ok((p.whitePlayerId === null || legends.has(Number(p.whitePlayerId))) && (p.blackPlayerId === null || legends.has(Number(p.blackPlayerId))));
    for (const t of ds.tournament_participants) assert.ok(tournaments.has(Number(t.tournamentId)) && users.has(Number(t.userId)));
    for (const x of [...ds.user_stats, ...ds.chess_com_profiles, ...ds.matchmaking_queue]) assert.ok(users.has(Number(x.userId)));
    const orphanPositions = ds.games.filter((g) => g.chessPositionId !== null && !positions.has(Number(g.chessPositionId)));
    assert.equal(orphanPositions.length, 2, "games.chessPositionId has no FK at migration 17: two orphans on purpose");
    for (const [t, v] of Object.entries(ds.sequences)) assert.ok(v >= Math.max(0, ...(ds[t as keyof Dataset] as Row[]).map((r) => Number(r.id))), `sequence ${t} ≥ max(id)`);
  });

  it("holds no real person's data: generated e-mails on the reserved .invalid TLD, the system users' seed addresses", () => {
    for (const u of ds.users) {
      if (u.code === "CHESS_BOT_001" || u.code === "DEMO_PLAYER_001") assert.match(String(u.email), /@replaychess\.local$/);
      else assert.match(String(u.email), /@test\.invalid$/i);
    }
    const lower = ds.users.map((u) => String(u.email).toLowerCase());
    assert.equal(new Set(lower).size, lower.length - 1, "exactly one case-only duplicate e-mail");
    const handles = ds.chess_com_profiles.map((p) => String(p.chessComHandle).toLowerCase());
    assert.equal(new Set(handles).size, handles.length - 1, "exactly one case-only duplicate handle");
    assert.ok(ds.chess_com_profiles.some((p) => !/^[A-Za-z0-9_-]{3,25}$/.test(String(p.chessComHandle))), "an invalid handle");
  });

  it("carries the users and subscriptions the launch steps need", () => {
    const roles = ds.users.filter((u) => u.role === "ADMIN").length;
    assert.equal(roles, 3);
    assert.equal(ds.users.filter((u) => ["CHESS_BOT_001", "DEMO_PLAYER_001"].includes(String(u.code))).length, 2);
    assert.ok(ds.users.some((u) => u.subscriptionProductId === SYNTHETIC_PRODUCTS.yearly), "yearly subscribers");
    assert.ok(ds.users.some((u) => u.trialStartedAt !== null && (u.trialEndsAt as Date) > ANCHOR), "an active trial");
    assert.ok(ds.users.some((u) => u.subscriptionStatus === "active" && u.cancelAtPeriodEnd === true), "a scheduled cancellation");
    assert.ok(ds.users.some((u) => u.subscriptionStatus === "past_due"), "a grace state");
    // The provider view holds every live subscription; the ended ones are gone there.
    assert.equal(ds.provider.length + (ds.shapes.ended_at_provider ?? 0), ds.users.filter((u) => u.subscriptionId !== null).length);
    assert.equal(ds.shapes.ended_at_provider, 3);
    assert.equal(ds.shapes.provider_differences, 2);
    const refs = new Set(ds.users.map((u) => u.referenceId));
    for (const p of ds.provider) assert.ok(refs.has(p.customerRef), "the provider customer is the member (external id = referenceId)");
    assert.ok(ds.provider.some((p) => p.state === "trialing") && ds.provider.some((p) => p.state === "past_due"));
  });

  it("reproduces the §12.4 legacy shapes, judged by P2's own play-columns rules", () => {
    const completed = ds.games.filter((g) => g.status === "COMPLETED");
    const data = (g: Row) => g.gameData as Record<string, unknown> | null;
    // DB-03: a lost final mating move is restored by the replay.
    const lostMate = completed.filter((g) => data(g)?.method === "checkmate" && replayHistory(String(g.startingFen), data(g)!).mateFixed);
    assert.equal(lostMate.length, ds.shapes.missing_mate, "every lost mating move is restored, and only those");
    for (const g of lostMate) assert.equal(replayHistory(String(g.startingFen), data(g)!).chess.isCheckmate(), true);
    // draw_agreement that is really threefold / fifty-move is relabelled.
    const relabelled = completed.map((g) => (data(g)?.method === "draw_agreement" ? endMethodOf("draw_agreement", replayHistory(String(g.startingFen), data(g)!)) : null));
    assert.ok(relabelled.includes("THREEFOLD") && relabelled.includes("FIFTY_MOVE"));
    // truncated histories (an illegal entry, a junk entry) stop the replay.
    assert.ok(completed.filter((g) => data(g) && replayHistory(String(g.startingFen), data(g)!).truncated).length >= 4);
    // every other history replays legally from its starting position, in all three entry formats.
    const clean = completed.filter((g) => data(g) && !replayHistory(String(g.startingFen), data(g)!).truncated);
    assert.ok(clean.length > 300);
    assert.ok(ds.shapes.uci_string_histories! > 0 && ds.shapes.san_string_histories! > 0);
    assert.ok(ds.shapes.colour_unknown === 5 && ds.shapes.empty_history === 2 && ds.shapes.null_game_data === 1);
    assert.equal(completed.filter((g) => g.gameData === null).length, 1);
    assert.ok(ds.games.some((g) => g.status === "IN_PROGRESS") && ds.games.some((g) => g.status === "WAITING_FOR_OPPONENT"));
    assert.ok(completed.some((g) => (data(g) as { traceContext?: unknown } | null)?.traceContext));
    // legend positions and opening starts replay from their non-standard FEN.
    assert.ok(completed.some((g) => g.chessPositionId !== null && g.startingFen !== STANDARD_FEN));
    assert.ok(completed.some((g) => g.openingId !== null && g.startingFen !== STANDARD_FEN));
  });

  it("cellText renders what Postgres casts back (timestamps without zone, JSON as text)", () => {
    assert.equal(cellText(new Date("2026-01-02T03:04:05.678Z")), "2026-01-02 03:04:05.678");
    assert.equal(cellText({ a: [1] }), '{"a":[1]}');
    assert.equal(cellText(null), null);
    assert.equal(cellText(false), "false");
  });

  it("parseArgs: dry run by default, a fixed anchor and seed", () => {
    const a = parseArgs([], new Date("2026-12-16T18:00:00Z"));
    assert.equal(a.apply, false);
    assert.equal(a.anchor.toISOString(), "2026-12-16T00:00:00.000Z");
    const b = parseArgs(["--apply", "--seed", "9", "--anchor", "2026-01-31"]);
    assert.equal(b.apply, true);
    assert.equal(b.seed, 9);
    assert.throws(() => parseArgs(["--anchor", "31/01/2026"]), /yyyy-mm-dd/);
    assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  });
});
