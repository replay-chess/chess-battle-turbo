// The opening volumes' cold build (fix-r5 F5; staging 2026-12-16 finding 2: the first palette search on a cold instance
// took 5.4 s, app=4523 ms, nearly all of it chess.js replaying the 3,641 catalogue PGNs on a Data Cache miss).
// Real data: the catalogue's own TSVs (apps/web/public/openings, what `seed:openings` writes in every environment).
//   - the build does NO chess.js work (a fixed work counter), and stays inside a generous time budget;
//   - the token scan gives exactly chess.js's moves for every catalogue opening (the scan is only valid while it does);
//   - anything that is not plain movetext still goes to chess.js.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { openingsReadOf, type OpeningSqlRow } from "./p11-catalog-openings";
import { catalogWork, movetextSans } from "./p11-catalog-rules";

const DIR = join(import.meta.dirname, "..", "..", "public", "openings");

function catalogue(): OpeningSqlRow[] {
  const rows: OpeningSqlRow[] = [];
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".tsv")).sort()) {
    const lines = readFileSync(join(DIR, file), "utf8").trim().split("\n").slice(1);
    for (const line of lines) {
      const [eco, name, pgn] = line.split("\t").map((p) => p.trim());
      if (!eco || !name || !pgn) continue;
      const n = rows.length;
      rows.push({ ref: `cop${String(n).padStart(22, "0")}`, eco, name, moveCount: pgn.split(" ").length, slug: null, pgn, fen: "8/8/8/8/8/8/8/8 w - - 0 1", sideToMove: "white", hasExplanation: false });
    }
  }
  return rows;
}

describe("opening volumes: the cold build", () => {
  const rows = catalogue();

  it("builds the whole catalogue with no chess.js parse, well inside the budget", () => {
    assert.ok(rows.length >= 3_600, `the catalogue has ${rows.length} openings`);
    catalogWork.chessPgnParses = 0;
    const t = performance.now();
    const read = openingsReadOf(rows);
    const ms = performance.now() - t;
    assert.equal(catalogWork.chessPgnParses, 0, "no PGN goes through chess.js on the cold path");
    // ~20 ms on a quiet laptop (~700 ms on one busy with a build); chess.js took ~1,900 ms quiet for the same rows. The
    // work counter above is the exact guard; this budget (the brief's cold-search target) only catches a gross regression.
    assert.ok(ms < 1_500, `built in ${Math.round(ms)} ms`);
    assert.equal(read.index.length, rows.length);
    assert.equal(Object.values(read.byLetter).reduce((n, v) => n + v.length, 0), rows.length);
    const ruy = Object.values(read.byLetter).flat().find((r) => r.name === "Ruy Lopez" && r.isMainline);
    assert.equal(ruy?.line, "1.e4 e5 2.Nf3 Nc6 3.Bb5");
    assert.equal(ruy?.movesNorm, "e4 e5 nf3 nc6 bb5");
  });

  it("the token scan reads every catalogue PGN exactly as chess.js does", () => {
    const differ: string[] = [];
    for (const r of rows) {
      const chess = new Chess();
      chess.loadPgn(r.pgn);
      if (chess.history().join(" ") !== movetextSans(r.pgn)?.join(" ")) differ.push(`${r.eco} ${r.name}`);
    }
    assert.deepEqual(differ.slice(0, 5), []);
  });

  it("anything that is not plain SAN movetext goes to chess.js", () => {
    catalogWork.chessPgnParses = 0;
    assert.deepEqual(movetextSans("1. e4 e5 2.Nf3 Nc6 3... a6 1-0"), ["e4", "e5", "Nf3", "Nc6", "a6"]);
    assert.deepEqual(movetextSans("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#"), ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"]);
    assert.deepEqual(movetextSans("1. d4 d5 2. c4 dxc4 3. e8=Q"), ["d4", "d5", "c4", "dxc4", "e8=Q"]);
    assert.deepEqual(movetextSans("1. e4 c5 2. Nf3 d6 3. O-O-O"), ["e4", "c5", "Nf3", "d6", "O-O-O"]);
    assert.equal(catalogWork.chessPgnParses, 0);
    assert.deepEqual(movetextSans('[Event "x"]\n\n1. e4 {best} e5'), ["e4", "e5"]);
    assert.deepEqual(movetextSans("1. e4 (1. d4) e5"), ["e4", "e5"]);
    assert.equal(movetextSans("1. e4 zz9"), null, "not SAN: chess.js decides (and refuses)");
    assert.equal(catalogWork.chessPgnParses, 3);
  });
});
