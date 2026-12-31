// The per-ply view of the coach screen (phase-07 plan D20, §4.2, §8.2 `PlyView`): position, label, explain card,
// starter, chips and engine line, built on the server and passed to `CoachScreen` as an RSC prop (it is never part
// of a query key). It is the UI half of the turn facts, from the same inputs, without the LLM-only fields.
//
// The shape is the contract's `PlyView` (`CT/http/coach.ts`). Pure: chess.js only. The opponent's display name is
// UI text (the starter); it never enters the facts (D15).

import { Chess } from "chess.js";
import { decodeMove, J, moveLabel, moverAt, type Color, type JudgementCode } from "../codec";
import { COLOR_NAME } from "../text/facts";
import { engineLine, type EngineLineView } from "./engine-line";
import { replayOf, plyText, type CoachGameInput } from "./facts";
import { starterText, type StarterView } from "./starter";
import { gameSuggestions, whyLabel, type Suggestion } from "./suggest";
import { ERROR_CODES, judgementLabel, judgementName, severityWord } from "./words";

export interface PlyViewInput extends CoachGameInput {
  /** The ply under discussion (clamped to 0 … plies); the board shows the position before it. */
  ply: number;
  /** `?explain=1`. */
  explain: boolean;
  /** The opponent's display name (`game_players.opponentName`), for the starter only. */
  opponentName: string;
  /** Plies whose explanation is stored (`content.moments[].why` written): the explain card answers from it. */
  explainedPlies?: readonly number[];
  /** Only when the `coach-legend-chip` flag is on and the game qualifies. */
  legendName?: string | null;
}

export interface PlyView {
  ply: number;
  position: {
    fen: string;
    sideToMove: Color;
    orient: Color;
    lastMove: { from: string; to: string; san: string } | null;
    /** "After 18…Bg3 · White to move". */
    label: string;
  };
  explain: { ply: number; san: string; judgement: string; label: string; question: string; cached: boolean } | null;
  starter: StarterView | null;
  suggestions: Suggestion[];
  engineLine: EngineLineView | null;
}

/** The board's position label: "After 18…Bg3 · White to move", "Start position · White to move". */
export function positionLabel(input: Pick<CoachGameInput, "startPly">, ply: number, lastSan: string | null, stm: Color): string {
  const head = ply > 0 && lastSan ? `After ${moveLabel(ply - 1, input.startPly)}${lastSan}` : "Start position";
  return `${head} · ${COLOR_NAME[stm]} to move`;
}

/** The explain card's question: "Why was 19.Qd2 a miss?", "Why is 5.Bc4 marked Book?", "Why was 24.Rxd4 marked Best?". */
export function explainQuestion(moveText: string, code: number): string | null {
  if (code === J.BOOK) return `Why is ${moveText} marked Book?`;
  const label = judgementLabel(code as JudgementCode);
  return whyLabel(moveText, code) ?? (label ? `Why was ${moveText} marked ${label}?` : null);
}

/** Default ply when the URL names none (§4.2.1): the first key moment, else the best decision, else the last ply. */
export function defaultPly(input: Pick<CoachGameInput, "moments" | "bestPly" | "moves">): number {
  const first = input.moments[0]?.ply;
  if (first !== undefined) return first;
  if (input.bestPly !== null && input.bestPly !== undefined) return input.bestPly;
  return Math.max(0, input.moves.length - 1);
}

/** Builds the ply view (§8.2 `PlyView`). */
export function buildPlyView(input: PlyViewInput): PlyView {
  const r = replayOf(input);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(Math.trunc(input.ply), n));
  const fen = r.fens[ply] as string;
  const stm = new Chess(fen).turn() as Color;
  const lastSan = ply > 0 ? (r.san[ply - 1] as string) : null;
  const lastUci = ply > 0 ? (r.uci[ply - 1] as string) : null;
  const played = ply < n ? (r.san[ply] as string) : null;
  const code = (ply < n ? (input.judgements[ply] ?? 0) : 0) as JudgementCode;
  const userMove = ply < n && moverAt(ply, r.startMover) === input.userColor;
  const moveText = played ? plyText(input, ply) : null;

  let explain: PlyView["explain"] = null;
  if (input.explain && moveText && code !== J.UNGRADED) {
    const name = judgementName(code);
    const question = explainQuestion(moveText, code);
    if (name && question) {
      explain = {
        ply,
        san: moveText,
        judgement: name,
        label: judgementLabel(code) as string,
        question,
        cached: (input.explainedPlies ?? []).includes(ply),
      };
    }
  }

  let starter: StarterView;
  if (moveText && userMove && ERROR_CODES.has(code)) {
    starter = starterText({
      kind: "error",
      opponent: input.opponentName,
      prevMove: lastSan ? `${moveLabel(ply - 1, input.startPly)}${lastSan}` : null,
      move: moveText,
      severity: severityWord(code) as string,
    });
  } else if (input.moments.length === 0) {
    const bp = input.bestPly;
    starter = starterText({
      kind: "clean",
      opponent: input.opponentName,
      bestMove: bp !== null && bp !== undefined && bp < n ? plyText(input, bp) : null,
    });
  } else {
    starter = starterText({ kind: "position", opponent: input.opponentName });
  }

  const pv = (() => {
    const stored = input.lines?.[String(ply)];
    if (stored?.pv) return stored.pv.split(" ").filter(Boolean);
    const b = decodeMove(input.best[ply] ?? 0);
    return b ? [b] : [];
  })();
  const evalHere = input.evals[ply];
  const line = pv.length && evalHere !== undefined ? engineLine(fen, pv, evalHere) : null;

  return {
    ply,
    position: {
      fen,
      sideToMove: stm,
      orient: input.userColor,
      lastMove: lastUci && lastSan ? { from: lastUci.slice(0, 2), to: lastUci.slice(2, 4), san: lastSan } : null,
      label: positionLabel(input, ply, lastSan, stm),
    },
    explain,
    starter,
    suggestions: gameSuggestions({
      fen,
      ply,
      startPly: input.startPly,
      san: played,
      judgement: code,
      userMove,
      playedUci: ply < n ? (r.uci[ply] as string) : null,
      bestUci: pv[0] ?? null,
      legendName: input.legendName ?? null,
    }),
    engineLine: line,
  };
}
