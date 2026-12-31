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
import { renderAnswer, type RenderedSentence } from "@repo/chess-analysis/coach/answer";
import { buildGameCatalogue, buildGameClaims, positivePly, type Catalogue, type Claim, type ClaimKind } from "@repo/chess-analysis/coach/claims";
import { buildGameScope, replayOf, sanLine, type CoachGameInput } from "@repo/chess-analysis/coach/facts";
import { J, moveLabel, type JudgementCode } from "@repo/chess-analysis/codec";
import { worstMoment } from "@repo/chess-analysis/moments";
import { endingSentence } from "@repo/chess-analysis/text/ending";
import { linesFromStored } from "@repo/chess-analysis/regrade";
import { replayUci } from "@repo/chess-analysis/replay";
import type { ReviewContent } from "@repo/chess-analysis/review";
import { splitSentences } from "@repo/chess-analysis/text/sentences";
import { verifySentence, type VerifyScope } from "@repo/chess-analysis/verify/index";
import { analysisFreshness } from "@repo/chess-analysis/version";
import { explainItem } from "@repo/chess-training/explain";
import type { PlanKey, Sentence } from "@repo/contracts/http/review";
import { REVIEW_TEXT_LIMITS, type ReviewTextLimits } from "@repo/contracts/limits";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { reviewTextReadyDedupeKey } from "@repo/contracts/socket/user";
import { MistakeTextV1, parseComparisonFacts, parseReviewContent, type ReviewContentV1 } from "@repo/db/json";
import { keepShownSummary, reviewTextOutcome, reviewTextSql, type ReviewTextPatch, type ReviewTextRow, type ReviewTextWriteStatus } from "@repo/db/review-text";
import { fromPrisma, num, numOrNull, stmt, wasRetried, type Row, type Statement } from "../db/client";
import { LlmError, type JsonResult, type WorkerLlm, type WorkerMockFault } from "../llm";
import { recordReviewCall, type LlmTrace, type LlmTracing } from "../obs/langfuse";
import type { ProductEvents } from "../obs/posthog";
import type { OpeningBook } from "../pipeline/openings";
import {
  REVIEW_FIELD_LIMITS as L,
  REVIEW_MAX_TOKENS,
  REVIEW_PROMPT_VERSION,
  REVIEW_SCHEMA_NAME,
  REVIEW_SYSTEM_V2,
  ReviewTextV2,
  regenerateMessage,
  type FieldFailure,
  type ReviewItem,
} from "../prompts/review-system-v2";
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
  /** Langfuse tracing of the model calls (obs/langfuse.ts); absent or null = off (no keys, the mock provider). */
  tracing?: LlmTracing | null;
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
  /** fix-r28: the member's trial is running now (`member_state` of `review_text_generated`). */
  inTrial?: boolean;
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
       COALESCE(u."trialEndsAt" > (now() AT TIME ZONE 'UTC'), false) AS "inTrial",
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
    inTrial: row.inTrial === true,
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
  /** (Round 10, item 12: each moment's grade and Win% loss, so the summary names the archive headline's moment.) */
  moments: { ply: number; ask: string; why: Sentence[]; plan: Record<PlanKey, string>; code?: number; loss?: number }[];
  /** Round 10 (item 12): the phase line by today's rules (from the stored analysis), when it could be recomputed. */
  phaseLine?: string;
  /**
   * Coach round 11 (judge 9): the archive headline by today's rule (the game's deciding moment, the move the summary's
   * decisive claim names), when it could be recomputed; written to the review and game_players.headline with the text.
   */
  headline?: string;
}

function templateOf(c: Pick<ReviewContent | ReviewContentV1, "summary" | "coachLine" | "bestDecision" | "moments">): TemplateText {
  return {
    summary: c.summary.map((s) => ({ t: s.t, v: false })),
    coachLine: c.coachLine ? { t: c.coachLine.t, v: false } : null,
    bestDecision: c.bestDecision,
    moments: c.moments.map((m) => ({ ply: m.ply, ask: m.ask, why: m.why.map((s) => ({ t: s.t, v: false })), plan: { ...m.plan }, code: m.judgement, loss: m.winBefore - m.winAfter })),
  };
}

/**
 * Round 10 (item 12, run 9: the win's headline "Missed Bd2 · move 9" while its summary named "At move 7 you played 7.b3,
 * a miss"): the member's worst moment exactly as the archive headline picks it (moments.ts `worstMoment`: the largest
 * Win% loss among the primary moments, ties MISS > BLUNDER > MISTAKE, then the earlier ply), from the review's moments.
 */
export function worstMomentPly(moments: TemplateText["moments"]): number | null {
  const picks = moments
    .filter((m) => typeof m.code === "number" && typeof m.loss === "number")
    .map((m) => ({ ply: m.ply, code: m.code as JudgementCode, loss: m.loss as number, winBefore: 0, winAfter: 0, fill: m.code === J.INACCURACY }));
  return worstMoment(picks)?.ply ?? null;
}

/** The template fields: stored when P3 wrote them, else rebuilt from the stored analysis (engine-free). */
export function templateText(loaded: LoadedReviewText, color: "w" | "b", isBook?: (epd: string) => boolean): TemplateText {
  const t = templateText0(loaded, color, isBook);
  // Round 10 (item 12, run 9: "middlegame solid"/"opening gained ground" beside a summary that names the move the game
  // turned on): the phase line is recomputed with the text, by today's rules, from the stored analysis.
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
      if (rebuilt) return { ...t, ...(rebuilt.phaseLine ? { phaseLine: rebuilt.phaseLine } : {}), ...(rebuilt.headline ? { headline: rebuilt.headline } : {}) };
    } catch {
      // the stored phase line stands
    }
  }
  return t;
}

function templateText0(loaded: LoadedReviewText, color: "w" | "b", isBook?: (epd: string) => boolean): TemplateText {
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

// ── the catalogues (pure) ───────────────────────────────────────────────────────────────────────────────────────
// The model picks claims; the claims are the coach's catalogue (CA/src/coach/claims.ts): the game's claims (g1 …) for
// the summary, the coach line and the best decision, and each key moment's own turn claims (m<ply>.t1 …, with the
// game's) for its `why`. Every rendered sentence passes the verifier on the field's scope (answer.ts' backstop).

export interface Scopes {
  game: VerifyScope;
  moment(ply: number): VerifyScope;
}

/** The catalogue of one moment's turn (memoised per input object: the scope and the catalogue are built once). */
const momentCatalogues = new WeakMap<CoachGameInput, Map<number, Catalogue>>();
export function momentCatalogue(input: CoachGameInput, ply: number): Catalogue {
  let byPly = momentCatalogues.get(input);
  if (!byPly) {
    byPly = new Map();
    momentCatalogues.set(input, byPly);
  }
  let cat = byPly.get(ply);
  if (!cat) {
    cat = buildGameCatalogue(input, { ply, question: { kind: "explain", text: "" } });
    byPly.set(ply, cat);
  }
  return cat;
}

/** The game scope (summary, coach line, best decision) and each moment's (the catalogue's own scope). */
export function scopesOf(input: CoachGameInput): Scopes {
  const game = buildGameScope(input);
  return { game, moment: (ply) => momentCatalogue(input, ply).verifyScope };
}

export interface ReviewCatalogues {
  /** The game's claims (g1 …) on the game scope: summary and coach line. */
  game: Catalogue;
  /** Per key moment: the game's claims and the moment's own (m<ply>.t1 …), on the moment's scope. */
  moments: Map<number, Catalogue>;
  /** The best decision's claims (b.t1 …) with the game's, on its ply's scope; null when the review names none. */
  best: Catalogue | null;
  bestPly: number | null;
  /** The claim that says how the game ended ("game.ending" / "game.result"), or null. */
  ending: Claim | null;
  /** Round 10 (item 12): the archive headline's moment (its ply), or null. */
  worstPly?: number | null;
}

/** Kinds a review never needs (the coach's answers about itself, whose move it is). */
const REVIEW_SKIP_KINDS: ReadonlySet<ClaimKind> = new Set<ClaimKind>(["meta", "side_to_move"]);

function turnClaimsOf(input: CoachGameInput, ply: number, prefix: string): { claims: Claim[]; scope: VerifyScope } {
  const cat = momentCatalogue(input, ply);
  return {
    claims: cat.claims.filter((c) => c.group === "turn" && !REVIEW_SKIP_KINDS.has(c.kind)).map((c) => ({ ...c, id: `${prefix}${c.id}` })),
    scope: cat.verifyScope,
  };
}

/** The catalogues of one review (see the section header). */
/** Round 10 (item 12): a move note with no reason in it ("10…Kg7 moves the king to g7"). */
export const BARE_NOTE_RE = /^(?:(?:In|Then) [^,]+, )?(?:Then )?\d+(?:\.|…)\S+ (?:moves the \w+ to [a-h][1-8]|pushes the pawn to [a-h][1-8]|develops the \w+ to [a-h][1-8])\.$/;

export function reviewCataloguesOf(input: CoachGameInput, template: TemplateText, scopes: Scopes = scopesOf(input)): ReviewCatalogues {
  const gameClaims = buildGameClaims(input).filter((c) => !REVIEW_SKIP_KINDS.has(c.kind));
  const moments = new Map<number, Catalogue>();
  for (const m of template.moments) {
    if (moments.has(m.ply)) continue;
    const own = turnClaimsOf(input, m.ply, `m${m.ply}.`);
    moments.set(m.ply, { scope: "game", claims: [...gameClaims, ...own.claims], verifyScope: own.scope });
  }
  // Round 7 (run 5: "Your 23.Nxe5 was a great move" for a forced recapture): the best decision is the member's finest
  // move by the sane rule (`positivePly`), not a recapture or an only move; none when no move qualifies.
  const bestPly = template.bestDecision !== null ? positivePly(input) : null;
  let best: Catalogue | null = null;
  if (bestPly !== null) {
    const own = turnClaimsOf(input, bestPly, "b.");
    // (Round 10, item 12: a note that only says where a piece went is not offered to the model either.)
    const own2 = own.claims.filter((c) => !(c.kind === "move_note" && BARE_NOTE_RE.test(c.text)));
    best = { scope: "game", claims: [...gameClaims, ...own2], verifyScope: own.scope };
  }
  return {
    game: { scope: "game", claims: gameClaims, verifyScope: scopes.game },
    moments,
    best,
    bestPly,
    ending: gameClaims.find((c) => c.key === "game.ending" || c.key === "game.result") ?? null,
    worstPly: worstMomentPly(template.moments),
  };
}

/** The facts message: every claim as `id: text`, grouped (game; each key moment; the best decision). */
export function reviewFactsOf(input: CoachGameInput, cats: ReviewCatalogues): string {
  const r = replayOf(input);
  const line = (c: Claim) => `${c.id}: ${c.text}`;
  const move = (ply: number) => (ply >= 0 && ply < r.san.length ? `${moveLabel(ply, input.startPly)}${r.san[ply]}` : "");
  const parts = [`<game_claims>\n${cats.game.claims.map(line).join("\n")}\n</game_claims>`];
  for (const [ply, cat] of cats.moments) {
    parts.push(`<moment ply="${ply}" move="${move(ply)}">\n${cat.claims.filter((c) => c.group === "turn").map(line).join("\n")}\n</moment>`);
  }
  if (cats.best && cats.bestPly !== null) {
    parts.push(`<best_decision ply="${cats.bestPly}" move="${move(cats.bestPly)}">\n${cats.best.claims.filter((c) => c.group === "turn").map(line).join("\n")}\n</best_decision>`);
  }
  return parts.join("\n");
}

/** The first claim of a catalogue that matches and passes its scope (the mock picks only claims that render). */
function idOf(cat: Catalogue | null | undefined, pred: (c: Claim) => boolean, maxChars: number = L.sentenceChars): string | null {
  if (!cat) return null;
  return cat.claims.find((c) => pred(c) && c.text.length <= maxChars && verifySentence(c.text, cat.verifyScope).ok)?.id ?? null;
}
const claimItem = (id: string | null): ReviewItem[] => (id ? [{ claim: id, say: null }] : []);

/**
 * The mock provider's answer (tests, local runs, e2e): a deterministic choice of claims in the answer's shape, so a mock
 * run renders and stores model-path text like a real one. Summary: the decisive move, the first key moment, the
 * ending; coach line: the decisive move (else the first key moment, else the ending, else any game claim); each why:
 * the move's grade joined to the engine's choice, then what the reply line (else the engine's line) does to the
 * material, else the moment's own claim; the best decision: its move's grade (else any of its claims).
 */
export function mockAnswerOf(cats: ReviewCatalogues, template: TemplateText): ReviewTextV2 {
  const g = cats.game;
  const firstPly = template.moments[0]?.ply;
  const decisive = idOf(g, (c) => c.kind === "decisive");
  const firstMoment = firstPly === undefined ? null : idOf(g, (c) => c.key === `moment.${firstPly}`);
  const ending = cats.ending ? idOf(g, (c) => c.key === cats.ending!.key) : null;
  const summary = [...claimItem(decisive), ...claimItem(firstMoment), ...claimItem(ending)];
  if (summary.length === 0) summary.push(...claimItem(idOf(g, (c) => c.kind === "key_moments") ?? idOf(g, () => true)));
  const coachLine = claimItem(
    idOf(g, (c) => c.kind === "decisive", L.coachLineChars) ??
      (firstPly === undefined ? null : idOf(g, (c) => c.key === `moment.${firstPly}`, L.coachLineChars)) ??
      idOf(g, (c) => c.key === cats.ending?.key, L.coachLineChars) ??
      idOf(g, () => true, L.coachLineChars),
  );
  const moments = template.moments.map((m) => {
    const cat = cats.moments.get(m.ply);
    const grade = idOf(cat, (c) => c.key === `move.${m.ply}.grade`);
    const engine = idOf(cat, (c) => c.key === `move.${m.ply}.engine`);
    const material =
      idOf(cat, (c) => c.kind === "line_material" && c.key.startsWith(`line.reply.${m.ply + 1}.`)) ??
      idOf(cat, (c) => c.kind === "line_material" && c.key.startsWith(`line.best.${m.ply}.`));
    const why: ReviewItem[] = [...claimItem(grade)];
    if (grade && engine) why.push({ claim: null, say: "and" });
    why.push(...claimItem(engine), ...claimItem(material));
    if (why.length === 0) why.push(...claimItem(idOf(cat, (c) => c.key === `moment.${m.ply}`) ?? idOf(cat, (c) => c.group === "turn")));
    return { ply: m.ply, why };
  });
  const bestDecision =
    template.bestDecision === null
      ? null
      : claimItem(
          idOf(cats.best, (c) => c.key === `move.${cats.bestPly}.grade`, L.bestDecisionChars) ??
            idOf(cats.best, (c) => c.key === `move.${cats.bestPly}.played`, L.bestDecisionChars) ??
            idOf(cats.best, (c) => c.group === "turn", L.bestDecisionChars),
        );
  return { summary, coachLine, moments, bestDecision };
}

// ── rendering (pure) ────────────────────────────────────────────────────────────────────────────────────────────
export interface FieldRender {
  ok: boolean;
  sentences: RenderedSentence[];
  /** Dropped items and limit problems ("unknown_claim: m36.t99", "chess_in_say: …", "empty_field", …). */
  problems: string[];
}

export interface ReviewRender {
  summary: FieldRender;
  coachLine: FieldRender;
  bestDecision: FieldRender | null;
  moments: Map<number, FieldRender>;
}

const MISSING: FieldRender = { ok: false, sentences: [], problems: ["missing from the answer"] };

/** One field: its items rendered from its catalogue (answer.ts), then the field's own limits. */
export function renderField(
  cat: Catalogue,
  items: readonly unknown[],
  limits: { maxSentences: number; sentenceChars: number; totalChars?: number; exactlyOne?: boolean; required?: readonly string[] },
): FieldRender {
  const { sentences, problems } = renderAnswer(cat, items, { maxSentences: limits.maxSentences, ...(limits.required ? { required: limits.required } : {}) });
  const out = problems.map((p) => `${p.kind}: ${p.detail}`.slice(0, 120));
  let ok = true;
  if (!sentences.some((x) => x.keys.length > 0)) {
    out.push("empty_field: no usable claim");
    ok = false;
  }
  for (const x of sentences) {
    if (x.text.length > limits.sentenceChars) {
      out.push(`too_long: a sentence longer than ${limits.sentenceChars} characters`);
      ok = false;
    }
  }
  if (limits.totalChars !== undefined && sentences.map((x) => x.text).join(" ").length > limits.totalChars) {
    out.push(`too_long: longer than ${limits.totalChars} characters`);
    ok = false;
  }
  if (limits.exactlyOne && sentences.length !== 1) {
    out.push("too_many_sentences: not one sentence");
    ok = false;
  }
  return { ok, sentences, problems: out };
}

/** Every field of an answer rendered (plan §8.8 steps 4–5). Moments the facts did not name are ignored. */
/**
 * The coach line on the game claims; when the model cited a key moment's claim there (it may: the turning point is a
 * moment), on that moment's catalogue (the game claims and the moment's, on the moment's scope).
 */
function renderCoachLine(answer: ReviewTextV2, cats: ReviewCatalogues): FieldRender {
  const opts = { maxSentences: 1, sentenceChars: L.coachLineChars, exactlyOne: true };
  const onGame = renderField(cats.game, answer.coachLine, opts);
  if (onGame.ok) return onGame;
  for (const [ply, cat] of cats.moments) {
    if (!answer.coachLine.some((it) => typeof it.claim === "string" && it.claim.startsWith(`m${ply}.`))) continue;
    const onMoment = renderField(cat, answer.coachLine, opts);
    if (onMoment.ok) return onMoment;
  }
  return onGame;
}

/** Claims a moment's why never says: its grade (the moment's label already says it: run 5 "20.Ne4 was a miss." twice). */
function gradeOnly(cat: Catalogue, ply: number): Set<string> {
  return new Set(cat.claims.filter((c) => c.key === `move.${ply}.grade` || c.key === `moment.${ply}` || c.key === `move.${ply}.swing`).map((c) => c.id));
}

export function renderReview(answer: ReviewTextV2, cats: ReviewCatalogues): ReviewRender {
  const moments = new Map<number, FieldRender>();
  for (const m of answer.moments) {
    const cat = cats.moments.get(m.ply);
    if (!cat || moments.has(m.ply)) continue;
    const skip = gradeOnly(cat, m.ply);
    const why = m.why.filter((it) => !(it && typeof it.claim === "string" && skip.has(it.claim)));
    moments.set(m.ply, renderField(cat, why, { maxSentences: L.whySentences, sentenceChars: L.sentenceChars }));
  }
  return {
    summary: renderField(cats.game, answer.summary, { maxSentences: L.summarySentences, sentenceChars: L.sentenceChars }),
    coachLine: renderCoachLine(answer, cats),
    bestDecision:
      cats.best === null
        ? null
        : answer.bestDecision === null
          ? MISSING
          : renderField(cats.best, answer.bestDecision, { maxSentences: L.bestDecisionSentences, sentenceChars: L.bestDecisionChars, totalChars: L.bestDecisionChars }),
    moments,
  };
}

/**
 * Round 7: every field composed by the server from its catalogue's claims (no model): the summary always (its shape:
 * how the game ended, the decisive move with what it allowed, the member's finest move, the grade counts last), and
 * each other field where the model's did not render, so a review never keeps an unverified template line.
 */
export function summaryKeys(cats: ReviewCatalogues): string[] {
  const g = cats.game.claims;
  const has = (k: string) => g.some((c) => c.key === k);
  const out: string[] = [];
  out.push(...["game.ending_eval", "game.ending", "game.result"].filter(has).slice(0, 1));
  const decisive = g.find((c) => /^game\.decisive\.\d+$/.test(c.key));
  if (decisive) {
    out.push(decisive.key);
    // What it allowed: the point of the engine's reply line, else its first note (the reply and what it takes), else
    // the material along it (run 6: the summary named the move but not what it allowed).
    const allowed = [`${decisive.key}.reply.point`, `${decisive.key}.reply.note.0`].find((k) => has(k)) ?? g.find((c) => c.key.startsWith(`${decisive.key}.reply.mat.`))?.key;
    if (allowed) out.push(allowed);
  } else {
    // No decisive move (a game resigned or drawn without one): the member's first bad key moment says what went wrong.
    const bad = g.find((c) => c.kind === "moment" && /^moment\.\d+$/.test(c.key) && c.params.by === "you" && ["BLUNDER", "MISTAKE", "MISS"].includes(String(c.params.grade)));
    if (bad) out.push(bad.key);
  }
  // Round 9 item K (run 8: the win's headline named "Missed Bd2 · move 9", the summary only 12…Qa4): the member's own
  // worst moment (what the archive headline names) is said too when it is not the decisive move.
  const SEVERITY = ["BLUNDER", "MISS", "MISTAKE"];
  const own = g
    .filter((c) => c.kind === "moment" && /^moment\.\d+$/.test(c.key) && c.params.by === "you" && SEVERITY.includes(String(c.params.grade)))
    .sort((a, b) => SEVERITY.indexOf(String(a.params.grade)) - SEVERITY.indexOf(String(b.params.grade)));
  // (Round 10, item 12: the headline's own moment first, so the archive row and the summary name the same move.)
  const headlineMoment = cats.worstPly !== null && cats.worstPly !== undefined ? own.find((c) => c.params.ply === cats.worstPly) : undefined;
  const worst = headlineMoment ?? own[0];
  // Round 10 (item 12, run 9: the counts were missing on the regenerated loss and import summaries: a fifth and sixth
  // key were cut by the four-sentence limit): the grade counts always close the summary; the member's worst moment and
  // finest move take the room that is left.
  const counts = has("game.counts.both") ? "game.counts.both" : "game.counts.you";
  const middle = [...(worst && !out.includes(worst.key) && (!decisive || decisive.params.ply !== worst.params.ply) ? [worst.key] : []), ...(has("game.positive") ? ["game.positive"] : [])];
  const core = out.filter(has);
  const room = Math.max(0, L.summarySentences - core.length - (has(counts) ? 1 : 0));
  return [...core, ...middle.slice(0, room), ...(has(counts) ? [counts] : [])];
}

export function whyKeys(cat: Catalogue, ply: number): string[] {
  const has = (k: string) => cat.claims.some((c) => c.key === k);
  const hang = cat.claims.filter((c) => c.key.startsWith(`move.${ply}.hang.`)).map((c) => c.key);
  return [`move.${ply}.compare`, `move.${ply}.engine_kept`, `move.${ply}.allowed`, ...hang, `line.best.${ply}.point`, `line.reply.${ply + 1}.point`, `move.${ply}.engine`, `line.best.${ply}.note.0`, `line.best.${ply}.line`].filter(has);
}

export function serverReview(cats: ReviewCatalogues, template: TemplateText): ReviewRender {
  const summary = renderField(cats.game, [], { maxSentences: L.summarySentences, sentenceChars: L.sentenceChars, required: summaryKeys(cats) });
  const coachKeys = (() => {
    const g = cats.game.claims;
    const decisive = g.find((c) => /^game\.decisive\.\d+$/.test(c.key));
    const first = template.moments[0] ? g.find((c) => c.key === `moment.${template.moments[0]!.ply}`) : undefined;
    return [decisive, first, g.find((c) => c.key === "game.ending_eval"), cats.ending].filter((c): c is Claim => !!c && c.text.length <= L.coachLineChars).map((c) => c.key);
  })();
  let coachLine: FieldRender = { ok: false, sentences: [], problems: ["empty_field: no usable claim"] };
  for (const k of coachKeys) {
    coachLine = renderField(cats.game, [], { maxSentences: 1, sentenceChars: L.coachLineChars, exactlyOne: true, required: [k] });
    if (coachLine.ok) break;
  }
  const moments = new Map<number, FieldRender>();
  for (const m of template.moments) {
    const cat = cats.moments.get(m.ply);
    if (!cat || moments.has(m.ply)) continue;
    moments.set(m.ply, renderField(cat, [], { maxSentences: L.whySentences, sentenceChars: L.sentenceChars, required: whyKeys(cat, m.ply) }));
  }
  let bestDecision: FieldRender | null = null;
  if (cats.best && cats.bestPly !== null) {
    const bp = cats.bestPly;
    // Round 10 (item 12, run 9: B's card "Your 10…Kg7 was the best move. 10…Kg7 moves the king to g7."): the move's
    // own note only when it gives a reason (what it takes, attacks, defends, blocks …), never a bare "moves the king to
    // g7"; else what it kept (the eval after it).
    const note = cats.best.claims.find((c) => c.key === `line.best.${bp}.note.0`);
    const reason = note && !BARE_NOTE_RE.test(note.text) ? note.key : `move.${bp}.after`;
    const keys = [`move.${bp}.grade`, reason].filter((k) => cats.best!.claims.some((c) => c.key === k));
    bestDecision = renderField(cats.best, [], { maxSentences: L.bestDecisionSentences, sentenceChars: L.bestDecisionChars, totalChars: L.bestDecisionChars, required: keys });
    if (!bestDecision.ok && keys.length > 1) bestDecision = renderField(cats.best, [], { maxSentences: 1, sentenceChars: L.bestDecisionChars, totalChars: L.bestDecisionChars, required: keys.slice(0, 1) });
  }
  return { summary, coachLine, bestDecision, moments };
}

/** The model's fields where they rendered, the server's elsewhere; the summary is always the server's. */
export function withServer(model: ReviewRender | null, server: ReviewRender): ReviewRender {
  const pick = (a: FieldRender | undefined | null, b: FieldRender): FieldRender => (a?.ok ? a : b.ok ? b : (a ?? b));
  const moments = new Map<number, FieldRender>();
  for (const [ply, f] of server.moments) moments.set(ply, pick(model?.moments.get(ply), f));
  return {
    summary: server.summary.ok ? server.summary : (model?.summary ?? server.summary),
    coachLine: pick(model?.coachLine, server.coachLine),
    bestDecision: server.bestDecision === null ? (model?.bestDecision ?? null) : pick(model?.bestDecision, server.bestDecision),
    moments,
  };
}

/**
 * The server's text as a whole review (no model call): the gate paths (breaker, model off, not entitled, member cap)
 * and the terminal failure store it with their own status, so no member payload keeps an unverified template line.
 * Falls back to the templates when the game cannot be read (no analysis input).
 */
export function serverPlan(loaded: LoadedReviewText, color: "w" | "b", template: TemplateText, status: "TEMPLATE" | "FALLBACK" | "COMPOSED"): PatchPlan {
  try {
    const input = coachInputOf(loaded, color);
    const cats = reviewCataloguesOf(input, template);
    const render = withServer(null, serverReview(cats, template));
    withEndingClaim(render.summary, cats);
    const plan = patchOf(render, template);
    // Round 9 item K (run 8: an import's composed text still read `textStatus` "template"): a job that asked for the
    // server's text (llm:false) stores it READY when the summary was composed from verified claims.
    // (COMPOSED only when every stored sentence is a verified claim; else the gates' TEMPLATE.)
    const all = [...(plan.patch.summary ?? []), ...(plan.patch.coachLine ? [plan.patch.coachLine] : []), ...(plan.patch.moments ?? []).flatMap((m) => m.why ?? [])];
    const composed = status === "COMPOSED" && render.summary.ok && all.length > 0 && all.every((x) => x.v);
    return { ...plan, status: status === "COMPOSED" && !composed ? "TEMPLATE" : status, source: "template" };
  } catch {
    return templatePatch(template, status === "COMPOSED" ? "TEMPLATE" : status);
  }
}

/** The fields that did not render, for the regenerate message, `failedFields` and the fallback log. */
export function failuresOf(render: ReviewRender, template: TemplateText): FieldFailure[] {
  const out: FieldFailure[] = [];
  const add = (field: string, f: FieldRender | undefined | null) => {
    if (!f) out.push({ field, problems: ["missing from the answer"] });
    else if (!f.ok) out.push({ field, problems: f.problems });
  };
  add("summary", render.summary);
  add("coachLine", render.coachLine);
  if (render.bestDecision) add("bestDecision", render.bestDecision);
  for (const t of template.moments) add(`moments[ply ${t.ply}].why`, render.moments.get(t.ply));
  return out;
}

/** The regenerate's fields replace only the ones that did not render (plan §8.8 step 6). */
export function mergeRenders(first: ReviewRender, second: ReviewRender): ReviewRender {
  const pick = (a: FieldRender | undefined, b: FieldRender | undefined): FieldRender | undefined => (a?.ok ? a : b?.ok ? b : (a ?? b));
  const moments = new Map(first.moments);
  for (const [ply, b] of second.moments) moments.set(ply, pick(moments.get(ply), b)!);
  return {
    summary: pick(first.summary, second.summary)!,
    coachLine: pick(first.coachLine, second.coachLine)!,
    bestDecision: first.bestDecision === null ? null : pick(first.bestDecision, second.bestDecision ?? undefined)!,
    moments,
  };
}

/**
 * The ending is always stated (FIX-C E7 / run 4): a rendered summary without the ending claim gets it as its last
 * sentence (replacing the fourth when the summary is full), when it passes the game scope.
 */
export function withEndingClaim(summary: FieldRender, cats: ReviewCatalogues): void {
  const ending = cats.ending;
  // (Round 8, run 6: "You resigned after 23…Kg8, in a winning position." then "You resigned." again.)
  const saysEnding = summary.sentences.some((x) => x.keys.some((k) => k === "game.ending_eval" || k === "game.ending" || k === "game.result"));
  if (!summary.ok || !ending || saysEnding || summary.sentences.some((x) => x.keys.includes(ending.key))) return;
  const r = verifySentence(ending.text, cats.game.verifyScope);
  if (!r.ok) return;
  if (summary.sentences.length >= L.summarySentences) summary.sentences.splice(L.summarySentences - 1);
  summary.sentences.push({ text: ending.text, keys: [ending.key], ids: [ending.id], lead: null, joiner: null, checks: r.checks });
}

const verified = (sentences: readonly RenderedSentence[]): Sentence[] => sentences.map((x) => ({ t: x.text, v: true }));

export interface PatchPlan {
  patch: ReviewTextPatch;
  status: ReviewTextWriteStatus;
  source: "template" | "llm";
  /** Model fields that kept the template. */
  failedFields: number;
  /** Bank items with verified text (P5's explainer texts that pass the verifier). */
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
      ...(template.headline ? { headline: template.headline } : {}),
    },
    status,
    source: "template",
    failedFields: 0,
    mistakeTexts: [],
  };
}

/**
 * Rendered text where the field rendered, template text where it did not (plan §8.8 step 7). `ask` and `plan` are
 * always P3's templates (the model no longer writes them). READY when every model field (summary, coach line, each
 * why, the best decision when the review has one) rendered.
 */
export function patchOf(render: ReviewRender, template: TemplateText): PatchPlan {
  let llm = 0;
  let kept = 0;
  const choose = <T>(f: FieldRender | undefined | null, model: () => T, fallback: T): T => {
    if (f?.ok) {
      llm++;
      return model();
    }
    kept++;
    return fallback;
  };
  // Round 7: a field that did not render stores nothing unverified (no template line in a member's payload): the
  // coach line and the best decision are left out, a why is left empty; only the summary keeps the template (the
  // server's summary always renders: its counts claim exists for every game).
  const summary = choose(render.summary, () => verified(render.summary.sentences), template.summary);
  const coachLine = choose(render.coachLine, () => ({ t: render.coachLine.sentences.map((x) => x.text).join(" "), v: true }), null);
  // (No best decision when no move qualifies: P3's template line may name a forced recapture.)
  const bestDecision =
    template.bestDecision === null || render.bestDecision === null ? null : choose(render.bestDecision, () => render.bestDecision!.sentences.map((x) => x.text).join(" "), null);
  const moments = template.moments.map((t) => {
    const m = render.moments.get(t.ply);
    const why = choose(m, () => verified(m!.sentences), [] as Sentence[]);
    return { ply: t.ply, ask: t.ask, ...(why.length ? { why } : {}), plan: t.plan };
  });
  return {
    patch: { summary, coachLine, bestDecision, moments, ...(template.phaseLine ? { phaseLine: template.phaseLine } : {}), ...(template.headline ? { headline: template.headline } : {}) },
    status: kept === 0 ? "READY" : "FALLBACK",
    source: llm > 0 ? "llm" : "template",
    failedFields: kept,
    mistakeTexts: [],
  };
}

/**
 * The bank texts of a model-path review: P5's own explainer texts (the model no longer writes them), stored with
 * `textVerifiedAt` only when every sentence passes the verifier at the mistake's ply (the coach shows verified stored
 * bank text first).
 */
export function verifiedMistakeTexts(mistakes: readonly LoadedMistake[], scopes: Scopes): PatchPlan["mistakeTexts"] {
  const out: PatchPlan["mistakeTexts"] = [];
  const passes = (text: string | null, scope: VerifyScope) => !!text && splitSentences(text).every((x) => verifySentence(x, scope).ok);
  for (const m of mistakes) {
    const e = mistakeExplain(m);
    let scope: VerifyScope;
    try {
      scope = scopes.moment(m.ply);
    } catch {
      continue;
    }
    if (!passes(e.texts.correct, scope)) continue;
    const wrong = e.texts.wrongGameMove ?? null;
    out.push({ ref: m.ref, correct: e.texts.correct, wrong: wrong && passes(wrong, scope) ? wrong : null });
  }
  return out;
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
  // The catalogue's item problems (answer.ts ItemProblem kinds) and the field checks of renderField.
  const kind = /^(unknown_claim|chess_in_say|unreadable|repeat|limit|backstop|empty_field|too_long|too_many_sentences):/.exec(problem);
  if (kind) return kind[1]!;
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
      // Coach round 11 (judge 10): a rewrite never turns the verified summary already shown into a counts-only one.
      patch: keepShownSummary(w.plan.patch, loaded.content),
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
    // (Round 9 clean-up item 1: the server's interim text and the model's READY text are two frames: the socket keeps
    // a dedupeKey for 60 s, so one key for both would swallow the READY frame that follows a COMPOSED one.)
    { dedupeKey: `${reviewTextReadyDedupeKey(loaded.gameId, ctx.payload.color, REVIEW_PROMPT_VERSION)}${w.plan.status === "READY" ? "" : `:${w.plan.status.toLowerCase()}`}` },
  );
  deps.events?.capture("review_text_generated", loaded.userRef, {
    status,
    ...(w.model && w.plan.source === "llm" ? { model: w.model.slice(0, 100) } : {}),
    ms: Math.max(0, Math.min(86_400_000, Math.round(info.ms))),
    costMicroUsd: Math.max(0, Math.round(w.costMicroUsd)),
    failedFields: Math.min(32, w.plan.failedFields),
    regenerated: info.regenerated,
    promptVersion: REVIEW_PROMPT_VERSION,
    // fix-r28: splits the review-text cost by membership.
    member_state: !loaded.entitled ? "free" : loaded.inTrial ? "trial" : "member",
  });
}

/** Items of a rendered answer that were dropped (unknown ids, refused connectives, repeats), for the job result. */
function droppedItemsOf(render: ReviewRender): number {
  const fields = [render.summary, render.coachLine, ...(render.bestDecision ? [render.bestDecision] : []), ...render.moments.values()];
  return fields.reduce((n, f) => n + f.problems.filter((p) => /^(?:unknown_claim|chess_in_say|unreadable|repeat|backstop):/.test(p)).length, 0);
}

/** The model name stored with the bank texts: they are P5's explainer texts, checked by the verifier. */
export const BANK_TEXT_MODEL = "template";

function bankTextsOf(loaded: LoadedReviewText, plan: PatchPlan, nowMs: number): { ref: string; text: MistakeTextV1 }[] {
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
      model: BANK_TEXT_MODEL,
      verifiedAt: new Date(nowMs).toISOString(),
    });
    out.push({ ref: m.ref, text });
  }
  return out;
}

/** One review-text model call (the job's `ask`, or the live check's). */
export type ReviewAsk = (messages: { role: "user" | "assistant"; content: string }[]) => Promise<JsonResult<ReviewTextV2>>;

/**
 * The model step of a review (shared by the job and `apps/web/scripts/coach/live-check.ts --review`): the first call,
 * its rendering, ONE regenerate only when the first answer gives no usable summary (or none at all), and the patch
 * plan. The regenerate's fields replace only the ones that did not render. No database, no telemetry.
 */
export async function modelReview(args: {
  ask: ReviewAsk;
  factsText: string;
  cats: ReviewCatalogues;
  scopes: Scopes;
  template: TemplateText;
  verify?: <T>(call: "first" | "regenerate", f: () => T) => Promise<T> | T;
  beforeRegenerate?: () => void;
  /** The member's ending sentence (`text/ending.ts`), added to a template summary that does not say how the game ended. */
  ending?: string | null;
}): Promise<{ plan: PatchPlan; calls: JsonResult<ReviewTextV2>[]; model: string | null; regenerated: boolean; remaining: FieldFailure[]; refused: string | null; render: ReviewRender | null }> {
  const verify = args.verify ?? (<T>(_call: "first" | "regenerate", f: () => T) => f());
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: args.factsText }];
  const calls: JsonResult<ReviewTextV2>[] = [];
  const first = await args.ask(messages);
  calls.push(first);
  let model: string | null = first.model;
  const server = serverReview(args.cats, args.template);
  if (first.outcome === "refusal") {
    // Round 7: the server's own text (verified claims), not the template.
    // (No model text: FALLBACK with source "template", the stored-row rule for text the model did not write.)
    const sr = withServer(null, server);
    withEndingClaim(sr.summary, args.cats);
    const plan: PatchPlan = { ...patchOf(sr, args.template), status: "FALLBACK", source: "template" };
    return { plan, calls, model, regenerated: false, remaining: failuresOf(sr, args.template), refused: first.refusalCategory ?? "content_filter", render: sr };
  }
  let regenerated = false;
  const firstValue = first.value;
  let render = firstValue ? await verify("first", () => renderReview(firstValue, args.cats)) : null;
  // Regenerate only when the answer could not be read at all (job 4793: a field that fails is filled by the server).
  if (!render) {
    const failed = render ? failuresOf(render, args.template) : [{ field: "answer", problems: [first.outcome, ...first.issues.slice(0, 3)] }];
    args.beforeRegenerate?.();
    regenerated = true;
    const retry = await args.ask([...messages, ...(first.raw ? [{ role: "assistant" as const, content: first.raw }] : []), { role: "user", content: regenerateMessage(failed) }]);
    calls.push(retry);
    if (retry.outcome === "ok" && retry.value) {
      const retryValue = retry.value;
      const second = await verify("regenerate", () => renderReview(retryValue, args.cats));
      render = render ? mergeRenders(render, second) : second;
      model = retry.model;
    }
  }
  const modelText = render !== null;
  render = withServer(render, server);
  withEndingClaim(render.summary, args.cats);
  const plan = modelText ? patchOf(render, args.template) : { ...patchOf(render, args.template), status: "FALLBACK" as const, source: "template" as const };
  if (args.ending) withEnding(plan, args.ending, args.scopes);
  const remaining = failuresOf(render, args.template);
  return { plan, calls, model, regenerated, remaining, refused: null, render };
}

const ENDING_WORDS_RE = /\b(?:resign\w*|abandon\w*|left\s+the\s+game|ran\s+out\s+of\s+time|on\s+time|flag\w*|checkmat\w*|mated|stalemate|draw\w*|repetition|agreement|aborted)\b/i;

/**
 * FIX-C round 6 (run 4: the review of a game won by the opponent's abandonment never said how it ended): a template
 * summary that does not say how the game ended gets the member's ending sentence (`text/ending.ts`), when it verifies
 * and there is room. (A rendered summary gets the ending claim itself: `withEndingClaim`.)
 */
export function withEnding(plan: PatchPlan, ending: string, scopes: Scopes): void {
  const summary = (plan.patch as { summary?: { t: string; v: boolean }[] }).summary;
  if (!summary || summary.some((x) => ENDING_WORDS_RE.test(x.t)) || summary.length >= L.summarySentences) return;
  if (!verifySentence(ending, scopes.game).ok) return;
  summary.push({ t: ending, v: true });
}

async function ask(
  ctx: Ctx,
  deps: ReviewTextDeps,
  llm: WorkerLlm,
  messages: { role: "user" | "assistant"; content: string }[],
  mockAnswer: ReviewTextV2,
  trace: LlmTrace | null = null,
): Promise<JsonResult<ReviewTextV2>> {
  const call = messages.length > 1 ? "regenerate" : "first";
  const startMs = trace?.nowMs() ?? 0;
  const traced = { name: `review-text-${call}`, startMs, system: REVIEW_SYSTEM_V2, messages, maxTokens: REVIEW_MAX_TOKENS, schemaName: REVIEW_SCHEMA_NAME };
  return ctx.telemetry
    .span("llm.parse", { kind: "REVIEW_TEXT", call }, () =>
      llm.completeJson({
        system: REVIEW_SYSTEM_V2,
        messages,
        schema: ReviewTextV2,
        schemaName: REVIEW_SCHEMA_NAME,
        maxTokens: REVIEW_MAX_TOKENS,
        signal: ctx.signal,
        mock: { answer: mockAnswer, fault: deps.mockFault ?? "normal" },
      }),
    )
    .then(
      (result) => {
        recordReviewCall(trace, { ...traced, settled: { result } });
        return result;
      },
      (error: unknown) => {
        recordReviewCall(trace, { ...traced, settled: { error } });
        throw error;
      },
    );
}

export function reviewTextHandler(deps: ReviewTextDeps): JobHandler<"REVIEW_TEXT"> {
  return {
    kind: "REVIEW_TEXT",
    // fix-r31: `review_text.job` is this job's transaction (§10.2, and the name the alerts read), so the runner opens
    // no `job.REVIEW_TEXT` around it (fix-r27 missed this handler; the other handlers with a span of their own say so).
    selfReports: ["span"],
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
        const gateTemplate = async (reason: "breaker" | "disabled" | "not_entitled" | "member_cap" | "server"): Promise<JobOutcome> => {
          if (reason === "breaker") ctx.telemetry.metric("count", "coach.breaker_tripped", 1, { source: "review_text" });
          if (reason === "not_entitled" || reason === "member_cap") {
            ctx.telemetry.metric("count", "worker.review_text.skipped", 1, { source: "run", reason });
          }
          // (Round 9 follow-up 3: the server's text asked for on purpose, llm:false, is COMPOSED when every sentence is a
          // verified claim; READY stays the model's. Clean-up item 1: so is the text of a worker whose model text is
          // switched off (REVIEW_LLM_TEXT off): the server's text by configuration, not a passing failure. The breaker,
          // a lapsed membership and the member's cap keep the gates' TEMPLATE.)
          const composed = reason === "server" || reason === "disabled";
          const w: WriteInput = { plan: serverPlan(loaded, color, template, composed ? "COMPOSED" : "TEMPLATE"), model: null, costMicroUsd: 0, bankTexts: [] };
          const gate = reason === "server" ? "disabled" : reason;
          logFallback({ status: w.plan.status, reasons: [GATE_REASON[gate]] }, "info");
          const row = await commit(ctx, loaded, w, { status: w.plan.status, reason: gate, fallbackReasons: [GATE_REASON[gate]] });
          // (Round 9 clean-up item 1: the model's READY text of this prompt version stays; nothing new to announce.)
          const outcome = row ? reviewTextOutcome(row, REVIEW_PROMPT_VERSION, w.plan.status) : null;
          if (outcome && !outcome.written) {
            ctx.log.info("review text not written", { reason: outcome.reason });
            return "done";
          }
          await announce(ctx, deps, loaded, w, { ms: ctx.clock.now() - started, regenerated: false });
          return "done";
        };
        if (tripped) return gateTemplate("breaker");
        if (!ctx.payload.llm) return gateTemplate("server");
        if (!deps.llmEnabled || !deps.llm) return gateTemplate("disabled");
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
        const cats = reviewCataloguesOf(input, template, scopes);
        const factsText = reviewFactsOf(input, cats);
        const mockAnswer = mockAnswerOf(cats, template);
        const llm = deps.llm;
        let cost = 0;
        let model: string | null = null;
        let regenerated = false;
        /** FIX-C D: the model calls of this attempt, and the fields still failing after them (for the fallback log). */
        const calls: JsonResult<ReviewTextV2>[] = [];
        let remaining: FieldFailure[] = [];
        // Langfuse (obs/langfuse.ts): null unless the keys are set. Recorded in memory, sent when the attempt ends.
        const trace =
          deps.tracing?.start(
            {
              name: "review-text",
              tags: ["review-text"],
              sessionId: `review-${loaded.gameRef}`,
              userId: loaded.userRef,
              flatten: true,
              input: { gameRef: loaded.gameRef, color },
              metadata: { job_id: String(ctx.job.id), attempt: ctx.job.attempts, prompt_version: REVIEW_PROMPT_VERSION },
            },
            llm.name,
          ) ?? null;

        try {
          const outcome = await modelReview({
            ask: async (messages) => {
              const r = await ask(ctx, deps, llm, messages, mockAnswer, trace);
              calls.push(r);
              cost += r.cost.microUsd;
              if (r.cost.source === "unknown") ctx.telemetry.captureException(new Error("coach.cost_unknown"), { kind: "REVIEW_TEXT", model: r.model });
              return r;
            },
            factsText,
            cats,
            scopes,
            template,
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
            // The fields that kept the template, by why (unknown_claim, chess_in_say, empty_field, too_long, backstop …).
            for (const f of remaining) for (const p of f.problems) fallbackReasons.push(problemCode(p));
            if (fallbackReasons.length === 0) fallbackReasons.push("unknown");
            logFallback({ status: plan.status, reasons: fallbackReasons, failed: remaining, calls, failedFields: plan.failedFields, regenerated }, "warn");
          }
          const droppedItems = outcome.render ? droppedItemsOf(outcome.render) : 0;
          if (plan.source === "llm") plan.mistakeTexts = verifiedMistakeTexts(loaded.mistakes, scopes);
          const bankTexts = plan.source === "llm" ? bankTextsOf(loaded, plan, ctx.clock.now()) : [];
          const w: WriteInput = { plan, model, costMicroUsd: cost, bankTexts };
          throwIfAborted(ctx.signal);
          const row = await commit(ctx, loaded, w, {
            status: plan.status,
            failedFields: plan.failedFields,
            regenerated,
            ...(droppedItems > 0 ? { droppedItems } : {}),
            ...(fallbackReasons.length ? { fallbackReasons: [...new Set(fallbackReasons)] } : {}),
          });
          cost = 0; // charged by the commit
          if (row) {
            const outcome = reviewTextOutcome(row, REVIEW_PROMPT_VERSION, plan.status);
            if (!outcome.written && (outcome.reason === "ready_kept" || outcome.reason === "text_kept")) ctx.log.info("review text not written", { reason: outcome.reason });
            else if (!outcome.written) ctx.log.warn("review text not written", { reason: outcome.reason });
          }
          await announce(ctx, deps, loaded, w, { ms: ctx.clock.now() - started, regenerated });
          void deps.tracing?.send(trace, {
            output: { status: plan.status, source: plan.source, failedFields: plan.failedFields },
            metadata: { status: plan.status, source: plan.source, regenerated, ...(fallbackReasons.length ? { fallback_reasons: [...new Set(fallbackReasons)].join(",").slice(0, 150) } : {}), ...(outcome.refused ? { refused: outcome.refused } : {}) },
            ...(plan.status === "READY" ? {} : { level: "WARNING" as const, statusMessage: `status: ${plan.status}` }),
          });
          return "done";
        } catch (error) {
          void deps.tracing?.send(trace, {
            metadata: { status: "RETRY", regenerated },
            level: "ERROR",
            statusMessage: error instanceof LlmError ? `upstream_${error.kind}` : error instanceof Error ? error.name : "error",
          });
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
      }, { transaction: true }),
    async onFailed({ ctx, failed, code }) {
      // Terminal (the last attempt): the templates as FALLBACK, so the review stops showing "writing…".
      if (!failed || failed.status !== "FAILED") return;
      const loaded = await load(ctx);
      if (!loaded?.content) return;
      const book = deps.book ? await deps.book.get().catch(() => null) : null;
      const template = templateText(loaded, ctx.payload.color, book ? (epd) => book.book.has(epd) : undefined);
      const w: WriteInput = { plan: serverPlan(loaded, ctx.payload.color, template, "FALLBACK"), model: null, costMicroUsd: 0, bankTexts: [] };
      // FIX-C D: the terminal fallback (the per-attempt `upstream_<kind>` lines above say what failed).
      ctx.log.warn("review text fallback", { ...fallbackLogFields({ gameId: ctx.payload.gameId, color: ctx.payload.color, status: "FALLBACK", reasons: ["job_failed"] }), code });
      await ctx.db.query(writeStatements(ctx, loaded, w)[0]!);
      await announce(ctx, deps, loaded, w, { ms: 0, regenerated: false });
    },
  };
}

export { LlmError };
