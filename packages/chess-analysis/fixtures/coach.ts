// The coach's design fixture G-01 (phase-07 plan §12.4 `g01-mock.json`), typed and browser-safe: the coach demo route
// (`/dev/ui/coach`), the mock LLM's scripted answers and the unit tests read it from here. The corpora (golden,
// adversarial, injection) are Node-only: `fixtures/coach-corpus.ts`.
//
// `G01.game` is the member's CoachGameInput built from the design GAME through gradeAnalysis (the arrays the P3
// review seed writes), `G01.answers` the four mock answers of V3CoachSuggested with the facts each one rests on.
// Provenance and licences: `fixtures/coach/README.md`.

import type { CoachGameInput, QuestionKind, ToolResultInput, WhatIfInput } from "../src/coach/facts";
import { buildVerifyScope } from "../src/coach/facts";
import type { VerifyScope } from "../src/verify/positions";
import g01Json from "./coach/g01-mock.json";

export interface G01Answer {
  /** The chip key (or `what_if`) the answer belongs to. */
  key: string;
  kind: QuestionKind;
  question: string;
  sentences: string[];
  whatIf: WhatIfInput | null;
  toolResults: ToolResultInput[];
}

export interface G01Fixture {
  opponentName: string;
  game: CoachGameInput;
  /** The design's asked ply: 36, the position after 18…Bg3, before 19.Qd2. */
  askedPly: number;
  moments: { ply: number; best: string; uci: string; lineStart: string; line: string[]; ask: string; why: string }[];
  answers: G01Answer[];
}

export const G01 = g01Json as unknown as G01Fixture;

/** The verifier scope one G-01 mock answer was given. */
export function g01Scope(answer: G01Answer, canary: string | null = null): VerifyScope {
  return buildVerifyScope(
    G01.game,
    { ply: G01.askedPly, question: { kind: answer.kind, text: answer.question }, whatIf: answer.whatIf },
    { toolResults: answer.toolResults, canary },
  );
}
