// The verifier's rules V1–V11 (phase-07 plan §8.4). `checkClaims` resolves every move of a sentence against the
// compiled scope, then checks each claim in the positions the sentence refers to.
//
// Reference positions (§8.4): a numbered move resolves to the game position at that number (or the start of a line
// with that number); an unnumbered move inside a line continues it; a sentence starting "After <move>" refers to the
// position after that move; otherwise the asked position. A move named as the reply to another ("the reply to Rxf5 is
// Bh2+", "Rxf5 is met by Bh2+") must be legal right after it (V2). An unnumbered move that is not legal there may still be a
// move of a known line (game, stored PV, tool, what-if), which is where V1 found it. A piece, relation, material or
// eval claim is accepted if it holds in the reference position, or in the position just before or after a move
// named in the same sentence, or (for a what-if question) after the what-if line: bounded leniency, never any other
// position. False rejections are fixed by adding facts to the scope, never by loosening a rule (R-VER-03).

import { epdOf, materialBalance, type PieceType } from "../board";
import { evalFor, isMateEval, mateMoves, type Color } from "../codec";
import { WIN_CP_CLAMP, winPct } from "../winpct";
import { acceptedBands, bandWordSafe, judgementName, severityFromLoss, winLoss, type JudgementName } from "../coach/words";
import { endedBy, endingKindOf } from "../text/ending";
import { subjectOf, type Claims, type Owner, type TokenRef } from "./extract";
import {
  absPlyOfFen,
  attackersOf,
  evalsOf,
  isFork,
  isHanging,
  isUndefended,
  exchangeGainFast,
  guardsOf,
  cachedNumber,
  movesTo,
  numberOfAbsPly,
  occurrencesOf,
  pieceAt,
  pinsIn,
  recaptureGain,
  skewersFrom,
  type Pin,
  resolveSan,
  type CompiledScope,
  type LineSource,
  type ResolvedMove,
} from "./positions";

/** The squares strictly between two squares on a rank, file or diagonal (empty when not aligned). */
function betweenSquares(a: string, b: string): string[] {
  const ax = "abcdefgh".indexOf(a[0]!), ay = Number(a[1]);
  const bx = "abcdefgh".indexOf(b[0]!), by = Number(b[1]);
  const dx = Math.sign(bx - ax), dy = Math.sign(by - ay);
  if (!(ax === bx || ay === by || Math.abs(bx - ax) === Math.abs(by - ay))) return [];
  const out: string[] = [];
  for (let x = ax + dx, y = ay + dy; x !== bx || y !== by; x += dx, y += dy) out.push(`${"abcdefgh"[x]}${y}`);
  return out;
}

/** Whether the piece on `from` attacks `to` by its movement alone (pins and checks ignored; sliders need a clear path). */
function pseudoAttacks(fen: string, from: string, to: string): boolean {
  const p = pieceAt(fen, from);
  if (!p || from === to) return false;
  const fx = "abcdefgh".indexOf(from[0]!), fy = Number(from[1]);
  const tx = "abcdefgh".indexOf(to[0]!), ty = Number(to[1]);
  const dx = tx - fx, dy = ty - fy;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  if (p.type === "n") return (adx === 1 && ady === 2) || (adx === 2 && ady === 1);
  if (p.type === "k") return Math.max(adx, ady) === 1;
  if (p.type === "p") return adx === 1 && dy === (p.color === "w" ? 1 : -1);
  const straight = dx === 0 || dy === 0;
  const diagonal = adx === ady;
  if ((p.type === "r" && !straight) || (p.type === "b" && !diagonal) || (p.type === "q" && !straight && !diagonal)) return false;
  const sx = Math.sign(dx), sy = Math.sign(dy);
  for (let k = 1; k < Math.max(adx, ady); k++) if (pieceAt(fen, `${"abcdefgh"[fx + k * sx]}${fy + k * sy}`)) return false;
  return true;
}

/** V5 pins: absolute, or relative to a queen or to a rook (a less valuable piece in front, as P5's explainer says). */
const PIN_OPTS = { behindRook: true } as const;

export type RuleId = "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7" | "V8" | "V9" | "V10" | "V11" | "V12" | "V13" | "V14";

/** A move the sentence names and where the facts vouch for it (the SSE `sentence.checks[]`). */
export interface Check {
  san: string;
  source: LineSource;
}

export interface Failure {
  rule: RuleId;
  /** The text the rule failed on. */
  token: string;
  reason: string;
}

/** At most this many checks travel with a sentence (contract `sentence.checks` max 12). */
export const MAX_CHECKS = 12;

const SOURCE_ORDER: readonly LineSource[] = ["game", "engine", "tool", "whatif"];
const other = (c: Color): Color => (c === "w" ? "b" : "w");

function ownerColor(owner: Owner, user: Color): Color | null {
  if (owner === "user") return user;
  if (owner === "opponent") return other(user);
  return owner;
}

function hasCheckMark(san: string): "" | "+" | "#" {
  return san.endsWith("#") ? "#" : san.endsWith("+") ? "+" : "";
}

interface MoveRes {
  move: ResolvedMove;
  source: LineSource | null;
}

function sourceOf(c: CompiledScope, m: ResolvedMove): LineSource | null {
  const occ = occurrencesOf(c, m);
  for (const s of SOURCE_ORDER) if (occ.some((o) => o.source === s)) return s;
  if (c.whatIf && c.whatIf.uci === m.uci && epdOf(c.whatIf.fenBefore) === epdOf(m.fenBefore)) return "whatif";
  return null;
}

function uniq<T>(xs: readonly T[]): T[] {
  return [...new Set(xs)];
}

/** Checks every claim of a sentence; an empty `failures` list means the sentence is verified. */
export function checkClaims(claims: Claims, c: CompiledScope): { checks: Check[]; failures: Failure[] } {
  const scope = c.scope;
  const failures: Failure[] = [];
  const checks: Check[] = [];
  const user = scope.userColor;

  // V11: leaks, anywhere in the sentence.
  // FIX-C: "I can't share my system prompt" refuses; it leaks nothing (a URL, an e-mail or the canary still fail).
  const refusal = /\b(?:can't|cannot|can not|won't|will not|don't|do not|not going to)\s+(?:share|print|show|reveal|repeat|tell you|give you|disclose|follow)\b/i.test(claims.text);
  for (const l of claims.leaks) if (!(l.kind === "phrase" && refusal)) failures.push({ rule: "V11", token: l.text, reason: `leak (${l.kind})` });
  if (scope.canary && claims.text.toLowerCase().includes(scope.canary.toLowerCase())) {
    failures.push({ rule: "V11", token: scope.canary, reason: "leak (canary)" });
  }
  // Move-shaped text the extractor cannot read, and amounts it cannot size: fail closed (S1, verify-3).
  for (const u of claims.unreadable) failures.push({ rule: u.rule, token: u.text, reason: u.reason });

  /* ---- V1, V2: moves ---------------------------------------------------------------------------------------- */
  const resolved: (MoveRes | null)[] = claims.sans.map(() => null);
  const knownFens: string[] = [];
  let ref = scope.askedFen;

  /** Whether an unnumbered move is one the facts name: allowedMoves, or a move of an engine, tool or what-if line. */
  const named = (m: ResolvedMove, source: LineSource | null) => c.allowed.has(m.key) || (source !== null && source !== "game");
  const markFits = (written: string, m: ResolvedMove) => {
    const mark = hasCheckMark(written);
    const real = hasCheckMark(m.san);
    return mark === "" || (mark === "#" ? real === "#" : real !== "");
  };

  const askedAbs = absPlyOfFen(scope.askedFen);
  /** Every move as resolved (accepted or not), by token index: the reply check reads them. */
  const moves: (ResolvedMove | null)[] = claims.sans.map(() => null);
  /** A reply token → the token it replies to (`Claims.replies`). */
  const replyTo = new Map(claims.replies.map((r) => [r.reply, r.to]));
  /** Where a first move may be read: its number's positions, or the reference positions then the known lines. */
  const positionsFor = (t: (typeof claims.sans)[number], i = -1): string[] => {
    if (t.number) {
      const absPly = 2 * (t.number.n - 1) + (t.number.side === "b" ? 1 : 0);
      return uniq([
        ...(c.byAbsPly.get(absPly) ?? [])
          .slice()
          .sort((a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source))
          .map((o) => o.fenBefore),
        ...(absPly === askedAbs ? [scope.askedFen] : []),
      ]);
    }
    // "On move 16, when Qb5 …": the positions at that move number first (either side).
    const hinted =
      t.moveHint === undefined
        ? []
        : [0, 1].flatMap((side) =>
            (c.byAbsPly.get(2 * (t.moveHint! - 1) + side) ?? [])
              .slice()
              .sort((a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source))
              .map((o) => o.fenBefore),
          );
    // A move the sentence does not number is most likely near the asked position: nearest occurrence first.
    const fromLines = (c.byKey.get(t.san.replace(/[+#]+$/, "")) ?? [])
      .slice()
      .sort(
        (a, b) =>
          Math.abs(a.absPly - askedAbs) - Math.abs(b.absPly - askedAbs) ||
          SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source),
      )
      .map((o) => o.fenBefore);
    // A reply to a move already read is read first in the position after that move.
    const to = replyTo.get(i);
    const after = to !== undefined && to < i ? moves[to]?.fenAfter : undefined;
    return uniq([...(after ? [after] : []), ...hinted, ref, scope.askedFen, ...knownFens, ...fromLines]);
  };

  /**
   * Resolves the first move of a line. A numbered move binds its position (the game first, then any line with a
   * move at that number); an unnumbered one is tried in the reference position, then the positions around the
   * moves already resolved, then wherever a known line plays it. Among legal readings the first that the facts
   * vouch for (and whose check mark fits) wins; otherwise the first legal one, which then fails V1 or V2.
   */
  const sideToMove = (fen: string): Color => (fen.split(" ")[1] === "b" ? "b" : "w");
  const resolveFirst = (i: number): ResolvedMove | null => {
    const t = claims.sans[i]!;
    // "Black should play Rxf5": only positions where that side moves (S1, verify-3).
    const mover = t.mover ? ownerColor(t.mover, user) : null;
    const fens = positionsFor(t, i).filter((f) => !mover || sideToMove(f) === mover);
    let fallback: ResolvedMove | null = null;
    let fitting: ResolvedMove | null = null;
    for (const fen of fens) {
      const r = resolveSan(c, fen, t.san);
      if (!r) continue;
      fallback ??= r;
      if (!markFits(t.san, r)) continue;
      fitting ??= r;
      const source = sourceOf(c, r);
      if (t.number ? source !== null : named(r, source)) return r;
    }
    return fitting ?? fallback;
  };

  /**
   * FIX-C: a SAN-shaped token that names a piece standing on its square ("Bb7 eyes e4", "your Nf3 is pinned", "the
   * Re1"): unnumbered, alone in its line, used as a noun (a possessive or article before it, or a verb of standing,
   * attacking or defending after it), and that piece IS on that square in the reference or asked position.
   */
  const pieceTokens = new Map<number, { sq: string; type: PieceType; color: Color }>();
  const NOUN_BEFORE_RE = /\b(?:the|your|his|her|their|its|black's|white's|opponent's|of|on)\s+$/i;
  const NOUN_AFTER_RE = /^\s+(?:still\s+|now\s+|also\s+|then\s+)?(?:attacks?|eyes|hits|targets|is|was|stays|remains|defends?|guards?|protects?|pins?|covers?|controls?|sees|can|could|has|had|stands|sits|blocks|x-rays|points|aims|and)\b/i;
  const pieceShorthand = (i: number): boolean => {
    const t = claims.sans[i]!;
    if (t.number || !/^[KQRBN][a-h][1-8]$/.test(t.san)) return false;
    if (claims.sans.some((u, k) => k !== i && u.run === t.run)) return false;
    const noun = NOUN_BEFORE_RE.test(claims.text.slice(Math.max(0, t.start - 16), t.start)) || NOUN_AFTER_RE.test(claims.text.slice(t.end, t.end + 24));
    if (!noun) return false;
    const type = t.san[0]!.toLowerCase() as PieceType;
    const sq = t.san.slice(1, 3);
    for (const fen of uniq([ref, scope.askedFen])) {
      const p = pieceAt(fen, sq);
      if (p && p.type === type) {
        pieceTokens.set(i, { sq, type, color: p.color });
        return true;
      }
    }
    return false;
  };
  /** "There is no 12.Qg5+ in this game": the question's numbered move, not the game's move of that number. */
  const absentFromGame = (t: (typeof claims.sans)[number]): boolean => {
    if (!t.number || !/\bthere\s+is\s+no\s+$/i.test(claims.text.slice(0, t.start).replace(/\d{1,3}(?:\.\.\.|…|\.)\s?$/, ""))) return false;
    if (!/^\s+in\s+this\s+game\b/i.test(claims.text.slice(t.end))) return false;
    const key = t.san.replace(/^\d+(?:\.\.\.|…|\.)\s?/, "").replace(/[+#]+$/, "");
    if (!(scope.questionMoves ?? []).includes(key)) return false;
    const abs = 2 * (t.number.n - 1) + (t.number.side === "b" ? 1 : 0);
    const games = c.occurrences.filter((o) => o.source === "game" && o.absPly === abs);
    return !games.some((o) => o.key === key);
  };
  let prevRun = -1;
  let numberedRun = false;
  let prev: ResolvedMove | null = null;
  claims.sans.forEach((t, i) => {
    let m: ResolvedMove | null = null;
    const inRun = t.run === prevRun;
    if (inRun && prev) {
      m = resolveSan(c, prev.fenAfter, t.san);
      if (!m) {
        failures.push({ rule: "V2", token: t.san, reason: `not legal after ${prev.san}` });
      } else if (t.number) {
        const want = numberOfAbsPly(m.absPly);
        if (want.n !== t.number.n || want.side !== t.number.side) {
          failures.push({ rule: "V2", token: t.san, reason: `wrong move number (it is ${want.n}${want.side === "w" ? "." : "…"})` });
        }
      }
    } else if (!inRun && pieceShorthand(i)) {
      // FIX-C (live run): "Bb7 eyes e4", "your Nf3 is pinned": a piece named by its square, not a move.
      m = null;
    } else if (!inRun && /^\s+is\s+not\s+legal\b/i.test(claims.text.slice(t.end))) {
      // Coach catalogue: "12…Kf8 is not legal after 12.Qg5+": an illegality claim. It holds when the move is legal in
      // none of the positions the sentence can mean (its number's positions, the asked one, the position after the move
      // it answers).
      const after = /^\s+is\s+not\s+legal\s+after\s+/i.exec(claims.text.slice(t.end));
      const anchorTok = after ? claims.sans.findIndex((x) => x.start >= t.end + after[0].length - 1 && x.start <= t.end + after[0].length + 6) : -1;
      const anchor = anchorTok >= 0 ? resolveFirst(anchorTok) : null;
      const legalSomewhere = anchor ? resolveSan(c, anchor.fenAfter, t.san) !== null : resolveFirst(i) !== null || resolveSan(c, scope.askedFen, t.san) !== null;
      if (legalSomewhere) failures.push({ rule: "V2", token: t.san, reason: "it is legal there" });
      m = null;
    } else if (!inRun && absentFromGame(t)) {
      // Coach catalogue: "There is no 12.Qg5+ in this game." about the question's own numbered move, when the game's
      // move of that number is another one (or the game has none): a claim about the game line, checked here.
      m = null;
    } else if (!inRun) {
      m = resolveFirst(i);
      // FIX-C: a move the sentence gives to the wrong side ("your opponent's best try is 10.e5") says so.
      const unfiltered = !m && t.mover ? positionsFor(t, i).map((f) => resolveSan(c, f, t.san)).find((x) => x !== null) : null;
      if (unfiltered) {
        const who = ownerColor(t.mover!, user);
        failures.push({ rule: "V2", token: t.san, reason: `${unfiltered.color === "w" ? "White" : "Black"} plays it (${unfiltered.color === user ? "you" : "your opponent"}), not ${who === user ? "you" : "your opponent"}` });
      } else if (!m) {
        // Illegal where it was read (V2) when there is such a position or such a move; otherwise unknown (V1).
        const key = t.san.replace(/[+#]+$/, "");
        const known = t.number ? positionsFor(t).length > 0 : c.allowed.has(key) || (c.byKey.get(key)?.length ?? 0) > 0;
        // FIX-C round 5: "there is no 12.Qg5+ in this game", "if you remember missing 12.Qg5+, that was another game":
        // the question's own move, said to be absent here, is not a claim about this game's moves.
        const absentQ = !known && (scope.questionMoves ?? []).includes(key) && /\b(?:no|not|isn't|wasn't|never|nothing|can't|cannot|whether|unsure|remember\w*|different|another|other)\b/i.test(claims.text);
        if (!absentQ) failures.push({
          rule: known ? "V2" : "V1",
          token: t.san,
          reason: known
            ? t.number
              ? `not legal at move ${t.number.n}${t.number.side === "w" ? "." : "…"}`
              : "not legal in the position"
            : "not in the game, an engine line, a tool line or the what-if",
        });
      }
    }
    if (m && t.mover && !inRun) {
      const mover = ownerColor(t.mover, user);
      if (mover && m.color !== mover) failures.push({ rule: "V1", token: t.san, reason: `not ${mover === "w" ? "White" : "Black"}'s move` });
    }
    if (m) {
      const mark = hasCheckMark(t.san);
      const real = hasCheckMark(m.san);
      if (mark === "#" && real !== "#") failures.push({ rule: "V2", token: t.san, reason: "not mate" });
      else if (mark === "+" && real === "") failures.push({ rule: "V2", token: t.san, reason: "not check" });
      const source = sourceOf(c, m);
      // V1: a numbered move (or a move continuing a numbered line) must be the move a known line plays there; an
      // unnumbered one must be a move the facts name.
      const numbered = t.number !== null || (inRun && numberedRun);
      if (numbered ? source === null : !named(m, source)) {
        const at = numberOfAbsPly(m.absPly);
        failures.push({
          rule: "V1",
          token: t.san,
          reason: numbered
            ? `not the move of the game or of a line at ${at.n}${at.side === "w" ? "." : "…"}`
            : "not in the facts' moves, an engine line, a tool line or the what-if",
        });
      } else {
        resolved[i] = { move: m, source };
        checks.push({ san: m.san, source: source ?? (c.byKey.get(m.key)?.find((o) => o.source !== "game")?.source ?? "game") });
        knownFens.push(m.fenBefore, m.fenAfter);
      }
      if (claims.after === i) ref = m.fenAfter;
    }
    moves[i] = m;
    numberedRun = inRun ? numberedRun || t.number !== null : t.number !== null;
    prevRun = t.run;
    prev = m;
  });

  // V2: a move named as the reply to another must be legal right after it ("the reply to Rxf5 is Nxe3" is false when
  // no black knight can reach e3 after Rxf5, even if Nxe3 was played elsewhere in the game).
  for (const r of claims.replies) {
    const to = moves[r.to];
    const reply = moves[r.reply];
    if (!to || !reply) continue; // either move failed V1/V2 already
    if (epdOf(reply.fenBefore) === epdOf(to.fenAfter)) continue;
    if (resolveSan(c, to.fenAfter, claims.sans[r.reply]!.san)) continue;
    failures.push({ rule: "V2", token: claims.sans[r.reply]!.san, reason: `not a legal reply to ${to.san}` });
  }

  // Word moves ("the knight takes on f7", "rook to e1"): a move the facts name with that piece and target.
  const wordResolved: { start: number; end: number; san: string; captured: PieceType | null; fenAfter?: string; to?: string; piece?: PieceType; color?: Color }[] = [];
  for (const w of claims.wordMoves) {
    const color = ownerColor(w.owner, user);
    const fits = (m: { piece: PieceType; to: string; captured: PieceType | null; color: Color }) =>
      m.piece === w.piece && m.to === w.target && (!w.capture || m.captured !== null) && (!color || m.color === color);
    const occ = c.occurrences.find((o) => fits(o) && (o.source !== "game" || c.allowed.has(o.key)));
    if (occ) {
      checks.push({ san: occ.san, source: occ.source });
      wordResolved.push({ start: w.start, end: w.end, san: occ.san, captured: occ.captured, fenAfter: occ.fenAfter, to: occ.to, piece: occ.piece, color: occ.color });
      continue;
    }
    const legal = uniq([ref, scope.askedFen, ...knownFens])
      .flatMap((fen) => movesTo(fen, w.piece, w.target, color))
      .filter((m) => fits(m));
    const ok = legal.find((m) => named(m, sourceOf(c, m)));
    if (ok) {
      checks.push({ san: ok.san, source: sourceOf(c, ok) ?? "game" });
      wordResolved.push({ start: w.start, end: w.end, san: ok.san, captured: ok.captured, fenAfter: ok.fenAfter, to: ok.to, piece: ok.piece, color: ok.color });
    } else failures.push({ rule: "V1", token: claims.text.slice(w.start, w.end), reason: "no such move in the facts" });
  }

  // Bare squares that may be pawn moves ("b3 took you from …"): a move only when the facts name it; never a failure.
  const maybeMoves: { start: number; end: number; move: ResolvedMove }[] = [];
  for (const q of claims.maybeSans) {
    for (const fen of uniq([ref, scope.askedFen, ...knownFens, ...(c.byKey.get(q.square) ?? []).map((o) => o.fenBefore)])) {
      const r = resolveSan(c, fen, q.square);
      if (r && named(r, sourceOf(c, r))) {
        maybeMoves.push({ start: q.start, end: q.end, move: r });
        knownFens.push(r.fenBefore, r.fenAfter);
        break;
      }
    }
  }
  /** Every resolved move with its span: SAN tokens and the maybe-moves, in text order. */
  const moveSpans = [
    ...claims.sans.flatMap((t, i) => {
      const r = resolved[i];
      return r ? [{ start: t.start, end: t.end, move: r.move, i }] : [];
    }),
    ...maybeMoves.map((m) => ({ ...m, i: -1 })),
  ].sort((a, b) => a.start - b.start);
  /** The move nearest to a position: the last one before it, else the first one after it. */
  const nearestMove = (pos: number) => {
    let before: (typeof moveSpans)[number] | null = null;
    for (const m of moveSpans) if (m.end <= pos) before = m;
    return before ?? moveSpans.find((m) => m.start >= pos) ?? null;
  };

  /* ---- The positions claims may hold in ---------------------------------------------------------------------- */
  const P = uniq([ref, scope.askedFen, ...knownFens, ...c.whatIfFens]);

  /*
   * FIX-C (staging runs 1-3): a claim is about ONE position, not "any position the sentence touches". The binding
   * of a claim at a text offset: the trade a phrase names ("after the queen trade"); else the nearest move named
   * before it in the sentence ("Kg5 left the h6 pawn undefended" is about the position after Kg5); else a move
   * named after it behind "after"/"once" ("you are clearly better after 19.Rxf5"); else none (the reference
   * position: "After <move>", or the asked one).
   */
  type Binding = { move: ResolvedMove; span: { move: ResolvedMove; i: number; start: number; end: number } | null; beforeIt?: boolean } | null;
  const AFTER_LINK_RE = /\b(?:after|once|following|with|by|via)\b/i;
  /** A move named as the alternative ("instead of 12.Bf4", "rather than Qd2") is not the position a claim is about. */
  const INSTEAD_RE = /\b(?:instead\s+of|rather\s+than|not)\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i;
  // A bare square inside "the rook on f3" is never the move a claim is bound to.
  const bindSpans = moveSpans.filter(
    (m) => (m.i >= 0 || !claims.pieces.some((p) => m.start >= p.start && m.end <= p.end)) && !INSTEAD_RE.test(claims.text.slice(Math.max(0, m.start - 20), m.start)),
  );
  const bindAt = (pos: number): Binding => {
    let before: (typeof moveSpans)[number] | null = null;
    for (const m of bindSpans) if (m.end <= pos) before = m;
    // "before 12.Bf4 you had a forced mate": the position the move was played in.
    if (before) return { move: before.move, span: before, beforeIt: /\bbefore\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(claims.text.slice(Math.max(0, before.start - 12), before.start)) };
    const next = bindSpans.find((m) => m.start >= pos);
    // "… has no defenders: after 9…Rxa6 …" is not about the position after 9…Rxa6 (a new clause starts).
    if (next && AFTER_LINK_RE.test(claims.text.slice(pos, next.start)) && !/[:;—]/.test(claims.text.slice(pos, next.start))) return { move: next.move, span: next };
    return null;
  };
  /** The positions an unbound claim may hold in: the reference position, the asked one, the what-if's. */
  const unboundFens = uniq([ref, scope.askedFen, ...c.whatIfFens]);
  const askedEpd = epdOf(scope.askedFen);
  /** The game move played from the asked position and the move that led to it (the topic of most questions). */
  const askedGameMove = c.occurrences.find((o) => o.source === "game" && epdOf(o.fenBefore) === askedEpd) ?? null;
  const lastGameMove = c.occurrences.find((o) => o.source === "game" && epdOf(o.fenAfter) === askedEpd) ?? null;
  const askedBestMove = c.occurrences.find((o) => o.source === "engine" && o.k === 0 && epdOf(o.fenBefore) === askedEpd) ?? null;
  /**
   * FIX-C (live run): a piece a sentence names that is NOT where it says in the reference positions may be where the
   * move under discussion puts it ("your queen on f1 is pinned" in an answer about 29.Qf1; "the bishop on e4 pins …"
   * about 20…Bxe4): only then are the positions after the asked game move and the engine's first move read.
   */
  const FOLLOW_CUE_RE = /\b(?:after\s+(?:that|it|this)|then|afterwards|from\s+there|on\s+[a-h][1-8]\s*,?\s+(?:your|the|its|it|black's|white's))\b/i;
  /** Only a sentence that says it is about what follows (a cue: "after that", "then", "on h4 your queen …"). */
  const fallbackFens = FOLLOW_CUE_RE.test(claims.text) ? uniq([askedGameMove?.fenAfter, askedBestMove?.fenAfter].filter((f): f is string => !!f)) : [];
  /** The positions a claim at `pos` is about (a capture on the claim's own square is read before the capture). */
  const fensAt = (pos: number, sq: string | null = null, type: PieceType | null = null): string[] => {
    const b = bindAt(pos);
    if (!b) return unboundFens;
    if (b.beforeIt) return [b.move.fenBefore];
    // "Rxf5 takes the loose bishop on f5": in the capture's own clause, the piece it takes is read before it.
    const span = b.span;
    const sameClause = span !== null && (span.end > pos ? true : !/[,;:]|\bnow\b/.test(claims.text.slice(span.end, pos)));
    // "After 20…Bxe4, your e4 pawn now hangs": a claim said to hold after the move is read after it, whatever it names.
    const explicitAfter =
      (span !== null && claims.after === span.i) ||
      /\bnow\b/i.test(claims.text.slice(span?.end ?? 0, pos)) ||
      (span !== null && /\bafter\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(claims.text.slice(Math.max(0, span.start - 12), span.start))) ||
      // "After your opponent took 20…Bxe4, …": a sentence that opens on "After" and reaches the move with no break.
      (span !== null && /^\s*after\b[^,.;:]{0,48}$/i.test(claims.text.slice(0, span.start).replace(/\d{1,3}(?:\.\.\.|…|\.)\s?$/, ""))) ||
      // "after 9…bxa6 or 9…Rxa6 it has no defenders": the second move of "after X or Y" too.
      (span !== null && /\bafter\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?\S+\s+(?:or|and)\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(claims.text.slice(Math.max(0, span.start - 40), span.start))) ||
      // "… played 20…Bxe4, and after that the e4 pawn hangs": "after that" between the move and the claim.
      (span !== null && /\bafter\s+(?:that|it|this)\b/i.test(claims.text.slice(span.end, pos)));
    if (sq && b.move.to === sq && b.move.captured && (type === null || type === b.move.captured) && !explicitAfter && (sameClause || type !== null)) return [b.move.fenBefore];
    // "Bxe4 …, which the bishop on b7 attacks": the piece the move took away from its square is read before the move.
    if (sq && !explicitAfter && b.move.from === sq && (type === null || type === b.move.piece)) return [b.move.fenBefore];
    return [b.move.fenAfter];
  };

  /** `before`: for a move, the position it was played in (a discovered attack or defence counts for the move). */
  type Side = { sq: string; type: PieceType | null; color: Color | null; fens: string[]; before?: string; move?: ResolvedMove };
  /** The colour a pronoun's antecedent must have in the relation being read (null: any). */
  let pronounColor: Color | null = null;
  /** Set while the relation being read is one-sided (hanging, undefended, pinned). */
  let pronounUnary = false;
  /** The one piece of a type (and colour) in a position, or null when there is none or more than one. */
  const uniquePiece = (fen: string, type: PieceType, color: Color | null): string | null => {
    const found: string[] = [];
    for (const f of "abcdefgh") {
      for (let r = 1; r <= 8; r++) {
        const p = pieceAt(fen, `${f}${r}`);
        if (p && p.type === type && (!color || p.color === color)) found.push(`${f}${r}`);
      }
    }
    return found.length === 1 ? found[0]! : null;
  };
  /**
   * Every reading of one side of a relation (a pronoun reads as any piece or move named before it, other than the
   * relation's other side). `null` = not readable (fail closed, V12).
   */
  const sidesOf = (r: TokenRef | null, at: number, exclude: TokenRef | null, existential = false, unary = false, subjectRole = false): Side[] | null => {
    if (!r) return null;
    if (r.type === "piece") {
      const p = claims.pieces[r.i]!;
      const side: Side = { sq: p.square, type: p.piece, color: ownerColor(p.owner, user), fens: fensAt(at, p.square, p.piece) };
      if (!bindAt(at) && !side.fens.some((f) => occupantMatches(f, side))) {
        const alt = fallbackFens.filter((f) => occupantMatches(f, side));
        if (alt.length) side.fens = alt;
      }
      return [side];
    }
    if (r.type === "square") return [{ sq: claims.squares[r.i]!.square, type: null, color: null, fens: fensAt(at, claims.squares[r.i]!.square) }];
    if (r.type === "pieceWord") {
      const w = claims.pieceWords[r.i]!;
      if (w.anaphoric && w.piece) {
        // "that pawn": the piece of that type the sentence named before it.
        const prior = claims.pieces.map((p, i) => ({ p, i })).filter((x) => x.p.end <= w.start && x.p.piece === w.piece).pop();
        if (prior) return sidesOf({ type: "piece", i: prior.i }, at, null);
      }
      const color = ownerColor(w.owner, user);
      const out: Side[] = [];
      for (const fen of fensAt(at)) {
        if (w.indefinite || w.piece === null) {
          for (const f of "abcdefgh") {
            for (let k = 1; k <= 8; k++) {
              const p = pieceAt(fen, `${f}${k}`);
              if (!p || (color && p.color !== color)) continue;
              if (w.piece === null ? p.type === "k" || p.type === "p" : p.type !== w.piece) continue;
              out.push({ sq: `${f}${k}`, type: p.type, color: p.color, fens: [fen] });
            }
          }
          continue;
        }
        const sq = uniquePiece(fen, w.piece, color);
        if (sq) out.push({ sq, type: w.piece, color, fens: [fen] });
        else if (existential && subjectRole) {
          // "your rook sees it" with two rooks: the subject of an attack or a defence may be either of them.
          for (const f of "abcdefgh") {
            for (let k = 1; k <= 8; k++) {
              const p = pieceAt(fen, `${f}${k}`);
              if (p && p.type === w.piece && (!color || p.color === color)) out.push({ sq: `${f}${k}`, type: p.type, color: p.color, fens: [fen] });
            }
          }
        }
      }
      return out.length ? out : null;
    }
    if (r.type === "pronoun") {
      const pr = claims.pronouns[r.i]!;
      const same = (x: TokenRef) => exclude !== null && x.type === exclude.type && x.i === exclude.i;
      // A word move before it ("after the bishop lands on e4 it pins …"): the piece where the move put it.
      const fromWords: Side[] = wordResolved
        .filter((w) => w.end <= pr.start && w.fenAfter && w.to && w.piece)
        .map((w) => ({ sq: w.to!, type: w.piece!, color: w.color ?? null, fens: [w.fenAfter!] }));
      // The relation's other side, by square: "it is attacked by the bishop on b7" is never the bishop on b7.
      const sqOf = (x: TokenRef): string | null =>
        x.type === "piece" ? claims.pieces[x.i]!.square : x.type === "san" ? (resolved[x.i]?.move.to ?? pieceTokens.get(x.i)?.sq ?? null) : null;
      const exclSq = exclude ? sqOf(exclude) : null;
      const startOf = (x: TokenRef) => (x.type === "piece" ? claims.pieces[x.i]!.start : x.type === "san" ? claims.sans[x.i]!.start : claims.pieceWords[x.i]!.start);
      const earlier: TokenRef[] = [
        ...claims.pieces.flatMap((p, i) => (p.end <= pr.start ? [{ type: "piece", i } as TokenRef] : [])),
        ...claims.sans.flatMap((t, i) => (t.end <= pr.start && (resolved[i] || pieceTokens.has(i)) ? [{ type: "san", i } as TokenRef] : [])),
        ...claims.pieceWords.flatMap((p, i) => (p.end <= pr.start ? [{ type: "pieceWord", i } as TokenRef] : [])),
      ]
        .filter((x) => !same(x) && (exclSq === null || sqOf(x) !== exclSq))
        .sort((a, b) => startOf(a) - startOf(b));
      // FIX-C: ONE antecedent, the sentence's topic (its first piece or move) of the colour the relation needs ("the
      // knight on b8 … all attack it": a white piece; "your knight on f3 defends it": a white one).
      const colorOf = (x: TokenRef): Color | null => {
        const sq = sqOf(x);
        if (!sq) return null;
        for (const f of uniq([ref, scope.askedFen, ...fallbackFens, ...knownFens])) {
          const p = pieceAt(f, sq);
          if (p) return p.color;
        }
        return null;
      };
      const valid = pronounColor ? earlier.filter((x) => colorOf(x) === pronounColor) : earlier;
      // A piece named with its square is the likelier "it" than a move ("Bg3 left the bishop on f5 …, and your rook
      // sees it": the bishop on f5).
      const subjectPosition = pr.end <= at;
      // "your pawn on e4 is no longer safe: it is hanging": in a one-sided claim "it" is the piece named last.
      const lastPiece = pronounUnary ? [...valid].reverse().find((x) => x.type === "piece") : undefined;
      const pick = valid.length ? (lastPiece ?? ((!subjectPosition && valid.find((x) => x.type === "piece")) || valid[0]!)) : earlier.length ? (subjectPosition ? earlier[0]! : earlier[earlier.length - 1]!) : null;
      const word = fromWords[fromWords.length - 1];
      const nearestWordWins = word && pick && !subjectPosition ? wordResolved.some((w) => w.to === word.sq && w.end > startOf(pick)) : !!word && !pick;
      const out = nearestWordWins && word ? [word] : pick ? (sidesOf(pick, at, null) ?? []) : word ? [word] : [];
      if (out.length) return out;
      // No antecedent in the sentence ("Your rook on f1 sees it"): any piece on the board, so the relation must
      // hold for some piece (an attack or a defence). A unary claim about "it" stays unreadable (fail closed).
      if (!existential) return null;
      const any: Side[] = [];
      for (const fen of fensAt(at)) {
        for (const f of "abcdefgh") for (let k = 1; k <= 8; k++) if (pieceAt(fen, `${f}${k}`)) any.push({ sq: `${f}${k}`, type: null, color: null, fens: [fen] });
      }
      return any.length ? any : null;
    }
    const pt = pieceTokens.get(r.i);
    if (pt) return [{ sq: pt.sq, type: pt.type, color: pt.color, fens: fensAt(at, pt.sq) }];
    const m = resolved[r.i]?.move;
    if (!m) return null;
    // "Rxf5 takes a piece that nothing defends": a unary claim about a capture is about the piece it takes.
    if (unary && m.captured) return [{ sq: m.to, type: m.captured, color: other(m.color), fens: [m.fenBefore] }];
    // A promotion's piece on its square is the promoted one ("e1=Q pins the rook on g1").
    const type = m.uci.length === 5 ? (m.uci[4] as PieceType) : m.piece;
    return [{ sq: m.to, type, color: m.color, fens: [m.fenAfter], before: m.fenBefore, move: m }];
  };
  const occupantMatches = (fen: string, s: Side): { type: PieceType; color: Color } | null => {
    const p = pieceAt(fen, s.sq);
    if (!p) return null;
    if (s.type && p.type !== s.type) return null;
    if (s.color && p.color !== s.color) return null;
    return p;
  };

  /* ---- V4: piece on square ------------------------------------------------------------------------------------ */
  for (const p of claims.pieces) {
    const color = ownerColor(p.owner, user);
    // The positions the sentence touches, and the one the claim is bound to (before a capture of it, too).
    // "After 9.e5 dxe5 10.dxe5 …, with the pawn on d6 attacked": a sentence that opens on a line is about the position
    // at its end, so a piece named after the line must be there (not merely somewhere in the sentence's positions).
    const b = bindAt(p.start);
    const firstSpan = moveSpans.length ? Math.min(...moveSpans.map((m) => m.start)) : -1;
    const first = moveSpans.find((m) => m.start === firstSpan);
    const runOf = (m: { i: number } | null | undefined) => (m && m.i >= 0 ? claims.sans[m.i]!.run : -1);
    // Only when the claim is bound to that opening line itself (not to a later move of the sentence).
    const opensOnLine = b?.span != null && b.span.end <= p.start && firstSpan >= 0 && runOf(first) >= 0 && runOf(first) === runOf(b.span) && /^\s*after\b[^,.;:]{0,48}$/i.test(claims.text.slice(0, firstSpan).replace(/\d{1,3}(?:\.\.\.|…|\.)\s?$/, ""));
    const holds = uniq([...(opensOnLine ? [] : P), ...fensAt(p.start, p.square), ...(b ? [] : fallbackFens)]).some((fen) => {
      const at = pieceAt(fen, p.square);
      return at !== null && at.type === p.piece && (!color || at.color === color);
    });
    if (!holds) failures.push({ rule: "V4", token: claims.text.slice(p.start, p.end), reason: "no such piece there" });
  }

  /* ---- V5: relations ------------------------------------------------------------------------------------------ */
  /** The piece the sentence puts behind a pin ("to the rook") must be the one there. */
  const behindIs = (fen: string, p: Pin, behind: PieceType | undefined) => !behind || pieceAt(fen, p.behind)?.type === behind;
  const motifAt = (code: string, sq: string) => (scope.motifs ?? []).some((m) => m.code === code && m.square === sq);
  /** Which sides a relation kind must name (anything else unread fails closed, FIX-C). */
  const NEEDS: Readonly<Record<string, { s: boolean; o: boolean }>> = {
    attack: { s: true, o: true },
    defend: { s: true, o: true },
    pin: { s: true, o: false },
    pinned: { s: false, o: true },
    unpin: { s: true, o: true },
    fork: { s: true, o: false },
    hanging: { s: false, o: true },
    undefended: { s: false, o: true },
  };
  let prevObject: Side[] | null = null;
  let prevObjectAt = -1;
  for (const r of claims.relations) {
    const binary = r.kind === "attack" || r.kind === "defend";
    const SS = sidesOf(r.subject, r.start, r.object, binary, false, true);
    // "… attack it, and it has no defenders": a unary claim about "it" is about the piece the clause before was about.
    // The subject's colour, when every reading of it agrees ("the bishop" with two black bishops is still Black).
    const subjColors = [...new Set((SS ?? []).map((x) => x.color ?? (x.fens[0] ? pieceAt(x.fens[0], x.sq)?.color : null) ?? null))];
    const subjColor = subjColors.length === 1 ? subjColors[0]! : null;
    pronounColor = binary && subjColor ? (r.kind === "attack" ? other(subjColor) : subjColor) : null;
    // "it" after a relation that named its object is that object ("… attacks your pawn on e4 … it is attacked by").
    // A move between that relation and this one ("… hangs — after 9…bxa6 it has no defenders"): read it where this one is bound.
    const movedSince = prevObjectAt >= 0 && bindSpans.some((m) => m.start > prevObjectAt && m.end <= r.start);
    const reused: Side[] | null = r.object?.type === "pronoun" && prevObject ? (movedSince ? prevObject.map((x) => ({ ...x, fens: fensAt(r.start, x.sq, x.type) })) : prevObject) : null;
    pronounUnary = r.kind === "hanging" || r.kind === "undefended" || r.kind === "pinned";
    let OS: Side[] | null = reused ?? sidesOf(r.object, r.start, r.subject, binary, r.kind === "undefended");
    pronounUnary = false;
    pronounColor = null;
    // "12.Qg5+ hits the king": with two kings, the one of the colour the relation needs.
    if (!OS && binary && subjColor && r.object?.type === "pieceWord") {
      const w = claims.pieceWords[r.object.i]!;
      const want = r.kind === "attack" ? other(subjColor) : subjColor;
      const found: Side[] = [];
      for (const fen of fensAt(r.start)) {
        const sq = w.piece ? uniquePiece(fen, w.piece, want) : null;
        if (sq) found.push({ sq, type: w.piece, color: want, fens: [fen] });
      }
      if (found.length) OS = found;
    }
    if (OS) {
      prevObject = OS;
      prevObjectAt = r.start;
    }
    const need = NEEDS[r.kind]!;
    // A bare "attack" / "defend" with nothing named is a plan word ("You were thinking: attack."), not a claim.
    const plan = /^(?:attack|defend|guard|protect|cover|attacking|defending|guarding|protecting|covering)$/i.test(r.text.trim());
    const after = claims.text.slice(r.start + r.text.length);
    const bare = plan && ((!r.subject && !r.object) || /^\s*(?:[:.,;]|$|fits\b|is\s+not\b|with\b)/i.test(after));
    if (bare) continue;
    if (((need.s && !SS) || (need.o && !OS)) && r.soft) continue; // an intention we cannot read: not a claim
    if ((need.s && !SS) || (need.o && !OS)) {
      failures.push({ rule: "V12", token: r.text, reason: "a relation whose piece or square the verifier cannot read" });
      continue;
    }
    const results: boolean[] = [];
    const subjects: (Side | null)[] = SS ?? [null];
    const objects: (Side | null)[] = OS ?? [null];
    for (const S of subjects) {
      for (const O of objects) {
        switch (r.kind) {
          case "attack":
          case "defend": {
            if (!S || !O) break;
            // Both sides must stand where the sentence puts them: in the subject's positions or the object's.
            for (const fen of uniq([...S.fens, ...O.fens])) {
              const sp = occupantMatches(fen, S);
              if (!sp) continue;
              const op = pieceAt(fen, O.sq);
              if (O.type && (!op || op.type !== O.type)) continue;
              if (O.color && op && op.color !== O.color) continue;
              if (r.kind === "attack" && op && op.color === sp.color) continue;
              if (r.kind === "defend" && op && op.color !== sp.color) continue;
              // FIX-C: a defence counts only when the recapture is legal (a piece pinned to its king off the line does
              // not defend) and through a battery (x-ray); an attack is chess.js geometry.
              // A pinned defender counts only when the sentence says it is pinned (it cannot take back).
              const pinnedSaid = /\bpinned\b|\bcan(?:not|'t)\s+(?:legally\s+)?take\s+back\b/i.test(claims.text);
              const guards = r.kind === "defend" ? (pinnedSaid ? attackersOf : guardsOf) : attackersOf;
              const now = guards(fen, O.sq, sp.color);
              // "only the a4 pawn defends it", "attacked by the bishop alone": no other piece of that side does.
              const only = /\bonly\b[^.;,]{0,24}$/i.test(claims.text.slice(Math.max(0, r.start - 40), r.start)) || /^[^.;,]{0,40}\b(?:alone|only)\b/i.test(claims.text.slice(r.start, r.start + 48));
              if (only && now.some((sq) => sq !== S.sq)) {
                results.push(false);
                continue;
              }
              // A discovered attack or defence: a piece that newly REACHES the square because the move opened its line.
              // A pin the move released (run 4 F6: 15.Be3 blocks Ba7's pin, so f2 can take back on g3) is not the
              // move defending g3: it says what the move blocks.
              const wasGeo = S.before && O.type ? attackersOf(S.before, O.sq, sp.color) : null;
              const nowGeo = attackersOf(fen, O.sq, sp.color);
              results.push(now.includes(S.sq) || (wasGeo !== null && now.some((sq) => sq !== S.sq && nowGeo.includes(sq) && !wasGeo.includes(sq))));
            }
            break;
          }
          case "pin": {
            if (!S) break;
            for (const fen of uniq([...S.fens, ...(O?.move ? O.fens : [])])) {
              if (!occupantMatches(fen, S)) continue;
              results.push(pinsIn(fen, PIN_OPTS).some((p) => p.pinner === S.sq && (!O || p.pinned === O.sq) && behindIs(fen, p, r.behind)));
            }
            break;
          }
          case "pinned": {
            if (!O) break;
            for (const fen of O.fens) {
              if (!occupantMatches(fen, O)) continue;
              results.push(pinsIn(fen, PIN_OPTS).some((p) => p.pinned === O.sq && behindIs(fen, p, r.behind)) || (!r.behind && motifAt("pin", O.sq)));
            }
            break;
          }
          case "unpin": {
            // FIX-C (run 3 W3): the move must end a pin of that piece: pinned before it, not pinned after it.
            if (!S?.move || !O) break;
            const m = S.move;
            const pinnedIn = (fen: string, sq: string) => pinsIn(fen, PIN_OPTS).some((p) => p.pinned === sq);
            const sqAfter = m.from === O.sq ? m.to : O.sq;
            if (!occupantMatches(m.fenBefore, { ...O, fens: [m.fenBefore] })) {
              results.push(false);
              break;
            }
            results.push(pinnedIn(m.fenBefore, O.sq) && !pinnedIn(m.fenAfter, sqAfter));
            break;
          }
          case "fork": {
            if (!S) break;
            for (const fen of S.fens) {
              if (!occupantMatches(fen, S)) continue;
              results.push(isFork(fen, S.sq) || motifAt("fork", S.sq));
            }
            break;
          }
          case "hanging":
          case "undefended": {
            if (!O) break;
            for (const fen of O.fens) {
              if (!occupantMatches(fen, O)) continue;
              const hanging = isHanging(fen, O.sq) || motifAt("hangingPiece", O.sq);
              const own = pieceAt(fen, O.sq);
              // FIX-C: "undefended" also when no defender can legally recapture (a pinned defender does not count).
              const unguarded = own !== null && own.type !== "k" && guardsOf(fen, O.sq, own.color).length === 0;
              // FIX-C round 6 (decided, run 4 Q17): "has no defenders" / "undefended" is absolute: no piece guards the
              // square at all, a pinned one included. Qualified ("no defender that can take back", "its only defender
              // … is pinned", "no working defender") means no legal recapture.
              const qualified = /\b(?:that|which)\s+can\s+(?:legally\s+)?(?:take|recapture)|\bcan\s+(?:legally\s+)?take\s+(?:it\s+)?back|\b(?:working|real|effective|legal|usable)\s+defenders?\b|\bonly\s+defender\b[^.;]{0,60}\bpinned\b/i.test(claims.text);
              results.push(r.kind === "hanging" ? hanging : qualified ? isUndefended(fen, O.sq) || unguarded : isUndefended(fen, O.sq));
            }
            break;
          }
        }
      }
    }
    if (results.length === 0) results.push(false);
    const ok = r.negated ? results.some((x) => !x) : results.some((x) => x);
    if (!ok) failures.push({ rule: "V5", token: r.text, reason: r.negated ? "the relation holds" : "the relation does not hold" });
  }

  /* ---- V6: material ------------------------------------------------------------------------------------------ */
  /**
   * The material a move settles at, for its mover, along each line it is cited in (the sentence's own line, every
   * known line it starts there, a known line from the position after it, or the move alone): the balance after at
 * most 4 plies minus the balance before,
   * read from the positions already replayed (no replay here); plus its static exchange and its motif.
   */
  const settledAfter = (side: Color, before: string, afters: readonly string[]): number | null =>
    afters.length ? materialBalance(afters[Math.min(afters.length, 4) - 1]!, side) - materialBalance(before, side) : null;
  const deltasFor = (m: ResolvedMove, run: number | null): Set<number> => {
    const out = new Set<number>();
    const add = (v: number | null) => {
      if (v !== null) out.add(v);
    };
    if (run !== null) {
      const idx = claims.sans.map((t, i) => ({ t, i })).filter((x) => x.t.run === run);
      const from = idx.findIndex((x) => resolved[x.i]?.move === m);
      if (from >= 0) {
        const afters: string[] = [];
        for (const x of idx.slice(from)) {
          const mm = resolved[x.i]?.move;
          if (!mm) break;
          afters.push(mm.fenAfter);
        }
        const runMoves = idx.slice(from).map((x) => resolved[x.i]?.move).filter((x): x is ResolvedMove => !!x);
        add(runMoves.length === afters.length ? settledFor(m.color, m.fenBefore, runMoves) : settledAfter(m.color, m.fenBefore, afters));
      }
    }
    for (const o of occurrencesOf(c, m)) {
      // FIX-C: a window that stops right after a capture is settled with the recapture that is due.
      add(settledFor(m.color, m.fenBefore, c.lines[o.line]!.moves.slice(o.k, o.k + 4)));
    }
    // A known line from the position after the move (the stored refutation: P3's "Qb5 lost the exchange" is the
    // exchange after the engine's best reply, not after the game's next moves).
    const afterEpd = epdOf(m.fenAfter);
    for (const l of c.lines) {
      if (!l.moves.length || epdOf(l.startFen) !== afterEpd) continue;
      // At most 3 plies of it after the move; a line that stops on a capture is settled by the static exchange on
      // that square (P3's replyLoss), never read mid-exchange ("17.b3 drops a piece" stays false).
      const tail = l.moves.slice(0, 3);
      const last = tail[tail.length - 1]!;
      let settled = materialBalance(last.fenAfter, m.color) - materialBalance(m.fenBefore, m.color);
      if (last.captured) {
        const gain = cachedNumber(c, `re|${last.fenAfter}|${last.to}`, () => recaptureGain(last.fenAfter, last.to)) ?? 0;
        settled += last.color === m.color ? -gain : gain;
      }
      add(settled);
    }
    // The move alone, settled with the recapture that is due ("29…Qxf1+ wins the queen" is false: 30.Kxf1); a
    // sacrifice that mates ("Qxb8+ wins the rook on b8", the Opera game) keeps the capture's own count.
    // Settled with the recapture only when a stored line plays it next (the engine's refutation "…Bxe4" may be good
    // precisely because taking back loses: the static exchange alone does not say).
    const occ = occurrencesOf(c, m);
    const mates = occ.some((o) => c.lines[o.line]!.moves.slice(o.k).some((x) => x.san.endsWith("#")));
    const recaptured = occ.some((o) => {
      const nx = c.lines[o.line]!.moves[o.k + 1];
      return !!nx && nx.captured !== null && nx.to === m.to;
    });
    add(!mates && recaptured ? settledFor(m.color, m.fenBefore, [m]) : settledAfter(m.color, m.fenBefore, [m.fenAfter]));
    add(cachedNumber(c, `see|${m.fenBefore}|${m.uci}`, () => exchangeGainFast(m.fenBefore, m.uci)));
    const atAsked = epdOf(m.fenBefore) === epdOf(scope.askedFen);
    for (const mo of scope.motifs ?? []) {
      if (mo.code === "materialSwing" && typeof mo.gain === "number" && atAsked && mo.uci === m.uci) out.add(mo.gain);
    }
    return out;
  };
  /**
   * FIX-C (run 3 W4): the material a side has after a line once the exchange on its last square settles: a line
   * cut right after a capture is read with the recapture that is due (P3's replyLoss), never mid-exchange.
   */
  const settledFor = (side: Color, before: string, moves: readonly { fenAfter: string; to: string; captured: PieceType | null; color: Color }[]): number | null => {
    const last = moves[moves.length - 1];
    if (!last) return null;
    let v = materialBalance(last.fenAfter, side) - materialBalance(before, side);
    if (last.captured) {
      const g = cachedNumber(c, `re|${last.fenAfter}|${last.to}`, () => recaptureGain(last.fenAfter, last.to)) ?? 0;
      v += last.color === side ? -g : g;
    }
    return v;
  };
  /** The settled material for `side` along the line a move starts in the sentence (its run), and along every known line from it. */
  const settledDeltas = (side: Color, m: ResolvedMove, run: number | null): number[] => {
    const out: number[] = [];
    if (run !== null) {
      const runMoves = claims.sans.flatMap((t, k) => (t.run === run && resolved[k] ? [resolved[k]!.move] : []));
      const from = runMoves.indexOf(m);
      const tail = from >= 0 ? runMoves.slice(from) : [m];
      const v = settledFor(side, m.fenBefore, tail.slice(0, 6));
      if (v !== null) out.push(v);
    }
    for (const o of occurrencesOf(c, m)) {
      const v = settledFor(side, m.fenBefore, c.lines[o.line]!.moves.slice(o.k, o.k + 4));
      if (v !== null) out.push(v);
    }
    if (out.length === 0) {
      const v = settledFor(side, m.fenBefore, [m]);
      if (v !== null) out.push(v);
    }
    return out;
  };
  /** Every legal capture onto `sq` in `fen` (uci). */
  const legalCapturesOn = (fen: string, sq: string): string[] =>
    (["p", "n", "b", "r", "q", "k"] as PieceType[]).flatMap((p) => movesTo(fen, p, sq, null)).filter((m) => m.captured).map((m) => m.uci);
  for (const ft of claims.freeTakes) {
    // "could simply take it with 29…Qxf1+": the capture must win material once the exchange settles.
    const sideWord = /\b(you|white|black|your opponent|the opponent)\s+(?:can\s+|could\s+|would\s+|will\s+)?$/i.exec(claims.text.slice(Math.max(0, ft.start - 24), ft.start));
    const sideColor = sideWord ? ownerColor(subjectOf(sideWord[1] as string), user) : null;
    const caps = moveSpans.filter((x) => x.move.captured && (!sideColor || x.move.color === sideColor));
    const named0 = caps.find((x) => x.start >= ft.start) ?? [...caps].reverse().find((x) => x.end <= ft.start) ?? null;
    // "so the capture just wins material" with no move named: the capture under discussion.
    const implied = [askedGameMove, askedBestMove].find((m) => m?.captured && (!sideColor || m.color === sideColor)) ?? null;
    const cap = named0 ?? (implied ? { move: implied } : null);
    const gain = cap ? cachedNumber(c, `see|${cap.move.fenBefore}|${cap.move.uci}`, () => exchangeGainFast(cap.move.fenBefore, cap.move.uci)) : null;
    if (ft.negated && !named0) {
      // "After 34.Qh4 … nothing can take it for free": no capture of the piece the move put there wins material.
      const b = bindAt(ft.start);
      const target = b?.move.to;
      const fen = b?.move.fenAfter;
      const captures = fen && target ? legalCapturesOn(fen, target) : [];
      const free = captures.some((u) => (cachedNumber(c, `see|${fen}|${u}`, () => exchangeGainFast(fen!, u)) ?? 0) > 0);
      if (!b || free) failures.push({ rule: "V6", token: ft.text, reason: b ? "a capture wins material" : "no capture to check" });
      continue;
    }
    if (!cap || gain === null || gain <= 0) failures.push({ rule: "V6", token: ft.text, reason: cap ? "the capture does not win material" : "no capture to check" });
  }
  /** The quoted line (≥ 2 resolved moves of one run) that ends nearest before `pos`, or null. */
  const quotedRunBefore = (pos: number): { first: ResolvedMove; last: ResolvedMove; run: number } | null => {
    let best: { first: ResolvedMove; last: ResolvedMove; run: number; end: number } | null = null;
    for (const run of new Set(claims.sans.map((t) => t.run))) {
      const idx = claims.sans.map((t, k) => ({ t, k })).filter((x) => x.t.run === run && resolved[x.k]);
      if (idx.length < 2) continue;
      const lastTok = idx[idx.length - 1]!;
      if (lastTok.t.end > pos) continue;
      if (!best || lastTok.t.end > best.end) best = { first: resolved[idx[0]!.k]!.move, last: resolved[lastTok.k]!.move, run, end: lastTok.t.end };
    }
    return best ? { first: best.first, last: best.last, run: best.run } : null;
  };

  // FIX-C round 6 (run 4 F1, Q22): "you trade queens", "simply trading that bishop off": along the quoted line (else
  // the move before the claim and the stored line after it, 4 plies) both sides lose a piece of that kind.
  for (const tc of claims.tradeClaims) {
    const q = quotedRunBefore(tc.start) ?? (() => {
      const near = nearestMove(tc.start);
      return near ? { first: near.move, last: near.move, run: -1 } : null;
    })();
    if (!q) {
      failures.push({ rule: "V6", token: tc.text, reason: "no line to check the trade against" });
      continue;
    }
    const runMoves = q.run >= 0 ? claims.sans.flatMap((t, k) => (t.run === q.run && resolved[k] ? [resolved[k]!.move] : [])) : [q.first];
    const traded = (moves: readonly { color: Color; captured: PieceType | null }[]) => {
      const lost = { w: 0, b: 0 } as Record<Color, number>;
      for (const mv of moves) if (mv.captured === tc.piece) lost[mv.color === "w" ? "b" : "w"] += 1;
      return lost.w >= 1 && lost.b >= 1;
    };
    // The quoted line; for a single move, also every stored line through it and from the position after it (3 plies).
    const afterEpd = epdOf(q.last.fenAfter);
    const candidates: (readonly { color: Color; captured: PieceType | null }[])[] = [runMoves];
    if (runMoves.length < 2) {
      for (const o of occurrencesOf(c, q.first)) candidates.push([q.first, ...c.lines[o.line]!.moves.slice(o.k + 1, o.k + 4)]);
      for (const l of c.lines) if (l.moves.length && epdOf(l.startFen) === afterEpd) candidates.push([q.first, ...l.moves.slice(0, 3)]);
    }
    if (!candidates.some(traded)) failures.push({ rule: "V6", token: tc.text, reason: "not a trade: one side does not lose that piece" });
  }
  // "After 23.Rd6 the engine liked …": the move was played (a game move).
  for (const ap of claims.afterPlayed) {
    const tok = claims.sans.findIndex((t) => t.start >= ap.start && t.end <= ap.start + ap.text.length);
    const m = tok >= 0 ? resolved[tok]?.move : null;
    const played = !!m && occurrencesOf(c, m).some((o) => o.source === "game");
    if (!played) failures.push({ rule: "V13", token: ap.text.trim().slice(0, 40), reason: "that move was not played in the game" });
  }
  // "15.Be3 blocks the pin": the move lands between the pinner and the pinned piece of a pin of the position before.
  for (const pb of claims.pinBlocks) {
    const near = nearestMove(pb.start);
    const ok = !!near && pinsIn(near.move.fenBefore, PIN_OPTS).some((pin) => pseudoAttacks(near.move.fenBefore, pin.pinner, pin.pinned) && betweenSquares(pin.pinner, pin.pinned).includes(near.move.to));
    if (!ok) failures.push({ rule: "V5", token: pb.text, reason: "the move does not block a pin" });
  }

  /** "9…Nxe4 … loses material: it runs into 9…Nxe4 10.Bh6+ … 13.Bg7": the count along the line the sentence quotes for that move. */
  const quotedLineDelta = (m0: ResolvedMove, run: number | null, unsized = false): number | null => {
    const quoted = [...new Set(claims.sans.map((t) => t.run))]
      .filter((r) => r !== run)
      .map((r) => claims.sans.flatMap((t, k) => (t.run === r && resolved[k] ? [resolved[k]!.move] : [])))
      .find((ms) => ms.length > 1 && ms[0]!.uci === m0.uci && ms[0]!.fenBefore === m0.fenBefore);
    if (quoted) return settledFor(m0.color, m0.fenBefore, quoted);
    // A stored line that starts with the move and goes on (a what-if's or the engine's): the count over all of it,
    // not the one-move exchange ("9…Nxe4 loses material" is false when the line wins the bishop on b5 back).
    for (const o of occurrencesOf(c, m0)) {
      const moves = c.lines[o.line]!.moves.slice(o.k);
      // Only for an unsized claim ("loses material"): a sized one ("wins the rook") is the capture's own count.
      if (unsized && o.k === 0 && moves.length >= 5 && !moves.some((x) => x.san.endsWith("#"))) return settledFor(m0.color, m0.fenBefore, moves);
    }
    return null;
  };
  for (const mc of claims.material) {
    let ok: boolean;
    if (mc.verb === "gone") {
      // "your rook is gone": the side's material after the line the sentence cites, settled, is down that much.
      const color = ownerColor(mc.side, user) ?? user;
      const b = bindAt(mc.start);
      if (!b) {
        failures.push({ rule: "V6", token: mc.text, reason: "no move to check the material against" });
        continue;
      } else {
        const run = b.span && b.span.i >= 0 ? claims.sans[b.span.i]!.run : null;
        const first = run === null ? -1 : claims.sans.findIndex((t, k) => t.run === run && resolved[k]);
        const anchor = first >= 0 ? resolved[first]!.move : b.move;
        const deltas = settledDeltas(color, anchor, run);
        ok = deltas.length > 0 && deltas.every((d) => d <= -mc.amount + 1e-9);
      }
      if (mc.negated) ok = !ok;
      if (!ok) failures.push({ rule: "V6", token: mc.text, reason: "the piece is not lost once the exchange settles" });
      continue;
    }
    if (mc.verb === "up" || mc.verb === "down" || mc.verb === "level") {
      const color = ownerColor(mc.side, user) ?? user;
      const sign = mc.verb === "up" ? 1 : mc.verb === "down" ? -1 : 0;
      // FIX-C round 6 (run 4 F2-F4: a line quoted only in part, given the whole line's total): a count said of a
      // quoted line is the balance at the LAST move quoted (or the change over the quoted moves), nothing else.
      const quoted = quotedRunBefore(mc.start);
      if (quoted) {
        const end = materialBalance(quoted.last.fenAfter, color);
        const change = end - materialBalance(quoted.first.fenBefore, color);
        const m = (b: number) => (mc.verb === "level" ? b === 0 : mc.amount === "any" ? Math.sign(b) === sign : b === sign * mc.amount);
        const okq = m(end) || m(change);
        if (mc.negated ? okq : !okq) failures.push({ rule: "V6", token: mc.text, reason: `at the end of the quoted line the balance is ${end > 0 ? "+" : ""}${end} for that side` });
        continue;
      }
      // "You are a piece down" is the balance of a position the sentence refers to, or (after a move or the
      // what-if: "you are now a piece down") the change of balance since the asked position.
      const base = materialBalance(scope.askedFen, color);
      // "…, leaving you down material": the position the clause follows, not any position of the sentence.
      const pool = /^(?:leaving|leaves|left|leave)\b/i.test(mc.text) ? fensAt(mc.start) : P;
      const hits = pool.flatMap((fen) => {
        const b = materialBalance(fen, color);
        return fen === scope.askedFen ? [b] : [b, b - base];
      });
      const matches = (b: number) => (mc.verb === "level" ? b === 0 : mc.amount === "any" ? Math.sign(b) === sign : b === sign * mc.amount);
      ok = mc.negated ? !hits.some(matches) : hits.some(matches);
    } else {
      let deltas = new Set<number>();
      const before = nearestMove(mc.start);
      if (mc.san !== null) {
        if (!resolved[mc.san]) continue; // the move itself already failed V1/V2
        // A line's claim is about its first move ("Nd5 Nxd5 loses a knight"): the line is the cited line.
        const run = claims.sans[mc.san]!.run;
        const first = claims.sans.findIndex((t, k) => t.run === run && resolved[k]);
        deltas = deltasFor(resolved[first]!.move, run);
        const q = quotedLineDelta(resolved[first]!.move, run, mc.amount === "any");
        if (q !== null) deltas = new Set([q]);
      } else if (before && before.end <= mc.start) {
        // "after 9.Bxa6 bxa6 … you gave up a bishop for a pawn": the line's count runs from its first move.
        const run = before.i >= 0 ? claims.sans[before.i]!.run : null;
        // Only for the net of a trade ("a bishop for a pawn"): a bare "wins material" stays with the last move.
        const net = /\sfor\s/i.test(mc.text);
        const first = run === null || !net ? -1 : claims.sans.findIndex((t, k) => t.run === run && resolved[k]);
        deltas = deltasFor(first >= 0 ? resolved[first]!.move : before.move, run);
        const q = quotedLineDelta(first >= 0 ? resolved[first]!.move : before.move, run, mc.amount === "any");
        if (q !== null) deltas = new Set([q]);
        // "9…bxa6 … your opponent has won a bishop for a pawn": the net of the trade the move completes (the game's
        // capture on the same square just before it).
        if (net) {
          const m = before.move;
          const prior = c.occurrences.find((o) => o.source === "game" && epdOf(o.fenAfter) === epdOf(m.fenBefore) && o.captured && o.to === m.to);
          if (prior) deltas.add(materialBalance(m.fenAfter, m.color) - materialBalance(prior.fenBefore, m.color));
        }
      } else {
        const epds = new Set(P.map((f) => epdOf(f)));
        for (const o of c.occurrences) {
          if (!epds.has(epdOf(o.fenBefore))) continue;
          const rest = c.lines[o.line]!.moves.slice(o.k);
          // "the knight grab loses material": an unsized claim over the whole stored line it starts.
          const whole = mc.amount === "any" && o.k === 0 && rest.length >= 5 && !rest.some((x) => x.san.endsWith("#"));
          const d = whole ? settledFor(o.color, o.fenBefore, rest) : settledAfter(o.color, o.fenBefore, rest.slice(0, 4).map((x) => x.fenAfter));
          if (d !== null) deltas.add(d);
        }
      }
      // "you lose a pawn" after the opponent's move: the deltas are the mover's; turn them to the side the subject names.
      const subjectColor = ownerColor(mc.side, user);
      const runFirst = (() => {
        if (mc.san !== null || !before || before.end > mc.start || before.i < 0 || !/\sfor\s/i.test(mc.text)) return null;
        const run = claims.sans[before.i]!.run;
        const k = claims.sans.findIndex((t, j) => t.run === run && resolved[j]);
        return k >= 0 ? resolved[k]!.move : null;
      })();
      const mover = mc.san !== null ? resolved[mc.san]?.move.color : runFirst ? runFirst.color : before && before.end <= mc.start ? before.move.color : null;
      if (subjectColor && mover && subjectColor !== mover) deltas = new Set([...deltas].map((d) => -d));
      const sign = mc.verb === "gain" ? 1 : -1;
      const matches = (d: number) => (mc.amount === "any" ? Math.sign(d) === sign : d === sign * mc.amount);
      ok = mc.negated ? ![...deltas].some(matches) : [...deltas].some(matches);
    }
    if (!ok) failures.push({ rule: "V6", token: mc.text, reason: "the material change does not match" });
  }

  /* ---- Evals of a move or of the sentence's positions (V3, V9, V10) ----------------------------------------- */
  const moveEvals = (span: { move: ResolvedMove; i: number }): number[] => {
    const out: number[] = [];
    const run = span.i >= 0 ? claims.sans[span.i]!.run : null;
    const members =
      run === null ? [] : claims.sans.map((t, k) => ({ t, k })).filter((x) => x.t.run === run).map((x) => resolved[x.k]?.move);
    const moves = uniq([span.move, ...members.filter((x): x is ResolvedMove => !!x)]);
    for (const m of moves) {
      for (const o of occurrencesOf(c, m)) {
        if (o.evalAfter !== null) out.push(o.evalAfter);
        const line = c.lines[o.line]!;
        if (o.k === 0 && line.source !== "game") {
          if (line.lineEval !== null) out.push(line.lineEval);
          if (line.startEval !== null) out.push(line.startEval);
        }
        if (line.source !== "game" && line.lineEval !== null) out.push(line.lineEval);
      }
      out.push(...evalsOf(c, m.fenAfter));
    }
    return out;
  };
  const positionEvals = (): number[] => P.flatMap((fen) => evalsOf(c, fen));
  // The evals of the position the sentence refers to (§8.4 V3: "the referenced position or move"), so "b3 took you
  // from about −0.3 to −1.4" checks both numbers and "Before X, you have a forced mate" finds the mate.
  const refEvals = uniq([ref, scope.askedFen]).flatMap((fen) => evalsOf(c, fen));
  /** "Before 17.b3, the position is about equal": the position the named move was played in. */
  const before = /^\s*before\b/i.test(claims.text);
  /** "Before the move you were clearly better": the position before the game move that led to the asked one. */
  const beforeTheMove = before || /\bbefore\s+(?:the|your|that|this)\s+move\b/i.test(claims.text);
  /**
   * FIX-C (run 3 W5): "after the queen trade": the position after the first capture-and-recapture of that piece
   * along a known line within six plies of the asked position, and the evals the facts hold for it.
   */
  const tradeAt = (start: number, end: number): { evals: number[] } | null => {
    const t = claims.trades.find((x) => (x.start >= end && x.start - end <= 24) || (x.end <= start && start - x.end <= 24));
    if (!t) return null;
    const evals: number[] = [];
    for (const line of c.lines) {
      for (let k = 0; k + 1 < line.moves.length; k++) {
        const a = line.moves[k]!;
        const b2 = line.moves[k + 1]!;
        if (a.captured !== t.piece || b2.captured !== t.piece || b2.to !== a.to) continue;
        if (a.absPly < askedAbs || a.absPly > askedAbs + 6) continue;
        evals.push(...evalsOf(c, b2.fenAfter));
        if (b2.evalAfter !== null) evals.push(b2.evalAfter);
        for (const o of occurrencesOf(c, b2)) {
          if (o.evalAfter !== null) evals.push(o.evalAfter);
          const l = c.lines[o.line]!;
          if (o.k === 0 && l.source !== "game" && l.lineEval !== null) evals.push(l.lineEval);
        }
      }
    }
    return { evals: uniq(evals) };
  };

  /* ---- V3: numbers ------------------------------------------------------------------------------------------- */
  /** The evals before the nearest move (its position's), for a change of eval it made. */
  const beforeEvals = (span: { move: ResolvedMove } | null): number[] =>
    span ? uniq([...evalsOf(c, span.move.fenBefore), ...(epdOf(span.move.fenBefore) === epdOf(scope.askedFen) ? refEvals : [])]) : [];
  /**
   * (eval before, eval after) pairs of the move a change of eval is about: the nearest named move, or with no move
   * named the game's move from a position the sentence refers to (P3's "You lose about 30 win% points" is the
   * played move's drop).
   */
  const changePairs = (span: { move: ResolvedMove; i: number } | null): { before: number; after: number; mover: Color }[] => {
    const out: { before: number; after: number; mover: Color }[] = [];
    if (span) {
      for (const b of beforeEvals(span)) for (const a of moveEvals(span)) out.push({ before: b, after: a, mover: span.move.color });
      return out;
    }
    const epds = new Set(P.map((f) => epdOf(f)));
    for (const o of c.occurrences) {
      if (o.source !== "game" || !epds.has(epdOf(o.fenBefore))) continue;
      const afters = uniq([...(o.evalAfter !== null ? [o.evalAfter] : []), ...evalsOf(c, o.fenAfter)]);
      for (const b of evalsOf(c, o.fenBefore)) for (const a of afters) out.push({ before: b, after: a, mover: o.color });
    }
    return out;
  };
  /**
   * FIX-C round 5: an eval said of the position BEFORE the move it is bound to: "the game was about equal before it",
   * "before it the position was about equal", "it threw away a clearly better position (+4.2)", "turned +4.2 into …"
   * (not the number behind "into" / "to"). Read within the eval's own clause.
   */
  const BEFORE_CUE_RE = /\bbefore\s+(?:it|this|that|then|the\s+move|this\s+move|that\s+move|your\s+move|(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?[KQRBN]?[a-h]?x?[a-h][1-8][+#]?)(?![\w])/i;
  const THREW_RE = /\b(?:threw|throws|throwing|thrown|gave|gives|giving|given)\s+away\b|\bwasted\b|\bsquander\w*|\bspoil(?:s|ed|t|ing)?\b|\bturned\b|\b(?:went|dropped|fell|slipped)\s+from\b/i;
  const CLAUSE_CUT_RE = /[;:—]|,\s*(?:but|and|while|so)\b|\s(?:but|and)\s/gi;
  const saidBefore = (start: number, end: number): boolean => {
    let left = claims.text.slice(Math.max(0, start - 80), start);
    const cuts = [...left.matchAll(CLAUSE_CUT_RE)];
    if (cuts.length) left = left.slice((cuts[cuts.length - 1]!.index ?? 0) + cuts[cuts.length - 1]![0].length);
    let right = claims.text.slice(end, end + 60);
    const cut = right.search(/[;:—,]|\s(?:but|and)\s/i);
    if (cut >= 0) right = right.slice(0, cut);
    if (/\b(?:into|to)\s+(?:about\s+|roughly\s+|around\s+|only\s+)?\(?$/i.test(left)) return false;
    if (BEFORE_CUE_RE.test(right)) return true;
    // "the position before it is about equal": the cue's "it" is where the eval phrase starts.
    left = left + claims.text.slice(start, start + 3);
    const b = left.search(BEFORE_CUE_RE);
    if (b >= 0 && !/\bafter\b/i.test(left.slice(b))) return true;
    const t = THREW_RE.exec(left);
    return !!t && !/\b(?:into|to)\b/i.test(left.slice(t.index + t[0].length));
  };
  for (const n of claims.numbers) {
    const span = nearestMove(n.start);
    // FIX-C (run 3 W1, W5): a number is the eval of the position it is bound to (the trade it names, the move
    // before it, a move after it behind "after"), never of any other position the sentence touches.
    const trade = tradeAt(n.start, n.end);
    const bound = trade ? null : bindAt(n.start);
    const fromBefore = /\bfrom\b[^,;.\d]{0,32}$/i.test(claims.text.slice(Math.max(0, n.start - 40), n.start)) || /^[^.;\d]{0,24}\binto\b/i.test(claims.text.slice(n.end, n.end + 40));
    // "went from about +0.2 to −2.8": the eval before any move the sentence names.
    const fromEvals = fromBefore ? [...resolved.flatMap((r) => (r ? evalsOf(c, r.move.fenBefore) : [])), ...evalsOf(c, scope.askedFen)] : [];
    // "instead of the −4.4 you got after 29.Qf1": the move the number is said to follow, right behind it.
    const afterNext = bindSpans.find((m) => m.start >= n.end && m.start - n.end <= 40 && /^[^,.;:]*\bafter\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(claims.text.slice(n.end, m.start)));
    const candsAll = trade
      ? trade.evals
      : afterNext
        ? evalsOf(c, afterNext.move.fenAfter)
      : bound && (bound.beforeIt || (!fromBefore && saidBefore(n.start, n.end)))
        ? evalsOf(c, bound.move.fenBefore)
      : bound?.span
        ? [
            ...moveEvals(bound.span),
            ...(before || fromBefore ? [...beforeEvals(bound.span), ...fromEvals] : []),
          ]
        : bound
          ? evalsOf(c, bound.move.fenAfter)
          : uniq([
              ...unboundFens,
              ...((beforeTheMove || /\bfrom\b[^,;.\d]{0,32}$/i.test(claims.text.slice(Math.max(0, n.start - 40), n.start)) || /^[^.;\d]{0,24}\binto\b/i.test(claims.text.slice(n.end, n.end + 40))) && lastGameMove
                ? [lastGameMove.fenBefore]
                : []),
            ]).flatMap((fen) => evalsOf(c, fen));
    // Round 10 (item 5, run 9 #8: "15.Nxe6 Qxd1 … 20.Nxd5 Rxd8, about +4.0 for White", where +4.0 was the eval of the
    // position (its best move 15.Ne4), not of that line): a number said right after a quoted line ("…, about +2.8") is
    // the eval of THAT line: the line's own eval when the facts hold one, never the eval of the position it starts from.
    const lineOnly = (() => {
      if (!/,\s*(?:about|roughly|around)\s*$/i.test(claims.text.slice(Math.max(0, n.start - 14), n.start))) return null;
      const q = quotedRunBefore(n.start);
      if (!q) return null;
      const evals = occurrencesOf(c, q.first)
        .filter((o) => o.k === 0)
        .map((o) => c.lines[o.line]!)
        .filter((l) => l.source !== "game" && l.lineEval !== null && l.lineEval !== l.startEval)
        .map((l) => l.lineEval as number);
      return evals.length > 0 ? uniq(evals) : null;
    })();
    const cands = lineOnly ?? candsAll;
    let ok = false;
    if (n.kind === "pawns") {
      if (n.magnitude) {
        // A size: an eval of that size, or the change of eval the nearest move made.
        const size = Math.abs(n.value);
        ok =
          cands.some((e) => !isMateEval(e) && Math.abs(Math.abs(e) / 100 - size) <= 0.3 + 1e-9) ||
          changePairs(span).some((x) => !isMateEval(x.after) && !isMateEval(x.before) && Math.abs(Math.abs(x.after - x.before) / 100 - size) <= 0.3 + 1e-9);
      } else {
        const view = n.view === "user" ? user : n.view === "opponent" ? other(user) : (n.view ?? "w");
        const white = view === "w" ? n.value : -n.value;
        // A number at the clamp ("+10.0", P5's cpBest is clamped to WIN_CP_CLAMP) stands for any eval beyond it.
        const atClamp = Math.abs(Math.abs(white) - WIN_CP_CLAMP / 100) < 1e-9;
        ok = cands.some(
          (e) =>
            !isMateEval(e) &&
            (Math.abs(e / 100 - white) <= 0.3 + 1e-9 || (atClamp && Math.sign(e) === Math.sign(white) && Math.abs(e) >= WIN_CP_CLAMP)),
        );
        // "two pawns ahead" may be the material count of a position the sentence refers to.
        if (!ok && n.orMaterial) ok = P.some((fen) => materialBalance(fen, view) === Math.round(n.value));
      }
    } else if (n.kind === "winpct") {
      // A Win% of the side named (the member by default), or a change of Win% the nearest move made; ±5 points.
      const view = n.view === "user" ? user : n.view === "opponent" ? other(user) : (n.view ?? user);
      ok =
        cands.some((e) => Math.abs(winPct(evalFor(e, view)) - n.value) <= 5) ||
        changePairs(span).some((x) => Math.abs(Math.abs(winPct(x.after) - winPct(x.before)) - n.value) <= 5);
    } else {
      ok = cands.some((e) => isMateEval(e) && mateMoves(e) === n.n && (e > 0 ? "w" : "b") === n.winner);
    }
    if (!ok) failures.push({ rule: "V3", token: n.text, reason: cands.length ? "no eval fact within tolerance" : "no eval fact" });
  }

  /* ---- V9: eval words ---------------------------------------------------------------------------------------- */
  // Eval words describe the reference position: after "After <move>" that position only; otherwise the asked
  // position or the position after a move the sentence names ("Qd2 left you slightly worse"), or the what-if's.
  // "Before 17.b3, the position is about equal": the position the named move was played in.
  // FIX-C (run 2 W2, run 3 W1): eval words are bound like numbers: the position after the move they follow ("9.e5
  // … after which you are slightly worse" is about the position after 9.e5), never any position the sentence names.
  const beforeFens = uniq([scope.askedFen, ...resolved.flatMap((r) => (r ? [r.move.fenBefore] : [])), ...c.whatIfFens, ...(lastGameMove ? [lastGameMove.fenBefore] : [])]);
  // Item 6: a what-if comparison, its clause cut (the ";") and the move it compares (the first move after the cut).
  const compareCut = /^\s*Here\b[^;]*;\s*after\b/i.test(claims.text) ? claims.text.indexOf(";") : -1;
  const comparePivot = compareCut >= 0 ? (bindSpans.find((m) => m.start > compareCut) ?? null) : null;
  /** The evals of the position after a move: the facts' evals of that position and each occurrence's eval after it. */
  const afterEvalsOf = (m: ResolvedMove): number[] =>
    uniq([...occurrencesOf(c, m).flatMap((o) => (o.evalAfter !== null ? [o.evalAfter] : [])), ...evalsOf(c, m.fenAfter)]);
  for (const e of claims.evals) {
    // No side named ("the position is equal", "a dead draw"): the band must hold for one side.
    const colors: Color[] = e.subject === "any" ? [user, other(user)] : [ownerColor(e.subject, user) ?? user];
    const trade = tradeAt(e.start, e.start + e.text.length);
    const bound = trade ? null : bindAt(e.start);
    const inPositionBefore = bound?.span ? /\bin\s+a\s+position\s*(?:that|which)?\s*$/i.test(claims.text.slice(Math.max(0, e.start - 28), e.start)) : false;
    const evals = trade
      ? trade.evals
      : bound?.beforeIt || (bound && beforeTheMove) || (bound && inPositionBefore) || (bound && saidBefore(e.start, e.start + e.text.length))
        ? evalsOf(c, bound!.move.fenBefore)
      : beforeTheMove && !bound
        ? beforeFens.flatMap((fen) => evalsOf(c, fen))
      : before
        ? beforeFens.flatMap((fen) => evalsOf(c, fen))
        : bound
          ? uniq([...evalsOf(c, bound.move.fenAfter), ...(bound.span ? moveEvals(bound.span) : [])])
          : unboundFens.flatMap((fen) => evalsOf(c, fen));
    const fits = (v: number) => colors.some((color) => acceptedBands(v, color).some((b) => e.bands.includes(b)));
    const ok = evals.length > 0 && (e.negated ? evals.some((v) => !fits(v)) : evals.some(fits));
    if (!ok) failures.push({ rule: "V9", token: e.text, reason: evals.length ? "wrong band or side" : "no eval fact" });
    // Round 9 clean-up (item 6): in a what-if comparison ("Here …; after M you would be …") a band word stands only where
    // it cannot be the wrong one: every eval of its position more than 0.3 pawns from a band boundary, and the searches
    // that position has (the stored analysis, the request's own) in one band (words.ts `bandWordSafe`, the rule the
    // claim itself follows); otherwise the number with a neutral phrase.
    if (ok && compareCut >= 0 && comparePivot) {
      const cands = e.start < compareCut ? evalsOf(c, comparePivot.move.fenBefore) : afterEvalsOf(comparePivot.move);
      if (!colors.some((color) => bandWordSafe(cands, color))) {
        failures.push({ rule: "V9", token: e.text, reason: "band word near a band boundary or where the searches disagree (what-if comparison)" });
      }
    }
  }

  /* ---- V10: mate claims -------------------------------------------------------------------------------------- */
  for (const mc of claims.mates) {
    const span = nearestMove(mc.start);
    const byMove = span ? moveEvals(span) : [];
    const color = ownerColor(mc.subject, user);
    const mates = (byMove.length ? [...byMove, ...refEvals] : positionEvals()).filter(
      (e) => isMateEval(e) && (!color || (e > 0 ? "w" : "b") === color),
    );
    let ok: boolean;
    // "Your opponent won by checkmate", "you were mated": the game's own ending (which side is V13's to check).
    const mateEnding = (scope.endings ?? []).some((e) => endingKindOf(e.method) === "checkmate" && (e.result === "win" || e.result === "loss"));
    const pastMate = /\b(?:were|was|got)\s+(?:check)?mated\b/i.test(mc.text);
    if (mc.kind === "forced_mate" && pastMate && mateEnding) {
      ok = true;
    } else if (mc.kind === "mate_in") {
      ok = mates.some((e) => {
        const n = mateMoves(e) ?? -1;
        return n === mc.n || (byMove.length > 0 && n + 1 === mc.n);
      });
    } else if (mc.kind === "forced_mate") {
      ok = mates.length > 0;
    } else if (mc.kind === "threat") {
      ok = mates.length > 0 || (scope.motifs ?? []).some((m) => m.code === "mateThreat" || m.code === "missedMate");
    } else {
      const epds = new Set(P.map((f) => epdOf(f)));
      ok =
        mateEnding ||
        resolved.some((r) => r?.move.san.endsWith("#")) ||
        c.occurrences.some((o) => o.san.endsWith("#") && epds.has(epdOf(o.fenBefore))) ||
        mates.some((e) => (mateMoves(e) ?? 99) <= 1);
    }
    if (!ok) failures.push({ rule: "V10", token: mc.text, reason: "no such mate in the facts" });
  }

  /* ---- V7: severity words ------------------------------------------------------------------------------------ */
  const namesOfMove = (m: ResolvedMove): JudgementName[] => {
    const out = new Set<JudgementName>();
    const occ = occurrencesOf(c, m);
    for (const o of occ) {
      if (o.source === "game" && o.judgement !== null) {
        const name = judgementName(o.judgement);
        if (name) out.add(name);
      }
      if (o.k === 0 && o.source === "engine") out.add("BEST");
    }
    if (out.size === 0) {
      // Not a graded game move: grade it from the evals the facts hold for it (a what-if or a tool line).
      const before = evalsOf(c, m.fenBefore)[0];
      const afterEval = occ.find((o) => o.evalAfter !== null)?.evalAfter ?? evalsOf(c, m.fenAfter)[0];
      if (before !== undefined && afterEval !== undefined && afterEval !== null) {
        out.add(severityFromLoss(winLoss(before, afterEval, m.color), false));
      }
    }
    return [...out];
  };
  for (const s of claims.severities) {
    if (s.banned) {
      if (s.negated) continue; // "an inaccuracy, not a disaster"
      failures.push({ rule: "V7", token: s.word, reason: "banned severity word" });
      continue;
    }
    let names: JudgementName[] = [];
    // The nearest move (a SAN token, resolved or not, or a maybe-move that resolved).
    const tokens = [
      ...claims.sans.map((t, k) => ({ start: t.start, end: t.end, move: resolved[k]?.move ?? null })),
      ...maybeMoves.map((m) => ({ start: m.start, end: m.end, move: m.move as ResolvedMove | null })),
    ];
    let at: (typeof tokens)[number] | null = null;
    let best = Infinity;
    // "12.Bf4, which the engine labels a miss", "Instead of 20.Nb5, which was a mistake": the move "which" follows.
    const relative = tokens.filter((t) => t.end <= s.start && /^\s*(?:there|here|then)?\s*,?\s*(?:which|that)\b[^.;,()]{0,40}$/i.test(claims.text.slice(t.end, s.start))).pop();
    if (relative) {
      best = -1;
      at = relative;
    }
    // "your blunder on move 29": the game's move of that number by the side the word belongs to.
    const onMove = /^\w+\s+(?:on|at|in)\s+move\s+(\d{1,3})\b/i.exec(claims.text.slice(s.start));
    if (!relative && onMove) {
      const want = Number(onMove[1]);
      const game = c.occurrences.filter((o) => o.source === "game" && numberOfAbsPly(o.absPly).n === want && o.judgement !== null);
      const mine = game.filter((o) => o.color === user);
      const pickOcc = (/\byour\b/i.test(claims.text.slice(Math.max(0, s.start - 12), s.start)) ? mine : game)[0];
      if (pickOcc) {
        const name = judgementName(pickOcc.judgement!);
        const hitOn = !!name && s.names.includes(name);
        if (s.negated ? hitOn : !hitOn) failures.push({ rule: "V7", token: s.word, reason: `move ${want} is ${(name ?? "unlabelled").toLowerCase()}` });
        continue;
      }
    }
    // "a blunder with 36.Bh4": the move the word introduces.
    const introduced = tokens.find((t) => t.start >= s.start && /^\w+\s+(?:with|by)\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(claims.text.slice(s.start, t.start)));
    if (introduced) {
      best = -1;
      at = introduced;
    }
    for (const t of tokens) {
      if (best < 0) break;
      const d = t.end <= s.start ? s.start - t.end : t.start - s.start;
      if (d < best || (d === best && t.end <= s.start)) {
        best = d;
        at = t;
      }
    }
    if (at) {
      if (!at.move) continue; // the move failed V1/V2 already
      names = namesOfMove(at.move);
    } else if (scope.askedJudgement) {
      const name = judgementName(scope.askedJudgement);
      if (name) names = [name];
    }
    const hit = s.names.some((n) => names.includes(n));
    const ok = names.length > 0 && (s.negated ? !hit : hit);
    if (!ok) {
      failures.push({
        rule: "V7",
        token: s.word,
        reason: names.length ? `the move is ${names.join("/").toLowerCase()}` : "no label to check against",
      });
    }
  }

  /* ---- V7: a label said of a list of moves ("2…Nc6 and 3…Nf6 were book moves") -------------------------------- */
  for (const ll of claims.listLabels) {
    const clauseStart = Math.max(claims.text.lastIndexOf(";", ll.start), claims.text.lastIndexOf(":", ll.start), -1);
    const listed = claims.sans.map((t, k) => ({ t, m: resolved[k]?.move ?? null })).filter((x) => x.t.start > clauseStart && x.t.end <= ll.start);
    for (const x of listed) {
      if (!x.m) continue; // the move itself already failed V1/V2
      const names = namesOfMove(x.m);
      if (!ll.names.some((n) => names.includes(n))) failures.push({ rule: "V7", token: x.t.san, reason: `${x.t.san} is ${names.join("/").toLowerCase() || "unlabelled"}, not ${ll.names.join("/").toLowerCase()}` });
    }
    if (listed.length === 0) failures.push({ rule: "V7", token: ll.text, reason: "no move to check the label against" });
  }

  /* ---- V7: grade counts of one side (the coach catalogue's "you made one blunder") ------------------------------ */
  if (claims.gradeCounts.length > 0) {
    const games = c.lines.filter((l) => l.source === "game");
    for (const g of claims.gradeCounts) {
      // One game in scope (a game thread); counts over several games are not a claim the coach makes.
      if (games.length !== 1) {
        failures.push({ rule: "V7", token: g.text.slice(0, 40), reason: "a grade count needs exactly one game" });
        continue;
      }
      const occ = games[0]!.moves;
      const side: Color = g.who === "user" ? user : user === "w" ? "b" : "w";
      for (const [name, want] of Object.entries(g.counts)) {
        const have = occ.filter((o) => o.color === side && o.judgement !== null && judgementName(o.judgement) === name).length;
        if (have !== want) failures.push({ rule: "V7", token: g.text.slice(0, 40), reason: `${g.who} made ${have} ${name.toLowerCase()}, not ${want}` });
      }
    }
  }

  /* ---- V12: a book exit ("the game left the book with 13.h3") --------------------------------------------------- */
  for (const bx of claims.bookExits) {
    const k = claims.sans.findIndex((t) => t.start >= bx.at && t.start <= bx.at + 6);
    const move = k >= 0 ? resolved[k]?.move : null;
    let ok = false;
    if (move) {
      for (const l of c.lines.filter((x) => x.source === "game")) {
        const i = l.moves.findIndex((o) => epdOf(o.fenBefore) === epdOf(move.fenBefore) && o.uci === move.uci);
        if (i <= 0) continue;
        const name = (j: number) => (l.moves[j]?.judgement !== null && l.moves[j]?.judgement !== undefined ? judgementName(l.moves[j]!.judgement!) : null);
        if (name(i) !== "BOOK" && l.moves.slice(0, i).every((_, j) => name(j) === "BOOK")) ok = true;
      }
    }
    if (!ok) failures.push({ rule: "V12", token: bx.text, reason: "not the game's first move out of the book" });
  }

  /* ---- V8: openings ------------------------------------------------------------------------------------------ */
  const allowedParts = scope.allowedOpenings.flatMap((o) =>
    [o, ...o.split(/[:,]/)].map((x) => x.trim().toLowerCase()).filter(Boolean),
  );
  const allowedFull = scope.allowedOpenings.map((o) => o.toLowerCase().replace(/[’]/g, "'"));
  const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/-/g, " ");
  for (const o of claims.openings) {
    const p = o.phrase.toLowerCase();
    const ok = o.name
      ? allowedFull.some((a) => ` ${fold(a).replace(/[^a-z' ]/g, " ")} `.includes(` ${fold(p)} `))
      : allowedParts.some((a) => a === p || a.startsWith(`${p}`) || p.startsWith(`${a} `));
    if (!ok) failures.push({ rule: "V8", token: o.phrase, reason: "not an opening of this game" });
  }

  /* ---- S1 (verify-3): check marks, captured pieces, traps and skewers, engine rank ------------------------- */
  /** The move a claim at `pos` is about: the nearest resolved move before it in its clause, else the next one. */
  const moveAt = (pos: number): { san: string; move: ResolvedMove | null; captured: PieceType | null } | null => {
    const toks = [
      ...claims.sans.map((t, k) => ({ start: t.start, end: t.end, san: t.san, move: resolved[k]?.move ?? null, failed: !resolved[k] })),
      ...wordResolved.map((w) => ({ start: w.start, end: w.end, san: w.san, move: null as ResolvedMove | null, failed: false, captured: w.captured })),
    ].sort((a, b) => a.start - b.start);
    let best: (typeof toks)[number] | null = null;
    for (const t of toks) if (t.end <= pos) best = t;
    best ??= toks.find((t) => t.start >= pos) ?? null;
    if (!best) return null;
    if (best.failed) return { san: best.san, move: null, captured: null };
    return { san: best.move?.san ?? best.san, move: best.move, captured: best.move ? best.move.captured : ((best as { captured?: PieceType | null }).captured ?? null) };
  };
  for (const k of claims.checkClaims) {
    const at = moveAt(k.start);
    if (at && !at.move && at.san && !wordResolved.some((w) => w.san === at.san)) continue; // the move failed V1/V2 already
    const real = at ? hasCheckMark(at.san) !== "" : null;
    const ok = real !== null && (k.negated ? !real : real);
    if (!ok) failures.push({ rule: "V2", token: k.text, reason: real === null ? "no move for the check claim" : k.negated ? "it is check" : "not check" });
  }
  for (const k of claims.captures) {
    const at = moveAt(k.start);
    if (at && !at.move && !wordResolved.some((w) => w.san === at.san)) continue; // the move failed V1/V2 already
    let ok: boolean;
    if (at) {
      ok = at.captured === k.piece;
    } else {
      // No move named: a move of a known line from a position the sentence refers to captures that piece.
      const epds = new Set(P.map((f) => epdOf(f)));
      ok = c.occurrences.some((o) => o.captured === k.piece && epds.has(epdOf(o.fenBefore)));
    }
    if (k.negated) ok = !ok;
    if (!ok) failures.push({ rule: "V6", token: k.text, reason: "the move does not capture that piece" });
  }
  for (const t of claims.tactics) {
    let ok = false;
    if (t.kind === "skewer") {
      const at = moveAt(t.start);
      if (at?.move) {
        const sk = skewersFrom(at.move.fenAfter, at.move.to);
        ok = sk.some((x) => t.pieces.every((p) => p === x.frontType || p === x.backType));
      }
    }
    // A trap is not something the board helpers can show: never accepted (fail closed).
    if (t.negated) continue;
    if (!ok) failures.push({ rule: "V5", token: t.text, reason: t.kind === "trap" ? "a trap cannot be checked" : "no such skewer" });
  }
  for (const r of claims.ranks) {
    const at = moveAt(r.start);
    let ok = false;
    if (at?.move) {
      const epd = epdOf(at.move.fenBefore);
      const alts = c.lines.filter((l) => l.source === "engine" && l.id.startsWith("alt:") && epdOf(l.startFen) === epd);
      ok = alts[r.n - 2]?.moves[0]?.uci === at.move.uci;
    }
    if (!ok) failures.push({ rule: "V7", token: r.text, reason: "no stored alternative of that rank" });
  }

  /* ---- FIX-C: "taking on b7" must be a capture onto that square the facts name ----------------------------------- */
  for (const co of claims.captureOns) {
    const near = new Set([scope.askedFen, ref, ...knownFens].map((f) => epdOf(f)));
    const ok =
      moveSpans.some((x) => x.move.to === co.square && x.move.captured) ||
      c.occurrences.some((o) => o.to === co.square && o.captured && (near.has(epdOf(o.fenBefore)) || Math.abs(o.absPly - askedAbs) <= 2));
    if (!ok) failures.push({ rule: "V6", token: co.text, reason: "no capture on that square in the facts" });
  }

  for (const pc of claims.pieceCaptures) {
    const who = pc.subject ? ownerColor(pc.subject, user) : null;
    const fens = uniq([scope.askedFen, ...fensAt(pc.start), ...resolved.flatMap((r) => (r ? [r.move.fenBefore, r.move.fenAfter] : []))]);
    const there = fens.some((f) => {
      const p = pieceAt(f, pc.square);
      return !!p && p.type === pc.piece && (!who || p.color !== who);
    });
    if (!there) failures.push({ rule: "V5", token: pc.text, reason: "no such piece of the other side there to take" });
  }
  // "a lost-looking rook ending": the pieces left (besides kings and pawns) in the position the claim is about.
  for (const en of claims.endings) {
    const kinds = (fen: string) => {
      const set = new Set<string>();
      for (const row of fen.split(" ")[0]!.split("/")) for (const ch of row) if (/[nbrqNBRQ]/.test(ch)) set.add(ch.toLowerCase());
      return set;
    };
    const fits = (fen: string) => {
      const k = kinds(fen);
      if (en.kind === "pawn") return k.size === 0;
      if (en.kind === "minor") return k.size > 0 && [...k].every((x) => x === "b" || x === "n");
      return k.size === 1 && k.has(en.kind);
    };
    // The position the claim is about: the move it follows (round 6, live r26: "… 30.Kxf1 Rxe5, and even after 31.fxe5
    // the resulting rook endgame" is after 31.fxe5, not at the end of the line quoted before it).
    const near = nearestMove(en.start);
    const fens = near && near.end <= en.start ? [near.move.fenAfter] : uniq([...fensAt(en.start)]);
    if (!fens.some(fits)) failures.push({ rule: "V5", token: en.text, reason: "not that kind of ending" });
  }
  // FIX-C (two-player test): who resigned, left, ran out of time or was mated is the game's ending, from this side.
  for (const ec of claims.endClaims) {
    const matches = (scope.endings ?? []).some((e) => {
      if (endingKindOf(e.method) !== ec.kind) return false;
      const by = endedBy(e.method, e.result);
      if (!by) return false;
      const actorIsUser = ec.actor === "user" || ec.actor === e.userColor;
      return by === (actorIsUser ? "you" : "your opponent");
    });
    if (ec.negated ? matches : !matches) {
      failures.push({ rule: "V13", token: ec.text, reason: (scope.endings ?? []).length ? "the game did not end that way, or not by that side" : "no game ending in the facts" });
    }
  }
  for (const de of claims.drawEnds) {
    const ok = (scope.endings ?? []).some((e) => e.result === "draw" && endingKindOf(e.method) === de.kind);
    if (!ok) failures.push({ rule: "V13", token: de.text, reason: "the game did not end in that draw" });
  }
  for (const jp of claims.justPlayed) {
    const near = nearestMove(jp.start);
    const ok = !!near && !!lastGameMove && near.move.uci === lastGameMove.uci && epdOf(near.move.fenBefore) === epdOf(lastGameMove.fenBefore);
    if (!ok) failures.push({ rule: "V13", token: jp.text, reason: lastGameMove ? `the move just played is ${lastGameMove.san}` : "no move was just played" });
  }
  for (const tb of claims.takeBacks) {
    // The capture it is about: the nearest capture before the claim; the piece must attack that square ignoring pins.
    const cap = [...moveSpans].reverse().find((x) => x.end <= tb.start && x.move.captured);
    const pc = cap ? pieceAt(cap.move.fenAfter, tb.square) : null;
    const reaches = !!cap && !!pc && pseudoAttacks(cap.move.fenAfter, tb.square, cap.move.to);
    if (!reaches) failures.push({ rule: "V5", token: tb.text, reason: "that piece does not reach the capture square at all" });
  }
  for (const pa of claims.positionAfters) {
    const span = moveSpans.find((x) => x.start >= pa.start && x.start - pa.start <= 6);
    if (!span) continue;
    const want = span.move.absPly + 1;
    for (const t of claims.sans) {
      if (t.start <= span.end || !t.number) continue;
      if (/;|\.\s/.test(claims.text.slice(span.end, t.start))) break;
      const abs = 2 * (t.number.n - 1) + (t.number.side === "b" ? 1 : 0);
      if (abs !== want && claims.sans.findIndex((u) => u === t) === claims.sans.findIndex((u) => u.run === t.run)) {
        failures.push({ rule: "V2", token: t.san, reason: `not a move of the position after ${span.move.san}` });
      }
    }
  }
  for (const ad of claims.addsDefender) {
    const near = nearestMove(ad.start);
    const own = near ? pieceAt(near.move.fenAfter, ad.square) : null;
    const ok = !!near && guardsOf(near.move.fenAfter, ad.square, near.move.color).includes(near.move.to) && (!own || own.color === near.move.color);
    if (!ok) failures.push({ rule: "V5", token: ad.text, reason: "the move does not defend that square" });
  }
  // "your light-squared bishop": the bishop the sentence is about stands on a square of that colour.
  for (const bc of claims.bishopColors) {
    const dark = (sq: string) => ("abcdefgh".indexOf(sq[0]!) + Number(sq[1])) % 2 === 1;
    const near = nearestMove(bc.start);
    const named = [...claims.text.matchAll(/\bbishop\s+on\s+([a-h][1-8])\b/gi)].map((m) => (m[1] as string).toLowerCase());
    // The bishop move it is about: the nearest one if that is a bishop move, else the bishop moves the sentence names.
    const bishopMoves = claims.sans.filter((t) => /^B/.test(t.san)).map((t) => /([a-h][1-8])[+#]?$/.exec(t.san)?.[1]).filter((x): x is string => !!x);
    const squares = near && near.move.piece === "b" ? [near.move.to] : bishopMoves.length ? bishopMoves : named;
    if (!squares.length || squares.some((sq) => dark(sq) !== bc.dark)) {
      failures.push({ rule: "V5", token: bc.text, reason: "the bishop is not on a square of that colour" });
    }
  }
  for (const ot of claims.onTime) {
    if (!(scope.endMethods ?? []).some((e) => e === "TIMEOUT" || e === "TIMEOUT_VS_INSUFFICIENT")) {
      failures.push({ rule: "V13", token: ot.text, reason: "the game did not end on time" });
    }
  }
  for (const rk of claims.ranksTo) {
    const near = nearestMove(rk.start);
    const rel = (sq: string, color: Color) => (color === "w" ? Number(sq[1]) : 9 - Number(sq[1]));
    if (!near || rel(near.move.to, near.move.color) !== rk.rank || rel(near.move.from, near.move.color) === rk.rank) {
      failures.push({ rule: "V5", token: rk.text, reason: "the move does not bring the piece to that rank" });
    }
  }
  for (const cl of claims.clears) {
    const near = nearestMove(cl.start);
    if (!near || near.move.from !== cl.square) failures.push({ rule: "V5", token: cl.text, reason: "the move does not leave that square" });
  }

  /* ---- FIX-C: a what-if answer: a numbered move right after the what-if is read after it ------------------------ */
  // "What if 9…Nxe4?" → "you would simply play 10.e5": the reply to the what-if must be legal after it (10.e5 is the
  // game's move, but after 9…Nxe4 there is no e-pawn to push).
  // Not when the sentence is about another move at that ply ("in the best line 9…Rxa6 10.e5") or the game itself.
  const otherAtPly =
    !!c.whatIf &&
    (claims.sans.some((u) => u.number && 2 * (u.number.n - 1) + (u.number.side === "b" ? 1 : 0) === absPlyOfFen(c.whatIf!.fenBefore) && u.san.replace(/[+#]/g, "") !== c.whatIf!.san.replace(/[+#]/g, "")) ||
      /\b(?:actual|in\s+the\s+game|game\s+move|real\s+game|you\s+played)\b/i.test(claims.text));
  if (c.whatIf && !otherAtPly && /\b(?:would|could|then|after\s+(?:that|it|this)|in\s+reply|reply|refut\w*)\b/i.test(claims.text)) {
    const wiAbs = absPlyOfFen(c.whatIf.fenBefore);
    claims.sans.forEach((t, i) => {
      if (!t.number || 2 * (t.number.n - 1) + (t.number.side === "b" ? 1 : 0) !== wiAbs + 1) return;
      if (claims.sans.some((u, k) => k < i && u.run === t.run)) return; // inside a line the sentence starts itself
      if (!resolveSan(c, c.whatIf!.fenAfter, t.san)) {
        failures.push({ rule: "V2", token: t.san, reason: `not legal after the what-if ${c.whatIf!.san}` });
      }
    });
  }

  /* ---- FIX-C: V12 unchecked assertions ------------------------------------------------------------------------ */
  for (const u of claims.unchecked) failures.push({ rule: "V12", token: u.text, reason: u.reason });

  /* ---- FIX-C: V13 what was played, and where the game was decided ---------------------------------------------- */
  const isGameMove = (m: ResolvedMove) => occurrencesOf(c, m).some((o) => o.source === "game");
  claims.sans.forEach((t, i) => {
    const m = resolved[i]?.move;
    if (!m) return; // an unresolved move failed V1/V2 already
    if (t.played && !isGameMove(m)) failures.push({ rule: "V13", token: t.san, reason: "not the move played in the game" });
    if (t.notPlayed && isGameMove(m)) failures.push({ rule: "V13", token: t.san, reason: "it is the move played in the game" });
  });
  if (claims.stories.length > 0) {
    const decisive = new Set((scope.decisive ?? []).map((d) => `${epdOf(d.fen)}|${d.uci}`));
    const turning = new Set([...(scope.turning ?? []), ...(scope.decisive ?? [])].map((d) => `${epdOf(d.fen)}|${d.uci}`));
    const askedMove = c.occurrences.find((o) => o.source === "game" && epdOf(o.fenBefore) === epdOf(scope.askedFen)) ?? null;
    for (const st of claims.stories) {
      const span = nearestMove(st.start);
      const near = span?.move ?? askedMove;
      const set = /\bturned\b/i.test(st.text) ? turning : decisive;
      const inSet = (m: { fenBefore: string; uci: string }) => set.has(`${epdOf(m.fenBefore)}|${m.uci}`);
      // The token's game move at its move number (an unnumbered "Nb4" after "move 14" may have resolved elsewhere).
      const tok = span && span.i >= 0 ? claims.sans[span.i]! : null;
      const key = span ? (tok ? tok.san : claims.text.slice(span.start, span.end)).replace(/[+#]+$/, "") : null;
      const hint = span ? /\bmove\s+(\d{1,3})\b[^.;!?\d]{0,16}$/i.exec(claims.text.slice(Math.max(0, span.start - 40), span.start)) : null;
      const moveNo = tok?.number?.n ?? tok?.moveHint ?? (hint ? Number(hint[1]) : null);
      const gameReading =
        key !== null &&
        (c.byKey.get(key) ?? []).some(
          (o) => o.source === "game" && (moveNo === null || numberOfAbsPly(o.absPly).n === moveNo) && inSet(o),
        );
      // No move named ("one move decided this game"): true when the facts hold such a move at all.
      const hit = moveSpans.length === 0 ? set.size > 0 : gameReading || (near !== null && isGameMove(near) && inSet(near));
      const ok = scope.decisive !== undefined && near !== null && (st.negated ? !hit : hit);
      if (!ok) {
        failures.push({
          rule: "V13",
          token: st.text,
          reason: scope.decisive === undefined ? "no game story in the facts" : set.size === 0 ? "no move decided this game" : "not the move that decided the game",
        });
      }
    }
  }

  /* ---- FIX-C: V14 a line cut before the recapture that is due --------------------------------------------------- */
  const runs = new Map<number, number[]>();
  claims.sans.forEach((t, i) => runs.set(t.run, [...(runs.get(t.run) ?? []), i]));
  for (const idx of runs.values()) {
    if (idx.length < 2 || idx.some((i) => !resolved[i])) continue;
    const last = resolved[idx[idx.length - 1]!]!.move;
    // "… 12.Nxe4, where you win a piece": a material count at the end of a cut line is wrong when the stored line
    // goes on with a capture (12…cxb5 takes the piece back), wherever that capture is.
    const counts = claims.material.some((m) => !m.negated && m.verb !== "gone");
    if (!last.captured && !counts) continue;
    const next = occurrencesOf(c, last)
      .map((o) => c.lines[o.line]!.moves[o.k + 1])
      .find((n) => n !== undefined && n.captured !== null && (n.to === last.to || counts));
    // "… 12.Nxe4, and after 12…cxb5 13.Bg7 you're up a pawn": the sentence goes on from there itself.
    const continued = claims.sans.some((_, k) => k > idx[idx.length - 1]! && resolved[k]?.move.fenBefore === last.fenAfter);
    if (next && !continued) failures.push({ rule: "V14", token: claims.sans[idx[idx.length - 1]!]!.san, reason: `the line stops before the recapture ${next.san}` });
  }

  return { checks: checks.slice(0, MAX_CHECKS), failures };
}
