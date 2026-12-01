// opening/line.ts: PGN tokens, replays, the drill of an opening row (phase-08 plan §8.8, S10, S11).
// Real data: the repo's ECO catalogue (`apps/web/public/openings/{a..e}.tsv`, the rows `prisma/opening-seed.ts` loads)
// and the Italian drill fixture of WP-0 (`@repo/chess-fixtures/learn/italian-drill.json`, plan §12.4).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BOOK_MOVE_IDEA,
  buildDrill,
  DRILL_MIN_PLIES,
  drillLineUcis,
  extendsLine,
  formatLine,
  ideaAt,
  isDrillable,
  notesOf,
  OpeningLineError,
  pgnSans,
  replaySans,
  replayUcis,
  STANDARD_START_FEN,
} from "./line";

const require = createRequire(import.meta.url);
const ITALIAN = JSON.parse(readFileSync(require.resolve("@repo/chess-fixtures/learn/italian-drill.json"), "utf8")) as {
  pgn: string;
  drillLine: string;
  plies: number;
  finalFen: string;
  userColor: "w" | "b";
  userMoves: number;
};
const ECO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../apps/web/public/openings");

function ecoRows(): { eco: string; name: string; pgn: string }[] {
  return ["a", "b", "c", "d", "e"].flatMap((l) =>
    readFileSync(resolve(ECO_DIR, `${l}.tsv`), "utf8")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"))
      .filter((p) => p.length >= 3)
      .map(([eco, name, pgn]) => ({ eco: eco!.trim(), name: name!.trim(), pgn: pgn!.trim() })),
  );
}

describe("pgnSans", () => {
  it("reads the catalogue's movetext", () => {
    assert.deepEqual(pgnSans("1. e4 e5 2. Nf3 Nc6 3. Bc4"), ["e4", "e5", "Nf3", "Nc6", "Bc4"]);
    assert.deepEqual(pgnSans("1.e4 c5 2.Nf3"), ["e4", "c5", "Nf3"]);
  });

  it("drops headers, comments, variations, NAGs, glyphs, black move numbers and the result", () => {
    const pgn = '[Event "x"]\n[Site "y"]\n\n1. e4 {best by test} e5 (1... c5 2. Nf3 (2. c3)) 2. Nf3!? $1 2... Nc6 ; rest\n3. Bc4 1-0';
    assert.deepEqual(pgnSans(pgn), ["e4", "e5", "Nf3", "Nc6", "Bc4"]);
    assert.deepEqual(pgnSans("12...Nf6 13.O-O-O *"), ["Nf6", "O-O-O"]);
  });
});

describe("replays", () => {
  it("SAN and UCI replays agree and end on the fixture's FEN", () => {
    const ucis = ITALIAN.drillLine.split(" ");
    const byUci = replayUcis(ucis);
    assert.equal(byUci.length, ITALIAN.plies);
    assert.equal(byUci.at(-1)!.fen, ITALIAN.finalFen);
    const bySan = replaySans(byUci.map((p) => p.san));
    assert.deepEqual(bySan, byUci);
    assert.deepEqual(byUci.map((p) => p.uci), ucis);
    assert.deepEqual(byUci[0], { san: "e4", uci: "e2e4", from: "e2", to: "e4", fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1" });
  });

  it("an illegal move or a malformed UCI is an OpeningLineError with its ply", () => {
    assert.throws(
      () => replaySans(["e4", "e5", "Ke3"]),
      (e: unknown) => e instanceof OpeningLineError && e.code === "illegal_move" && e.ply === 3,
    );
    assert.throws(
      () => replayUcis(["e2e4", "e7e9"]),
      (e: unknown) => e instanceof OpeningLineError && e.code === "bad_uci" && e.ply === 2,
    );
    assert.throws(
      () => replayUcis(["e2e4", "e2e4"]),
      (e: unknown) => e instanceof OpeningLineError && e.code === "illegal_move" && e.ply === 2,
    );
  });

  it("promotions keep their piece in the UCI", () => {
    const fen = "8/P6k/8/8/8/8/8/K7 w - - 0 1";
    assert.equal(replayUcis(["a7a8n"], fen)[0]!.uci, "a7a8n");
    assert.equal(replaySans(["a8=Q"], fen)[0]!.uci, "a7a8q");
  });
});

describe("drill line rules", () => {
  it("drillLine must extend pgn", () => {
    const pgn = replaySans(pgnSans(ITALIAN.pgn)).map((p) => p.uci);
    assert.equal(extendsLine(pgn, ITALIAN.drillLine.split(" ")), true);
    assert.equal(extendsLine(pgn, pgn), true, "equal is an extension");
    assert.equal(extendsLine(pgn, pgn.slice(0, 4)), false, "shorter");
    assert.equal(extendsLine(pgn, ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]), false, "the Ruy Lopez is not the Italian");
    assert.throws(
      () => buildDrill({ pgn: ITALIAN.pgn, drillLine: "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6" }),
      (e: unknown) => e instanceof OpeningLineError && e.code === "drill_line_not_extending",
    );
  });

  it("drillLineUcis: blank → null", () => {
    assert.equal(drillLineUcis(null), null);
    assert.equal(drillLineUcis("  "), null);
    assert.deepEqual(drillLineUcis(" e2e4  e7e5 "), ["e2e4", "e7e5"]);
  });

  it("ideas: the note, else Book move. inside the pgn, else null", () => {
    const notes = notesOf(["Centre.", null, "", 7]);
    assert.deepEqual(notes, ["Centre.", null, null, null]);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => ideaAt(notes, i, 5)), ["Centre.", BOOK_MOVE_IDEA, BOOK_MOVE_IDEA, BOOK_MOVE_IDEA, BOOK_MOVE_IDEA, null, null]);
    assert.deepEqual(notesOf({ not: "an array" }), []);
    // The stored shape (MoveNotesV1, as J8's enrich writes `openings.moveNotes`).
    assert.deepEqual(notesOf({ v: 1, notes: ["Centre.", "Same space."] }), ["Centre.", "Same space."]);
    assert.deepEqual(notesOf(null), []);
  });

  it("a drill needs at least 4 plies", () => {
    assert.equal(DRILL_MIN_PLIES, 4);
    assert.equal(isDrillable(3), false);
    assert.equal(isDrillable(4), true);
  });
});

describe("buildDrill", () => {
  it("the Italian: drillLine's 10 plies, White, ideas from the notes then null past the pgn", () => {
    const notes = Array.from({ length: 10 }, (_, i) => `note ${i + 1}`);
    notes[3] = "";
    const d = buildDrill({ pgn: ITALIAN.pgn, drillLine: ITALIAN.drillLine, moveNotes: notes });
    assert.equal(d.startFen, STANDARD_START_FEN);
    assert.equal(d.plies.length, 10);
    assert.equal(d.plies.at(-1)!.fen, ITALIAN.finalFen);
    assert.equal(d.userColor, ITALIAN.userColor);
    assert.equal(d.pgnPlies, 5);
    assert.equal(d.drillable, true);
    assert.equal(d.ideas[0], "note 1");
    assert.equal(d.ideas[3], BOOK_MOVE_IDEA, "a blank note inside the pgn is a book move");
    assert.equal(d.ideas[9], "note 10");
  });

  it("without a drill line the pgn is the line and every ply is a book move", () => {
    const d = buildDrill({ pgn: ITALIAN.pgn });
    assert.equal(d.plies.length, 5);
    assert.deepEqual(d.ideas, Array(5).fill(BOOK_MOVE_IDEA));
    assert.equal(d.userColor, "w");
  });

  it("the user colour comes from pgn, not drillLine (a 2-ply Sicilian drilled 4 plies deep is Black's)", () => {
    const d = buildDrill({ pgn: "1. e4 c5", drillLine: "e2e4 c7c5 g1f3 d7d6" });
    assert.equal(d.userColor, "b");
    assert.equal(d.plies.length, 4);
    assert.equal(d.drillable, true);
    assert.equal(buildDrill({ pgn: "1. e4 c5" }).drillable, false);
  });

  it("an empty pgn is refused", () => {
    assert.throws(
      () => buildDrill({ pgn: "" }),
      (e: unknown) => e instanceof OpeningLineError && e.code === "empty_line",
    );
  });

  it("every opening in the repo's ECO catalogue builds: legal, its own colour, drillable iff ≥ 4 plies", () => {
    const rows = ecoRows();
    assert.ok(rows.length > 3000, `catalogue rows: ${rows.length}`);
    const named = new Map<string, "w" | "b">();
    for (const row of rows) {
      const d = buildDrill({ pgn: row.pgn });
      assert.equal(d.plies.length, pgnSans(row.pgn).length, `${row.eco} ${row.name}`);
      assert.equal(d.drillable, d.plies.length >= 4);
      assert.equal(d.userColor, d.plies.length % 2 ? "w" : "b");
      if (!named.has(`${row.eco} ${row.name}`)) named.set(`${row.eco} ${row.name}`, d.userColor);
    }
    assert.equal(named.get("C50 Italian Game"), "w");
    assert.equal(named.get("B20 Sicilian Defense"), "b");
    assert.equal(named.get("D06 Queen's Gambit"), "w");
  });
});

describe("formatLine", () => {
  it("numbers White's moves", () => {
    assert.equal(formatLine(["e4", "e5", "Nf3", "Nc6", "Bc4"]), "1.e4 e5 2.Nf3 Nc6 3.Bc4");
    assert.equal(formatLine(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6", "d4"], 8), "1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6");
  });
});
