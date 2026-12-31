// The practice hint (phase-03 plan §8.11, §4.8 "Hint (P3, local and free)"). From the local engine's best move at the
// current position: level 1 names the piece and its square ("Hint: look at your knight on c3."), level 2 adds the
// arrow from → to. Works offline (the engine is in the browser). A new position resets the level. Pure, apart from
// P7's coach wording below.
//
// P7 (phase-07 plan §4.7, §5.7; CO-6), with the `coach` flag for a member: the wording is the coach's hint template
// (`@repo/chess-analysis/coach/hint`, "Look at your rook on f1." / "Rxf5 wins the loose bishop on f5."), computed in the
// browser first (offline too: the module loads on the first hint, never with the page) and then replaced by CO-6's
// text when it differs (the same template, or with `coach-hint-llm` a verified rewording of level 2). Each
// (position, best move, level) is asked once per session (`coachHintCache`).
import { HINT_ARROW_COLOR } from "@repo/game-core/constants";
import { Chess, parseUci, type Square } from "@repo/game-core/rules/chess";

const PIECE_NAMES = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" } as const;

export interface PracticeHint {
  level: 1 | 2;
  text: string;
  arrow: { from: Square; to: Square; color: string } | null;
}

/** The hint text and arrow for `bestUci` in `fen`, or null when the move is not a piece of the side to move. */
export function practiceHint(fen: string, bestUci: string, level: 1 | 2): PracticeHint | null {
  const m = parseUci(bestUci);
  if (!m) return null;
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const piece = chess.get(m.from as Square);
  if (!piece || piece.color !== chess.turn()) return null;
  const text = `Hint: look at your ${PIECE_NAMES[piece.type]} on ${m.from}.`;
  if (level === 1) return { level, text, arrow: null };
  return { level, text: `${text} The arrow shows where it goes.`, arrow: { from: m.from as Square, to: m.to as Square, color: HINT_ARROW_COLOR } };
}

/** The position part of a FEN (placement, side, castling, en passant): the hint level resets when it changes. */
export function hintKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** The next level to show for `fen` after `shown` (1, then 2, then null: both were shown). */
export function nextHintLevel(shown: { key: string; level: 1 | 2 } | null, fen: string): 1 | 2 | null {
  if (!shown || shown.key !== hintKey(fen)) return 1;
  return shown.level === 1 ? 2 : null;
}

// ── P7: the coach's wording (CO-6) ──────────────────────────────────────────────────────────────────────────────────

/** The session cache key of one coach hint (§5.7: per `(fen, bestUci, level)`). */
export function coachHintKey(fen: string, bestUci: string, level: 1 | 2): string {
  return `${hintKey(fen)}|${bestUci}|${level}`;
}

/** CO-6 answers already served this session, by `coachHintKey`. */
export const coachHintCache = new Map<string, string>();

/** The coach's template for a hint, computed in the browser (null for a position the template refuses). */
export async function localCoachHint(fen: string, bestUci: string, level: 1 | 2): Promise<string | null> {
  const cached = coachHintCache.get(coachHintKey(fen, bestUci, level));
  if (cached) return cached;
  const { hintText } = await import("@repo/chess-analysis/coach/hint");
  const r = hintText({ fen, bestUci, level });
  return r.ok ? r.hint.text : null;
}

/** P3's hint with the coach's wording in place of its text (the arrow stays P3's). */
export function withCoachText(view: PracticeHint, text: string | null): PracticeHint {
  return text ? { ...view, text } : view;
}
