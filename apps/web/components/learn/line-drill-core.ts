// LineDrill's pure core (P8 plan S11, §8.8): the drill state machine, its selectors and the copy helpers. No React,
// no chess.js: the component (LineDrill.tsx) judges a move with the lazy-loaded `judgeDrillMove` and hands the
// judgement to `drillReducer`. Unit-tested in LineDrill.test.ts with the real judge over real lines.
import type { OpeningDrill } from "@repo/contracts/http/learn";
import type { VisitorKind } from "@/lib/auth/client-hint";

// ── timings and colours (S11) ──────────────────────────────────────────────────────────────────────────────────────

export const REPLY_MS = 400;
export const WRONG_MS = 600;
export const HINT_ARROW = "#0369a1";
export const WRONG_FROM = "rgba(210,120,110,0.45)";
export const WRONG_TO = "rgba(210,120,110,0.55)";

// ── the pure drill state ───────────────────────────────────────────────────────────────────────────────────────────

export type DrillColor = "w" | "b";
export type DrillResult = { mistakes: number; hintsUsed: number; timeMs: number };

/** What the drill needs from `OpeningDrill` (the contract shape). */
export type DrillScript = Pick<OpeningDrill, "startFen" | "userColor" | "plies" | "ideas" | "intro" | "name">;

/** The judge's answer for one user move (`judgeDrillMove` of `@repo/chess-training/opening/accept`). */
export type DrillJudgement = {
  verdict: "exact" | "transposition" | "wrong" | "illegal";
  san: string | null;
  from: string | null;
  to: string | null;
  fen: string | null;
};

export type DrillState = {
  /** Restart counter (a new run). */
  run: number;
  /** Plies of the line played so far. */
  pl: number;
  /** The board's position (after a transposition: the position the user reached). */
  fen: string;
  last: readonly [string, string] | null;
  /** A wrong move on show (600 ms), with its status line. */
  wrong: { fen: string; from: string; to: string; status: string } | null;
  /**
   * The last wrong move's status line. It outlives the 600 ms the move stays on the board and goes with the member's
   * next action (a move, Show the Move, a restart): it used to vanish with the slide-back after about a second, before
   * it could be read (staging pass 8-9-11 m7).
   */
  notice: string | null;
  /** "Show the Move" is drawn for the current ply. */
  hint: boolean;
  /** Plies a hint was used on (one hint counted per ply). */
  hinted: readonly number[];
  mistakes: number;
  hintsUsed: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export type DrillAction =
  | { type: "start"; at: number }
  | { type: "reply"; at: number }
  | { type: "move"; judgement: DrillJudgement; status: string; at: number }
  | { type: "revert" }
  | { type: "hint" }
  | { type: "restart"; at: number | null };

export function initDrill(script: Pick<DrillScript, "startFen">, run = 0, at: number | null = null): DrillState {
  return { run, pl: 0, fen: script.startFen, last: null, wrong: null, notice: null, hint: false, hinted: [], mistakes: 0, hintsUsed: 0, startedAt: at, finishedAt: null };
}

/** Ply `i` (0-based from the line's start) is the user's. */
export function isUserPly(i: number, userColor: DrillColor): boolean {
  return (i % 2 === 0) === (userColor === "w");
}

export const isComplete = (s: DrillState, script: Pick<DrillScript, "plies">) => s.pl >= script.plies.uci.length;

/** The user may move now. */
export function isUserTurn(s: DrillState, script: Pick<DrillScript, "plies" | "userColor">): boolean {
  return s.startedAt !== null && !s.wrong && !isComplete(s, script) && isUserPly(s.pl, script.userColor);
}

/** The opponent's next ply is due (it autoplays after REPLY_MS). */
export function replyDue(s: DrillState, script: Pick<DrillScript, "plies" | "userColor">): boolean {
  return s.startedAt !== null && !s.wrong && !isComplete(s, script) && !isUserPly(s.pl, script.userColor);
}

/** The line's expected ply now: `{uci, fen}` (the position after it). */
export function expectedPly(s: DrillState, script: Pick<DrillScript, "plies">): { uci: string; fen: string } | null {
  const uci = script.plies.uci[s.pl];
  const fen = script.plies.fens[s.pl];
  return uci && fen ? { uci, fen } : null;
}

const squaresOf = (uci: string | undefined): readonly [string, string] | null => (uci && uci.length >= 4 ? [uci.slice(0, 2), uci.slice(2, 4)] : null);

function finish(s: DrillState, script: Pick<DrillScript, "plies">, at: number): DrillState {
  return isComplete(s, script) && s.finishedAt === null ? { ...s, finishedAt: at } : s;
}

export function drillReducer(s: DrillState, a: DrillAction, script: DrillScript): DrillState {
  switch (a.type) {
    case "start":
      return s.startedAt === null ? { ...s, startedAt: a.at } : s;
    case "restart":
      return initDrill(script, s.run + 1, a.at);
    case "reply": {
      if (!replyDue(s, script)) return s;
      const next: DrillState = { ...s, pl: s.pl + 1, fen: script.plies.fens[s.pl]!, last: squaresOf(script.plies.uci[s.pl]), hint: false };
      return finish(next, script, a.at);
    }
    case "move": {
      if (!isUserTurn(s, script)) return s;
      const j = a.judgement;
      if (j.verdict === "illegal" || !j.fen || !j.from || !j.to) return s;
      if (j.verdict === "exact" || j.verdict === "transposition") {
        const next: DrillState = { ...s, pl: s.pl + 1, fen: j.fen, last: [j.from, j.to], hint: false, wrong: null, notice: null };
        return finish(next, script, a.at);
      }
      return { ...s, mistakes: s.mistakes + 1, wrong: { fen: j.fen, from: j.from, to: j.to, status: a.status }, notice: a.status };
    }
    case "revert":
      return s.wrong ? { ...s, wrong: null } : s;
    case "hint": {
      if (!isUserTurn(s, script)) return s;
      const counted = s.hinted.includes(s.pl);
      return { ...s, hint: true, notice: null, hinted: counted ? s.hinted : [...s.hinted, s.pl], hintsUsed: counted ? s.hintsUsed : s.hintsUsed + 1 };
    }
  }
}

/** `{mistakes, hintsUsed, timeMs}` of a finished run (LRN-3's body, minus its ids). */
export function drillResult(s: DrillState): DrillResult | null {
  if (s.finishedAt === null || s.startedAt === null) return null;
  return { mistakes: s.mistakes, hintsUsed: s.hintsUsed, timeMs: Math.max(0, Math.min(4 * 3_600_000, s.finishedAt - s.startedAt)) };
}

/** The idea under the board: the intro before the first move, then the idea of the move just played. */
export function drillIdea(s: Pick<DrillState, "pl">, script: Pick<DrillScript, "ideas" | "intro">): string {
  if (s.pl <= 0) return script.intro;
  return script.ideas[s.pl - 1] ?? "";
}

/** User moves done and in total ("2 of 5 White moves"). */
export function drillProgress(s: Pick<DrillState, "pl">, script: Pick<DrillScript, "plies" | "userColor">): { done: number; total: number } {
  const n = script.plies.uci.length;
  let done = 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    if (!isUserPly(i, script.userColor)) continue;
    total++;
    if (i < s.pl) done++;
  }
  return { done, total };
}

/** "Italian Game" → "Italian", "Sicilian Defense: Najdorf Variation" → "Sicilian" (the wrong-move status line). */
export function openingShortName(name: string): string {
  const head = name.split(":")[0]!.trim();
  const short = head.replace(/\s+(Game|Opening|Defense|Defence)$/i, "").trim();
  return short || head;
}

export const colorName = (c: DrillColor) => (c === "w" ? "White" : "Black");

/** The S11 state name (data-state; state coverage). */
export function drillStateName(s: DrillState, script: DrillScript, visitor: VisitorKind): string {
  if (isComplete(s, script)) return visitor === "member" ? "complete_local" : `complete_${visitor}`;
  if (s.wrong) return "wrong";
  if (s.hint) return "hint";
  return "drilling";
}
