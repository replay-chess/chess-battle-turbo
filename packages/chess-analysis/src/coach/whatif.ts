// FIX-C (staging runs 1-3, Q6 "what if Black answered 12.Qg5+ with Kf8?"): a what-if typed in a question is read by
// code, not left to the model. `typedWhatIf(question, scope)` finds the move the question asks about and the position
// it would be played in (after the move it answers, a numbered move of the game or an engine line, else the asked
// position), and says whether it is legal there. For an illegal move `illegalReason` explains why in words the
// verifier can stand behind (check, a covered square, a pin, no such piece); a legal one is handed to the engine.
//
// Pure: chess.js only.

import { Chess, type Square } from "chess.js";
import type { PieceType } from "../board";
import type { Color } from "../codec";
import { extractClaims, type SanToken } from "../verify/extract";
import { absPlyOfFen, attackersOf, compiled, numberOfAbsPly, pieceAt, pinsIn, playSan, type ResolvedMove, type VerifyScope } from "../verify/positions";

const CUE_RE = /\bwhat\s+(?:if|about)\b|\binstead\b|\bansw(?:er|ered|ers)\b[^?]*\bwith\b|\bif\s+(?:black|white|i|you|my opponent|the opponent|he|she|they)\b[^?]*\b(?:played?|answered|replied|went|took)\b|\b(?:could|can|should)\s+(?:i|black|white|my opponent)\s+(?:have\s+)?(?:play(?:ed)?|take|taken)\b/i;

const PIECE_NAME: Readonly<Record<PieceType, string>> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
const SIDE: Readonly<Record<Color, string>> = { w: "White", b: "Black" };

export type TypedWhatIf =
  | { kind: "none" }
  | {
      kind: "legal";
      /** The position the move is played in, and the move (UCI, SAN with its number). */
      fen: string;
      uci: string;
      san: string;
      /** The move it answers ("12.Qg5+"), when the question names one. */
      anchor: string | null;
    }
  | { kind: "illegal"; fen: string; san: string; anchor: string | null; reason: string; text: string };

function label(fen: string, san: string): string {
  const abs = absPlyOfFen(fen);
  const { n, side } = numberOfAbsPly(abs);
  return `${n}${side === "w" ? "." : "…"}${san.replace(/^\d+(?:\.\.\.|…|\.)\s?/, "")}`;
}

/** The positions a numbered or unnumbered move may be read in: its number's positions (game first), else the asked one. */
function positionsOf(scope: VerifyScope, t: SanToken): string[] {
  const c = compiled(scope);
  if (t.number) {
    const abs = 2 * (t.number.n - 1) + (t.number.side === "b" ? 1 : 0);
    const occ = (c.byAbsPly.get(abs) ?? []).slice().sort((a, b) => (a.source === "game" ? -1 : 0) - (b.source === "game" ? -1 : 0));
    const out = occ.map((o) => o.fenBefore);
    if (absPlyOfFen(scope.askedFen) === abs) out.push(scope.askedFen);
    return [...new Set(out)];
  }
  const key = t.san.replace(/[+#]+$/, "");
  return [...new Set([scope.askedFen, ...(c.byKey.get(key) ?? []).map((o) => o.fenBefore)])];
}

function resolveIn(scope: VerifyScope, t: SanToken): ResolvedMove | null {
  for (const fen of positionsOf(scope, t)) {
    const m = playSan(fen, t.san);
    if (m) return m;
  }
  return null;
}

const owner = (color: Color, user: Color) => (color === user ? "your" : "your opponent's");

/** Why a SAN cannot be played in `fen`, in plain words (the side, the piece, the square, check, a pin). */
export function illegalReason(fen: string, san: string, user: Color): string {
  const chess = new Chess(fen);
  const side = chess.turn() as Color;
  const enemy: Color = side === "w" ? "b" : "w";
  const m = /^(?:\d+(?:\.\.\.|…|\.)\s?)?([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])(?:=([QRBN]))?[+#]?$/.exec(san.trim());
  if (/^O-O/.test(san)) return `${SIDE[side]} cannot castle there`;
  if (!m) return "it is not a move in this position";
  const type = (m[1] ?? "P").toLowerCase() as PieceType;
  const to = m[4] as string;
  const mine = chess.findPiece({ type, color: side }) as string[];
  const checkers = chess.inCheck() ? attackersOf(fen, chess.findPiece({ type: "k", color: side })[0] as string, enemy) : [];
  const checkText = checkers.length
    ? `${SIDE[side]} is in check from the ${PIECE_NAME[pieceAt(fen, checkers[0]!)!.type]} on ${checkers[0]}`
    : null;
  const occupant = pieceAt(fen, to);
  if (occupant && occupant.color === side) return `${owner(side, user)} own ${PIECE_NAME[occupant.type]} already stands on ${to}`;
  if (type === "k") {
    const from = mine[0] as string;
    const df = Math.abs(from.charCodeAt(0) - to.charCodeAt(0));
    const dr = Math.abs(Number(from[1]) - Number(to[1]));
    if (df > 1 || dr > 1) return `the king on ${from} cannot reach ${to}`;
    // The square is covered: read the attackers with the king lifted off its square (a slider sees through it).
    const lifted = new Chess(fen);
    lifted.remove(from as Square);
    const covers = lifted.attackers(to as Square, enemy) as string[];
    if (covers.length) {
      const by = covers.map((sq) => `${owner(enemy, user)} ${PIECE_NAME[pieceAt(fen, sq)!.type]} on ${sq}`).join(" and ");
      return `${checkText ? `${checkText}, and ` : ""}${to} is covered by ${by}`;
    }
    return checkText ? `${checkText}, and the king cannot go to ${to}` : `the king cannot go to ${to}`;
  }
  // Which of the side's pieces of that type could reach the square on an empty-enough board (geometry).
  const reach = mine.filter((from) => {
    const probe = new Chess(fen);
    // Ask chess.js with the side to move set and any check ignored: put the piece's own king out of the way.
    try {
      const moves = probe.moves({ square: from as Square, verbose: true });
      if (moves.some((x) => x.to === to)) return true;
    } catch {
      return false;
    }
    return attackersOf(fen, to, side).includes(from) || (type === "p" && from[0] === to[0]);
  });
  if (reach.length === 0) return `no ${SIDE[side].toLowerCase()} ${PIECE_NAME[type]} can reach ${to}`;
  const pinned = pinsIn(fen).find((p) => p.absolute && reach.includes(p.pinned));
  if (pinned) {
    return `the ${PIECE_NAME[type]} on ${pinned.pinned} is pinned to the king by ${owner(enemy, user)} ${PIECE_NAME[pieceAt(fen, pinned.pinner)!.type]} on ${pinned.pinner}`;
  }
  if (checkText) return `${checkText}, and ${san.replace(/[+#]+$/, "")} does not deal with it`;
  return `it does not leave the king safe`;
}

/**
 * The what-if a question asks about, read by code: "none" when the question asks none (or names no move), else
 * the move and where it is played, legal or not.
 */
export function typedWhatIf(question: string, scope: VerifyScope): TypedWhatIf {
  if (!CUE_RE.test(question)) return { kind: "none" };
  const claims = extractClaims(question);
  const sans = claims.sans;
  if (sans.length === 0) return { kind: "none" };
  // Round 9 (run 8 #2: "What should I have played instead of 10.Bh6, and why is it better?" was answered as a what-if
  // of 10.Bh6): a move named only after "instead of" is the move to replace, not one to try.
  if (sans.length === 1 && /\binstead\s+of\s+(?:my\s+|the\s+|your\s+)?(?:move\s+)?(?:\d{1,3}\s*(?:\.\.\.|…|\.)\s*)?$/i.test(claims.text.slice(0, sans[0]!.start))) return { kind: "none" };
  // "If I had played 29.Kf2 instead of 29.Qf1": the move asked about is the one before "instead of", not the last one.
  const insteadOf = sans.findIndex((t, k) => k + 1 < sans.length && /^\s*,?\s*instead\s+of\s+$/i.test(claims.text.slice(t.end, sans[k + 1]!.start).replace(/\d{1,3}(?:\.\.\.|…|\.)\s?$/, "")));
  const ti = insteadOf >= 0 ? insteadOf : sans.length - 1;
  const target = sans[ti]!;
  // The move it answers: a reply pair ("answered 12.Qg5+ with Kf8"), else the token before it in another line.
  const reply = claims.replies.find((r) => r.reply === ti);
  const anchorIdx = reply ? reply.to : ti > 0 && sans[ti - 1]!.run !== target.run ? ti - 1 : null;
  // A line in the question ("12.Qg5+ Kf8"): the target continues it.
  const inRun = ti > 0 && sans[ti - 1]!.run === target.run ? ti - 1 : null;
  const anchorTok = inRun ?? anchorIdx;
  let fen = scope.askedFen;
  let anchor: string | null = null;
  if (anchorTok !== null) {
    let m: ResolvedMove | null = null;
    // Walk a run up to the anchor.
    const first = sans.findIndex((t) => t.run === sans[anchorTok]!.run);
    m = resolveIn(scope, sans[first]!);
    for (let k = first + 1; m && k <= anchorTok; k++) m = playSan(m.fenAfter, sans[k]!.san);
    if (!m) return { kind: "none" };
    fen = m.fenAfter;
    anchor = label(m.fenBefore, m.san);
  } else if (target.number) {
    const fens = positionsOf(scope, target);
    const legal = fens.map((f) => playSan(f, target.san)).find((x) => x !== null);
    if (legal) return { kind: "legal", fen: legal.fenBefore, uci: legal.uci, san: label(legal.fenBefore, legal.san), anchor: null };
    if (fens[0]) fen = fens[0];
  }
  const mv = playSan(fen, target.san);
  if (mv) return { kind: "legal", fen, uci: mv.uci, san: label(fen, mv.san), anchor };
  const bare = target.san.replace(/^\d+(?:\.\.\.|…|\.)\s?/, "");
  const shown = label(fen, bare);
  const reason = illegalReason(fen, bare, scope.userColor);
  const text = `${shown} is not legal${anchor ? ` after ${anchor}` : ""}: ${reason}.`;
  return { kind: "illegal", fen, san: shown, anchor, reason, text: text.charAt(0).toUpperCase() + text.slice(1) };
}

/**
 * FIX-C round 6 (run 4: "What if I play 23.Qxf6+?" got "The engine could not evaluate this line for me just now" and
 * nothing else): a legal what-if when the engine is unavailable is answered by code. It says so plainly, then what the
 * position itself shows: what the move takes, whether it is check, and which pieces can take the moved piece. Each
 * sentence is for the verifier like any other (the caller drops one that does not pass).
 */
export function whatIfWithoutEngine(fen: string, uci: string, userColor: Color): string[] {
  const c = new Chess(fen);
  let m;
  try {
    m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return [];
  }
  const mover = m.color as Color;
  const own = (color: Color) => (color === userColor ? "your" : "your opponent's");
  const name = label(fen, m.san);
  const out: string[] = [`The engine is unavailable right now, so I can't give the line after ${name}.`];
  if (m.captured) out.push(`${name} takes ${own(mover === "w" ? "b" : "w")} ${PIECE_NAME[m.captured as PieceType]} on ${m.to}.`);
  if (c.inCheck()) out.push(c.isCheckmate() ? `${name} is checkmate.` : `${name} gives check.`);
  if (!c.isCheckmate()) {
    const takers = attackersOf(m.after, m.to, mover === "w" ? "b" : "w").flatMap((sq) => {
      const p = pieceAt(m.after, sq);
      return p ? [`${own(p.color)} ${PIECE_NAME[p.type]} on ${sq}`] : [];
    });
    if (takers.length > 0) {
      const list = takers.length === 1 ? takers[0]! : `${takers.slice(0, -1).join(", ")} and ${takers[takers.length - 1]!}`;
      out.push(`After ${name}, ${own(mover)} ${PIECE_NAME[m.piece as PieceType]} on ${m.to} can be taken by ${list}.`);
    }
  }
  return out;
}
