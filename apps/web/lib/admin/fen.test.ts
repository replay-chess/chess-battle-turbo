// Phase-12 plan §12.1 `WEB/lib/admin/fen.test.ts`: each §8.10 message in order, the board's broken FEN, and the five
// design-board FENs (§12.5) valid with the side to move the boards claim. Runs on the real chess.js.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ADMIN_FEN_RULES } from "@repo/analytics";
import { BROKEN_FEN, designPositions } from "@repo/domain/tournaments/__fixtures__/index";
import {
  FEN_RULES,
  fenHint,
  fenStructureIssue,
  loadFenEngine,
  normaliseFen,
  START_FEN,
  storedSideOf,
  validateFenStrict,
  type FenEngine,
} from "./fen";

let engine!: FenEngine;
const check = async (fen: string) => validateFenStrict(fen, (engine ??= await loadFenEngine()));

describe("validateFenStrict (§8.10)", () => {
  it("the board's broken FEN: rank 2 has 9 squares", async () => {
    assert.deepEqual(await check(BROKEN_FEN), {
      ok: false,
      rule: "rank_squares",
      message: "Not a legal FEN: rank 2 has 9 squares. Each rank needs exactly 8.",
    });
  });

  it("each message in the plan's order", async () => {
    const cases: [string, string, string][] = [
      ["", "fields", "Not a legal FEN: it needs 6 fields separated by spaces."],
      ["8/8/8/8/8/8/8/8 w - - 0", "fields", "Not a legal FEN: it needs 6 fields separated by spaces."],
      ["8/8/8/8/8/8/8 w - - 0 1", "ranks", "Not a legal FEN: it has 7 ranks. A board needs exactly 8."],
      ["8/8/8/8/8/8/8/8/8 w - - 0 1", "ranks", "Not a legal FEN: it has 9 ranks. A board needs exactly 8."],
      ["7/8/8/8/8/8/8/8 w - - 0 1", "rank_squares", "Not a legal FEN: rank 8 has 7 squares. Each rank needs exactly 8."],
      ["4k3/8/8/8/8/8/8/4K2 w - - 0 1", "rank_squares", "Not a legal FEN: rank 1 has 7 squares. Each rank needs exactly 8."],
      ["4k3/8/8/8/8/8/8/4K3 x - - 0 1", "side_to_move", "Not a legal FEN: the side to move must be w or b."],
      ["8/8/8/8/8/8/8/4K3 w - - 0 1", "kings", "Not a legal FEN: each side needs exactly one king."],
      ["4k3/8/8/8/8/8/8/3KK3 w - - 0 1", "kings", "Not a legal FEN: each side needs exactly one king."],
      ["4k2P/8/8/8/8/8/8/4K3 w - - 0 1", "pawn_rank", "Not a legal FEN: pawns can't stand on the first or last rank."],
      ["4k3/8/8/8/8/8/8/p3K3 b - - 0 1", "pawn_rank", "Not a legal FEN: pawns can't stand on the first or last rank."],
      // White to move while the black king stands in the white rook's file.
      ["4k3/8/8/8/8/8/8/4R1K1 w - - 0 1", "opponent_in_check", "Not a legal position: the side not to move is in check."],
      ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1", "chess_js", "Not a legal FEN: illegal en-passant square"],
      [
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - x 1",
        "chess_js",
        "Not a legal FEN: half move counter number must be a non-negative integer",
      ],
    ];
    for (const [fen, rule, message] of cases) {
      assert.deepEqual(await check(fen), { ok: false, rule, message }, fen);
    }
  });

  it("the earliest failing check wins (9 squares and no kings → rank_squares)", async () => {
    const r = await check("9/8/8/8/8/8/8/8 w - - 0 1");
    assert.deepEqual(r, { ok: false, rule: "rank_squares", message: "Not a legal FEN: rank 8 has 9 squares. Each rank needs exactly 8." });
  });

  it("the start position is valid; whitespace is normalised", async () => {
    assert.deepEqual(await check(`  ${START_FEN.replace(/ /g, "   ")} `), {
      ok: true,
      sideToMove: "w",
      hint: "White to move · checked with chess.js",
      fen: START_FEN,
    });
  });

  it("the five design-board FENs are valid with the side to move the boards claim (§12.5)", async () => {
    const positions = designPositions();
    assert.equal(positions.length, 5);
    for (const p of positions) {
      const r = await check(p.fen);
      assert.equal(r.ok, true, `${p.slug}: ${r.ok ? "" : r.message}`);
      if (r.ok) {
        assert.equal(r.sideToMove, p.sideToMove, p.slug);
        assert.equal(r.hint, fenHint(p.sideToMove));
      }
    }
  });

  it("the structural checks need no engine", () => {
    assert.equal(fenStructureIssue(START_FEN), null);
    assert.equal(fenStructureIssue(BROKEN_FEN)?.rule, "rank_squares");
  });

  it("rule names equal the analytics enum (admin_position_fen_invalid.rule)", () => {
    assert.deepEqual([...FEN_RULES], [...ADMIN_FEN_RULES]);
  });

  it("helpers", () => {
    assert.equal(normaliseFen(" a  b\tc "), "a b c");
    assert.equal(storedSideOf("w"), "white");
    assert.equal(storedSideOf("b"), "black");
    assert.equal(fenHint("b"), "Black to move · checked with chess.js");
  });
});
