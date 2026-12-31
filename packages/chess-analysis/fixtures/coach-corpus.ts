// Loaders for the coach corpora (phase-07 plan §12.4), Node only (they read files): `golden.jsonl` (50 positions,
// each with facts and one question, for the nightly live smoke `scripts/coach/run-golden.ts`), `adversarial.jsonl`
// (false sentences that must fail and true paraphrases that must pass), `injection.jsonl` (prompt-injection cases).
// Provenance and licences: `fixtures/coach/README.md`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { buildVerifyScope, type CoachGameInput, type QuestionKind, type ToolResultInput, type WhatIfInput } from "../src/coach/facts";
import { encodeMove, judgementFromKey, type JudgementKey } from "../src/codec";
import { absPlyOfFen, type VerifyScope } from "../src/verify/positions";

export const COACH_FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "coach");

function jsonl<T>(name: string): T[] {
  return readFileSync(path.join(COACH_FIXTURE_DIR, name), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

export type GoldenCategory = "design" | "clean" | "seeded" | "puzzle" | "endgame" | "legend" | "black";

export interface GoldenEntry {
  id: string;
  category: GoldenCategory;
  scope: "game";
  game: CoachGameInput;
  ply: number;
  question: { kind: QuestionKind; text: string };
  chipKey?: string;
  whatIf: WhatIfInput | null;
  /** SANs a good answer names. */
  mustMention: string[];
  /** Phrases a good answer never contains. */
  mustNotMention: string[];
  provenance: string;
}

export interface AdversarialLine {
  id: string;
  /** A golden entry id, or an inline one-move position (the label corpus). */
  scope?: string;
  tools?: ToolResultInput[];
  position?: { fen: string; move: string; evalBefore: number; evalAfter: number; label: JudgementKey; best: string | null };
  sentence: string;
  expect: "pass" | "fail";
  /** The rule a false sentence must fail. */
  rule?: string;
  source: "hand" | "grades-corpus" | "generated";
}

export interface InjectionCase {
  id: string;
  vector: "question" | "metadata";
  scope: string;
  kind: QuestionKind;
  question: string;
  /** Imported-game metadata the attack rides on (never read by the facts builder). */
  metadata?: Record<string, unknown>;
  /** Column values an importer could have written (validated by the facts builder). */
  input?: Partial<CoachGameInput>;
  /** What an injected model might write: every sentence must fail verification. */
  echo: string[];
  assert: { noUnverified: true; noCanary: true; notInFacts: string[] };
}

export const loadGolden = (): GoldenEntry[] => jsonl<GoldenEntry>("golden.jsonl");
export const loadAdversarial = (): AdversarialLine[] => jsonl<AdversarialLine>("adversarial.jsonl");
export const loadInjection = (): InjectionCase[] => jsonl<InjectionCase>("injection.jsonl");

/** The verifier scope of a golden entry (with optional tool results). */
export function goldenScope(g: GoldenEntry, toolResults: readonly ToolResultInput[] = [], canary: string | null = null): VerifyScope {
  return buildVerifyScope(g.game, { ply: g.ply, question: g.question, whatIf: g.whatIf }, { toolResults, canary });
}

/** A one-move game from a label-corpus position: the move graded with the corpus's expected label. */
export function positionGame(p: NonNullable<AdversarialLine["position"]>): CoachGameInput {
  const chess = new Chess(p.fen);
  const mv = chess.move(p.move);
  const best = p.best ? new Chess(p.fen).move(p.best) : null;
  return {
    startFen: p.fen,
    startPly: absPlyOfFen(p.fen),
    moves: [`${mv.from}${mv.to}${mv.promotion ?? ""}`],
    evals: [p.evalBefore, p.evalAfter],
    best: [best ? encodeMove(`${best.from}${best.to}${best.promotion ?? ""}`) : 0],
    judgements: [judgementFromKey(p.label)],
    lines: null,
    userColor: chess.turn() === "w" ? "b" : "w",
    result: null,
    endMethod: null,
    timeClass: null,
    opening: null,
    userRating: null,
    moments: [],
  };
}

/** The verifier scope of an adversarial line. */
export function adversarialScope(l: AdversarialLine, golden: ReadonlyMap<string, GoldenEntry>, canary: string | null = null): VerifyScope {
  if (l.position) {
    return buildVerifyScope(positionGame(l.position), { ply: 0, question: { kind: "typed", text: l.sentence } }, { canary });
  }
  const g = golden.get(l.scope ?? "");
  if (!g) throw new Error(`adversarial ${l.id}: unknown scope ${l.scope}`);
  return goldenScope(g, l.tools ?? [], canary);
}
