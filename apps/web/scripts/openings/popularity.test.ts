// J8 popularity (phase-08 plan D8-19, 6.4 J8): the count over a 200-game CC0 sample of real Lichess games
// (__fixtures__/lichess-cc0-sample-200.pgn, provenance in its % header), the header filters at their bounds, the PGN
// reader, the converters, the committed popularity file, and the apply plan.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ATTRIBUTION,
  FILTERS,
  POPULARITY_DIR,
  buildPopularityFile,
  cellLineToPgn,
  countPopularity,
  dominantMonth,
  gameEpds,
  movetextSans,
  newestPopularityFile,
  parsePopularityArgs,
  planPopularity,
  poolGameToPgn,
  readOpeningLines,
  readPgnGames,
  readPopularityFile,
  rejectByHeaders,
  timeControlOf,
  type PgnGame,
  type PopularityRow,
} from "./popularity";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.join(HERE, "__fixtures__/lichess-cc0-sample-200.pgn");
const POOL = path.resolve(HERE, "../../../../packages/chess-fixtures/import/source/cc0-pool.json");

async function collect(lines: Iterable<string>): Promise<PgnGame[]> {
  const out: PgnGame[] = [];
  for await (const g of readPgnGames(lines)) out.push(g);
  return out;
}

const sampleLines = () => readFileSync(SAMPLE, "utf8").split("\n");
const lines = readOpeningLines();
const targets = new Set(lines.flatMap((l) => (l.epd ? [l.epd] : [])));
const epdOfLine = (name: string, eco: string) => lines.find((l) => l.name === name && l.eco === eco)!.epd!;

describe("J8 popularity: header filters", () => {
  const ok = { Event: "Rated Blitz game", WhiteElo: "1600", BlackElo: "2200", TimeControl: "180+0" };
  it("keeps rated blitz/rapid at 1600–2200 inclusive, base ≥ 180 s", () => {
    assert.equal(rejectByHeaders(ok), null);
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "600+5" }), null, "rapid");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "900+10" }), null, "rapid (est 1300)");
  });
  it("rejects each rule at its bound", () => {
    assert.equal(rejectByHeaders({ ...ok, WhiteElo: "1599" }), "rating");
    assert.equal(rejectByHeaders({ ...ok, BlackElo: "2201" }), "rating");
    assert.equal(rejectByHeaders({ ...ok, WhiteElo: "?" }), "rating");
    assert.equal(rejectByHeaders({ Event: ok.Event, BlackElo: ok.BlackElo, TimeControl: ok.TimeControl }), "rating", "no WhiteElo");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "120+1" }), "speed", "bullet");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "60+3" }), "speed", "est 180 but base < 180");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "1800+0" }), "speed", "classical");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "-" }), "speed", "correspondence");
    assert.equal(rejectByHeaders({ ...ok, TimeControl: "garbage" }), "speed");
    assert.equal(rejectByHeaders({ ...ok, Event: "Casual Blitz game" }), "unrated");
    assert.equal(rejectByHeaders({ ...ok, Variant: "Chess960" }), "variant");
    assert.equal(rejectByHeaders({ ...ok, SetUp: "1", FEN: "8/8/8/8/8/8/8/K6k w - - 0 1" }), "setup");
  });
  it("classifies time controls the way Lichess does (base + 40 × increment)", () => {
    assert.deepEqual(timeControlOf("300+3"), { base: 300, increment: 3, speed: "blitz" });
    assert.equal(timeControlOf("180+0")!.speed, "blitz");
    assert.equal(timeControlOf("480+0")!.speed, "rapid");
    assert.equal(timeControlOf("1500+0")!.speed, "classical");
    assert.equal(timeControlOf("15+0")!.speed, "ultraBullet");
    assert.equal(timeControlOf("-")!.speed, "correspondence");
    assert.equal(timeControlOf(undefined), null);
  });
});

describe("J8 popularity: PGN reading", () => {
  it("reads every game of the sample, skipping the % provenance lines", async () => {
    const games = await collect(sampleLines());
    assert.equal(games.length, 200);
    assert.ok(games.every((g) => g.movetext.length > 0));
    assert.equal(games[0]!.headers.Site, "https://lichess.org/game/KP9iT7Ky");
  });
  it("strips comments, variations, NAGs, move numbers, annotations and the result", () => {
    const text = "1. e4 { [%eval 0.2] [%clk 0:05:00] } 1... c5 $1 2. Nf3!? (2. c3 d5 (2... Nf6) 3. exd5) 2... d6?! 3.d4 cxd4 1-0";
    assert.deepEqual(movetextSans(text), ["e4", "c5", "Nf3", "d6", "d4", "cxd4"]);
    assert.deepEqual(movetextSans(text, 3), ["e4", "c5", "Nf3"]);
  });
  it("handles multi-line movetext, ; comments, a brace comment over lines and a game without headers at the end", async () => {
    const games = await collect([
      '[Event "Rated Blitz game"]',
      '[White "A \\"quoted\\" name"]',
      "",
      "1. d4 d5 ; rest of line ignored",
      "2. c4 { a comment",
      "over two lines } 2... e6 *",
      "",
      "1. e4 e5 *",
    ]);
    assert.equal(games.length, 2);
    assert.equal(games[0]!.headers.White, 'A "quoted" name');
    assert.deepEqual(movetextSans(games[0]!.movetext), ["d4", "d5", "c4", "e6"]);
    assert.deepEqual(movetextSans(games[1]!.movetext), ["e4", "e5"]);
  });
});

describe("J8 popularity: counting", () => {
  it("each EPD counts once per game, and only within the first 24 plies", () => {
    const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6"];
    const epds = gameEpds(shuffle)!;
    assert.equal(epds.length, 4, "the repeated positions count once");
    const long = movetextSans("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1");
    assert.equal(long.length, 25);
    assert.equal(gameEpds(long)!.length, 24);
    assert.equal(gameEpds(["e4", "e5", "Ke3"]), null, "an illegal move drops the game");
  });
  it("a transposition reaches the line's EPD by another move order", async () => {
    const qgd = epdOfLine("Queen's Gambit Declined", "D30");
    const games: PgnGame[] = [
      { headers: { Event: "Rated Rapid game", WhiteElo: "1800", BlackElo: "1800", TimeControl: "600+0" }, movetext: "1. d4 d5 2. c4 e6" },
      { headers: { Event: "Rated Rapid game", WhiteElo: "1800", BlackElo: "1800", TimeControl: "600+0" }, movetext: "1. c4 e6 2. d4 d5" },
      { headers: { Event: "Rated Rapid game", WhiteElo: "1500", BlackElo: "1800", TimeControl: "600+0" }, movetext: "1. d4 d5 2. c4 e6" },
    ];
    const r = await countPopularity(games, targets);
    assert.equal(r.counts.get(qgd), 2);
    assert.equal(r.rejected.rating, 1);
  });
  it("the 200-game sample: 86 counted (103 rating, 11 speed), 1. e4 and 1. d4 counted once per game", async () => {
    const games = await collect(sampleLines());
    const r = await countPopularity(games, targets);
    assert.equal(r.read, 200);
    assert.deepEqual(r.rejected, { unrated: 0, variant: 0, setup: 0, rating: 103, speed: 11, moves: 0 });
    assert.equal(r.counted, 86);
    // An independent tally: kept games by first move.
    const kept = games.filter((g) => rejectByHeaders(g.headers) === null);
    const first = (san: string) => kept.filter((g) => movetextSans(g.movetext, 1)[0] === san).length;
    assert.equal(r.counts.get(epdOfLine("King's Pawn Game", "B00")), first("e4"));
    assert.equal(r.counts.get(epdOfLine("Queen's Pawn Game", "A40")), first("d4"));
    assert.equal(first("e4"), 48);
    assert.equal(dominantMonth(r.months), "2026-10");
    // Every counted EPD is a target and no count exceeds the games counted.
    for (const [e, c] of r.counts) assert.ok(targets.has(e) && c > 0 && c <= r.counted);
  });
  it("--max-games stops the read once that many games are counted", async () => {
    const r = await countPopularity(await collect(sampleLines()), targets, { maxGames: 10 });
    assert.equal(r.counted, 10);
    assert.equal(r.capped, true);
  });
  it("the file is deterministic and states what it was counted from", async () => {
    const r = await countPopularity(await collect(sampleLines()), targets);
    const a = buildPopularityFile(r, lines, { kind: "stratified-sample", month: "2026-10", source: "fixture", maxGames: null });
    const b = buildPopularityFile(r, lines, { kind: "stratified-sample", month: "2026-10", source: "fixture", maxGames: null });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.match(a.$comment, /Stratified CC0 sample, not the full monthly dump/);
    assert.deepEqual(Object.keys(a.counts), [...Object.keys(a.counts)].sort());
    assert.equal(a.top[0]!.name, "King's Pawn Game");
    assert.equal(a.attribution, ATTRIBUTION);
  });
});

describe("J8 popularity: converters", () => {
  it("a sample cell line converts to PGN that reads back to the same headers and moves", async () => {
    const [g] = await collect(sampleLines());
    const line = JSON.stringify({ key: "600:BLITZ", offers: 1, closedAt: 1, items: [{ id: "x", tc: "BLITZ", headers: g!.headers, movetext: g!.movetext }] });
    const [pgn] = cellLineToPgn(line);
    const [back] = await collect(pgn!.split("\n"));
    assert.deepEqual(back!.headers, g!.headers);
    assert.deepEqual(movetextSans(back!.movetext), movetextSans(g!.movetext));
  });
  it("a cc0-pool game keeps its moves and clock; with no ratings in the pool it is rejected by the rating filter", async () => {
    const pool = JSON.parse(readFileSync(POOL, "utf8")) as { games: Parameters<typeof poolGameToPgn>[0][] };
    const src = pool.games[0]!;
    const [g] = await collect(poolGameToPgn(src).split("\n"));
    assert.deepEqual(movetextSans(g!.movetext), src.moves.trim().split(/\s+/));
    assert.equal(g!.headers.TimeControl, `${src.clock!.initial}+${src.clock!.increment}`);
    assert.equal(g!.headers.WhiteElo, undefined);
    assert.equal(rejectByHeaders(g!.headers), "rating");
  });
});

describe("J8 popularity: the committed file", () => {
  const file = readPopularityFile(newestPopularityFile());
  it("is the October 2026 stratified CC0 sample, with its header saying so", () => {
    assert.equal(path.basename(newestPopularityFile()), "popularity.2026-10.json");
    assert.equal(file.kind, "stratified-sample");
    assert.match(file.$comment, /Stratified CC0 sample, not the full monthly dump/);
    assert.deepEqual(file.filters, { minElo: FILTERS.minElo, maxElo: FILTERS.maxElo, speeds: ["blitz", "rapid"], minBaseSeconds: 180, plies: 24 });
    assert.ok(file.games.counted > 10_000, `counted ${file.games.counted}`);
  });
  it("every count is the final EPD of an opening line in public/openings", () => {
    for (const e of Object.keys(file.counts)) assert.ok(targets.has(e), e);
    assert.equal(file.lines.total, lines.length);
    assert.equal(file.lines.epdsReached, Object.keys(file.counts).length);
  });
  it("lives in content/openings", () => assert.ok(newestPopularityFile().startsWith(POPULARITY_DIR)));
});

describe("J8 popularity: apply plan", () => {
  const row = (p: Partial<PopularityRow>): PopularityRow => ({
    id: 1n, slug: "x", eco: "C50", name: "X", epd: "e", popularity: 0, isMainline: true, isActive: true, moveCount: 4, ...p,
  });
  const file = { counts: { a: 5, b: 2 }, filters: { minElo: 1600, maxElo: 2200, speeds: ["blitz", "rapid"], minBaseSeconds: 180, plies: 24 } };
  it("writes only differing rows; applying the result again changes nothing", () => {
    const rows = [row({ id: 1n, epd: "a" }), row({ id: 2n, epd: "b", popularity: 2 }), row({ id: 3n, epd: "c", popularity: 7 }), row({ id: 4n, epd: null })];
    const p = planPopularity(rows, file);
    assert.deepEqual(p.updates.map((u) => [u.id, u.popularity]), [[1n, 5], [3n, 0]]);
    assert.equal(p.unchanged, 1);
    assert.equal(p.noEpd.length, 1);
    const after = rows.map((r) => ({ ...r, popularity: p.updates.find((u) => u.id === r.id)?.popularity ?? r.popularity }));
    assert.equal(planPopularity(after, file).updates.length, 0);
  });
  it("reports every active mainline left at 0, with the reason", () => {
    const p = planPopularity(
      [row({ id: 1n, epd: "z" }), row({ id: 2n, epd: "y", moveCount: 26 }), row({ id: 3n, epd: "z", isMainline: false }), row({ id: 4n, epd: "z", isActive: false })],
      file,
    );
    assert.deepEqual(p.zeroMainlines.map((z) => z.reason), ["not_reached_in_sample", "beyond_ply_window"]);
  });
});

describe("J8 popularity: CLI", () => {
  it("parses the plan's dump command and refuses mixed modes and unknown flags", () => {
    const c = parsePopularityArgs(["--stdin", "--max-games", "3000000", "--kind=monthly-dump", "--source=x"]);
    assert.equal(c.mode, "count");
    assert.equal(c.maxGames, 3_000_000);
    assert.equal(c.kind, "monthly-dump");
    assert.deepEqual(parsePopularityArgs(["--to-pgn=a.jsonl", "--to-pgn", "b.json"]).toPgn, ["a.jsonl", "b.json"]);
    assert.equal(parsePopularityArgs([]).mode, "apply");
    assert.equal(parsePopularityArgs([]).apply, false);
    assert.throws(() => parsePopularityArgs(["--stdin", "--apply"]), /choose one mode/);
    assert.throws(() => parsePopularityArgs(["--bogus"]), /unknown argument/);
    assert.throws(() => parsePopularityArgs(["--stdin", "--max-games=0"]), /positive integer/);
  });
});
