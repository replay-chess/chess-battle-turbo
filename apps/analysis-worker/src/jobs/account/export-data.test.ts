// The export's pure parts (phase-10 plan §8.13): PGN Site tags and rebuilds, the streamed JSON arrays, and the row
// mappers that keep engine arrays, tokens and provider data out of the archive. The archive itself is proven on
// Postgres rows in export-build.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { EXPORT_ENTRIES } from "@repo/contracts/http/account";
import { attemptOf, exportPgnOf, jsonArrayEntry, mistakeOf, readmeText, rebuildPgn, reviewOf, threadOf, withSiteTag, type GameExportRow } from "./export-data";
import { EXPORT_COPY, exportKey, exportNotification, expiresOnText } from "./export-build";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const row = (o: Partial<GameExportRow> = {}): GameExportRow => ({
  id: "1",
  ref: "cgame0000000000000000001",
  pgn: null,
  moves: "e2e4 e7e5 g1f3 b8c6 f1b5",
  startingFen: START,
  mode: "ONLINE",
  source: "REPLAY",
  whiteName: 'Ann "the rook"',
  blackName: "Ben",
  whiteRating: 1510,
  blackRating: null,
  outcome: "WHITE",
  endMethod: "RESIGN",
  startedAt: "2026-11-30T10:00:00.000Z",
  initialTimeSeconds: 300,
  incrementSeconds: 3,
  ecoCode: "C60",
  openingName: "Ruy Lopez",
  externalUrl: null,
  ...o,
});

async function collect(g: AsyncGenerator<string>): Promise<string> {
  let s = "";
  for await (const c of g) s += c;
  return s;
}

describe("export PGN", () => {
  it("rebuilds a game from its UCI moves with the review Site, reader-safe tags and the result", () => {
    const pgn = rebuildPgn(row(), "https://x.test/review/cgame0000000000000000001")!;
    assert.match(pgn, /\[Site "https:\/\/x\.test\/review\/cgame0000000000000000001"\]/);
    assert.match(pgn, /\[White "Ann 'the rook'"\]/);
    assert.match(pgn, /\[TimeControl "300\+3"\]/);
    assert.match(pgn, /\[WhiteElo "1510"\]/);
    assert.doesNotMatch(pgn, /BlackElo/);
    assert.match(pgn, /5\. Bb5|3\. Bb5/);
    assert.match(pgn.trim(), / 1-0$/);
    const c = new Chess();
    c.loadPgn(pgn);
    assert.equal(c.history().length, 5);
  });

  it("keeps a custom start (SetUp/FEN) and answers null for moves that do not replay", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const pgn = rebuildPgn(row({ startingFen: fen, moves: "f1b5", outcome: null }), "s")!;
    assert.match(pgn, /\[FEN "r1bqkbnr/);
    assert.match(pgn.trim(), /\*$/);
    assert.equal(rebuildPgn(row({ moves: "e2e5" }), "s"), null);
    const fallback = exportPgnOf(row({ moves: "e2e5" }), "https://x.test");
    assert.match(fallback, /could not be rebuilt/);
    assert.ok(fallback.endsWith("*\n"));
  });

  it("rewrites a stored PGN's Site to the review page and keeps the provider's as Source", () => {
    const stored = '[Event "Live Chess"]\n[Site "Chess.com"]\n[White "a"]\n[Black "b"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
    const out = exportPgnOf(row({ pgn: stored }), "https://x.test");
    assert.match(out, /\[Site "https:\/\/x\.test\/review\/cgame0000000000000000001"\]\n\[Source "Chess\.com"\]/);
    assert.equal(out.match(/\[Site /g)?.length, 1);
    assert.match(withSiteTag("1. e4 *", "s"), /^\[Site "s"\]\n\n1\. e4 \*$/);
    assert.match(withSiteTag('[Event "e"]\n\n1. e4 *', "s"), /^\[Site "s"\]\n\[Event "e"\]/);
  });
});

describe("export JSON entries", () => {
  it("streams a valid document page by page, empty arrays included", async () => {
    async function* pages() {
      yield [{ a: 1 }, { a: 2 }];
      yield [];
      yield [{ a: 3 }];
    }
    const text = await collect(jsonArrayEntry("items", "2026-12-02T00:00:00.000Z", pages()));
    assert.deepEqual(JSON.parse(text), { exportVersion: 1, generatedAt: "2026-12-02T00:00:00.000Z", items: [{ a: 1 }, { a: 2 }, { a: 3 }] });
    async function* none() {}
    assert.deepEqual(JSON.parse(await collect(jsonArrayEntry("items", "t", none()))).items, []);
  });

  it("reviews keep the moments' judgement and moves but no engine line, accept list or plan feedback", () => {
    const r = reviewOf({
      id: "1",
      ref: "cg",
      color: "b",
      accuracy: 81.237,
      phaseAccuracy: [90.04, 75.55, 0],
      headline: "Missed Rxf5",
      content: {
        summary: [{ t: "A sharp game.", v: true }],
        phaseLine: "Opening equal",
        moments: [{ ply: 12, judgement: 12, bestUci: "f1f5", playedUci: "a2a3", pv: "f1f5 g6f5", accept: ["f1f5"], plan: { attack: "x" }, why: [{ t: "It hangs.", v: true }] }],
      },
    }) as Record<string, unknown>;
    assert.deepEqual(r, {
      game: "cg",
      color: "black",
      accuracy: 81.2,
      phaseAccuracy: [90, 75.6, 0],
      headline: "Missed Rxf5",
      phases: "Opening equal",
      summary: ["A sharp game."],
      moments: [{ ply: 12, judgement: "blunder", best: "f1f5", played: "a2a3", why: ["It hangs."] }],
    });
    assert.ok(!JSON.stringify(r).includes("g6f5"));
  });

  it("mistakes, attempts and coach messages map to plain, lower-cased values", () => {
    const m = mistakeOf({
      id: "1",
      ref: "cm",
      fen: START,
      solution: "e2e4",
      playedUci: "a2a3",
      judgement: "MISTAKE",
      themes: ["fork"],
      primaryTheme: "fork",
      phase: "MIDDLEGAME",
      moveNumber: 14,
      occurrences: 2,
      lastPlayedAt: "2026-11-30T10:00:00.000Z",
      hidden: false,
      cardState: "REVIEW",
      cardDue: "2026-12-05T00:00:00.000Z",
      reps: 3,
      lapses: 1,
      lastReview: "2026-12-01T00:00:00.000Z",
      lastResults: [{ at: "2026-12-01T00:00:00.000Z", solved: true, grade: "GOOD" }],
    }) as { judgement: string; card: { state: string }; lastResults: { grade: string }[] };
    assert.equal(m.judgement, "mistake");
    assert.equal(m.card.state, "review");
    assert.equal(m.lastResults[0]!.grade, "good");
    assert.deepEqual(attemptOf({ id: "1", at: "t", deck: "BANK", kind: "MISTAKE", theme: "fork", solved: false, grade: null, card: "m:1" }), {
      at: "t",
      deck: "bank",
      kind: "mistake",
      card: "m:1",
      theme: "fork",
      solved: false,
      grade: null,
    });
    const t = threadOf({
      id: "1",
      ref: "ct",
      kind: "GAME",
      subjectKey: "g1",
      gameRef: "cg",
      createdAt: "t",
      messages: [
        { role: "USER", kind: "TYPED", text: "Why?", sentences: null, at: "t1" },
        { role: "COACH", kind: "CHIP", text: null, sentences: [{ t: "One.", v: true }, { t: "Two.", v: true }], at: "t2" },
      ],
    }) as { messages: { from: string; text: string }[] };
    assert.deepEqual(t.messages.map((x) => [x.from, x.text]), [["you", "Why?"], ["coach", "One. Two."]]);
  });

  it("the README names every entry", () => {
    const text = readmeText("2026-12-02T10:00:00.000Z", "knightowl_88");
    for (const name of EXPORT_ENTRIES.filter((n) => n !== "README.txt")) assert.ok(text.includes(name), name);
    assert.match(text, /@knightowl_88/);
  });
});

describe("export outcome helpers", () => {
  it("the email row matches the web's ACCOUNT shape (email only, template in data, one per export)", () => {
    const now = new Date("2026-12-02T10:00:00Z");
    const n = exportNotification("export_ready", { userId: "7", exportRef: "cx1", now, data: { expiresOn: "9 Dec 2026" } });
    assert.deepEqual(n, {
      userId: "7",
      kind: "ACCOUNT",
      dedupeKey: "account:export_ready:cx1",
      title: EXPORT_COPY.export_ready.title,
      body: EXPORT_COPY.export_ready.body,
      url: "/settings/account?export=ready",
      data: { template: "export_ready", expiresOn: "9 Dec 2026" },
      runAt: now,
      pushStatus: "SKIPPED",
      emailStatus: "PENDING",
    });
    assert.equal(exportNotification("export_failed", { userId: "7", exportRef: "cx1", now }).dedupeKey, "account:export_failed:cx1");
  });

  it("dates the expiry in the member's zone and keys the archive under the member's ref", () => {
    assert.equal(expiresOnText(new Date("2026-12-09T20:00:00Z"), "Asia/Kolkata"), "10 Dec 2026");
    assert.equal(expiresOnText(new Date("2026-12-09T20:00:00Z"), "Not/AZone"), "9 Dec 2026");
    assert.equal(exportKey("cuser", "cexp"), "exports/cuser/cexp.zip");
  });
});
