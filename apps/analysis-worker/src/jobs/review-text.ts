// REVIEW_TEXT (phase-07 plan §7.8, §8.8, D16, D24; task E2): the LLM text of one member side's review, on the worker's
// I/O lane (never the Stockfish lane).
//
//   1. load (one read statement): the game, the member side, the analysis arrays, the stored review, the legend
//      comparison, this game's Mistake Bank rows of the member (≤ 6) and today's breaker row;
//   2. gate: REVIEW_LLM_TEXT off, a payload with `llm: false` (the web's `review-llm-text` flag), the global breaker
//      tripped (`spent ≥ budget`, budget = today's row or the floor), the side's member not entitled now (FIX-3 B1: the
//      web's `isEntitled` in SQL), or the member's background review-text budget spent (FIX-3 B1/S3: an atomic
//      reservation on `coach_review_text_days` right before the first model call, under REVIEW_TEXT_LIMITS' per-day,
//      per-month and monthly cost caps, so concurrent jobs and a backlog cannot overspend) → P3's templates at once,
//      no model call;
//   3. facts (CA/src/coach/facts.ts, D15: no names, no PGN header text) → one structured-output call
//      (`ReviewTextV1`, llm/openrouter.ts; plain JSON when the model has no structured output);
//   4. a refusal → the templates for everything. Moment plies and mistake refs must be the ones sent (others are
//      dropped); every string is split into sentences (text/sentences.ts) and verified (verify/index.ts) with the game
//      scope (summary, coachLine, bestDecision) or the moment's scope (ask, why, plan, mistake texts);
//   5. ONE regenerate listing the failed fields and their failures; its fields replace only the failed ones;
//   6. any field still failing keeps P3's template text (`v:false`); textStatus READY when every field is model-written
//      and verified, else FALLBACK (TEMPLATE for a templates-only write: the gate in step 2);
//   7. one transaction (the lock guard first, so a retried batch can never double-count): player_reviews through
//      packages/db/src/review-text.ts (`reviewTextSql`), `mistakes.texts` in P5's MistakeTextV1 shape for the verified
//      mistake texts, the model cost on the member's review-text budget (`coach_review_text_days."costMicroUsd"`, UTC
//      day; never the member's chat cost cap, FIX-3 S3) and on today's breaker row (`coach_spend_days."bgCostMicroUsd"`),
//      the job DONE;
//   8. after the commit: `review:text_ready {v:1, gameRef, color, status, promptVersion}` to the member (dedupe key
//      `review_text_ready:<gameId>:<color>:v<pv>`) and the PostHog event `review_text_generated`.
//
// Retries: an LlmError (transport, after the client's own two retries) fails the attempt; the runner retries at 30 s
// and 2 min (JOB_MAX_ATTEMPTS.REVIEW_TEXT = 3). After the last attempt `onFailed` writes the templates as FALLBACK and
// emits `fallback`, so the review never waits on "writing…" forever.
//
// Template text per field: the stored document when it is P3's (`source: "template"`); when an earlier prompt version
// already wrote model text, the templates are rebuilt from the stored analysis arrays (`regradeAnalysis`, engine-free,
// the same pure code P3 writes them with) and used only when the rebuilt key moments are the stored ones.
import { gradeAnalysis } from "@repo/chess-analysis/analysis";
import { buildGameFacts, buildGameScope, buildTurnFacts, buildVerifyScope, sanLine, type CoachGameInput } from "@repo/chess-analysis/coach/facts";
import { endingSentence } from "@repo/chess-analysis/text/ending";
import { gameFactsBlock } from "@repo/chess-analysis/coach/prompt-blocks";
import { linesFromStored } from "@repo/chess-analysis/regrade";
import { replayUci } from "@repo/chess-analysis/replay";
import type { ReviewContent } from "@repo/chess-analysis/review";
import { splitSentences } from "@repo/chess-analysis/text/sentences";
import { verifySentence, type Failure, type VerifyScope } from "@repo/chess-analysis/verify/index";
import { analysisFreshness } from "@repo/chess-analysis/version";
import { explainItem } from "@repo/chess-training/explain";
import { PLAN_KEYS, type PlanKey, type Sentence } from "@repo/contracts/http/review";
import { REVIEW_TEXT_LIMITS, type ReviewTextLimits } from "@repo/contracts/limits";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { reviewTextReadyDedupeKey } from "@repo/contracts/socket/user";
import { MistakeTextV1, parseComparisonFacts, parseReviewContent, type ReviewContentV1 } from "@repo/db/json";
import { reviewTextOutcome, reviewTextSql, type ReviewTextPatch, type ReviewTextRow, type ReviewTextWriteStatus } from "@repo/db/review-text";
import { fromPrisma, num, numOrNull, stmt, wasRetried, type Row, type Statement } from "../db/client";
import { LlmError, type JsonResult, type WorkerLlm, type WorkerMockFault } from "../llm";
import type { ProductEvents } from "../obs/posthog";
import type { OpeningBook } from "../pipeline/openings";
import {
  REVIEW_FIELD_LIMITS as L,
  REVIEW_MAX_TOKENS,
  REVIEW_PROMPT_VERSION,
  REVIEW_SCHEMA_NAME,
  REVIEW_SYSTEM_V1,
  ReviewTextV1,
  regenerateMessage,
  reviewFactsMessage,
  type FieldFailure,
  type MistakeFactsInput,
} from "../prompts/review-system-v1";
import { NOW } from "../queue/claim";
import { doneByMeStatement, doneStatement, isLockLost, lockGuardStatement } from "../queue/outcome";
import { JobError, throwIfAborted, type JobContext, type JobHandler, type JobOutcome } from "./types";

/** At most this many of the game's bank rows get text (plan §8.8 step 1). */
export const REVIEW_MISTAKES_MAX = 6;

export interface ReviewTextDeps {
  /** The LLM client (null while REVIEW_LLM_TEXT is off: every job writes the templates). */
  llm: WorkerLlm | null;
  /** REVIEW_LLM_TEXT (the kill switch). */
  llmEnabled: boolean;
  /** COACH_DAILY_BUDGET_FLOOR_USD in µUSD: the breaker budget when today's row has none (D6). */
  budgetFloorMicroUsd: number;
  /** FIX-3: the per-member background review-text budget (default REVIEW_TEXT_LIMITS; boot passes the env's). */
  limits?: ReviewTextLimits;
  events?: ProductEvents;
  /** The opening book (BOOK labels), for rebuilding templates after an earlier prompt version wrote model text. */
  book?: OpeningBook;
  /** Mock provider only (tests, local runs): the fault the mock answers with. Never reaches OpenRouter. */
  mockFault?: WorkerMockFault;
}

// ── load ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface LoadedMistake {
  ref: string;
  ply: number;
  fen: string;
  setupUci: string | null;
  solution: string;
  playedUci: string;
  refuteUci: string | null;
  cpBest: number | null;
  mateBest: number | null;
  theme: string;
}

export interface LoadedReviewText {
  gameId: string;
  gameRef: string;
  startFen: string;
  startPly: number;
  moves: string[];
  timeClass: string | null;
  endMethod: string | null;
  opening: { eco: string | null; name: string | null } | null;
  userId: string;
  userRef: string;
  timeZone: string;
  /** FIX-3 B1: the side's member is entitled now (the web's `isEntitled` in SQL, entitled-sql.ts). */
  entitled: boolean;
  result: "win" | "loss" | "draw" | null;
  rating: number | null;
  analysis: {
    version: number;
    engine: string;
    evals: number[];
    second: number[];
    best: number[];
    judgements: number[];
    lines: Record<string, { pv: string; alts: string[]; d: number }> | null;
    middlegamePly: number | null;
    endgamePly: number | null;
    done: boolean;
  } | null;
  content: ReviewContentV1 | null;
  rawContent: unknown;
  textStatus: string | null;
  promptVersion: number | null;
  planChips: Record<string, string> | null;
  legend: { facts: unknown; year: number | null } | null;
  mistakes: LoadedMistake[];
  spend: { spentMicroUsd: number; budgetMicroUsd: number | null } | null;
}

export function loadStatement(gameId: string, color: "w" | "b"): Statement {
  return stmt(
    `SELECT g.id::text AS "gameId", g."referenceId" AS ref, g."startingFen", g."startPly", g.moves,
       g."timeClass"::text AS "timeClass", g."endMethod"::text AS "endMethod", g."ecoCode",
       COALESCE((SELECT o.name FROM openings o WHERE o.id = g."openingId"),
                (SELECT o.name FROM openings o WHERE o.eco = g."ecoCode" ORDER BY o."moveCount", o.id LIMIT 1)) AS "openingName",
       gp."userId"::text AS "userId", u."referenceId" AS "userRef", u."timeZone", gp.result::text AS result,
       ${entitledSqlText("u")} AS entitled,
       gp."ratingBefore",
       (SELECT json_build_object('version', a.version, 'engine', a.engine, 'evals', a.evals, 'second', a.second,
                                 'best', a.best, 'judgements', a.judgements, 'lines', a.lines,
                                 'middlegamePly', a."middlegamePly", 'endgamePly', a."endgamePly",
                                 'done', a."completedAt" IS NOT NULL)
          FROM game_analyses a WHERE a."gameId" = g.id) AS analysis,
       pr.content, pr."textStatus", pr."promptVersion", pr.progress->'planChips' AS "planChips",
       (SELECT json_build_object('facts', lc.facts,
                                 'year', COALESCE((SELECT extract(year FROM cp."eventDate")::int FROM chess_positions cp
                                                    WHERE cp.id = g."chessPositionId"),
                                                  CASE WHEN jsonb_typeof(g.meta->'position'->'year') = 'number'
                                                       THEN (g.meta->'position'->>'year')::int END))
          FROM legend_comparisons lc WHERE lc."gameId" = g.id AND lc."userId" = gp."userId") AS legend,
       COALESCE((SELECT json_agg(json_build_object('ref', m."referenceId", 'ply', mo.ply, 'fen', m.fen,
                                                   'setupUci', m."setupUci", 'solution', m.solution,
                                                   'playedUci', m."playedUci", 'refuteUci', m."refuteUci",
                                                   'cpBest', m."cpBest", 'mateBest', m."mateBest",
                                                   'theme', m."primaryTheme") ORDER BY mo.ply)
                   FROM (SELECT * FROM mistake_occurrences WHERE "gameId" = g.id ORDER BY ply LIMIT 32) mo
                   JOIN mistakes m ON m.id = mo."mistakeId" AND m."userId" = gp."userId"), '[]'::json) AS mistakes,
       (SELECT json_build_object('spent', s."chatCostMicroUsd" + s."bgCostMicroUsd", 'budget', s."budgetMicroUsd")
          FROM coach_spend_days s WHERE s.day = (${NOW})::date) AS spend
  FROM games g
  JOIN game_players gp ON gp."gameId" = g.id AND gp.color = $2
  JOIN users u ON u.id = gp."userId"
  LEFT JOIN player_reviews pr ON pr."gameId" = g.id AND pr.color = $2
 WHERE g.id = $1::bigint`,
    [gameId, color],
  );
}

const asJson = (v: unknown): unknown => (typeof v === "string" ? (JSON.parse(v) as unknown) : v);
const ints = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => num(x)) : []);
const RESULTS: Record<string, "win" | "loss" | "draw"> = { WIN: "win", LOSS: "loss", DRAW: "draw" };

export function toLoaded(row: Row): LoadedReviewText {
  const a = asJson(row.analysis) as Record<string, unknown> | null;
  const legend = asJson(row.legend) as { facts: unknown; year: unknown } | null;
  const spend = asJson(row.spend) as { spent: unknown; budget: unknown } | null;
  const mistakes = (asJson(row.mistakes) as Record<string, unknown>[] | null) ?? [];
  const planChips = asJson(row.planChips);
  return {
    gameId: String(row.gameId),
    gameRef: String(row.ref),
    startFen: String(row.startingFen),
    startPly: num(row.startPly),
    moves: typeof row.moves === "string" && row.moves.trim() !== "" ? row.moves.trim().split(/\s+/) : [],
    timeClass: typeof row.timeClass === "string" ? row.timeClass : null,
    endMethod: typeof row.endMethod === "string" ? row.endMethod : null,
    opening:
      row.ecoCode || row.openingName
        ? { eco: typeof row.ecoCode === "string" ? row.ecoCode : null, name: typeof row.openingName === "string" ? row.openingName : null }
        : null,
    userId: String(row.userId),
    userRef: String(row.userRef),
    timeZone: typeof row.timeZone === "string" && row.timeZone ? row.timeZone : "UTC",
    entitled: row.entitled === true,
    result: RESULTS[String(row.result)] ?? null,
    rating: numOrNull(row.ratingBefore),
    analysis: a
      ? {
          version: num(a.version),
          engine: String(a.engine),
          evals: ints(a.evals),
          second: ints(a.second),
          best: ints(a.best),
          judgements: ints(a.judgements),
          lines: a.lines && typeof a.lines === "object" ? (a.lines as Record<string, { pv: string; alts: string[]; d: number }>) : null,
          middlegamePly: numOrNull(a.middlegamePly),
          endgamePly: numOrNull(a.endgamePly),
          done: a.done === true,
        }
      : null,
    content: parseReviewContent(asJson(row.content)),
    rawContent: row.content,
    textStatus: typeof row.textStatus === "string" ? row.textStatus : null,
    promptVersion: numOrNull(row.promptVersion),
    planChips: planChips && typeof planChips === "object" ? (planChips as Record<string, string>) : null,
    legend: legend ? { facts: legend.facts, year: numOrNull(legend.year) } : null,
    mistakes: mistakes.slice(0, REVIEW_MISTAKES_MAX).map((m) => ({
      ref: String(m.ref),
      ply: num(m.ply),
      fen: String(m.fen),
      setupUci: typeof m.setupUci === "string" ? m.setupUci : null,
      solution: String(m.solution),
      playedUci: String(m.playedUci),
      refuteUci: typeof m.refuteUci === "string" ? m.refuteUci : null,
      cpBest: numOrNull(m.cpBest),
      mateBest: numOrNull(m.mateBest),
      theme: String(m.theme),
    })),
    spend: spend ? { spentMicroUsd: num(spend.spent), budgetMicroUsd: numOrNull(spend.budget) } : null,
  };
}

// ── facts and templates (pure) ──────────────────────────────────────────────────────────────────────────────────
/** The coach's game input for this side (D15: rows only, no names). */
export function coachInputOf(loaded: LoadedReviewText, color: "w" | "b"): CoachGameInput {
  const a = loaded.analysis!;
  const content = loaded.content!;
  return {
    startFen: loaded.startFen,
    startPly: loaded.startPly,
    moves: loaded.moves,
    evals: a.evals,
    best: a.best,
    judgements: a.judgements,
    lines: a.lines,
    userColor: color,
    result: loaded.result,
    endMethod: loaded.endMethod,
    timeClass: loaded.timeClass,
    opening: loaded.opening,
    userRating: loaded.rating,
    moments: content.moments.map((m) => ({ ply: m.ply })),
    bestPly: content.bestPly,
    planChips: loaded.planChips,
    division:
      a.middlegamePly !== null || a.endgamePly !== null ? { middlegamePly: a.middlegamePly, endgamePly: a.endgamePly } : null,
  };
}

/** The template text fields of one side (see the header). */
export interface TemplateText {
  summary: Sentence[];
  coachLine: Sentence | null;
  bestDecision: string | null;
  moments: { ply: number; ask: string; why: Sentence[]; plan: Record<PlanKey, string> }[];
}

function templateOf(c: Pick<ReviewContent | ReviewContentV1, "summary" | "coachLine" | "bestDecision" | "moments">): TemplateText {
  return {
    summary: c.summary.map((s) => ({ t: s.t, v: false })),
    coachLine: c.coachLine ? { t: c.coachLine.t, v: false } : null,
    bestDecision: c.bestDecision,
    moments: c.moments.map((m) => ({ ply: m.ply, ask: m.ask, why: m.why.map((s) => ({ t: s.t, v: false })), plan: { ...m.plan } })),
  };
}

/** The template fields: stored when P3 wrote them, else rebuilt from the stored analysis (engine-free). */
export function templateText(loaded: LoadedReviewText, color: "w" | "b", isBook?: (epd: string) => boolean): TemplateText {
  const stored = loaded.content!;
  if (stored.source === "template") return templateOf(stored);
  const a = loaded.analysis;
  if (a && analysisFreshness({ engine: a.engine, version: a.version }) !== "rerun") {
    try {
      const facts = loaded.legend ? parseComparisonFacts(loaded.legend.facts) : null;
      const rebuilt = gradeAnalysis({
        startFen: loaded.startFen,
        startPly: loaded.startPly,
        moves: loaded.moves,
        evals: a.evals,
        second: a.second,
        best: a.best,
        lines: linesFromStored(a.lines),
        members: [{ side: color, result: loaded.result, legend: facts ? { facts, year: loaded.legend?.year ?? null } : null }],
        ...(isBook ? { isBook } : {}),
      }).reviews[color];
      const same =
        rebuilt &&
        rebuilt.moments.length === stored.moments.length &&
        rebuilt.moments.every((m, i) => m.ply === stored.moments[i]!.ply);
      if (rebuilt && same) return templateOf(rebuilt);
    } catch {
      // A stored row this build cannot regrade: the stored text stands in.
    }
  }
  return templateOf(stored);
}

/** The position a bank item is played from (after the opponent's setup move) and its texts from P5's explainer. */
export function mistakeExplain(m: LoadedMistake) {
  const replay = m.setupUci ? replayUci(m.fen, [m.setupUci]) : null;
  const fen = replay ? (replay.fens[1] as string) : m.fen;
  const solution = m.solution.split(/\s+/).filter(Boolean);
  const texts = explainItem({
    fen,
    solution,
    playedUci: m.playedUci,
    refuteUci: m.refuteUci,
    cpBest: m.cpBest,
    mateBest: m.mateBest,
    theme: m.theme,
    kind: "mistake",
  });
  const best = solution[0] ? (sanLine(fen, [solution[0]])[0] ?? null) : null;
  const played = sanLine(fen, [m.playedUci])[0] ?? null;
  return { fen, texts, best, played };
}

/** The mock provider's answer: the templates in the answer's shape (a mock run is verified like a real one). */
export function mockAnswerOf(template: TemplateText, mistakes: readonly LoadedMistake[]): ReviewTextV1 {
  return {
    summary: template.summary.map((s) => s.t),
    coachLine: template.coachLine?.t ?? template.summary[0]?.t ?? "",
    moments: template.moments.map((m) => ({ ply: m.ply, ask: m.ask, why: m.why.map((s) => s.t), plan: { ...m.plan } })),
    bestDecision: template.bestDecision,
    mistakes: mistakes.map((m) => {
      const e = mistakeExplain(m);
      return { mistakeRef: m.ref, correct: e.texts.correct, wrong: e.texts.wrongGameMove ?? e.texts.correct };
    }),
  };
}

// ── verification (pure) ─────────────────────────────────────────────────────────────────────────────────────────
export interface Scopes {
  game: VerifyScope;
  moment(ply: number): VerifyScope;
}

export function scopesOf(input: CoachGameInput): Scopes {
  const game = buildGameScope(input);
  const cache = new Map<number, VerifyScope>();
  return {
    game,
    moment(ply) {
      let s = cache.get(ply);
      if (!s) {
        s = buildVerifyScope(input, { ply, question: { kind: "explain", text: "" } });
        cache.set(ply, s);
      }
      return s;
    },
  };
}

export interface FieldCheck {
  ok: boolean;
  sentences: string[];
  problems: string[];
}

const describe = (f: Failure) => `${f.rule} "${f.token}": ${f.reason}`;

/** One text field: split, length-checked, every sentence verified. */
export function checkText(text: string, scope: VerifyScope, limits: { maxSentences: number; sentenceChars: number; totalChars?: number }): FieldCheck {
  const trimmed = text.trim();
  const sentences = trimmed ? splitSentences(trimmed) : [];
  const problems: string[] = [];
  if (sentences.length === 0) problems.push("empty");
  if (sentences.length > limits.maxSentences) problems.push(`more than ${limits.maxSentences} sentences`);
  if (limits.totalChars !== undefined && trimmed.length > limits.totalChars) problems.push(`longer than ${limits.totalChars} characters`);
  for (const s of sentences) {
    if (s.length > limits.sentenceChars) problems.push(`a sentence longer than ${limits.sentenceChars} characters`);
    // FIX-C round 6 (live review: "summary2 summary3" stored as model text): a sentence is a sentence.
    if (!/[.!?…][”"’')]*$/.test(s.trim())) problems.push("not a complete sentence");
    const r = verifySentence(s, scope);
    if (!r.ok) problems.push(...r.failures.map(describe));
  }
  return { ok: problems.length === 0, sentences, problems };
}

export interface MomentCheck {
  ply: number;
  ask: FieldCheck;
  why: FieldCheck;
  plan: { ok: boolean; text: Record<PlanKey, string>; problems: string[] };
}

export interface MistakeCheck {
  ref: string;
  correct: FieldCheck;
  wrong: FieldCheck;
}

export interface AnswerCheck {
  summary: FieldCheck;
  coachLine: FieldCheck;
  bestDecision: FieldCheck | null;
  moments: Map<number, MomentCheck>;
  mistakes: Map<string, MistakeCheck>;
}

const MISSING: FieldCheck = { ok: false, sentences: [], problems: ["missing from the answer"] };

/** Checks every field of an answer against the facts (plan §8.8 steps 4–5). Unknown plies / refs are ignored. */
export function checkAnswer(
  answer: ReviewTextV1,
  scopes: Scopes,
  template: TemplateText,
  mistakes: readonly LoadedMistake[],
): AnswerCheck {
  const summaryText = answer.summary.map((s) => s.trim()).filter(Boolean).join(" ");
  const out: AnswerCheck = {
    summary: checkText(summaryText, scopes.game, { maxSentences: L.summarySentences, sentenceChars: L.sentenceChars }),
    coachLine: checkText(answer.coachLine, scopes.game, { maxSentences: 1, sentenceChars: L.coachLineChars }),
    bestDecision:
      template.bestDecision === null
        ? null
        : answer.bestDecision === null
          ? MISSING
          : checkText(answer.bestDecision, scopes.game, { maxSentences: 2, sentenceChars: L.bestDecisionChars, totalChars: L.bestDecisionChars }),
    moments: new Map(),
    mistakes: new Map(),
  };
  const plies = new Set(template.moments.map((m) => m.ply));
  for (const m of answer.moments) {
    if (!plies.has(m.ply) || out.moments.has(m.ply)) continue;
    const scope = scopes.moment(m.ply);
    const planProblems: string[] = [];
    const plan = {} as Record<PlanKey, string>;
    for (const key of PLAN_KEYS) {
      const c = checkText(m.plan[key], scope, { maxSentences: 2, sentenceChars: L.planChars, totalChars: L.planChars });
      plan[key] = c.sentences.join(" ");
      planProblems.push(...c.problems.map((p) => `${key}: ${p}`));
    }
    out.moments.set(m.ply, {
      ply: m.ply,
      ask: checkText(m.ask, scope, { maxSentences: L.askSentences, sentenceChars: L.askChars, totalChars: L.askChars }),
      why: checkText(m.why.map((s) => s.trim()).join(" "), scope, { maxSentences: L.whySentences, sentenceChars: L.sentenceChars }),
      plan: { ok: planProblems.length === 0, text: plan, problems: planProblems },
    });
  }
  const byRef = new Map(mistakes.map((m) => [m.ref, m]));
  for (const x of answer.mistakes) {
    const m = byRef.get(x.mistakeRef);
    if (!m || out.mistakes.has(m.ref)) continue;
    const scope = scopes.moment(m.ply);
    const limits = { maxSentences: L.mistakeSentences, sentenceChars: L.mistakeChars, totalChars: L.mistakeChars };
    out.mistakes.set(m.ref, { ref: m.ref, correct: checkText(x.correct, scope, limits), wrong: checkText(x.wrong, scope, limits) });
  }
  return out;
}

/** The fields that failed, for the regenerate message and `failedFields`. */
export function failuresOf(check: AnswerCheck, template: TemplateText, mistakes: readonly LoadedMistake[]): FieldFailure[] {
  const out: FieldFailure[] = [];
  const add = (field: string, c: FieldCheck | { ok: boolean; problems: string[] } | undefined) => {
    if (!c) out.push({ field, problems: ["missing from the answer"] });
    else if (!c.ok) out.push({ field, problems: c.problems });
  };
  add("summary", check.summary);
  add("coachLine", check.coachLine);
  if (check.bestDecision) add("bestDecision", check.bestDecision);
  for (const t of template.moments) {
    const m = check.moments.get(t.ply);
    add(`moments[ply ${t.ply}].ask`, m?.ask);
    add(`moments[ply ${t.ply}].why`, m?.why);
    add(`moments[ply ${t.ply}].plan`, m?.plan);
  }
  for (const m of mistakes) {
    const x = check.mistakes.get(m.ref);
    add(`mistakes[${m.ref}].correct`, x?.correct);
    add(`mistakes[${m.ref}].wrong`, x?.wrong);
  }
  return out;
}

/** The regenerate's fields replace only the failed ones (plan §8.8 step 6). */
export function mergeChecks(first: AnswerCheck, second: AnswerCheck): AnswerCheck {
  const pick = <T extends { ok: boolean }>(a: T | undefined, b: T | undefined): T | undefined => (a?.ok ? a : (b?.ok ? b : (a ?? b)));
  const moments = new Map(first.moments);
  for (const [ply, b] of second.moments) {
    const a = moments.get(ply);
    moments.set(ply, a ? { ply, ask: pick(a.ask, b.ask)!, why: pick(a.why, b.why)!, plan: pick(a.plan, b.plan)! } : b);
  }
  const mistakes = new Map(first.mistakes);
  for (const [ref, b] of second.mistakes) {
    const a = mistakes.get(ref);
    mistakes.set(ref, a ? { ref, correct: pick(a.correct, b.correct)!, wrong: pick(a.wrong, b.wrong)! } : b);
  }
  return {
    summary: pick(first.summary, second.summary)!,
    coachLine: pick(first.coachLine, second.coachLine)!,
    bestDecision: first.bestDecision === null ? null : pick(first.bestDecision, second.bestDecision ?? undefined)!,
    moments,
    mistakes,
  };
}

const verified = (sentences: readonly string[]): Sentence[] => sentences.map((t) => ({ t, v: true }));

export interface PatchPlan {
  patch: ReviewTextPatch;
  status: ReviewTextWriteStatus;
  source: "template" | "llm";
  /** Fields (content and bank texts) that kept the template. */
  failedFields: number;
  /** Bank items with verified text. */
  mistakeTexts: { ref: string; correct: string; wrong: string | null }[];
}

/** The patch of a templates-only write (the gate, a refusal, the terminal failure). */
export function templatePatch(template: TemplateText, status: "TEMPLATE" | "FALLBACK"): PatchPlan {
  return {
    patch: {
      summary: template.summary,
      coachLine: template.coachLine,
      bestDecision: template.bestDecision,
      moments: template.moments.map((m) => ({ ply: m.ply, ask: m.ask, why: m.why.length ? m.why : undefined, plan: m.plan })),
    },
    status,
    source: "template",
    failedFields: 0,
    mistakeTexts: [],
  };
}

/** Model text where it passed, template text where it did not (plan §8.8 step 7). */
export function patchOf(check: AnswerCheck, template: TemplateText, mistakes: readonly LoadedMistake[]): PatchPlan {
  let llm = 0;
  let kept = 0;
  const choose = <T>(c: FieldCheck | { ok: boolean } | undefined, model: () => T, fallback: T): T => {
    if (c?.ok) {
      llm++;
      return model();
    }
    kept++;
    return fallback;
  };
  const summary = choose(check.summary, () => verified(check.summary.sentences), template.summary);
  const coachLine =
    template.coachLine === null && !check.coachLine.ok
      ? null
      : choose(check.coachLine, () => ({ t: check.coachLine.sentences.join(" "), v: true }), template.coachLine);
  const bestDecision =
    template.bestDecision === null ? null : choose(check.bestDecision ?? undefined, () => check.bestDecision!.sentences.join(" "), template.bestDecision);
  const moments = template.moments.map((t) => {
    const m = check.moments.get(t.ply);
    const why = choose(m?.why, () => verified(m!.why.sentences), t.why);
    return {
      ply: t.ply,
      ask: choose(m?.ask, () => m!.ask.sentences.join(" "), t.ask),
      ...(why.length ? { why } : {}),
      plan: choose(m?.plan, () => m!.plan.text, t.plan),
    };
  });
  const mistakeTexts: PatchPlan["mistakeTexts"] = [];
  let mistakesFailed = 0;
  for (const m of mistakes) {
    const x = check.mistakes.get(m.ref);
    if (x?.correct.ok) {
      mistakeTexts.push({ ref: m.ref, correct: x.correct.sentences.join(" "), wrong: x.wrong.ok ? x.wrong.sentences.join(" ") : null });
      if (!x.wrong.ok) mistakesFailed++;
    } else mistakesFailed += x ? (x.wrong.ok ? 1 : 2) : 2;
  }
  return {
    patch: { summary, coachLine, bestDecision, moments },
    status: kept === 0 ? "READY" : "FALLBACK",
    source: llm > 0 ? "llm" : "template",
    failedFields: kept + mistakesFailed,
    mistakeTexts,
  };
}

// ── statements ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The member's local calendar day (`coach_usage_days.day`, D6); an unknown zone falls back to UTC. */
export function localDay(nowMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

/** P5's MistakeTextV1 for the verified bank texts of this game (only the granted columns: texts, textVerifiedAt). */
export function mistakeTextsStatement(userId: string, rows: readonly { ref: string; text: MistakeTextV1 }[]): Statement {
  return stmt(
    `WITH x AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(ref text, text jsonb)), u AS (
  UPDATE mistakes m SET texts = x.text, "textVerifiedAt" = ${NOW}
    FROM x WHERE m."referenceId" = x.ref AND m."userId" = $1::bigint
  RETURNING 1
)
SELECT count(*)::int AS written FROM u`,
    [userId, JSON.stringify(rows)],
  );
}

/**
 * FIX-3 (verify-3 B1/S3): reserve one model attempt on the member's review-text budget, atomically, before the first
 * model call. Today's UTC row gets `texts + 1` only while this day's attempts < perDay, the month's attempts < perMonth
 * and the month's cost < costMicroUsdPerMonth. The earlier days of the month cannot change under the statement, and
 * concurrent reservations of the same member serialize on today's row (ON CONFLICT DO UPDATE re-checks its WHERE
 * against the latest row version), so two jobs can never both take the last slot. No row back = the budget is spent.
 */
export function reserveReviewTextStatement(userId: string, limits: ReviewTextLimits): Statement {
  return stmt(
    `WITH prior AS (
  SELECT COALESCE(sum(p.texts), 0)::int AS texts, COALESCE(sum(p."costMicroUsd"), 0)::bigint AS cost
    FROM coach_review_text_days p
   WHERE p."userId" = $1::bigint AND p.day >= date_trunc('month', ${NOW})::date AND p.day < (${NOW})::date
)
INSERT INTO coach_review_text_days AS d ("userId", day, texts)
SELECT $1::bigint, (${NOW})::date, 1 FROM prior
 WHERE $2::int > 0 AND prior.texts < $3::int AND prior.cost < $4::bigint
ON CONFLICT ("userId", day) DO UPDATE SET texts = d.texts + 1
 WHERE d.texts < $2::int
   AND d.texts + (SELECT texts FROM prior) < $3::int
   AND d."costMicroUsd" + (SELECT cost FROM prior) < $4::bigint
RETURNING d.texts::int AS texts`,
    [userId, limits.perDay, limits.perMonth, limits.costMicroUsdPerMonth],
  );
}

/**
 * The model cost on the member's review-text budget (UTC day; never the chat cost cap, FIX-3 S3) and on today's breaker
 * row (plan §7.8 "Writes", D6).
 */
export function bgCostStatements(userId: string, costMicroUsd: number): Statement[] {
  if (costMicroUsd <= 0) return [];
  return [
    stmt(
      `INSERT INTO coach_review_text_days AS d ("userId", day, "costMicroUsd") VALUES ($1::bigint, (${NOW})::date, $2::int)
ON CONFLICT ("userId", day) DO UPDATE SET "costMicroUsd" = d."costMicroUsd" + EXCLUDED."costMicroUsd"
RETURNING "costMicroUsd"`,
      [userId, Math.min(2_147_483_647, Math.round(costMicroUsd))],
    ),
    stmt(
      `INSERT INTO coach_spend_days (day, "bgCostMicroUsd") VALUES ((${NOW})::date, $1::bigint)
ON CONFLICT (day) DO UPDATE SET "bgCostMicroUsd" = coach_spend_days."bgCostMicroUsd" + EXCLUDED."bgCostMicroUsd"
RETURNING "bgCostMicroUsd"`,
      [costMicroUsd],
    ),
  ];
}

/** Is the global breaker tripped (D6: spent ≥ budget; budget = today's row, else the floor)? */
export function breakerTripped(spend: LoadedReviewText["spend"], floorMicroUsd: number): boolean {
  const budget = spend?.budgetMicroUsd ?? floorMicroUsd;
  return (spend?.spentMicroUsd ?? 0) >= budget;
}

/** The `pause_at` phase REVIEW_TEXT honours (config/faults.ts grammar). */
export const REVIEW_TEXT_PAUSE_PHASE = "reviewtext";

/** Waits `ms`, or until the job is aborted (the lease lost, shutdown). */
export function pauseFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || !(ms > 0)) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

// ── fallback reasons (FIX-C D, pure) ────────────────────────────────────────────────────────────────────────────
// One structured log line per game side whose text kept any template field (staging run 1, M2: a fresh game's text was
// all template and the log said nothing about why). Never the text, the facts or a token of it: reasons, field names,
// verify rule ids, models, effort and token counts only.

/** The gates of step 2 → the logged reason. */
export const GATE_REASON = { breaker: "breaker", disabled: "llm_off", not_entitled: "not_entitled", member_cap: "budget" } as const;
export type ReviewTextGate = keyof typeof GATE_REASON;

/** Why one model call gave no usable answer (null = it did). */
export function callFallbackReason(r: Pick<JsonResult<unknown>, "outcome" | "emptyReason">): string | null {
  switch (r.outcome) {
    case "ok":
      return null;
    case "refusal":
      return "refusal";
    case "invalid_json":
    case "schema_mismatch":
      return "schema_invalid";
    case "max_tokens":
      return r.emptyReason ? r.emptyReason : "max_tokens";
  }
}

/** A field problem (checkText / checkAnswer wording) as a code: the verify rule id, else a fixed word. */
export function problemCode(problem: string): string {
  const rule = /(?:^|: )(V\d+) "/.exec(problem);
  if (rule) return rule[1]!;
  const p = problem.replace(/^[a-z]+: /, "");
  if (p === "empty") return "empty";
  if (p.startsWith("missing")) return "missing";
  if (p.startsWith("more than")) return "too_many_sentences";
  if (p.startsWith("a sentence longer")) return "sentence_too_long";
  if (p.startsWith("longer than")) return "too_long";
  return "other";
}

/** The failing fields with their rule ids / problem codes (deduplicated, bounded). */
export function verifyFailureSummary(failed: readonly FieldFailure[]): { field: string; rules: string[] }[] {
  return failed.slice(0, 32).map((f) => ({ field: f.field.slice(0, 80), rules: [...new Set(f.problems.map(problemCode))].slice(0, 8) }));
}

export interface FallbackLogInput {
  gameId: string;
  color: "w" | "b";
  status: string;
  reasons: readonly string[];
  /** The fields still failing after the regenerate (verify_failed). */
  failed?: readonly FieldFailure[];
  /** The model calls of this attempt, in order (first, regenerate). */
  calls?: readonly JsonResult<unknown>[];
  failedFields?: number;
  regenerated?: boolean;
}

/** The fields of the `review text fallback` log line. */
export function fallbackLogFields(input: FallbackLogInput): Record<string, unknown> {
  const calls = input.calls ?? [];
  const last = calls.at(-1);
  const sum = (pick: (r: JsonResult<unknown>) => number) => calls.reduce((n, r) => n + pick(r), 0);
  return {
    gameId: input.gameId,
    color: input.color,
    status: input.status,
    reasons: [...new Set(input.reasons)],
    ...(input.failed && input.failed.length > 0 ? { verifyFailures: verifyFailureSummary(input.failed) } : {}),
    ...(input.failedFields !== undefined ? { failedFields: input.failedFields } : {}),
    ...(input.regenerated !== undefined ? { regenerated: input.regenerated } : {}),
    ...(last
      ? {
          requestedModel: last.requestedModel.slice(0, 100),
          servedModel: last.model.slice(0, 100),
          promptTokens: sum((r) => r.usage.promptTokens),
          completionTokens: sum((r) => r.usage.completionTokens),
          reasoningTokens: sum((r) => r.usage.reasoningTokens),
          costMicroUsd: sum((r) => r.cost.microUsd),
          calls: calls.map((r, i) => ({
            call: i === 0 ? "first" : "regenerate",
            outcome: r.outcome,
            reason: callFallbackReason(r),
            finish: r.finishReason,
            requestedModel: r.requestedModel.slice(0, 100),
            servedModel: r.model.slice(0, 100),
            requestedEffort: r.requestedEffort ?? null,
            effort: r.effort ?? null,
            effortFallbacks: (r.effortFallbacks ?? []).map((f) => `${f.from}>${f.to ?? "dropped"}:${f.reason}`),
            emptyRetry: r.emptyRetry ?? false,
            capabilityFallbacks: r.capabilityFallbacks,
            attempts: r.attempts,
            promptTokens: r.usage.promptTokens,
            completionTokens: r.usage.completionTokens,
            reasoningTokens: r.usage.reasoningTokens,
          })),
        }
      : {}),
  };
}

// ── the handler ─────────────────────────────────────────────────────────────────────────────────────────────────
type Ctx = JobContext<"REVIEW_TEXT">;

interface WriteInput {
  plan: PatchPlan;
  model: string | null;
  costMicroUsd: number;
  bankTexts: { ref: string; text: MistakeTextV1 }[];
}

async function load(ctx: Ctx): Promise<LoadedReviewText | null> {
  const rows = await ctx.db.query(loadStatement(ctx.payload.gameId, ctx.payload.color));
  return rows[0] ? toLoaded(rows[0]) : null;
}

function writeStatements(ctx: Ctx, loaded: LoadedReviewText, w: WriteInput): Statement[] {
  const review = fromPrisma(
    reviewTextSql({
      gameId: BigInt(loaded.gameId),
      color: ctx.payload.color,
      promptVersion: REVIEW_PROMPT_VERSION,
      model: w.plan.source === "llm" ? w.model : null,
      source: w.plan.source,
      textStatus: w.plan.status,
      patch: w.plan.patch,
      at: new Date(ctx.clock.now()),
    }),
  );
  return [
    review,
    ...(w.bankTexts.length ? [mistakeTextsStatement(loaded.userId, w.bankTexts)] : []),
    ...bgCostStatements(loaded.userId, w.costMicroUsd),
  ];
}

/** Charges the cost of paid calls of an attempt that fails before its commit (never throws over the original error). */
async function chargeSpent(ctx: Ctx, loaded: LoadedReviewText, costMicroUsd: number): Promise<void> {
  try {
    await ctx.db.batch(bgCostStatements(loaded.userId, costMicroUsd));
  } catch (error) {
    ctx.log.warn("review text: the spent cost of a failed attempt was not charged", { costMicroUsd, error: String(error) });
    ctx.telemetry.captureException(error, { kind: "REVIEW_TEXT", stage: "charge_failed_attempt" });
  }
}

/** The final batch (lock guard … DONE), with the lost-response check of housekeeping.ts. Returns the review row. */
async function commit(ctx: Ctx, loaded: LoadedReviewText, w: WriteInput, result: Record<string, unknown>): Promise<ReviewTextRow | null> {
  const writes = writeStatements(ctx, loaded, w);
  try {
    const out = await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), ...writes, doneStatement(ctx.job.id, ctx.me, result)]);
    ctx.heartbeat.noteWrite();
    return (out[1]?.[0] as ReviewTextRow | undefined) ?? null;
  } catch (error) {
    if (isLockLost(error) && wasRetried(error) && (await ctx.db.query(doneByMeStatement(ctx.job.id, ctx.me))).length > 0) {
      ctx.log.warn("review text batch committed but its response was lost");
      return null;
    }
    throw error;
  }
}

async function announce(
  ctx: Ctx,
  deps: ReviewTextDeps,
  loaded: LoadedReviewText,
  w: WriteInput,
  info: { ms: number; regenerated: boolean },
): Promise<void> {
  const status = w.plan.status === "READY" ? "ready" : "fallback";
  // Plan §9.1 / §10.2: review text ready after `analysis:done` (the job is enqueued with the analysis) → Sentry
  // distribution `worker.review_text_ms`, from the job's creation (or its later runAt: a retry, a backlog row) to here.
  const job = ctx.job;
  const sinceQueued = Math.max(0, ctx.clock.now() - Math.max(job.createdAtMs ?? 0, job.runAtMs ?? 0));
  ctx.telemetry.metric("distribution", "worker.review_text_ms", Math.min(86_400_000, Math.round(sinceQueued)), {
    status,
    source: w.plan.source,
    priority: String(job.priority),
  });
  await ctx.emitter.emit(
    "review:text_ready",
    { v: 1, gameRef: loaded.gameRef, color: ctx.payload.color, status, promptVersion: REVIEW_PROMPT_VERSION },
    [loaded.userRef],
    { dedupeKey: reviewTextReadyDedupeKey(loaded.gameId, ctx.payload.color, REVIEW_PROMPT_VERSION) },
  );
  deps.events?.capture("review_text_generated", loaded.userRef, {
    status,
    ...(w.model && w.plan.source === "llm" ? { model: w.model.slice(0, 100) } : {}),
    ms: Math.max(0, Math.min(86_400_000, Math.round(info.ms))),
    costMicroUsd: Math.max(0, Math.round(w.costMicroUsd)),
    failedFields: Math.min(32, w.plan.failedFields),
    regenerated: info.regenerated,
    promptVersion: REVIEW_PROMPT_VERSION,
  });
}

function bankTextsOf(loaded: LoadedReviewText, plan: PatchPlan, model: string, nowMs: number): { ref: string; text: MistakeTextV1 }[] {
  const out: { ref: string; text: MistakeTextV1 }[] = [];
  for (const t of plan.mistakeTexts) {
    const m = loaded.mistakes.find((x) => x.ref === t.ref);
    if (!m) continue;
    const e = mistakeExplain(m);
    const text = MistakeTextV1.parse({
      v: 1,
      hint: e.texts.hint,
      correct: t.correct,
      wrong: t.wrong ?? e.texts.wrongGameMove,
      cost: e.texts.costText ?? "",
      model,
      verifiedAt: new Date(nowMs).toISOString(),
    });
    out.push({ ref: m.ref, text });
  }
  return out;
}

/** One review-text model call (the job's `ask`, or the live check's). */
export type ReviewAsk = (messages: { role: "user" | "assistant"; content: string }[]) => Promise<JsonResult<ReviewTextV1>>;

/**
 * The model step of a review (shared by the job and `apps/web/scripts/coach/live-check.ts --review`): the first call,
 * its check, ONE regenerate of the fields that failed, and the patch plan. No database, no telemetry.
 */
export async function modelReview(args: {
  ask: ReviewAsk;
  factsText: string;
  scopes: Scopes;
  template: TemplateText;
  mistakes: readonly LoadedMistake[];
  verify?: <T>(call: "first" | "regenerate", f: () => T) => Promise<T> | T;
  beforeRegenerate?: () => void;
  /** The member's ending sentence (`text/ending.ts`), added to a summary that does not say how the game ended. */
  ending?: string | null;
}): Promise<{ plan: PatchPlan; calls: JsonResult<ReviewTextV1>[]; model: string | null; regenerated: boolean; remaining: FieldFailure[]; refused: string | null }> {
  const verify = args.verify ?? (<T>(_call: "first" | "regenerate", f: () => T) => f());
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: args.factsText }];
  const calls: JsonResult<ReviewTextV1>[] = [];
  const first = await args.ask(messages);
  calls.push(first);
  let model: string | null = first.model;
  if (first.outcome === "refusal") {
    return { plan: templatePatch(args.template, "FALLBACK"), calls, model, regenerated: false, remaining: [], refused: first.refusalCategory ?? "content_filter" };
  }
  let regenerated = false;
  const firstValue = first.value;
  let check = firstValue ? await verify("first", () => checkAnswer(firstValue, args.scopes, args.template, args.mistakes)) : null;
  const failed = check ? failuresOf(check, args.template, args.mistakes) : [{ field: "answer", problems: [first.outcome, ...first.issues.slice(0, 3)] }];
  if (failed.length > 0) {
    args.beforeRegenerate?.();
    regenerated = true;
    const retry = await args.ask([...messages, ...(first.raw ? [{ role: "assistant" as const, content: first.raw }] : []), { role: "user", content: regenerateMessage(failed) }]);
    calls.push(retry);
    if (retry.outcome === "ok" && retry.value) {
      const retryValue = retry.value;
      const second = await verify("regenerate", () => checkAnswer(retryValue, args.scopes, args.template, args.mistakes));
      check = check ? mergeChecks(check, second) : second;
      model = retry.model;
    }
  }
  const plan = check ? patchOf(check, args.template, args.mistakes) : templatePatch(args.template, "FALLBACK");
  if (!check) plan.failedFields = failed.length;
  if (args.ending) withEnding(plan, args.ending, args.scopes);
  const remaining = check ? failuresOf(check, args.template, args.mistakes) : [];
  return { plan, calls, model, regenerated, remaining, refused: null };
}

const ENDING_WORDS_RE = /\b(?:resign\w*|abandon\w*|left\s+the\s+game|ran\s+out\s+of\s+time|on\s+time|flag\w*|checkmat\w*|mated|stalemate|draw\w*|repetition|agreement|aborted)\b/i;

/**
 * FIX-C round 6 (run 4: the review of a game won by the opponent's abandonment never said how it ended): a summary
 * that does not say how the game ended gets the member's ending sentence (`text/ending.ts`), when it verifies and
 * there is room.
 */
export function withEnding(plan: PatchPlan, ending: string, scopes: Scopes): void {
  const summary = (plan.patch as { summary?: { t: string; v: boolean }[] }).summary;
  if (!summary || summary.some((x) => ENDING_WORDS_RE.test(x.t)) || summary.length >= L.summarySentences) return;
  if (!verifySentence(ending, scopes.game).ok) return;
  summary.push({ t: ending, v: true });
}

/** The facts message of a review (game facts, each key moment's turn facts, the bank positions). */
export function reviewFactsOf(input: CoachGameInput, template: TemplateText, mistakes: readonly LoadedMistake[]): string {
  const momentFacts = template.moments.map((m) => {
    // The turn facts without the (empty) question: there is no member question in a review.
    const facts: Partial<ReturnType<typeof buildTurnFacts>> = buildTurnFacts(input, { ply: m.ply, question: { kind: "explain", text: "" } });
    delete facts.question;
    return { ply: m.ply, facts };
  });
  const mistakeFacts: MistakeFactsInput[] = mistakes.map((m) => {
    const e = mistakeExplain(m);
    return { mistakeRef: m.ref, ply: m.ply, played: e.played ?? m.playedUci, best: e.best ?? m.solution.split(" ")[0] ?? "", theme: m.theme };
  });
  return reviewFactsMessage(gameFactsBlock(buildGameFacts(input)), momentFacts, mistakeFacts);
}

async function ask(
  ctx: Ctx,
  deps: ReviewTextDeps,
  llm: WorkerLlm,
  messages: { role: "user" | "assistant"; content: string }[],
  mockAnswer: ReviewTextV1,
): Promise<JsonResult<ReviewTextV1>> {
  return ctx.telemetry.span("llm.parse", { kind: "REVIEW_TEXT", call: messages.length > 1 ? "regenerate" : "first" }, () =>
    llm.completeJson({
      system: REVIEW_SYSTEM_V1,
      messages,
      schema: ReviewTextV1,
      schemaName: REVIEW_SCHEMA_NAME,
      maxTokens: REVIEW_MAX_TOKENS,
      signal: ctx.signal,
      mock: { answer: mockAnswer, fault: deps.mockFault ?? "normal" },
    }),
  );
}

export function reviewTextHandler(deps: ReviewTextDeps): JobHandler<"REVIEW_TEXT"> {
  return {
    kind: "REVIEW_TEXT",
    run: (ctx) =>
      // §10.2: `review_text.job` → `llm.parse` (each model call with its schema parse) and `review_text.verify`.
      ctx.telemetry.span("review_text.job", { kind: "REVIEW_TEXT", attempt: ctx.job.attempts, priority: ctx.job.priority }, async (span): Promise<JobOutcome> => {
        const started = ctx.clock.now();
        // FIX-C D: why any field kept the template — one log line per game side, the job result and the span.
        const logFallback = (input: Omit<FallbackLogInput, "gameId" | "color">, level: "info" | "warn") => {
          const fields = fallbackLogFields({ ...input, gameId: ctx.payload.gameId, color: ctx.payload.color });
          ctx.log[level]("review text fallback", fields);
          span.setAttributes({ fallback_reasons: [...new Set(input.reasons)].join(",").slice(0, 200) });
        };
        const loaded = await load(ctx);
        if (!loaded) throw new JobError("internal", "no such game side", { terminal: true });
        if (!loaded.content || !loaded.analysis?.done) {
          // The analysis writes the template first; a job queued before it finished waits for the next attempt.
          throw new JobError("internal", "the review has no analysed content yet");
        }
        const color = ctx.payload.color;
        const book = deps.book ? await deps.book.get().catch(() => null) : null;
        const template = templateText(loaded, color, book ? (epd) => book.book.has(epd) : undefined);
        const tripped = breakerTripped(loaded.spend, deps.budgetFloorMicroUsd);
        const gateTemplate = async (reason: "breaker" | "disabled" | "not_entitled" | "member_cap"): Promise<JobOutcome> => {
          if (reason === "breaker") ctx.telemetry.metric("count", "coach.breaker_tripped", 1, { source: "review_text" });
          if (reason === "not_entitled" || reason === "member_cap") {
            ctx.telemetry.metric("count", "worker.review_text.skipped", 1, { source: "run", reason });
          }
          const w: WriteInput = { plan: templatePatch(template, "TEMPLATE"), model: null, costMicroUsd: 0, bankTexts: [] };
          logFallback({ status: "TEMPLATE", reasons: [GATE_REASON[reason]] }, "info");
          await commit(ctx, loaded, w, { status: "TEMPLATE", reason, fallbackReasons: [GATE_REASON[reason]] });
          await announce(ctx, deps, loaded, w, { ms: ctx.clock.now() - started, regenerated: false });
          return "done";
        };
        if (tripped) return gateTemplate("breaker");
        if (!deps.llmEnabled || !ctx.payload.llm || !deps.llm) return gateTemplate("disabled");
        if (!loaded.entitled) return gateTemplate("not_entitled");
        throwIfAborted(ctx.signal);
        // The one test fault that applies here (dev/test only, a one-shot kick fault for this game): `pause_at:
        // reviewtext:<ms>` holds the model call, so an e2e run sees the template line before the verified text replaces
        // it (review-llm-text.spec.ts). The analysis took its own fault when it started, so a kick armed after that
        // reaches this job.
        const fault = ctx.takeFault(loaded.gameRef);
        if (fault?.kind === "pause_at" && fault.phase === REVIEW_TEXT_PAUSE_PHASE) await pauseFor(fault.ms, ctx.signal);
        throwIfAborted(ctx.signal);
        // FIX-3: the member's budget, reserved right before the model is called (atomic; see reserveReviewTextStatement).
        const reserved = await ctx.db.query(reserveReviewTextStatement(loaded.userId, deps.limits ?? REVIEW_TEXT_LIMITS));
        if (reserved.length === 0) return gateTemplate("member_cap");

        const input = coachInputOf(loaded, color);
        const scopes = scopesOf(input);
        const factsText = reviewFactsOf(input, template, loaded.mistakes);
        const mockAnswer = mockAnswerOf(template, loaded.mistakes);
        const llm = deps.llm;
        let cost = 0;
        let model: string | null = null;
        let regenerated = false;
        /** FIX-C D: the model calls of this attempt, and the fields still failing after them (for the fallback log). */
        const calls: JsonResult<ReviewTextV1>[] = [];
        let remaining: FieldFailure[] = [];

        try {
          const outcome = await modelReview({
            ask: async (messages) => {
              const r = await ask(ctx, deps, llm, messages, mockAnswer);
              calls.push(r);
              cost += r.cost.microUsd;
              if (r.cost.source === "unknown") ctx.telemetry.captureException(new Error("coach.cost_unknown"), { kind: "REVIEW_TEXT", model: r.model });
              return r;
            },
            factsText,
            scopes,
            template,
            mistakes: loaded.mistakes,
            verify: (call, f) => ctx.telemetry.span("review_text.verify", { call }, async () => f()),
            beforeRegenerate: () => throwIfAborted(ctx.signal),
            ending: endingSentence(input.endMethod, input.result),
          });
          model = outcome.model;
          regenerated = outcome.regenerated;
          remaining = outcome.remaining;
          const plan: PatchPlan = outcome.plan;
          if (outcome.refused) ctx.log.info("review text refused by the model", { category: outcome.refused });
          const fallbackReasons: string[] = [];
          if (plan.status !== "READY") {
            for (const c of calls) {
              const r = callFallbackReason(c);
              if (r) fallbackReasons.push(r);
            }
            if (remaining.length > 0) fallbackReasons.push("verify_failed");
            if (fallbackReasons.length === 0) fallbackReasons.push("unknown");
            logFallback({ status: plan.status, reasons: fallbackReasons, failed: remaining, calls, failedFields: plan.failedFields, regenerated }, "warn");
          }
          const bankTexts = model && plan.source === "llm" ? bankTextsOf(loaded, plan, model, ctx.clock.now()) : [];
          const w: WriteInput = { plan, model, costMicroUsd: cost, bankTexts };
          throwIfAborted(ctx.signal);
          const row = await commit(ctx, loaded, w, { status: plan.status, failedFields: plan.failedFields, regenerated, ...(fallbackReasons.length ? { fallbackReasons: [...new Set(fallbackReasons)] } : {}) });
          cost = 0; // charged by the commit
          if (row) {
            const outcome = reviewTextOutcome(row, REVIEW_PROMPT_VERSION);
            if (!outcome.written) ctx.log.warn("review text not written", { reason: outcome.reason });
          }
          await announce(ctx, deps, loaded, w, { ms: ctx.clock.now() - started, regenerated });
          return "done";
        } catch (error) {
          // A paid call was made but the attempt fails (the regenerate call failed, the lease was lost, shutdown):
          // its cost still reaches the member's bg cost and the global breaker (D6), as the chat path charges every
          // call. No lock guard: the spend is this process's own, whoever holds the job now.
          if (cost > 0) await chargeSpent(ctx, loaded, cost);
          // FIX-C D: a transport failure (after the client's own retries): the runner retries the job, then onFailed
          // writes the templates. The reason is logged per attempt (the terminal write has no error to read).
          if (error instanceof LlmError) {
            logFallback({ status: "RETRY", reasons: [`upstream_${error.kind}`], calls, regenerated }, "warn");
          }
          throw error;
        }
      }),
    async onFailed({ ctx, failed, code }) {
      // Terminal (the last attempt): the templates as FALLBACK, so the review stops showing "writing…".
      if (!failed || failed.status !== "FAILED") return;
      const loaded = await load(ctx);
      if (!loaded?.content) return;
      const book = deps.book ? await deps.book.get().catch(() => null) : null;
      const template = templateText(loaded, ctx.payload.color, book ? (epd) => book.book.has(epd) : undefined);
      const w: WriteInput = { plan: templatePatch(template, "FALLBACK"), model: null, costMicroUsd: 0, bankTexts: [] };
      // FIX-C D: the terminal fallback (the per-attempt `upstream_<kind>` lines above say what failed).
      ctx.log.warn("review text fallback", { ...fallbackLogFields({ gameId: ctx.payload.gameId, color: ctx.payload.color, status: "FALLBACK", reasons: ["job_failed"] }), code });
      await ctx.db.query(writeStatements(ctx, loaded, w)[0]!);
      await announce(ctx, deps, loaded, w, { ms: 0, regenerated: false });
    },
  };
}

export { LlmError };
