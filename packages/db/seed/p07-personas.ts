// Phase 7 persona writer (phase-07 plan 6.6; testing X4): puts one P7 state (./p07-persona-states.ts) on a pool user
// or S, exactly. Called by apps/web/scripts/dev/personas.ts on every reset (`clearP07State`, or `writeP07Persona` for a
// P7 persona, after P1's billing UPDATE, P3's game clear and P4/P5's clears). Shared e2e letters A–R are refused, the
// user-count tripwire applies, and the persona tool has already checked the target host (dev endpoint or local).
//
// A reset:
//   1. removes the user's P7 rows, then writes P3's design GAME (G-01, vs tal_fan_77) with P3's seed builders,
//      replacing any earlier copy (so its review text is P3's template again), and clears its walkthrough progress;
//   2. reads the game back from Postgres (games, game_players, game_analyses, player_reviews) as the coach's
//      CoachGameInput, the same columns the coach and REVIEW_TEXT read;
//   3. in one transaction: removes every P7 row of the user again (coach threads with their messages, the fair-use
//      meter, REVIEW_TEXT jobs; step 1 already removed them once, before the game was replaced), sets users."timeZone",
//      writes the meter's rows (local days), and for coach-member the review text through @repo/db/review-text
//      (`writeReviewText`, READY) and the thread.
// coach-member's sentences are verified here with the P7 verifier (@repo/chess-analysis/verify) against the stored
// analysis: a Sentence is written `v:true` only because it passed, and a sentence that fails stops the reset (the
// persona text is data; it must stay true to the game). The thread's fallback drafts must fail, and their failed
// rules are what the row stores. JSON columns go through the M7 builders (@repo/db/json), so a persona row is a row
// the coach could have written.
import { createHash } from "node:crypto";
import type { PrismaClient } from "#generated";
import { Prisma } from "#generated";
import type { Color } from "@repo/chess-analysis/codec";
import { engineLine, engineLineMoves } from "@repo/chess-analysis/coach/engine-line";
import { buildGameScope, buildVerifyScope, replayOf, type CoachGameInput } from "@repo/chess-analysis/coach/facts";
import { splitSentences } from "@repo/chess-analysis/text/sentences";
import { verifySentence, type VerifyScope } from "@repo/chess-analysis/verify/index";
import { buildAnnotations, buildFallback, buildSentences, type AnnotationsV1, type FallbackV1, type SentencesV1 } from "../src/json/coach";
import { parseLines, parseReviewContent, parseReviewProgress, type ReviewContentV1 } from "../src/json/review";
import type { SqlClient } from "../src/live/types";
import { writeReviewText, type ReviewTextPatch } from "../src/review-text";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { seededRef, type SeedFixture } from "./builders";
import {
  COACH_MEMBER_REVIEW_TEXT,
  COACH_MEMBER_THREAD,
  getP07PersonaState,
  localDay,
  P07_PERSONA_MODEL,
  P07_REVIEW_PROMPT_VERSION,
  P07_REVIEW_TEXT_COST_MICRO_USD,
  P07_THREAD_PROMPT_VERSION,
  personaTimeZone,
  usageRows,
  type P07PersonaName,
  type P07ReviewText,
  type P07ThreadPair,
  type P07UsageRow,
} from "./p07-persona-states";
import { gameFixture, loadContext } from "./review";
import { checkTripwire, SeedGuardError } from "./target";
import { resetReviewProgress, SHARED_LETTER_EMAIL, writeFixtures } from "./writer";

type Tx = Prisma.TransactionClient;
const TX_TIMEOUT_MS = 60_000;
const HOUR_MS = 3_600_000;

export interface P07WriteOptions {
  now?: Date;
  log?: (line: string) => void;
}

export interface P07ClearReport {
  threads: number;
  messages: number;
  usageDays: number;
  reviewTextJobs: number;
  /** coach_review_text_days rows (the background review-text budget, P7 FIX-3) */
  reviewTextDays: number;
}

export interface P07PersonaReport {
  persona: P07PersonaName;
  timeZone: string;
  cleared: P07ClearReport;
  /** key → game ref (GAME), for specs that open the review or the coach. */
  refs: Record<string, string>;
  textStatus: "TEMPLATE" | "READY";
  /** Verified sentences written (review text Sentences + thread answer sentences). */
  verifiedSentences: number;
  threadRef: string | null;
  messages: number;
  usage: P07UsageRow[];
}

/** A persona sentence that does not pass the verifier (the reset stops: the text must be true to the game). */
export class P07TextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "P07TextError";
  }
}

function refuseShared(email: string): void {
  if (SHARED_LETTER_EMAIL.test(email)) {
    throw new SeedGuardError(`refusing: ${email} is a shared e2e user; personas run on pool users or S`);
  }
}

/** A UUID (v4 layout) derived from a key: the persona's client ids are the same on every reset. */
export function p07Uuid(key: string): string {
  const h = createHash("sha256").update(`p7-persona:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const tsSql = (d: Date) => d.toISOString().replace("Z", "");

// ── The game as the coach reads it ──────────────────────────────────────────────────────────────────────────────

/** The stored columns of one member side of an analysed game (the coach's and REVIEW_TEXT's read). */
export interface CoachGameRow {
  gameId: bigint;
  ref: string;
  startingFen: string;
  startPly: number;
  moves: string;
  endMethod: string | null;
  timeClass: string | null;
  ecoCode: string | null;
  openingName: string | null;
  color: Color;
  result: string | null;
  ratingBefore: number | null;
  evals: number[] | null;
  best: number[] | null;
  judgements: number[] | null;
  lines: unknown;
  middlegamePly: number | null;
  endgamePly: number | null;
  content: unknown;
  progress: unknown;
}

const RESULTS: Record<string, CoachGameInput["result"]> = { WIN: "win", LOSS: "loss", DRAW: "draw" };

/** CoachGameInput from the stored columns (no names, D15). Throws when the side has no review document. */
export function coachGameInputOf(row: CoachGameRow): { input: CoachGameInput; content: ReviewContentV1 } {
  const content = parseReviewContent(row.content);
  if (!content) throw new P07TextError(`game ${row.ref}: no review document for ${row.color}`);
  const progress = parseReviewProgress(row.progress);
  const input: CoachGameInput = {
    startFen: row.startingFen,
    startPly: row.startPly,
    moves: row.moves.split(" ").filter(Boolean),
    evals: row.evals ?? [],
    best: row.best ?? [],
    judgements: row.judgements ?? [],
    lines: parseLines(row.lines),
    userColor: row.color,
    result: row.result ? (RESULTS[row.result] ?? null) : null,
    endMethod: row.endMethod,
    timeClass: row.timeClass,
    opening: row.ecoCode || row.openingName ? { eco: row.ecoCode, name: row.openingName } : null,
    userRating: row.ratingBefore,
    moments: content.moments.map((m) => ({ ply: m.ply })),
    bestPly: content.bestPly,
    planChips: progress && Object.keys(progress.planChips).length > 0 ? progress.planChips : null,
    division: { middlegamePly: row.middlegamePly, endgamePly: row.endgamePly },
  };
  return { input, content };
}

/** The same row from a seed fixture before it is written (unit tests of the pure parts). */
export function coachGameRowOfFixture(f: SeedFixture, userId: bigint): CoachGameRow {
  const player = f.players.find((p) => p.userId === userId);
  const review = player && f.reviews.find((r) => r.color === player.color);
  if (!player || !review || !f.analysis) throw new Error(`fixture ${f.key}: user ${userId} has no analysed side`);
  return {
    gameId: 0n,
    ref: f.game.ref,
    startingFen: f.game.startingFen,
    startPly: f.game.startPly,
    moves: f.game.moves,
    endMethod: f.game.endMethod,
    timeClass: f.game.timeClass,
    ecoCode: f.game.ecoCode,
    openingName: f.game.openingName,
    color: player.color,
    result: player.result,
    ratingBefore: player.ratingBefore,
    evals: f.analysis.evals,
    best: f.analysis.best,
    judgements: f.analysis.judgements,
    lines: f.analysis.lines,
    middlegamePly: f.analysis.middlegamePly,
    endgamePly: f.analysis.endgamePly,
    content: review.content,
    progress: null,
  };
}

/** Reads one member side of an analysed game from Postgres (null when the game, the side or the analysis is missing). */
export async function loadCoachGameRow(db: SqlClient, gameRef: string, userId: bigint): Promise<CoachGameRow | null> {
  const rows = await db.$queryRaw<CoachGameRow[]>(Prisma.sql`
    SELECT g.id AS "gameId", g."referenceId" AS ref, g."startingFen", g."startPly"::int AS "startPly", g.moves,
           g."endMethod"::text AS "endMethod", g."timeClass"::text AS "timeClass", g."ecoCode", g."openingName",
           gp.color::text AS color, gp.result::text AS result, gp."ratingBefore"::int AS "ratingBefore",
           a.evals::int[] AS evals, a.best::int[] AS best, a.judgements::int[] AS judgements, a.lines,
           a."middlegamePly"::int AS "middlegamePly", a."endgamePly"::int AS "endgamePly", pr.content, pr.progress
      FROM games g
      JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${userId}
      JOIN game_analyses a ON a."gameId" = g.id
      JOIN player_reviews pr ON pr."gameId" = g.id AND pr.color = gp.color
     WHERE g."referenceId" = ${gameRef}`);
  return rows[0] ?? null;
}

// ── Verified text ───────────────────────────────────────────────────────────────────────────────────────────────

/** The per-moment scope (`moments[].why`, `ask`, `plan`: plan 8.8 step 5, P7-A's rule). */
export function momentScope(input: CoachGameInput, ply: number): VerifyScope {
  return buildVerifyScope(input, { ply, question: { kind: "typed", text: "" } });
}

function verifyAll(label: string, text: string, scope: VerifyScope): number {
  const sentences = splitSentences(text);
  if (sentences.length === 0) throw new P07TextError(`${label}: empty text`);
  for (const s of sentences) {
    const r = verifySentence(s, scope);
    if (!r.ok) {
      const why = r.failures.map((f) => `${f.rule} '${f.token}': ${f.reason}`).join("; ");
      throw new P07TextError(`${label}: "${s}" fails the verifier (${why})`);
    }
  }
  return sentences.length;
}

/**
 * The review-text patch of a persona, every sentence verified against the stored analysis: summary, coachLine and
 * bestDecision with the whole-game scope, each moment's why, ask and plan chips at the moment's ply. Moments the
 * stored document does not have are refused (the facts are the game's). Returns the patch (Sentences `v:true`).
 */
export function verifiedReviewPatch(input: CoachGameInput, content: ReviewContentV1, text: P07ReviewText): { patch: ReviewTextPatch; sentences: number } {
  const game = buildGameScope(input);
  let n = 0;
  const summary = text.summary.map((t, i) => {
    n += verifyAll(`summary[${i}]`, t, game);
    return { t, v: true };
  });
  n += verifyAll("coachLine", text.coachLine, game);
  n += verifyAll("bestDecision", text.bestDecision, game);
  const stored = new Set(content.moments.map((m) => m.ply));
  const moments = text.moments.map((m) => {
    if (!stored.has(m.ply)) throw new P07TextError(`moment ${m.ply} is not a key moment of the stored review`);
    const scope = momentScope(input, m.ply);
    verifyAll(`moments[${m.ply}].ask`, m.ask, scope);
    for (const [k, v] of Object.entries(m.plan)) verifyAll(`moments[${m.ply}].plan.${k}`, v, scope);
    const why = m.why.map((t, i) => {
      n += verifyAll(`moments[${m.ply}].why[${i}]`, t, scope);
      return { t, v: true };
    });
    return { ply: m.ply, ask: m.ask, why, plan: { ...m.plan } };
  });
  return {
    patch: { summary, coachLine: { t: text.coachLine, v: true }, bestDecision: text.bestDecision, moments },
    sentences: n,
  };
}

/** One coach_messages row of the thread (ids and the thread id are filled by the writer). */
export interface P07MessageRow {
  referenceId: string;
  role: "USER" | "COACH";
  kind: "CHIP" | "TYPED";
  chipKey: string | null;
  ply: number;
  fen: string;
  text: string | null;
  sentences: SentencesV1 | null;
  verified: boolean;
  status: "COMPLETE" | "FALLBACK";
  fallback: FallbackV1 | null;
  annotations: AnnotationsV1 | null;
  clientId: string | null;
  promptVersion: number | null;
  toolRounds: number | null;
  regenerated: boolean;
  failedRules: string[];
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  costMicroUsd: number | null;
  latencyMs: number | null;
  firstSentenceMs: number | null;
  createdAt: Date;
}

/** The fallback's second line for `unverified` (plan 4.2.8). */
export const UNVERIFIED_FALLBACK_TEXT = "Its explanation didn’t pass our checks, so we’re showing the engine instead.";

/**
 * The whole stored fallback text, as CO-3 writes it (apps/web/lib/coach/copy.ts `fallbackText` with a line): the
 * engine's best line first, then the reason. lib/coach/copy.test.ts checks the two stay the same.
 */
export function unverifiedFallbackText(line: Parameters<typeof engineLineMoves>[0] & { evalText: string }): string {
  return `I’m not certain about this one. Here is the engine’s best line instead: ${engineLineMoves(line)} (${line.evalText}). ${UNVERIFIED_FALLBACK_TEXT}`.slice(0, 300);
}

/**
 * The thread's rows in order (USER, COACH per pair): the COMPLETE answer's sentences pass the verifier at the asked
 * ply (stored `v:true` with its "Show on board" arrow and line), the FALLBACK answer's drafts must each fail (their
 * rules become `failedRules`) and it stores the engine's best line from the stored analysis.
 */
export function threadRows(input: CoachGameInput, pairs: readonly P07ThreadPair[], now: Date, memberRef: string): { rows: P07MessageRow[]; sentences: number } {
  const replay = replayOf(input);
  const rows: P07MessageRow[] = [];
  let n = 0;
  pairs.forEach((p, i) => {
    const fen = replay.fens[p.ply];
    if (!fen) throw new P07TextError(`thread pair ${i}: ply ${p.ply} is outside the game`);
    const asked = new Date(now.getTime() - p.hoursAgo * HOUR_MS);
    const answered = new Date(asked.getTime() + p.usage.latencyMs);
    const scope = buildVerifyScope(input, { ply: p.ply, question: { kind: p.kind === "CHIP" ? "chip" : "typed", text: p.question } });
    const common = { kind: p.kind, chipKey: p.chipKey, ply: p.ply, fen, toolRounds: null } as const;
    rows.push({
      ...common,
      referenceId: seededRef(`p7-thread:${i}:user`, memberRef),
      role: "USER",
      text: p.question,
      sentences: null,
      verified: false,
      status: "COMPLETE",
      fallback: null,
      annotations: null,
      clientId: p07Uuid(`${memberRef}:${i}`),
      promptVersion: null,
      regenerated: false,
      failedRules: [],
      model: null,
      inputTokens: null,
      outputTokens: null,
      cacheRead: null,
      cacheWrite: null,
      costMicroUsd: null,
      latencyMs: null,
      firstSentenceMs: null,
      createdAt: asked,
    });
    const usage = {
      inputTokens: p.usage.inputTokens,
      outputTokens: p.usage.outputTokens,
      cacheRead: p.usage.cacheRead,
      cacheWrite: p.usage.cacheWrite,
      costMicroUsd: p.usage.costMicroUsd,
      latencyMs: p.usage.latencyMs,
      firstSentenceMs: p.usage.firstSentenceMs,
    };
    const coach = {
      ...common,
      ...usage,
      referenceId: seededRef(`p7-thread:${i}:coach`, memberRef),
      role: "COACH" as const,
      text: null,
      clientId: null,
      promptVersion: P07_THREAD_PROMPT_VERSION,
      toolRounds: 0,
      model: P07_PERSONA_MODEL,
      createdAt: answered,
    };
    if (p.answer.status === "COMPLETE") {
      const items = p.answer.sentences.map((t, k) => {
        verifyAll(`thread[${i}].sentence[${k}]`, t, scope);
        // FIX-3 S2: the moves the verifier checked travel with the stored sentence (the client's "Checked" chips).
        const r = verifySentence(t, scope);
        return { t, v: true, c: r.ok ? r.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) : [] };
      });
      n += items.length;
      const pv = input.lines?.[String(p.ply)]?.pv.split(" ").filter(Boolean) ?? [];
      const line = engineLine(fen, pv, input.evals[p.ply] ?? 0);
      rows.push({
        ...coach,
        sentences: buildSentences(items),
        verified: true,
        status: "COMPLETE",
        fallback: null,
        annotations: buildAnnotations({
          arrows: [{ from: p.answer.arrow.from, to: p.answer.arrow.to, tone: "pv-1" }],
          squares: [],
          line: line ? { fen: line.fen, san: line.san, uci: line.uci } : null,
        }),
        regenerated: false,
        failedRules: [],
      });
    } else {
      const failed = new Set<string>();
      p.answer.drafts.forEach((draft, d) => {
        const rules = draft.flatMap((s) => {
          const r = verifySentence(s, scope);
          return r.ok ? [] : r.failures.map((f) => f.rule);
        });
        if (rules.length === 0) throw new P07TextError(`thread[${i}].draft[${d}] passes the verifier; a fallback needs failing drafts`);
        for (const rule of rules) failed.add(rule);
      });
      const pv = input.lines?.[String(p.ply)]?.pv.split(" ").filter(Boolean) ?? [];
      const line = engineLine(fen, pv, input.evals[p.ply] ?? 0);
      if (!line) throw new P07TextError(`thread[${i}]: no stored engine line at ply ${p.ply}`);
      rows.push({
        ...coach,
        sentences: null,
        verified: false,
        status: "FALLBACK",
        fallback: buildFallback({ reason: "unverified", text: unverifiedFallbackText(line), engineLine: line }),
        annotations: null,
        regenerated: true,
        failedRules: [...failed].sort(),
      });
    }
  });
  return { rows, sentences: n };
}

/** The meter rows the thread produced: per local day, the counted answers (COMPLETE) and every answer's usage. */
export function threadUsageRows(pairs: readonly P07ThreadPair[], now: Date, timeZone: string, bgCostMicroUsd: number): P07UsageRow[] {
  const byDay = new Map<string, P07UsageRow>();
  pairs.forEach((p, i) => {
    const day = localDay(new Date(now.getTime() - p.hoursAgo * HOUR_MS), timeZone);
    const row = byDay.get(day) ?? { day, questions: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, chatCostMicroUsd: 0, bgCostMicroUsd: 0 };
    row.questions += p.answer.status === "COMPLETE" ? 1 : 0;
    row.inputTokens += p.usage.inputTokens;
    row.outputTokens += p.usage.outputTokens;
    row.cacheReadTokens += p.usage.cacheRead;
    row.cacheWriteTokens += p.usage.cacheWrite;
    row.chatCostMicroUsd += p.usage.costMicroUsd;
    if (i === 0) row.bgCostMicroUsd += bgCostMicroUsd;
    byDay.set(day, row);
  });
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

// ── Clear ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function lockUser(tx: Tx, email: string): Promise<{ id: bigint; ref: string }> {
  const rows = await tx.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`
    SELECT id, "referenceId" AS ref FROM users WHERE email = ${email} FOR UPDATE`);
  if (!rows[0]) throw new SeedGuardError(`no users row for ${email}; provision the pool first`);
  return rows[0];
}

async function clearInTx(tx: Tx, userId: bigint): Promise<P07ClearReport> {
  const [counts] = await tx.$queryRaw<{ threads: number; messages: number }[]>(Prisma.sql`
    SELECT (SELECT count(*)::int FROM coach_threads WHERE "userId" = ${userId}) AS threads,
           (SELECT count(*)::int FROM coach_messages WHERE "userId" = ${userId}) AS messages`);
  await tx.$executeRaw(Prisma.sql`DELETE FROM coach_threads WHERE "userId" = ${userId}`);
  const usageDays = await tx.$executeRaw(Prisma.sql`DELETE FROM coach_usage_days WHERE "userId" = ${userId}`);
  // Round 9 clean-up (item 1): the background review-text budget too. A persona reset is exact: a pool user that the
  // day's earlier runs took to the per-day cap (15 texts) got the server's COMPOSED text instead of the model's
  // (the final batch queues the model only under the cap), and review-llm-text.spec read that as a lost READY.
  // (P12 FIX-2 needed the same: review-llm-text.spec red in a full regression once the day's 15 texts were spent.)
  const reviewTextDays = await tx.$executeRaw(Prisma.sql`DELETE FROM coach_review_text_days WHERE "userId" = ${userId}`);
  // Queued or finished REVIEW_TEXT rows of this user's sides (by the job's user, or a game the user plays).
  const reviewTextJobs = await tx.$executeRaw(Prisma.sql`
    DELETE FROM jobs j
     WHERE j.kind = 'REVIEW_TEXT'
       AND (j."userId" = ${userId} OR j."gameId" IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = ${userId}))`);
  return { threads: counts?.threads ?? 0, messages: counts?.messages ?? 0, usageDays, reviewTextJobs, reviewTextDays };
}

/** Removes every P7 row of the user (every reset of a non-P7 persona). Refuses the shared letters. */
export async function clearP07State(db: PrismaClient, email: string, opts: { log?: (line: string) => void } = {}): Promise<P07ClearReport> {
  refuseShared(email);
  await checkTripwire(db, MAX_TARGET_USERS);
  const cleared = await db.$transaction(async (tx) => clearInTx(tx, (await lockUser(tx, email)).id), { timeout: TX_TIMEOUT_MS });
  opts.log?.(`[personas] p7 cleared: ${cleared.threads} thread(s), ${cleared.usageDays} usage day(s), ${cleared.reviewTextJobs} REVIEW_TEXT job(s), ${cleared.reviewTextDays} review-text budget day(s)`);
  return cleared;
}

// ── Write ───────────────────────────────────────────────────────────────────────────────────────────────────────

async function insertUsage(tx: Tx, userId: bigint, rows: readonly P07UsageRow[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO coach_usage_days ("userId", day, questions, "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens",
                                  "chatCostMicroUsd", "bgCostMicroUsd")
    SELECT ${userId}, x.day, x.questions, x."inputTokens", x."outputTokens", x."cacheReadTokens", x."cacheWriteTokens",
           x."chatCostMicroUsd", x."bgCostMicroUsd"
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(day date, questions smallint, "inputTokens" int, "outputTokens" int,
             "cacheReadTokens" int, "cacheWriteTokens" int, "chatCostMicroUsd" int, "bgCostMicroUsd" int)`);
}

async function insertThread(tx: Tx, user: { id: bigint; ref: string }, game: { id: bigint; ref: string }, rows: readonly P07MessageRow[]): Promise<string> {
  const threadRef = seededRef("p7-thread:GAME", user.ref);
  const first = rows[0]!.createdAt;
  const last = rows[rows.length - 1]!.createdAt;
  const [thread] = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    INSERT INTO coach_threads ("referenceId", "userId", kind, "subjectKey", "gameId", "lastMessageAt", "createdAt")
    VALUES (${threadRef}, ${user.id}, 'GAME', ${game.ref}, ${game.id}, ${tsSql(last)}::timestamp, ${tsSql(first)}::timestamp)
    RETURNING id`);
  let questionId: bigint | null = null;
  for (const r of rows) {
    const inserted: { id: bigint }[] = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind, "chipKey", ply, fen, text, sentences, verified,
                                  status, fallback, annotations, "clientId", "questionId", "promptVersion", "toolRounds", regenerated,
                                  "failedRules", model, "inputTokens", "outputTokens", "cacheRead", "cacheWrite", "costMicroUsd",
                                  "latencyMs", "firstSentenceMs", "createdAt")
      VALUES (${r.referenceId}, ${thread!.id}, ${user.id}, ${r.role}::"CoachRole", ${r.kind}::"CoachMessageKind", ${r.chipKey}, ${r.ply}::smallint,
              ${r.fen}, ${r.text}, ${r.sentences ? JSON.stringify(r.sentences) : null}::jsonb, ${r.verified},
              ${r.status}::"CoachMessageStatus", ${r.fallback ? JSON.stringify(r.fallback) : null}::jsonb,
              ${r.annotations ? JSON.stringify(r.annotations) : null}::jsonb, ${r.clientId}::uuid,
              ${r.role === "COACH" ? questionId : null}::bigint, ${r.promptVersion}::smallint, ${r.toolRounds}::smallint, ${r.regenerated},
              ${r.failedRules}::text[], ${r.model}, ${r.inputTokens}::int, ${r.outputTokens}::int, ${r.cacheRead}::int, ${r.cacheWrite}::int,
              ${r.costMicroUsd}::int, ${r.latencyMs}::int, ${r.firstSentenceMs}::int, ${tsSql(r.createdAt)}::timestamp)
      RETURNING id`);
    if (r.role === "USER") questionId = inserted[0]!.id;
  }
  return threadRef;
}

/** Puts `personaName` on the user (pool user or S), exactly. */
export async function writeP07Persona(db: PrismaClient, email: string, personaName: string, opts: P07WriteOptions = {}): Promise<P07PersonaReport> {
  refuseShared(email);
  const state = getP07PersonaState(personaName);
  const now = opts.now ?? new Date();
  await checkTripwire(db, MAX_TARGET_USERS);

  // 1. The user's P7 rows go first (replacing the game below would cascade the game thread away uncounted), then the
  //    G-01 game (P3's builders; deterministic ref per member), always replaced: P3's template text again.
  const pre = await db.$transaction(async (tx) => clearInTx(tx, (await lockUser(tx, email)).id), { timeout: TX_TIMEOUT_MS });
  const ctx = await loadContext(db, email, true, opts.log);
  const fixture = gameFixture(ctx);
  await writeFixtures(db, [fixture]);
  await resetReviewProgress(db, [fixture.game.ref]);

  // 2. The game as stored.
  const row = await loadCoachGameRow(db, fixture.game.ref, ctx.member.id);
  if (!row) throw new Error(`${state.name}: the G-01 game ${fixture.game.ref} was not written for ${ctx.member.ref}`);
  const { input, content } = coachGameInputOf(row);
  const timeZone = personaTimeZone(state, now);

  const text = state.text === "llm" ? verifiedReviewPatch(input, content, COACH_MEMBER_REVIEW_TEXT) : null;
  const thread = state.thread ? threadRows(input, COACH_MEMBER_THREAD, now, ctx.member.ref) : null;
  const usage =
    state.usage.kind === "thread"
      ? threadUsageRows(COACH_MEMBER_THREAD, now, timeZone, text ? P07_REVIEW_TEXT_COST_MICRO_USD : 0)
      : usageRows(state, now, timeZone);

  // 3. One transaction: the user's P7 rows, exactly.
  const report = await db.$transaction(
    async (tx) => {
      const user = await lockUser(tx, email);
      const again = await clearInTx(tx, user.id);
      const cleared: P07ClearReport = {
        threads: pre.threads + again.threads,
        messages: pre.messages + again.messages,
        usageDays: pre.usageDays + again.usageDays,
        reviewTextJobs: pre.reviewTextJobs + again.reviewTextJobs,
        reviewTextDays: pre.reviewTextDays + again.reviewTextDays,
      };
      await tx.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = ${timeZone}, "updatedAt" = now() WHERE id = ${user.id}`);
      await insertUsage(tx, user.id, usage);
      if (text) {
        const outcome = await writeReviewText(tx, {
          gameId: row.gameId,
          color: row.color,
          promptVersion: P07_REVIEW_PROMPT_VERSION,
          model: P07_PERSONA_MODEL,
          source: "llm",
          textStatus: "READY",
          patch: text.patch,
          at: now,
        });
        if (!outcome.written) throw new Error(`${state.name}: review text not written (${outcome.reason})`);
      }
      const threadRef = thread ? await insertThread(tx, user, { id: row.gameId, ref: row.ref }, thread.rows) : null;
      return { cleared, threadRef };
    },
    { timeout: TX_TIMEOUT_MS },
  );

  opts.log?.(
    `[personas] p7 ${state.name}: G-01 /review/${fixture.game.ref} (${text ? "READY, verified LLM text" : "TEMPLATE"}), ` +
      `${thread ? `${thread.rows.length} message(s)` : "no thread"}, ${usage.length} usage day(s) in ${timeZone}`,
  );
  return {
    persona: state.name,
    timeZone,
    cleared: report.cleared,
    refs: { GAME: fixture.game.ref },
    textStatus: text ? "READY" : "TEMPLATE",
    verifiedSentences: (text?.sentences ?? 0) + (thread?.sentences ?? 0),
    threadRef: report.threadRef,
    messages: thread?.rows.length ?? 0,
    usage,
  };
}
