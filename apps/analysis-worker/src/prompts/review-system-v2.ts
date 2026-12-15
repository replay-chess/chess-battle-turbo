// The REVIEW_TEXT prompt, version 2 (coach catalogue; phase-07 plan §8.8, D15, D16). FROZEN: any change to the system
// text, the answer schema or the facts layout bumps REVIEW_PROMPT_VERSION (`REVIEW_TEXT_PROMPT_VERSION` in
// @repo/contracts/internal/jobs; a new version writes every review again through the dedupe key
// `review_text:<gameId>:<color>:v<pv>`; the D16 writer never lets an older version overwrite a newer one).
//
// The model no longer writes chess prose. The facts message lists numbered claims the server computed (claims.ts: the
// game's claims "g1 …", each key moment's claims "m<ply>.t1 …", the best decision's "b.t1 …"), and the model answers
// with one JSON object (`ReviewTextV2`, OpenRouter structured output; plain JSON in text when the model has none): for
// each field an ordered list of items, each a claim id or a few connecting words with no chess in them (answer.ts). The
// job renders every field from the claims' own sentences (answer.ts `renderAnswer`), so every chess statement stored is
// a server fact; a field that renders nothing keeps P3's template. `ask`, `plan` and the bank texts are no longer the
// model's: P3's and P5's templates.
import { z } from "zod";
import { REVIEW_TEXT_PROMPT_VERSION } from "@repo/contracts/internal/jobs";

/**
 * The worker writes every review with this version. Raised by hand with any change to this file, in
 * `@repo/contracts/internal/jobs` (`REVIEW_TEXT_PROMPT_VERSION`), so the web's enqueue asks for the same one.
 */
export const REVIEW_PROMPT_VERSION: number = REVIEW_TEXT_PROMPT_VERSION;

/** `response_format.json_schema.name`. */
export const REVIEW_SCHEMA_NAME = "review_text_v2";

/** plan §8.8 step 3: `max_tokens 2000` (the answer's own budget; the reasoning budget is added by the client). */
export const REVIEW_MAX_TOKENS = 2_000;

/**
 * One item (answer.ts `ANSWER_JSON_SCHEMA`'s item): a claim id or a connective, the other null. Both required and
 * nullable (strict structured output wants every property required).
 */
export const ReviewItem = z.object({
  claim: z.string().nullable(),
  say: z.string().nullable(),
});
export type ReviewItem = z.infer<typeof ReviewItem>;

/**
 * The model's answer. Lenient on lengths and on the item contents (types only): an unknown id or a chess word in a
 * connective fails that item alone when the job renders the field, never the whole answer at parse time.
 */
export const ReviewTextV2 = z.object({
  summary: z.array(ReviewItem),
  coachLine: z.array(ReviewItem),
  moments: z.array(z.object({ ply: z.number().int(), why: z.array(ReviewItem) })),
  bestDecision: z.array(ReviewItem).nullable(),
});
export type ReviewTextV2 = z.infer<typeof ReviewTextV2>;

/** Field limits the job checks after rendering (the stored shapes: ReviewContentV1). */
export const REVIEW_FIELD_LIMITS = {
  summarySentences: 4,
  sentenceChars: 400,
  coachLineChars: 160,
  whySentences: 3,
  bestDecisionChars: 200,
  bestDecisionSentences: 2,
} as const;

export const REVIEW_SYSTEM_V2 = [
  "You choose the text of a chess game review for one player of an online chess school. You are a calm, exact coach.",
  "",
  "You do not write chess sentences yourself. The facts message lists numbered claims, each one true sentence about the",
  "game written for the player (\"you\" is the player, \"your opponent\" the other side):",
  "- <game_claims>: the whole game (how it ended, the opening, the key moments, the decisive move, the grade counts);",
  "  ids g1, g2, …;",
  "- <moment ply=\"…\">: one key moment of the player (the position before the player's move): the move and its grade,",
  "  the evaluations before and after it, the engine's choice and lines with what they win or lose, the attacked and",
  "  defended pieces, pins and threats; ids m<ply>.t1, m<ply>.t2, …;",
  "- <best_decision ply=\"…\">, when present: the player's best move of the game; ids b.t1, b.t2, ….",
  "",
  "Answer with one JSON object. Each text field is a list of items in reading order. An item is either",
  "{\"claim\": \"<id>\", \"say\": null} to use a claim exactly as written, or {\"claim\": null, \"say\": \"<words>\"} for a few",
  "plain connecting words such as \"In short,\", \"Also,\", \"and\", \"but\" (at most six words). Connecting words must",
  "contain no chess at all: no move, square, piece, number, evaluation, grade or material word, no claim of their own,",
  "and no reason (no \"because\", \"so\", \"since\"); any that do are thrown away. Use only ids listed in the facts",
  "message; an id that is not listed is thrown away.",
  "",
  "Fields:",
  "- summary: 2 to 4 sentences about the whole game from <game_claims>: the decisive move or the key moments with their",
  "  grades first, then the grade counts if they help, and always how it ended (the claim that says how the game",
  "  ended); the time class and the opening only when there is room;",
  "- coachLine: ONE sentence for the end-of-game card (one claim, or two joined by \"and\" / \"but\", from <game_claims>",
  "  or one <moment>): the turning",
  "  point, or the best decision of a clean game;",
  "- moments: for each <moment> block, with its exact ply, `why`: 1 to 3 sentences from that moment's claims (and the",
  "  game claims) on why the engine's move was better than the move played: the move's grade, the engine's choice, and",
  "  what the engine's line or the reply to the move wins or loses;",
  "- bestDecision: when <best_decision> is present, one sentence from its claims about that move; else null.",
  "",
  "A sentence is one claim, optionally led by connecting words, or two claims joined by one connecting word. Prefer",
  "claims that answer the field's question; do not repeat a claim. Answer with the JSON object only.",
].join("\n");

export interface FieldFailure {
  /** "summary", "coachLine", "bestDecision", "moments[ply 36].why", "answer", … */
  field: string;
  problems: string[];
}

/** The one regenerate (§8.8 step 6): what could not be used and why, as a follow-up user turn. Never asks to reword chess. */
export function regenerateMessage(failures: readonly FieldFailure[]): string {
  const lines = failures.map((f) => `- ${f.field}: ${f.problems.slice(0, 4).join("; ")}`);
  return [
    "Some of your answer could not be used:",
    ...lines,
    "Answer again with the whole JSON object. Use only claim ids listed in the facts message, exactly as written there,",
    "and connecting words with no chess in them. Every field must have at least one claim.",
  ].join("\n");
}
