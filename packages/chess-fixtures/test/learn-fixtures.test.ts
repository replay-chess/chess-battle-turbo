// The learn fixtures (phase-08 plan 12.4), replayed with chess.js 1.4.0: the seven practice positions (valid FENs,
// legal-move counts, the legend move legal, and for the five with a source score: the score passes through the FEN
// and its next move is the legend move), the Opera Game (ply 18 = the lesson start, mate at 17.Rd8#, checkpoints
// 25/31/33), the Italian drill line, the transpositions and the negative cases. The source scores are the committed
// files under apps/web/content/positions/sources (each with a [Source] header).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Chess, validateFen } from "chess.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES = path.join(ROOT, "../../apps/web/content/positions/sources");
const read = <T>(f: string): T => JSON.parse(readFileSync(path.join(ROOT, "learn", f), "utf8")) as T;
const epd = (fen: string) => new Chess(fen).fen().split(" ").slice(0, 4).join(" ");
const uci = (m: { from: string; to: string; promotion?: string }) => m.from + m.to + (m.promotion ?? "");

type Row = {
  slug: string; fen: string; heroSide: "w" | "b"; legendMoveUci: string | null; legendMoveSan: string | null;
  practiceOrder: number | null; legalMoves: number; source: string | null; prefixPlies: number | null; tc: [number, number];
};

function scoreMoves(file: string) {
  const g = new Chess();
  g.loadPgn(readFileSync(path.join(SOURCES, file), "utf8"));
  const header = g.getHeaders();
  return { moves: g.history({ verbose: true }), header };
}

describe("learn/positions.json", () => {
  const { positions } = read<{ positions: Row[] }>("positions.json");

  it("has the seven plan 6.6 rows in practice order KT, BF, AK, TS, Opera, then the two legend-detail positions", () => {
    assert.equal(positions.length, 7);
    assert.deepEqual(
      positions.filter((p) => p.practiceOrder !== null).sort((a, b) => a.practiceOrder! - b.practiceOrder!).map((p) => p.slug),
      ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"],
    );
  });

  it("every FEN is valid, the legal-move counts match the plan, the hero is to move and the legend move is legal", () => {
    const counts: Record<string, number> = {};
    for (const p of positions) {
      assert.ok(validateFen(p.fen).ok, p.slug);
      const c = new Chess(p.fen);
      counts[p.slug] = c.moves().length;
      assert.equal(c.turn(), p.heroSide, `${p.slug}: hero to move`);
      if (p.legendMoveUci) {
        const m = c.moves({ verbose: true }).find((x) => uci(x) === p.legendMoveUci);
        assert.ok(m, `${p.slug}: ${p.legendMoveUci} legal`);
        assert.equal(m!.san, p.legendMoveSan);
      }
    }
    assert.deepEqual(counts, {
      "kasparov-topalov-1999": 47, "byrne-fischer-1956": 51, "anderssen-kieseritzky-1851": 52, "topalov-shirov-1998": 13,
      "opera-game": 43, "morphy-anderssen-1858-game-9": 49, "paulsen-morphy-1857": 48,
    });
  });

  it("each of the five source scores carries [Source], passes through the FEN and plays the legend move next", () => {
    for (const p of positions.filter((x) => x.source)) {
      const { moves, header } = scoreMoves(p.source!);
      assert.match(header.Source ?? "", /\S/, `${p.slug}: [Source]`);
      let next: string;
      if (header.FEN) {
        assert.equal(epd(header.FEN), epd(p.fen), `${p.slug}: set-up start`);
        assert.equal(p.prefixPlies, null, `${p.slug}: no moves before the position in a set-up score`);
        next = uci(moves[0]!);
      } else {
        const ply = (Number(p.fen.split(" ")[5]) - 1) * 2 + (p.fen.split(" ")[1] === "b" ? 1 : 0);
        assert.equal(ply, p.prefixPlies, p.slug);
        assert.equal(epd(moves[ply - 1]!.after), epd(p.fen), `${p.slug}: reaches the FEN at ply ${ply}`);
        next = uci(moves[ply]!);
      }
      assert.equal(next, p.legendMoveUci, `${p.slug}: legend move`);
    }
  });

  it("the two positions without a trusted score have no source file (B11 writes them inactive)", () => {
    for (const slug of ["morphy-anderssen-1858-game-9", "paulsen-morphy-1857"]) {
      assert.equal(positions.find((p) => p.slug === slug)?.source, null);
      assert.equal(existsSync(path.join(SOURCES, `${slug}.pgn`)), false);
    }
  });
});

describe("learn/opera-game.json", () => {
  const o = read<{
    sans: string[]; ucis: string[]; fenAtPly18: string; finalFen: string; legendMateMove: number;
    lesson: { startPly: number; endPly: number; steps: number; checkpoints: { ply: number; san: string; badge: string }[] };
  }>("opera-game.json");

  it("replays to the lesson start at ply 18 and to mate at 17.Rd8#", () => {
    const c = new Chess();
    o.ucis.forEach((u, i) => {
      const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      assert.equal(m.san, o.sans[i]);
      if (i === 17) assert.equal(c.fen(), o.fenAtPly18);
    });
    assert.equal(c.fen(), o.finalFen);
    assert.equal(c.isCheckmate(), true);
    assert.equal(o.sans.length, 33);
    assert.equal(Math.floor((o.sans.length - 1) / 2) + 1, o.legendMateMove);
    assert.equal(o.fenAtPly18, "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10");
    assert.equal(o.finalFen, "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17");
  });

  it("the checkpoints are White's plies 25, 31, 33 (Rxd7, Qb8+, Rd8#), brilliant on Qb8+", () => {
    assert.equal(o.lesson.endPly - o.lesson.startPly, o.lesson.steps);
    assert.deepEqual(o.lesson.checkpoints.map((c) => [c.ply, c.san, c.badge]), [[25, "Rxd7", "best"], [31, "Qb8+", "brilliant"], [33, "Rd8#", "best"]]);
    for (const c of o.lesson.checkpoints) {
      assert.equal(c.ply % 2, 1, "an odd ply is White's move");
      assert.equal(o.sans[c.ply - 1], c.san);
    }
  });
});

describe("learn/italian-drill.json", () => {
  const d = read<{ pgn: string; drillLine: string; plies: number; finalFen: string; userColor: string; userMoves: number }>("italian-drill.json");
  it("the line extends the opening's pgn, replays to the Giuoco Piano centre and gives White five moves", () => {
    const line = d.drillLine.split(" ");
    assert.equal(line.length, d.plies);
    const book = new Chess();
    book.loadPgn(d.pgn);
    assert.deepEqual(book.history({ verbose: true }).map(uci), line.slice(0, book.history().length));
    const c = new Chess();
    for (const u of line) c.move({ from: u.slice(0, 2), to: u.slice(2, 4) });
    assert.equal(c.fen(), d.finalFen);
    assert.equal(d.finalFen, "r1bqk2r/pppp1ppp/2n2n2/2b5/2BpP3/2P2N2/PP3PPP/RNBQK2R w KQkq - 0 6");
    assert.equal(line.filter((_, i) => (i % 2 === 0) === (d.userColor === "w")).length, d.userMoves);
  });
});

describe("learn/paulsen-morphy-card.json", () => {
  const d = read<{ line: string[]; cardFen: string; legendSide: string; source: string }>("paulsen-morphy-card.json");
  it("the line replays to the V3LegendDetail card FEN after 6...Re8, with Morphy (Black) having just moved", () => {
    const c = new Chess();
    for (const san of d.line) assert.ok(c.move(san), san);
    assert.equal(c.fen(), d.cardFen);
    assert.equal(validateFen(d.cardFen).ok, true);
    assert.equal(d.line.length, 12, "6...Re8 is ply 12");
    assert.equal(c.history({ verbose: true }).at(-1)!.color, d.legendSide, "the legend (Black) made the last move");
    assert.ok(d.source.length > 0);
  });
});

describe("learn/transpositions.json", () => {
  const t = read<{ pairs: { a: string[]; b: string[]; sameEpd: boolean }[] }>("transpositions.json");
  it("pairs reach the same EPD exactly when the fixture says so", () => {
    const end = (moves: string[]) => {
      const c = new Chess();
      for (const u of moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4) });
      return epd(c.fen());
    };
    for (const p of t.pairs) assert.equal(end(p.a) === end(p.b), p.sameEpd, `${p.a.join(" ")} / ${p.b.join(" ")}`);
  });
});

describe("learn/negative.json", () => {
  const n = read<Record<string, Record<string, unknown>>>("negative.json");
  it("the side-not-to-move-in-check FEN really has that king attacked; the two-kings FEN does not load", () => {
    const c = new Chess(n.fenSideNotToMoveInCheck!.fen as string, { skipValidation: true });
    assert.equal(c.isAttacked("e8", "w"), true);
    assert.throws(() => new Chess(n.fenTwoWhiteKings!.fen as string));
  });
  it("the off-path PGN is legal and leaves the Opera Game at ply 12", () => {
    const bad = new Chess();
    bad.loadPgn(n.pgnLeavesThePathAtPly12!.pgn as string);
    const good = scoreMoves("opera-game.pgn").moves;
    const h = bad.history();
    const diverge = h.findIndex((san, i) => san !== good[i]!.san) + 1;
    assert.equal(diverge, n.pgnLeavesThePathAtPly12!.divergesAtPly);
  });
  it("the stored legend move d1d8 is illegal in the KT position", () => {
    const c = new Chess(n.storedLegendMoveIllegal!.fen as string);
    assert.equal(c.moves({ verbose: true }).some((m) => uci(m) === n.storedLegendMoveIllegal!.storedLegendMoveUci), false);
  });
  it("the checkpoint ply 26 is Black's move in the Opera Game", () => {
    assert.equal((n.lessonCheckpointOnOpponentPly!.ply as number) % 2, 0);
  });
});
