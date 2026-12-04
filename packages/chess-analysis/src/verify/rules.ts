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
import { acceptedBands, judgementName, severityFromLoss, winLoss, type JudgementName } from "../coach/words";
import type { Claims, Owner, TokenRef } from "./extract";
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
  for (const l of claims.leaks) failures.push({ rule: "V11", token: l.text, reason: `leak (${l.kind})` });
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
        failures.push({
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
  const wordResolved: { start: number; end: number; san: string; captured: PieceType | null }[] = [];
  for (const w of claims.wordMoves) {
    const color = ownerColor(w.owner, user);
    const fits = (m: { piece: PieceType; to: string; captured: PieceType | null; color: Color }) =>
      m.piece === w.piece && m.to === w.target && (!w.capture || m.captured !== null) && (!color || m.color === color);
    const occ = c.occurrences.find((o) => fits(o) && (o.source !== "game" || c.allowed.has(o.key)));
    if (occ) {
      checks.push({ san: occ.san, source: occ.source });
      wordResolved.push({ start: w.start, end: w.end, san: occ.san, captured: occ.captured });
      continue;
    }
    const legal = uniq([ref, scope.askedFen, ...knownFens])
      .flatMap((fen) => movesTo(fen, w.piece, w.target, color))
      .filter((m) => fits(m));
    const ok = legal.find((m) => named(m, sourceOf(c, m)));
    if (ok) {
      checks.push({ san: ok.san, source: sourceOf(c, ok) ?? "game" });
      wordResolved.push({ start: w.start, end: w.end, san: ok.san, captured: ok.captured });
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
  type Binding = { move: ResolvedMove; span: { move: ResolvedMove; i: number; start: number; end: number } | null } | null;
  const AFTER_LINK_RE = /\b(?:after|once|following)\b/i;
  // A bare square inside "the rook on f3" is never the move a claim is bound to.
  const bindSpans = moveSpans.filter((m) => m.i >= 0 || !claims.pieces.some((p) => m.start >= p.start && m.end <= p.end));
  const bindAt = (pos: number): Binding => {
    let before: (typeof moveSpans)[number] | null = null;
    for (const m of bindSpans) if (m.end <= pos) before = m;
    if (before) return { move: before.move, span: before };
    const next = bindSpans.find((m) => m.start >= pos);
    if (next && AFTER_LINK_RE.test(claims.text.slice(pos, next.start))) return { move: next.move, span: next };
    return null;
  };
  /** The positions an unbound claim may hold in: the reference position, the asked one, the what-if's. */
  const unboundFens = uniq([ref, scope.askedFen, ...c.whatIfFens]);
  /** The positions a claim at `pos` is about (a capture on the claim's own square is read before the capture). */
  const fensAt = (pos: number, sq: string | null = null): string[] => {
    const b = bindAt(pos);
    if (!b) return unboundFens;
    // "Rxf5 takes the loose bishop on f5": in the capture's own clause, the piece it takes is read before it.
    const span = b.span;
    const sameClause = span !== null && (span.end > pos ? true : !/[,;:]|\bnow\b/.test(claims.text.slice(span.end, pos)));
    if (sq && b.move.to === sq && b.move.captured && sameClause) return [b.move.fenBefore];
    return [b.move.fenAfter];
  };

  /** `before`: for a move, the position it was played in (a discovered attack or defence counts for the move). */
  type Side = { sq: string; type: PieceType | null; color: Color | null; fens: string[]; before?: string; move?: ResolvedMove };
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
      return [{ sq: p.square, type: p.piece, color: ownerColor(p.owner, user), fens: fensAt(at, p.square) }];
    }
    if (r.type === "square") return [{ sq: claims.squares[r.i]!.square, type: null, color: null, fens: fensAt(at, claims.squares[r.i]!.square) }];
    if (r.type === "pieceWord") {
      const w = claims.pieceWords[r.i]!;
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
      const earlier: TokenRef[] = [
        ...claims.pieces.flatMap((p, i) => (p.end <= pr.start ? [{ type: "piece", i } as TokenRef] : [])),
        ...claims.sans.flatMap((t, i) => (t.end <= pr.start && resolved[i] ? [{ type: "san", i } as TokenRef] : [])),
        ...claims.pieceWords.flatMap((p, i) => (p.end <= pr.start ? [{ type: "pieceWord", i } as TokenRef] : [])),
      ].filter((x) => !same(x));
      const out = earlier.flatMap((x) => sidesOf(x, at, null) ?? []);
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
    const holds = uniq([...P, ...fensAt(p.start, p.square)]).some((fen) => {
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
  for (const r of claims.relations) {
    const binary = r.kind === "attack" || r.kind === "defend";
    const SS = sidesOf(r.subject, r.start, r.object, binary, false, true);
    const OS = sidesOf(r.object, r.start, r.subject, binary, r.kind === "hanging" || r.kind === "undefended" || r.kind === "pinned");
    const need = NEEDS[r.kind]!;
    // A bare "attack" / "defend" with nothing named is a plan word ("You were thinking: attack."), not a claim.
    const plan = /^(?:attack|defend|guard|protect|cover|attacking|defending|guarding|protecting|covering)$/i.test(r.text.trim());
    const after = claims.text.slice(r.start + r.text.length);
    const bare = plan && ((!r.subject && !r.object) || /^\s*(?:[:.,;]|$|fits\b|is\s+not\b)/i.test(after));
    if (bare) continue;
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
            for (const fen of S.fens) {
              const sp = occupantMatches(fen, S);
              if (!sp) continue;
              const op = pieceAt(fen, O.sq);
              if (O.type && (!op || op.type !== O.type)) continue;
              if (O.color && op && op.color !== O.color) continue;
              if (r.kind === "attack" && op && op.color === sp.color) continue;
              if (r.kind === "defend" && op && op.color !== sp.color) continue;
              // FIX-C: a defence counts only when the recapture is legal (a piece pinned to its king off the line does
              // not defend) and through a battery (x-ray); an attack is chess.js geometry.
              const guards = r.kind === "defend" ? guardsOf : attackersOf;
              const now = guards(fen, O.sq, sp.color);
              const was = S.before && O.type ? guards(S.before, O.sq, sp.color) : null;
              results.push(now.includes(S.sq) || (was !== null && now.some((sq) => sq !== S.sq && !was.includes(sq))));
            }
            break;
          }
          case "pin": {
            if (!S) break;
            for (const fen of S.fens) {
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
              results.push(r.kind === "hanging" ? hanging : hanging || isUndefended(fen, O.sq) || unguarded);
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
        add(settledAfter(m.color, m.fenBefore, afters));
      }
    }
    for (const o of occurrencesOf(c, m)) {
      add(settledAfter(m.color, m.fenBefore, c.lines[o.line]!.moves.slice(o.k, o.k + 4).map((x) => x.fenAfter)));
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
    add(settledAfter(m.color, m.fenBefore, [m.fenAfter]));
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
  for (const ft of claims.freeTakes) {
    // "could simply take it with 29…Qxf1+": the capture must win material once the exchange settles.
    const caps = moveSpans.filter((x) => x.move.captured);
    const cap = caps.find((x) => x.start >= ft.start) ?? [...caps].reverse().find((x) => x.end <= ft.start) ?? null;
    const gain = cap ? cachedNumber(c, `see|${cap.move.fenBefore}|${cap.move.uci}`, () => exchangeGainFast(cap.move.fenBefore, cap.move.uci)) : null;
    if (!cap || gain === null || gain <= 0) failures.push({ rule: "V6", token: ft.text, reason: cap ? "the capture does not win material" : "no capture to check" });
  }
  for (const mc of claims.material) {
    let ok: boolean;
    if (mc.verb === "gone") {
      // "your rook is gone": the side's material after the line the sentence cites, settled, is down that much.
      const color = ownerColor(mc.side, user) ?? user;
      const b = bindAt(mc.start);
      if (!b) ok = false;
      else {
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
    if (mc.verb === "up" || mc.verb === "down") {
      const color = ownerColor(mc.side, user) ?? user;
      const sign = mc.verb === "up" ? 1 : -1;
      // "You are a piece down" is the balance of a position the sentence refers to, or (after a move or the
      // what-if: "you are now a piece down") the change of balance since the asked position.
      const base = materialBalance(scope.askedFen, color);
      const hits = P.flatMap((fen) => {
        const b = materialBalance(fen, color);
        return fen === scope.askedFen ? [b] : [b, b - base];
      });
      const matches = (b: number) => (mc.amount === "any" ? Math.sign(b) === sign : b === sign * mc.amount);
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
      } else if (before && before.end <= mc.start) {
        deltas = deltasFor(before.move, before.i >= 0 ? claims.sans[before.i]!.run : null);
      } else {
        const epds = new Set(P.map((f) => epdOf(f)));
        for (const o of c.occurrences) {
          if (!epds.has(epdOf(o.fenBefore))) continue;
          const d = settledAfter(o.color, o.fenBefore, c.lines[o.line]!.moves.slice(o.k, o.k + 4).map((x) => x.fenAfter));
          if (d !== null) deltas.add(d);
        }
      }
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
  for (const n of claims.numbers) {
    const span = nearestMove(n.start);
    // FIX-C (run 3 W1, W5): a number is the eval of the position it is bound to (the trade it names, the move
    // before it, a move after it behind "after"), never of any other position the sentence touches.
    const trade = tradeAt(n.start, n.end);
    const bound = trade ? null : bindAt(n.start);
    const cands = trade
      ? trade.evals
      : bound?.span
        ? [...moveEvals(bound.span), ...(before || /\bfrom\s+(?:about\s+|around\s+|roughly\s+)?$/i.test(claims.text.slice(Math.max(0, n.start - 16), n.start)) ? beforeEvals(bound.span) : [])]
        : bound
          ? evalsOf(c, bound.move.fenAfter)
          : unboundFens.flatMap((fen) => evalsOf(c, fen));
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
  const beforeFens = uniq([scope.askedFen, ...resolved.flatMap((r) => (r ? [r.move.fenBefore] : [])), ...c.whatIfFens]);
  for (const e of claims.evals) {
    // No side named ("the position is equal", "a dead draw"): the band must hold for one side.
    const colors: Color[] = e.subject === "any" ? [user, other(user)] : [ownerColor(e.subject, user) ?? user];
    const trade = tradeAt(e.start, e.start + e.text.length);
    const bound = trade ? null : bindAt(e.start);
    const evals = trade
      ? trade.evals
      : before
        ? beforeFens.flatMap((fen) => evalsOf(c, fen))
        : bound
          ? uniq([...evalsOf(c, bound.move.fenAfter), ...(bound.span ? moveEvals(bound.span) : [])])
          : unboundFens.flatMap((fen) => evalsOf(c, fen));
    const fits = (v: number) => colors.some((color) => acceptedBands(v, color).some((b) => e.bands.includes(b)));
    const ok = evals.length > 0 && (e.negated ? evals.some((v) => !fits(v)) : evals.some(fits));
    if (!ok) failures.push({ rule: "V9", token: e.text, reason: evals.length ? "wrong band or side" : "no eval fact" });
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
    if (mc.kind === "mate_in") {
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
    for (const t of tokens) {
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

  /* ---- FIX-C: V12 unchecked assertions ------------------------------------------------------------------------ */
  for (const u of claims.unchecked) failures.push({ rule: "V12", token: u.text, reason: u.reason });

  /* ---- FIX-C: V13 what was played, and where the game was decided ---------------------------------------------- */
  const isGameMove = (m: ResolvedMove) => occurrencesOf(c, m).some((o) => o.source === "game");
  claims.sans.forEach((t, i) => {
    const m = resolved[i]?.move;
    if (!t.played || !m) return; // an unresolved move failed V1/V2 already
    if (!isGameMove(m)) failures.push({ rule: "V13", token: t.san, reason: "not the move played in the game" });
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
    if (!last.captured) continue;
    const next = occurrencesOf(c, last)
      .map((o) => c.lines[o.line]!.moves[o.k + 1])
      .find((n) => n !== undefined && n.captured !== null && n.to === last.to);
    if (next) failures.push({ rule: "V14", token: claims.sans[idx[idx.length - 1]!]!.san, reason: `the line stops before the recapture ${next.san}` });
  }

  return { checks: checks.slice(0, MAX_CHECKS), failures };
}
