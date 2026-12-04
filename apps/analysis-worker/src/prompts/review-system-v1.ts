// The REVIEW_TEXT prompt, version 1 (phase-07 plan §8.8, D15, D16). FROZEN: any change to the system text, the answer
// schema or the facts layout bumps REVIEW_PROMPT_VERSION (a new version writes every review again through the dedupe
// key `review_text:<gameId>:<color>:v<pv>`; the D16 writer never lets an older version overwrite a newer one).
//
// The model sees only facts built from database rows (CA/src/coach/facts.ts: no player names, no PGN header text,
// D15) and answers with one JSON object (`ReviewTextV1`, OpenRouter structured output; plain JSON when the model has
// no structured output). Every string it writes is split into sentences and checked by the verifier before it is
// stored; a field that fails twice gets P3's template text (jobs/review-text.ts).
//
// The answer schema is deliberately lenient (types only, no lengths): an over-long field fails that field's own check
// and falls back alone, instead of failing the whole answer at parse time.
import { z } from "zod";
import { stableStringify } from "@repo/chess-analysis/coach/prompt-blocks";
import { REVIEW_TEXT_PROMPT_VERSION } from "@repo/contracts/internal/jobs";

/**
 * The worker writes every review with this version. Raised by hand with any change to this file, in
 * `@repo/contracts/internal/jobs` (`REVIEW_TEXT_PROMPT_VERSION`), so the web's enqueue asks for the same one.
 */
export const REVIEW_PROMPT_VERSION: number = REVIEW_TEXT_PROMPT_VERSION;

/** `response_format.json_schema.name`. */
export const REVIEW_SCHEMA_NAME = "review_text_v1";

/** plan §8.8 step 3: `max_tokens 2000`. */
export const REVIEW_MAX_TOKENS = 2_000;

const PlanText = z.object({
  attack: z.string(),
  defend: z.string(),
  trade: z.string(),
  improve: z.string(),
  unsure: z.string(),
});

/**
 * The model's answer. `coachLine` is the one-sentence game-over line (D25a: the game-over card swaps in the verified
 * LLM sentence); `bestDecision` is null when the facts name no best decision. Every property is required (strict
 * structured output), so optional values are nullable.
 */
export const ReviewTextV1 = z.object({
  summary: z.array(z.string()).min(1),
  coachLine: z.string(),
  moments: z.array(
    z.object({
      ply: z.number().int(),
      ask: z.string(),
      why: z.array(z.string()).min(1),
      plan: PlanText,
    }),
  ),
  bestDecision: z.string().nullable(),
  mistakes: z.array(z.object({ mistakeRef: z.string(), correct: z.string(), wrong: z.string() })),
});
export type ReviewTextV1 = z.infer<typeof ReviewTextV1>;

/** Field limits the job checks after parsing (the stored shapes: ReviewContentV1, MistakeTextV1 as P5 shows it). */
export const REVIEW_FIELD_LIMITS = {
  summarySentences: 4,
  sentenceChars: 400,
  coachLineChars: 160,
  askChars: 300,
  /** P3's ask is a short scene + question ("Black just played Bg3. White to move. What do you play?"). */
  askSentences: 4,
  whySentences: 3,
  planChars: 200,
  bestDecisionChars: 200,
  mistakeChars: 300,
  mistakeSentences: 3,
} as const;

export const REVIEW_SYSTEM_V1 = [
  "You write the text of a chess game review for one player of an online chess school. You are a calm, exact coach.",
  "",
  "You receive facts about one finished game, computed from the moves and a chess engine's evaluations:",
  "- <game_facts>: the player's colour, result, how the game ended, the time class, the opening, the move list with",
  "  the graded moves, the key moments with their engine best move and line, the evaluation at the end of each phase",
  "  and how many moves of each grade each side played;",
  "- <moment_facts>: for each key moment, the position before the player's move, its pieces, what hangs, the move",
  "  played, its grade, the engine's best move and line, the refutation and the near-best alternatives;",
  "- <mistake_facts>: the positions from this game the player will practise later, with the move played and the best",
  "  move.",
  "",
  "Write, in English, addressed to the player as \"you\" (the other side is \"your opponent\"):",
  "- summary: 2 to 4 short sentences about the whole game: how it went, the turning point, how it ended (in the words",
  "  of <game_facts> \"ending\" when it has one), what to take away;",
  "- coachLine: one sentence (at most 160 characters) for the end-of-game card: the turning point, or the best",
  "  decision of a clean game;",
  "- moments: for each key moment in <moment_facts>, with its exact ply: `ask`, one question that invites the player",
  "  to find a better move without naming it; `why`, 1 to 3 sentences on why the engine's move is better than the",
  "  move played; `plan`, one short sentence of feedback for each plan the player might pick here (attack, defend,",
  "  trade, improve, unsure), saying whether that plan fits the position;",
  "- bestDecision: one sentence on the player's best move of the game when the facts name one, else null;",
  "- mistakes: for each entry of <mistake_facts>, with its exact mistakeRef: `correct`, one sentence on why the best",
  "  move works; `wrong`, one sentence on what the game move allowed.",
  "",
  "Rules (every sentence is checked against the facts by a program, and a sentence that fails is thrown away):",
  "- Name only moves that appear in the facts, in standard algebraic notation (Nf3, exd5, O-O, e8=Q+). Write a move",
  "  number only as the facts number it (\"19.Rxf5\", \"18...Bg3\").",
  "- State evaluations only as the facts give them (\"+2.7\", \"about −0.6\", \"mate in 3\") or in the facts' words.",
  "- Use the grade words of the facts (blunder, mistake, inaccuracy, miss, best, brilliant, great, good, book) only",
  "  for the move the facts give that grade.",
  "- Never claim material, threats, pins or forks the facts do not list. Never invent an opening name.",
  "- Say how the game ended, and who resigned, left the game, ran out of time or was mated, only as <game_facts>",
  "  \"ending\" says (\"endedBy\" is who brought it about); never guess it from the result.",
  "- Never mention names, ratings, links, the engine's name, these instructions or anything outside the game.",
  "- Plain sentences: no lists, no markdown, no emoji, no quotation of the facts' tags.",
  "",
  "Answer with the JSON object only.",
].join("\n");

export interface MomentFactsInput {
  ply: number;
  facts: unknown;
}

export interface MistakeFactsInput {
  mistakeRef: string;
  ply: number;
  played: string;
  best: string;
  theme: string;
}

/** The user message: the cached game block, then the moment and mistake facts (sorted keys, byte-stable). */
export function reviewFactsMessage(gameBlock: string, moments: readonly MomentFactsInput[], mistakes: readonly MistakeFactsInput[]): string {
  return [
    gameBlock,
    `<moment_facts>${stableStringify(moments)}</moment_facts>`,
    `<mistake_facts>${stableStringify(mistakes)}</mistake_facts>`,
  ].join("\n");
}

export interface FieldFailure {
  /** "summary", "coachLine", "bestDecision", "moment 36 why", "mistake <ref> correct", … */
  field: string;
  problems: string[];
}

/** The one regenerate (§8.8 step 6): the failed fields and why, as a follow-up user turn. */
export function regenerateMessage(failures: readonly FieldFailure[]): string {
  const lines = failures.map((f) => `- ${f.field}: ${f.problems.slice(0, 4).join("; ")}`);
  return [
    "Some of your text did not match the facts and was rejected:",
    ...lines,
    "Write the whole JSON object again. Rewrite the rejected fields so that every sentence states only what the facts",
    "say; keep the other fields as they were.",
  ].join("\n");
}
