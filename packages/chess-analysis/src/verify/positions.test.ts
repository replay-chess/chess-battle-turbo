// Reference positions and the compiled scope (phase-07 plan §8.4 "Reference-position resolution", §12.1
// `positions.test.ts`), on G-01 and on a FEN-start game.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { G01, g01Scope } from "../../fixtures/coach";
import { buildVerifyScope, type CoachGameInput } from "../coach/facts";
import { encodeMove, J } from "../codec";
import { verifySentence } from "./index";
import {
  absPlyOfFen,
  compileScope,
  forkTargets,
  isHanging,
  isUndefended,
  materialDeltas,
  movesTo,
  numberOfAbsPly,
  pinsIn,
  sanKey,
} from "./positions";

const why = G01.answers.find((a) => a.key === "why_marked")!;
const scope36 = g01Scope(why);
const ASKED = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

const okChecks = (s: string, scope = scope36) => {
  const r = verifySentence(s, scope);
  assert.ok(r.ok, `${s}: ${JSON.stringify(r)}`);
  return r.checks;
};

describe("ply numbering", () => {
  it("reads the absolute ply of a FEN and names it", () => {
    assert.equal(absPlyOfFen(ASKED), 36);
    assert.equal(absPlyOfFen("8/8/8/8/8/8/8/K6k b - - 0 29"), 57);
    assert.deepEqual(numberOfAbsPly(36), { n: 19, side: "w" });
    assert.deepEqual(numberOfAbsPly(35), { n: 18, side: "b" });
    assert.equal(sanKey("Bh2+"), "Bh2");
    assert.equal(sanKey("Rd8#"), "Rd8");
  });
});

describe("compiled scope", () => {
  it("indexes every line move by SAN and absolute ply, the game's moves only by number", () => {
    const c = compileScope(scope36);
    const game = c.lines.find((l) => l.source === "game")!;
    assert.equal(game.moves.length, 54);
    assert.equal(game.moves[36]!.san, "Qd2");
    assert.equal(game.moves[36]!.judgement, J.MISS);
    assert.ok((c.byAbsPly.get(36) ?? []).some((o) => o.source === "engine" && o.san === "Rxf5"));
    // Engine lines are allowed unnumbered; far-away game moves (24…Qd6) are not.
    assert.ok(c.allowed.has("Rxf5"));
    assert.ok(c.allowed.has("Qd2"), "game moves within ±4 plies come through allowedMoves");
    assert.ok(!c.allowed.has("Qd6"));
  });
  it("keeps the evals of every position it knows", () => {
    const c = compileScope(scope36);
    const at = c.evalByEpd.get("r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - -");
    assert.deepEqual(at, [290]);
  });
});

describe("reference positions", () => {
  it("a numbered game move resolves to its game position", () => {
    assert.deepEqual(okChecks("17.b3 was the start of it."), [{ san: "b3", source: "game" }]);
    const r = verifySentence("19.Bh7 was played.", scope36);
    assert.equal(r.ok, false);
  });
  it("a PV line resolves by its move number", () => {
    assert.deepEqual(okChecks("19.Rxf5 Bh2+ 20.Kh1 is the line."), [
      { san: "Rxf5", source: "engine" },
      { san: "Bh2+", source: "engine" },
      { san: "Kh1", source: "engine" },
    ]);
    // Black to move: the refutation line after the played move.
    assert.deepEqual(okChecks("19…Bh7 saved the bishop."), [{ san: "Bh7", source: "game" }]);
  });
  it("“After <move>” moves the reference position", () => {
    okChecks("After Bg3 nothing of Black’s defends the bishop on f5.");
    okChecks("After 19.Rxf5 Black checks with Bh2+.");
    assert.equal(verifySentence("Black checks with Bh2+.", scope36).ok, true, "Bh2+ is found in its engine line");
  });
  it("the default reference is the asked position", () => {
    okChecks("Your rook on f1 attacks the bishop on f5.");
    assert.equal(verifySentence("Your rook on f5 attacks the bishop on f5.", scope36).ok, false);
  });
  it("bounded leniency: a claim may hold just before or after a move the sentence names", () => {
    okChecks("After 19.Qd2 Bh7 the bishop on h7 is safe.");
    assert.equal(verifySentence("The bishop on h7 is safe.", scope36).ok, false);
  });
  it("numbers a FEN-start game from its start ply", () => {
    // A legend-style start: Black to move at move 24.
    const fen = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 b - - 1 24";
    const game: CoachGameInput = {
      startFen: fen,
      startPly: absPlyOfFen(fen),
      moves: ["d6d5", "e1e7"],
      evals: [150, 160, 170],
      best: [encodeMove("d6d5"), encodeMove("e1e7")],
      judgements: [J.BEST, J.BEST],
      lines: { "1": { pv: "e1e7 d8d7", alts: [], d: 0 } },
      userColor: "w",
      result: null,
      endMethod: null,
      timeClass: null,
      opening: null,
      userRating: null,
      moments: [],
    };
    const scope = buildVerifyScope(game, { ply: 1, question: { kind: "typed", text: "?" } });
    assert.deepEqual(verifySentence("24…Qxd5 was the game.", scope).ok, true);
    assert.deepEqual(verifySentence("25.Re7+ was the reply.", scope).ok, true);
    assert.deepEqual(verifySentence("24.Re7+ was the reply.", scope).ok, false);
  });
});

describe("board relations", () => {
  it("hanging and undefended pieces", () => {
    assert.equal(isHanging(ASKED, "f5"), true);
    assert.equal(isUndefended(ASKED, "f5"), true);
    assert.equal(isHanging(ASKED, "d3"), false, "Nd3 is attacked by a bishop and defended");
    assert.equal(isUndefended(ASKED, "g3"), false, "Bg3 is defended by the queen on c7");
  });
  it("pins: absolute to the king and relative to the queen", () => {
    const fen = "4k3/4n3/8/8/8/8/4R3/4K3 w - - 0 1";
    assert.deepEqual(pinsIn(fen), [{ pinner: "e2", pinned: "e7", behind: "e8", absolute: true }]);
    const rel = "3qk3/8/3n4/8/8/8/3R4/4K3 w - - 0 1";
    assert.deepEqual(pinsIn(rel), [{ pinner: "d2", pinned: "d6", behind: "d8", absolute: false }]);
    // G-01: the rook on d8 pins the knight on d3 to the queen on d1.
    assert.deepEqual(pinsIn(ASKED), [{ pinner: "d8", pinned: "d3", behind: "d1", absolute: false }]);
  });
  it("fork targets", () => {
    const fen = "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1";
    const after = "r3k3/2N5/8/8/8/8/8/4K3 b - - 1 1";
    assert.deepEqual(forkTargets(fen, "d5"), []);
    assert.deepEqual(forkTargets(after, "c7").sort(), ["a8", "e8"]);
  });
  it("material along a line, from the mover's side", () => {
    assert.deepEqual(materialDeltas(ASKED, ["f1f5", "g3h2", "g1h1"], "w"), [3, 3, 3]);
    assert.deepEqual(materialDeltas(ASKED, ["c3d5", "f6d5", "d1d2", "f5g6"], "w"), [0, -3, -3, -3]);
  });
  it("word moves resolve to the legal moves of that piece", () => {
    assert.deepEqual(
      movesTo(ASKED, "q", "d2", null).map((m) => m.san),
      ["Qd2"],
    );
    assert.deepEqual(movesTo(ASKED, "r", "f7", null), []);
    assert.deepEqual(movesTo(ASKED, "q", "d2", "b"), [], "Black is not to move");
  });
});

describe("exchangeGainFast", () => {
  it("equals text/facts.ts exchangeGain (P3's SEE) on every legal move of G-01 and the golden puzzles", async () => {
    const { exchangeGain } = await import("../text/facts");
    const { exchangeGainFast } = await import("./positions");
    const { Chess } = await import("chess.js");
    const { loadGolden } = await import("../../fixtures/coach-corpus");
    const { replayOf } = await import("../coach/facts");
    const fens = [
      ...replayOf(G01.game).fens,
      ...loadGolden()
        .filter((g) => g.category === "puzzle" || g.category === "endgame")
        .flatMap((g) => replayOf(g.game).fens),
    ];
    let n = 0;
    for (const fen of fens) {
      for (const m of new Chess(fen).moves({ verbose: true })) {
        const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
        assert.equal(exchangeGainFast(fen, uci), exchangeGain(fen, uci), `${fen} ${uci}`);
        n++;
      }
    }
    assert.ok(n > 2000, `${n} moves compared`);
  });
});
