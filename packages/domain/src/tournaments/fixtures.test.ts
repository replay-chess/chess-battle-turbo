// Plan §12.5 on the pure side: the design FENs are legal with the side to move the boards claim, and each scoring
// ending replays through game-core to the end method its tags state and scores as the plan's table says.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chess, validateFen } from "chess.js";
import { detectEnd, flagOutcome, replay, sideToMove, toUci } from "@repo/game-core";
import { BROKEN_FEN, designPositions, scoringEndings } from "./__fixtures__";
import { DEFAULT_SCORING, outcomeFor, scoreResult } from "./scoring";

describe("design positions (plan §12.5)", () => {
  it("the five board FENs are legal with the claimed side to move", () => {
    const ps = designPositions();
    assert.equal(ps.length, 5);
    for (const p of ps) {
      assert.ok(validateFen(p.fen).ok, p.slug);
      assert.equal(sideToMove(p.fen), p.sideToMove, p.slug);
      assert.ok(new Chess(p.fen).moves().length > 0, `${p.slug} has legal moves`);
    }
  });

  it("the admin board's broken variant is not a legal FEN (rank 2 has 9 squares)", () => {
    assert.equal(validateFen(BROKEN_FEN).ok, false);
    const rank2 = BROKEN_FEN.split(" ")[0]!.split("/")[6]!;
    assert.equal([...rank2].reduce((n, ch) => n + (/\d/.test(ch) ? Number(ch) : 1), 0), 9);
  });
});

describe("scoring endings replayed through game-core (plan §12.5)", () => {
  const endings = scoringEndings();

  it("covers the six endings of the plan", () => {
    assert.deepEqual(
      endings.map((e) => `${e.tags.RcEnd}@${e.tags.RcPlies}`).sort(),
      ["abandoned@2", "checkmate@31", "fifty_move@130", "stalemate@18", "threefold@12", "timeout_vs_insufficient@24"],
    );
  });

  for (const e of endings) {
    it(`${e.file}: ${e.tags.RcEnd} at ply ${e.tags.RcPlies} → ${e.tags.RcWhitePoints}/${e.tags.RcBlackPoints}`, () => {
      const loaded = new Chess();
      loaded.loadPgn(e.pgn);
      const startFen = e.tags.FEN ?? new Chess().fen();
      const ucis = loaded.history({ verbose: true }).map((m) => toUci(m));
      const r = replay(startFen, ucis);
      assert.ok(r.ok, "every move is legal");
      const plies = ucis.length;
      assert.equal(plies, Number(e.tags.RcPlies));

      // The end the server would record.
      const board = detectEnd(r.chess);
      let outcome: "WHITE" | "BLACK" | "DRAW";
      if (e.tags.RcFlag) {
        assert.equal(board, null, "a flag ends a game still in progress on the board");
        assert.equal(r.chess.turn(), e.tags.RcFlag, "the side to move flags");
        const f = flagOutcome(r.chess.fen(), e.tags.RcFlag as "w" | "b");
        assert.equal(f.method, e.tags.RcEnd);
        outcome = f.winner === null ? "DRAW" : f.winner === "w" ? "WHITE" : "BLACK";
      } else if (e.tags.RcAbandoned) {
        assert.equal(board, null);
        outcome = e.tags.RcAbandoned === "w" ? "BLACK" : "WHITE";
      } else {
        assert.ok(board, "the board ends the game");
        assert.equal(board.method, e.tags.RcEnd);
        outcome = board.winner === null ? "DRAW" : board.winner === "w" ? "WHITE" : "BLACK";
      }
      // No earlier ply ended the game (also for flags and abandonment: the game was still on).
      for (let n = 1; n < plies; n++) {
        const prefix = replay(startFen, ucis.slice(0, n));
        assert.ok(prefix.ok);
        assert.equal(detectEnd(prefix.chess), null, `the game was still on after ply ${n}`);
      }
      assert.equal(e.tags.Result, outcome === "WHITE" ? "1-0" : outcome === "BLACK" ? "0-1" : "1/2-1/2");

      const before = (side: "White" | "Black") => ({
        streak: Number(e.tags[`Rc${side}Streak`] ?? 0),
        fire: e.tags[`Rc${side}Fire`] === "true",
      });
      const white = scoreResult(before("White"), outcomeFor(outcome, "w"), plies, DEFAULT_SCORING);
      const black = scoreResult(before("Black"), outcomeFor(outcome, "b"), plies, DEFAULT_SCORING);
      assert.equal(white.points, Number(e.tags.RcWhitePoints));
      assert.equal(black.points, Number(e.tags.RcBlackPoints));
      if (outcome === "DRAW") assert.equal(white.earlyDraw, plies < 20);
    });
  }
});
