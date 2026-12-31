// opening/accept.ts: a drill move is accepted by UCI or by EPD (phase-08 plan §8.8, S11, §12.4 transpositions.json).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { epdAfter, epdOf, isAccepted, judgeDrillMove, sameEpd, transposes, wrongMoveStatus } from "./accept";
import { replayUcis } from "./line";

const require = createRequire(import.meta.url);
const TRANSPOSITIONS = JSON.parse(readFileSync(require.resolve("@repo/chess-fixtures/learn/transpositions.json"), "utf8")) as {
  pairs: { a: string[]; b: string[]; sameEpd: boolean }[];
};
/** The two pairs of plan §12.4, independent of the fixture file. */
const PLAN_PAIRS: [string[], string[]][] = [
  [
    ["Nf3", "Nc6", "e4", "e5"],
    ["e4", "e5", "Nf3", "Nc6"],
  ],
  [
    ["d4", "Nf6", "c4", "e6"],
    ["c4", "e6", "d4", "Nf6"],
  ],
];

describe("EPD", () => {
  it("is FEN fields 1–4: move counters are ignored, the rest is not", () => {
    assert.equal(epdOf("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"), "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -");
    assert.equal(sameEpd("8/8/8/8/8/8/8/K6k w - - 0 1", "8/8/8/8/8/8/8/K6k w - - 12 40"), true);
    assert.equal(sameEpd("8/8/8/8/8/8/8/K6k w - - 0 1", "8/8/8/8/8/8/8/K6k b - - 0 1"), false, "side to move");
    assert.equal(sameEpd("r3k3/8/8/8/8/8/8/4K3 b q - 0 1", "r3k3/8/8/8/8/8/8/4K3 b - - 0 1"), false, "castling rights");
  });

  it("the plan's pairs transpose", () => {
    for (const [a, b] of PLAN_PAIRS) assert.equal(transposes(a, b), true, `${a.join(" ")} vs ${b.join(" ")}`);
  });

  it("every pair of FX/learn/transpositions.json reaches the EPD it says", () => {
    assert.ok(TRANSPOSITIONS.pairs.length >= 2);
    for (const p of TRANSPOSITIONS.pairs) assert.equal(transposes(p.a, p.b), p.sameEpd, `${p.a.join(" ")} vs ${p.b.join(" ")}`);
  });

  it("epdAfter takes SAN and UCI", () => {
    assert.equal(epdAfter(["e4", "e7e5"]), epdAfter(["e2e4", "e5"]));
    assert.throws(() => epdAfter(["e4", "e4"]));
  });
});

describe("judgeDrillMove", () => {
  const italian = replayUcis(["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]);
  const before = (i: number) => (i === 0 ? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" : italian[i - 1]!.fen);

  it("the expected UCI is exact", () => {
    const j = judgeDrillMove(before(4), "f1c4", italian[4]!);
    assert.equal(j.verdict, "exact");
    assert.equal(j.san, "Bc4");
    assert.equal(j.fen, italian[4]!.fen);
    assert.equal(isAccepted(j.verdict), true);
  });

  it("another legal move is wrong, with its SAN and squares for the red rings", () => {
    const j = judgeDrillMove(before(4), "f1b5", italian[4]!);
    assert.deepEqual(j, { verdict: "wrong", san: "Bb5", from: "f1", to: "b5", fen: j.fen });
    assert.equal(isAccepted(j.verdict), false);
    assert.equal(wrongMoveStatus(j.san!, "Italian", "The bishop aims at f7."), "Bb5 is a fine move, but it isn't the Italian. The bishop aims at f7.");
    assert.equal(wrongMoveStatus("Bb5", "Italian", null), "Bb5 is a fine move, but it isn't the Italian.");
  });

  it("an illegal or malformed move is reported, never accepted", () => {
    assert.equal(judgeDrillMove(before(0), "e2e5", italian[0]!).verdict, "illegal");
    assert.equal(judgeDrillMove(before(0), "e7e5", italian[0]!).verdict, "illegal", "not the side to move");
    assert.equal(judgeDrillMove(before(0), "xx", italian[0]!).verdict, "illegal");
  });

  it("a transposing move is accepted by EPD: from 1.Nf3 Nc6 2.e4, …e5 reaches the 1.e4 e5 2.Nf3 Nc6 position", () => {
    const board = replayUcis(["g1f3", "b8c6", "e2e4"]).at(-1)!.fen;
    const j = judgeDrillMove(board, "e7e5", italian[3]!);
    assert.equal(italian[3]!.uci, "b8c6", "the line's own move at this ply is …Nc6");
    assert.equal(j.verdict, "transposition");
    assert.equal(isAccepted(j.verdict), true);
    const d4 = replayUcis(["c2c4", "e7e6", "d2d4"]).at(-1)!.fen;
    const qgLine = replayUcis(["d2d4", "g8f6", "c2c4", "e7e6"]);
    assert.equal(judgeDrillMove(d4, "g8f6", qgLine[3]!).verdict, "transposition");
  });

  it("a move to the same square from another piece is not a transposition", () => {
    const board = replayUcis(["g1f3", "b8c6", "e2e4"]).at(-1)!.fen;
    assert.equal(judgeDrillMove(board, "e7e6", italian[3]!).verdict, "wrong");
  });

  it("UCI is compared case-insensitively, promotion included", () => {
    const fen = "8/P6k/8/8/8/8/8/K7 w - - 0 1";
    const queen = replayUcis(["a7a8q"], fen)[0]!;
    assert.equal(judgeDrillMove(fen, "A7A8Q", queen).verdict, "exact");
    assert.equal(judgeDrillMove(fen, "a7a8n", queen).verdict, "wrong", "underpromotion is another move");
  });
});
