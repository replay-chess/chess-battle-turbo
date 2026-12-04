// How the game ended, from ONE member's side (2026-12-04 staging pass, F5). `games."endMethod"` says how a game ended
// but not who ended it: an abandonment, a resignation or a flag is always the LOSER's doing, a checkmate the winner's.
// The review text of the player who left read "the turning point came when your opponent abandoned": the coach saw
// `endMethod: "ABANDONED"` and `result: "loss"` and guessed the wrong side (that text is the worker's LLM review, whose
// facts and prompt belong to the coach work: it changes the prompt snapshot and PROMPT_VERSION). This module is the
// per-member wording for that change to take, and for any template that words the ending.
//
// Matrix (member's result × end method; any other pair is inconsistent data and gets no sentence):
//   CHECKMATE                win "You won by checkmate."                 loss "Your opponent won by checkmate."
//   RESIGNATION              win "Your opponent resigned."               loss "You resigned."
//   TIMEOUT                  win "Your opponent ran out of time."        loss "You ran out of time."
//   ABANDONED                win "Your opponent left the game and did not come back, so you won."
//                            loss "You left the game and did not come back in time, so it counted as a loss."
//   STALEMATE                draw "The game was drawn by stalemate."
//   THREEFOLD                draw "The game was drawn by threefold repetition."
//   FIFTY_MOVE               draw "The game was drawn by the fifty-move rule."
//   INSUFFICIENT_MATERIAL    draw "The game was drawn: neither side had enough material left to mate."
//   AGREEMENT                draw "The game was drawn by agreement."
//   TIMEOUT_VS_INSUFFICIENT  draw "The game was drawn: a clock ran out, but the other side had too little material to mate."
//   ABORTED                  any  "The game was aborted before it really started, so it does not count."
//   OTHER, unknown, null     none

export type EndingResult = "win" | "loss" | "draw";

export type EndingKind =
  | "checkmate"
  | "resignation"
  | "timeout"
  | "abandoned"
  | "stalemate"
  | "threefold"
  | "fifty_move"
  | "insufficient_material"
  | "agreement"
  | "timeout_vs_insufficient"
  | "aborted";

const KIND_OF: Readonly<Record<string, EndingKind>> = {
  CHECKMATE: "checkmate",
  RESIGNATION: "resignation",
  TIMEOUT: "timeout",
  ABANDONED: "abandoned",
  STALEMATE: "stalemate",
  THREEFOLD: "threefold",
  FIFTY_MOVE: "fifty_move",
  INSUFFICIENT_MATERIAL: "insufficient_material",
  AGREEMENT: "agreement",
  TIMEOUT_VS_INSUFFICIENT: "timeout_vs_insufficient",
  ABORTED: "aborted",
};

/** `games."endMethod"` (Prisma enum text) → the ending kind; null for OTHER, unknown or missing. */
export function endingKindOf(endMethod: string | null | undefined): EndingKind | null {
  return (endMethod && KIND_OF[endMethod]) || null;
}

/** Endings someone brings about by losing (the loser resigned, flagged or left). */
const DECISIVE: Readonly<Record<"checkmate" | "resignation" | "timeout" | "abandoned", { win: string; loss: string }>> = {
  checkmate: { win: "You won by checkmate.", loss: "Your opponent won by checkmate." },
  resignation: { win: "Your opponent resigned.", loss: "You resigned." },
  timeout: { win: "Your opponent ran out of time.", loss: "You ran out of time." },
  abandoned: {
    win: "Your opponent left the game and did not come back, so you won.",
    loss: "You left the game and did not come back in time, so it counted as a loss.",
  },
};

const DRAWN: Readonly<Record<"stalemate" | "threefold" | "fifty_move" | "insufficient_material" | "agreement" | "timeout_vs_insufficient", string>> = {
  stalemate: "The game was drawn by stalemate.",
  threefold: "The game was drawn by threefold repetition.",
  fifty_move: "The game was drawn by the fifty-move rule.",
  insufficient_material: "The game was drawn: neither side had enough material left to mate.",
  agreement: "The game was drawn by agreement.",
  timeout_vs_insufficient: "The game was drawn: a clock ran out, but the other side had too little material to mate.",
};

export const ABORTED_SENTENCE = "The game was aborted before it really started, so it does not count.";

/**
 * The ending in one sentence from the member's side, or null when it cannot be said truthfully (unknown method, no
 * result, or a result that contradicts the method).
 */
export function endingSentence(endMethod: string | null | undefined, result: EndingResult | null | undefined): string | null {
  const kind = endingKindOf(endMethod);
  if (!kind) return null;
  if (kind === "aborted") return ABORTED_SENTENCE;
  if (kind in DECISIVE) {
    if (result !== "win" && result !== "loss") return null;
    return DECISIVE[kind as keyof typeof DECISIVE][result];
  }
  return result === "draw" ? DRAWN[kind as keyof typeof DRAWN] : null;
}

/** Who brought the ending about, from the member's side: "you", "your opponent", or null (a draw, unknown). */
export function endedBy(endMethod: string | null | undefined, result: EndingResult | null | undefined): "you" | "your opponent" | null {
  const kind = endingKindOf(endMethod);
  if (kind !== "resignation" && kind !== "timeout" && kind !== "abandoned" && kind !== "checkmate") return null;
  if (result !== "win" && result !== "loss") return null;
  // Checkmate: the winner delivered it. Resignation, flag, abandonment: the loser did it.
  if (kind === "checkmate") return result === "win" ? "you" : "your opponent";
  return result === "loss" ? "you" : "your opponent";
}
