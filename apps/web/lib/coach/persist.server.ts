// The ask pipeline's SQL (phase-07 plan §7.4 steps 6–8, §9.2, D5, D19; data-model §5.8):
//
//   askPrestreamSql   ONE round trip before any model call (AP-46): the lazy sweep of the member's stale STREAMING
//                     rows (> 90 s → FAILED), the thread upsert, the USER row (ON CONFLICT on the partial unique
//                     (userId, clientId): idempotency), the COACH placeholder (STREAMING: one answer in flight per
//                     member through the partial unique on userId), and, read in the same snapshot, the thread tail
//                     for the prompt history, the answer of an earlier request with the same clientId, and a stored
//                     verified answer to the same chip (reuse). A placeholder that collides with another stream is a
//                     23505 → 409 `in_flight`.
//   retry*            CO-4: the coach row and its question (one read), then the claim back to STREAMING.
//   midStreamSql      every 3 sentences: the verified sentences so far, RETURNING "stopRequestedAt" (the Stop beacon).
//   stopProbeSql      before each tool round: the beacon (one PK read).
//   finalSql          one transaction at the end: the message, the thread's lastMessageAt, the usage and spend
//                     upserts (quota.server.ts chatChargeSql; tokens and cost always, the question only when counted).
//
// Every statement is scoped by "userId" = $viewer and uses an index (EXPLAIN-checked in
// test/integration/coach-query-budget.int.test.ts): the partial uniques coach_messages_streaming_key and
// coach_messages_user_client_key, coach_messages_threadId_createdAt_idx, the PKs and the referenceId uniques.
// Refs are generated here (Prisma's cuid() default runs in the client, not in SQL), in the wire `Ref` shape.
import { createHash } from "node:crypto";
import { classifyQuestion, isFollowUp } from "@repo/chess-analysis/coach/route";
import { newGameRef } from "@repo/db/games";
import { Prisma } from "@repo/db";
import { buildAnnotations, buildFallback, buildSentences, parseAnnotations, parseFallback, parseSentences } from "@repo/db/json";
import type { CoachSentence as Sentence } from "@repo/contracts/http/coach";
import type { AnnotationsV1, FallbackV1, SentencesV1 } from "@repo/db/json";
import type { GamesDb, SqlTransaction } from "@/lib/games/snapshot.server";
import { asDate, at, num } from "@/lib/train/db.server";
import { chatChargeSql, type ChargeTokens } from "./quota.server";

type Db = Pick<GamesDb, "$queryRaw">;

/** Round 10 (item 10): the retry claim's marker of a Stop beacon still on its way for the attempt it replaced. */
export const STOP_PENDING = "stop_pending";
/** How long after a claim that marker swallows a late beacon (a Stop the member presses later is a real one). */
export const STOP_PENDING_SEC = 5;

/** A STREAMING row older than this is a crashed stream (the lazy sweep; the worker's housekeeping is the backstop). */
export const STREAMING_STALE_SEC = 90;

/**
 * Coach round 11 (judge 11: a first request that failed in the browser left its answer STREAMING; three resends of its
 * clientId each waited and got 409 in_flight for about 2 minutes): the streaming instance renews a lease on its row every
 * LEASE_RENEW_MS ("latencyMs" = ms since the row was claimed, the stream's last sign of life; the final write overwrites
 * it with the answer's latency). A STREAMING row whose lease lapsed STREAM_LEASE_SEC ago is a dead stream: the resend of
 * its question takes it over (CO-4 on the same row), it never blocks a new question (swept to FAILED), CO-4 may claim it.
 */
export const STREAM_LEASE_SEC = 15;
export const LEASE_RENEW_MS = 3_000;

/** The lapsed-lease test on a coach_messages row alias at `now` (SQL; a stopped row is the Stop path's, not this one's). */
export function leaseLapsedSql(alias: string, now: Prisma.Sql): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`(${a}.status = 'STREAMING'::"CoachMessageStatus" AND ${a}."stopRequestedAt" IS NULL
    AND ${a}."createdAt" + COALESCE(${a}."latencyMs", 0) * interval '1 millisecond' < ${now} - interval '${Prisma.raw(String(STREAM_LEASE_SEC))} seconds')`;
}

/** The lease renewal of the instance streaming answer `coachMessageId` (claimed at `claimedAt`), `beatMs` after it. */
export function leaseRenewSql(coachMessageId: bigint, claimedAt: Date, beatMs: number): Prisma.Sql {
  return Prisma.sql`
    UPDATE coach_messages SET "latencyMs" = ${Math.max(1, Math.round(beatMs))}::int
     WHERE id = ${coachMessageId} AND status = 'STREAMING'::"CoachMessageStatus"
       AND "createdAt" <= ${at(claimedAt)} + interval '1 millisecond'
    RETURNING 1 AS ok`;
}

/** A STREAMING answer older than STREAMING_STALE_SEC is a dead stream (its instance died): CO-4 may claim it. */
export function isStaleStream(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() > STREAMING_STALE_SEC * 1000;
}
/** The prompt history read with the pre-stream statement (10 pairs). */
export const HISTORY_ROWS = 20;

export type MessageKindDb = "CHIP" | "TYPED" | "WHATIF" | "EXPLAIN";
export type ThreadKindDb = "GAME" | "GENERAL";
export type MessageStatusDb = "STREAMING" | "COMPLETE" | "FALLBACK" | "FAILED" | "ABORTED";

/** A new ref in the wire `Ref` shape (`^c[a-z0-9]{20,31}$`). */
export function newRef(): string {
  return newGameRef();
}

// ── CO-3 pre-stream (one statement) ───────────────────────────────────────────────────────────────────────────
export type AskInsert = {
  userId: bigint;
  clientId: string;
  now: Date;
  thread: { ref: string; kind: ThreadKindDb; subjectKey: string; gameId: bigint | null };
  userRef: string;
  coachRef: string;
  kind: MessageKindDb;
  chipKey: string | null;
  ply: number | null;
  fen: string | null;
  whatIfUci: string | null;
  question: string;
  promptVersion: number;
  /** Round 10 (item 1): an earlier answer older than this is never reused (the general thread: the newest game finished
   *  or analysed; absent: REUSE_WINDOW_SEC only). */
  reuseSince?: Date | null;
  /** Coach round 11 (judge 12): a profile-dependent general question is reused only from an answer with this key. */
  profileKey?: string | null;
};

/** Question types whose general answer reads the member's profile (weakness, plan, week). */
const PROFILE_TYPES: ReadonlySet<string> = new Set(["weakness", "study", "week_best"]);
const PROFILE_WORDS_RE = /\b(?:this week|today|last game)\b/i;

/**
 * Coach round 11 (judge 12: a reused answer was a day old): a general-thread question whose answer depends on the
 * member's profile (types weakness, study, week_best, or words "this week", "today", "last game").
 */
export function profileDependent(q: { question: string; chipKey: string | null }): boolean {
  return PROFILE_TYPES.has(classifyQuestion(q.question, { chipKey: q.chipKey })) || PROFILE_WORDS_RE.test(q.question);
}

/**
 * The key of the facts a profile-dependent answer was built from: the member's local calendar day and the general
 * input's profile parts (weakness profile and week plan, Mistake Bank due / mastered counts and theme, the finished and
 * analysed games). Stored on the answer (`failedRules` "ctx:…", no schema change); a reuse needs the same key, so a new
 * day, a new game, a changed profile or bank makes it a new question.
 */
export function profileReuseKey(day: string, facts: unknown): string {
  return `ctx:${createHash("sha256").update(JSON.stringify({ day, facts })).digest("hex").slice(0, 16)}`;
}

/** Round 10 (item 1): how long an identical question is answered from the earlier answer (24 h). */
export const REUSE_WINDOW_SEC = 24 * 3600;

/** The question as the reuse compares it: lower case, letters and digits only (as the SQL's regexp_replace). */
export function normalisedQuestion(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Whether a question may be answered from an earlier answer at all (a follow-up depends on the answer before it). */
export function reusable(i: Pick<AskInsert, "kind" | "chipKey" | "question" | "whatIfUci">): boolean {
  if (i.kind === "CHIP" && i.chipKey !== null) return true;
  if (i.kind === "WHATIF") return i.whatIfUci !== null;
  return i.kind === "TYPED" && !isFollowUp(i.question);
}

/** The oldest answer a reuse may take: 24 h back, or the thread's context moment when later. */
function reuseFloor(i: Pick<AskInsert, "now" | "reuseSince">): Date {
  const floor = i.now.getTime() - REUSE_WINDOW_SEC * 1000;
  return new Date(Math.max(floor, i.reuseSince ? i.reuseSince.getTime() + 1 : floor));
}

const jsonOrNull = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

export function askPrestreamSql(i: AskInsert): Prisma.Sql {
  const now = at(i.now);
  return Prisma.sql`
    WITH sweep AS (
      UPDATE coach_messages m SET status = 'FAILED'::"CoachMessageStatus"
       WHERE m."userId" = ${i.userId} AND m.status = 'STREAMING'::"CoachMessageStatus"
         AND (m."createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds' OR ${leaseLapsedSql("m", now)})
      RETURNING id
    ), stopped AS (
      -- Round 8: an answer the member stopped is over for the one-answer-at-a-time rule, whether or not its instance
      -- is still alive to see the beacon (a Vercel function never sees the page go away): ABORTED now; its own final
      -- write, if it comes, finds it no longer STREAMING.
      UPDATE coach_messages SET status = 'ABORTED'::"CoachMessageStatus"
       WHERE "userId" = ${i.userId} AND status = 'STREAMING'::"CoachMessageStatus" AND "stopRequestedAt" IS NOT NULL
      RETURNING id
    ), busy AS (
      SELECT b.id FROM coach_messages b
       WHERE b."userId" = ${i.userId} AND b.status = 'STREAMING'::"CoachMessageStatus" AND b."stopRequestedAt" IS NULL
         AND b."createdAt" >= ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds'
         AND NOT ${leaseLapsedSql("b", now)}
         AND b.id NOT IN (SELECT id FROM stopped)
       LIMIT 1
    ), prior AS (
      SELECT id, "referenceId", "threadId" FROM coach_messages
       WHERE "userId" = ${i.userId} AND "clientId" = ${i.clientId}::uuid AND "clientId" IS NOT NULL
    ), thread AS (
      INSERT INTO coach_threads ("referenceId", "userId", kind, "subjectKey", "gameId", "lastMessageAt", "createdAt")
      VALUES (${i.thread.ref}, ${i.userId}, ${i.thread.kind}::"CoachContextKind", ${i.thread.subjectKey}, ${i.thread.gameId}, ${now}, ${now})
      ON CONFLICT ("userId", kind, "subjectKey") DO UPDATE
        SET "lastMessageAt" = GREATEST(coach_threads."lastMessageAt", EXCLUDED."lastMessageAt")
      RETURNING id, "referenceId"
    ), q AS (
      INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind, "chipKey", ply, fen, "whatIfUci", text,
                                  status, "clientId", "promptVersion", "createdAt")
      SELECT ${i.userRef}, thread.id, ${i.userId}, 'USER'::"CoachRole", ${i.kind}::"CoachMessageKind", ${i.chipKey}, ${i.ply}::smallint,
             ${i.fen}, ${i.whatIfUci}, ${i.question}, 'COMPLETE'::"CoachMessageStatus", ${i.clientId}::uuid, ${i.promptVersion}::smallint, ${now}
        FROM thread
       WHERE NOT EXISTS (SELECT 1 FROM busy) AND NOT EXISTS (SELECT 1 FROM prior) AND (SELECT count(*) FROM sweep) >= 0
         AND (SELECT count(*) FROM stopped) >= 0
      ON CONFLICT ("userId", "clientId") WHERE "clientId" IS NOT NULL DO NOTHING
      RETURNING id, "referenceId"
    ), a AS (
      INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind, "chipKey", ply, fen, "whatIfUci",
                                  status, "questionId", "promptVersion", "createdAt")
      SELECT ${i.coachRef}, thread.id, ${i.userId}, 'COACH'::"CoachRole", ${i.kind}::"CoachMessageKind", ${i.chipKey}, ${i.ply}::smallint,
             ${i.fen}, ${i.whatIfUci}, 'STREAMING'::"CoachMessageStatus", q.id, ${i.promptVersion}::smallint, ${now} + interval '1 millisecond'
        FROM q, thread
      RETURNING id, "referenceId"
    ), hist AS (
      SELECT m.id, m.role::text AS role, m.status::text AS status, m.text, m.sentences, m.fallback, m."questionId",
             m.verified, m."promptVersion"
        FROM coach_messages m, thread
       WHERE m."threadId" = thread.id AND m.status IN ('COMPLETE'::"CoachMessageStatus", 'FALLBACK'::"CoachMessageStatus")
       ORDER BY m."createdAt" DESC, m.id DESC
       LIMIT ${HISTORY_ROWS}::int
    ), prior_answer AS (
      SELECT c."referenceId" AS ref, c.status::text AS status, c.sentences, c.fallback, c.annotations, c.verified, p."referenceId" AS "userRef",
             c."promptVersion", ${leaseLapsedSql("c", now)} AS lapsed
        FROM prior p JOIN coach_messages c ON c."threadId" = p."threadId" AND c."questionId" = p.id
       ORDER BY c.id DESC
       LIMIT 1
    ), reuse AS (
      -- Round 10 (item 1, run 9 #7: three identical "Why did I lose my last game?" on /coach were each regenerated and
      -- counted: "c.ply = NULL" never matched the general thread's NULL ply). The same question in the same thread
      -- context, answered COMPLETE and verified under this prompt version inside REUSE_WINDOW_SEC and after
      -- "reuseSince" (the general thread: no game finished or analysed since), is reused, labelled and not counted:
      --   a chip: the same chip; a typed question or a chip: the same words (case, spaces and punctuation aside) as
      --   an earlier typed or chip question; a board what-if: the same move.
      -- (Not a follow-up such as "and after that?": its answer depends on the answer before it.)
      SELECT c.sentences, c.annotations
        FROM coach_messages c JOIN coach_messages u ON u.id = c."questionId", thread
       WHERE ${reusable(i)}::boolean
         AND c."threadId" = thread.id AND c.role = 'COACH'::"CoachRole"
         AND (
           (${i.kind === "CHIP"}::boolean AND c.kind = 'CHIP'::"CoachMessageKind" AND c."chipKey" = ${i.chipKey})
           OR (${i.kind === "WHATIF"}::boolean AND c.kind = 'WHATIF'::"CoachMessageKind" AND c."whatIfUci" = ${i.whatIfUci})
           OR (${i.kind !== "WHATIF"}::boolean AND c.kind IN ('TYPED'::"CoachMessageKind", 'CHIP'::"CoachMessageKind")
               AND ${normalisedQuestion(i.question)} <> ''
               AND lower(regexp_replace(u.text, '[^[:alnum:]]+', '', 'g')) = ${normalisedQuestion(i.question)})
         )
         AND c.ply IS NOT DISTINCT FROM ${i.ply}::smallint AND c."promptVersion" = ${i.promptVersion}::smallint
         AND c.status = 'COMPLETE'::"CoachMessageStatus" AND c.verified
         AND c."createdAt" >= ${at(reuseFloor(i))}
         -- Coach round 11 (judge 12): a profile-dependent general answer only with the same day and profile facts.
         AND (${i.profileKey ?? null}::text IS NULL OR ${i.profileKey ?? null}::text = ANY(c."failedRules"))
       ORDER BY c."createdAt" DESC
       LIMIT 1
    )
    SELECT thread.id AS "threadId", thread."referenceId" AS "threadRef",
           q.id AS "userMessageId", q."referenceId" AS "userMessageRef",
           a.id AS "coachMessageId", a."referenceId" AS "coachMessageRef",
           EXISTS (SELECT 1 FROM busy) AS busy,
           (SELECT row_to_json(prior_answer) FROM prior_answer) AS prior,
           EXISTS (SELECT 1 FROM prior) AS "hasPrior",
           (SELECT COALESCE(json_agg(row_to_json(hist)), '[]'::json) FROM hist) AS history,
           (SELECT row_to_json(reuse) FROM reuse) AS reuse
      FROM thread LEFT JOIN q ON true LEFT JOIN a ON true`;
}

export type StoredAnswer = {
  ref: string;
  status: MessageStatusDb;
  sentences: Sentence[];
  fallback: FallbackV1 | null;
  annotations: AnnotationsV1 | null;
  verified: boolean;
  userRef: string;
  /** FIX-C: the prompt (and verifier) version the answer was verified under (0 when unknown). */
  promptVersion: number;
  /** Coach round 11 (judge 11): a STREAMING answer whose lease lapsed (its instance died): the resend takes it over. */
  lapsed?: boolean;
};

export type HistoryRow = {
  id: number;
  role: string;
  status: string;
  text: string | null;
  sentences: unknown;
  fallback: unknown;
  questionId: number | null;
  /** FIX-C: only a verified answer of the current prompt (and verifier) version is fed back as history. */
  verified?: boolean | null;
  promptVersion?: number | null;
};

export type PrestreamResult =
  | {
      kind: "new";
      threadId: bigint;
      threadRef: string;
      userMessageId: bigint;
      userMessageRef: string;
      coachMessageId: bigint;
      coachMessageRef: string;
      history: HistoryRow[];
      reuse: { sentences: Sentence[]; annotations: AnnotationsV1 | null } | null;
    }
  | { kind: "busy" }
  | { kind: "prior"; threadRef: string; answer: StoredAnswer | null };

type PrestreamRow = {
  threadId: unknown;
  threadRef: string;
  userMessageId: unknown;
  userMessageRef: string | null;
  coachMessageId: unknown;
  coachMessageRef: string | null;
  busy: boolean;
  prior: unknown;
  hasPrior: boolean;
  history: unknown;
  reuse: unknown;
};

const STATUSES: ReadonlySet<string> = new Set(["STREAMING", "COMPLETE", "FALLBACK", "FAILED", "ABORTED"]);

function storedAnswerOf(raw: unknown): StoredAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ref !== "string" || typeof r.status !== "string" || !STATUSES.has(r.status)) return null;
  return {
    ref: r.ref,
    status: r.status as MessageStatusDb,
    sentences: parseSentences(r.sentences)?.items ?? [],
    fallback: parseFallback(r.fallback),
    annotations: parseAnnotations(r.annotations),
    verified: r.verified === true,
    userRef: typeof r.userRef === "string" ? r.userRef : "",
    promptVersion: Number(r.promptVersion ?? 0) || 0,
    lapsed: r.lapsed === true,
  };
}

/**
 * FIX-C round 6 (the client's hedged retry, same clientId): the answer row of a question sent before, as the
 * pre-stream CTE reads it, polled while it is still STREAMING.
 */
export async function answerByClientId(db: Db, userId: bigint, clientId: string, now: Date = new Date()): Promise<StoredAnswer | null> {
  const rows = await db.$queryRaw<{ prior: unknown }[]>(Prisma.sql`
    SELECT row_to_json(x) AS prior FROM (
      SELECT c."referenceId" AS ref, c.status::text AS status, c.sentences, c.fallback, c.annotations, c.verified,
             p."referenceId" AS "userRef", c."promptVersion", ${leaseLapsedSql("c", at(now))} AS lapsed
        FROM coach_messages p JOIN coach_messages c ON c."questionId" = p.id
       WHERE p."userId" = ${userId} AND p."clientId" = ${clientId}::uuid
       ORDER BY c.id DESC LIMIT 1) x`);
  return storedAnswerOf(rows[0]?.prior ?? null);
}

export function prestreamResultOf(row: PrestreamRow): PrestreamResult {
  if (row.coachMessageId !== null && row.coachMessageId !== undefined && row.userMessageRef && row.coachMessageRef) {
    const reuseRaw = row.reuse as { sentences?: unknown; annotations?: unknown } | null;
    const reuseSentences = reuseRaw ? parseSentences(reuseRaw.sentences)?.items ?? [] : [];
    return {
      kind: "new",
      threadId: BigInt(num(row.threadId)),
      threadRef: row.threadRef,
      userMessageId: BigInt(num(row.userMessageId)),
      userMessageRef: row.userMessageRef,
      coachMessageId: BigInt(num(row.coachMessageId)),
      coachMessageRef: row.coachMessageRef,
      history: Array.isArray(row.history) ? (row.history as HistoryRow[]) : [],
      reuse: reuseRaw && reuseSentences.length > 0 && reuseSentences.every((s) => s.v) ? { sentences: reuseSentences, annotations: parseAnnotations(reuseRaw.annotations) } : null,
    };
  }
  if (row.hasPrior) return { kind: "prior", threadRef: row.threadRef, answer: storedAnswerOf(row.prior) };
  return { kind: "busy" };
}

/** Round 10 (item 11): the same question sent again this soon (a second POST with a new clientId) is the same question. */
export const TWIN_WINDOW_SEC = 10;

/**
 * Round 10 (item 11, run 9 finding 4: a second board what-if "What if h3?" with a new clientId 8 s after the first, both
 * counted): the clientId of the member's same question (same thread subject, kind, ply, chip / move / normalised
 * words) sent within TWIN_WINDOW_SEC whose answer is still STREAMING: the new POST waits for that answer and replays it
 * (not counted). (A finished one is reused by the pre-stream CTE.)
 */
export function twinStreamingSql(i: Pick<AskInsert, "userId" | "now" | "thread" | "kind" | "chipKey" | "ply" | "whatIfUci" | "question">): Prisma.Sql {
  return Prisma.sql`
    SELECT u."clientId"::text AS "clientId"
      FROM coach_messages u
      JOIN coach_threads t ON t.id = u."threadId"
      JOIN coach_messages c ON c."questionId" = u.id AND c.role = 'COACH'::"CoachRole"
     WHERE u."userId" = ${i.userId} AND u.role = 'USER'::"CoachRole" AND u."clientId" IS NOT NULL
       AND t.kind = ${i.thread.kind}::"CoachContextKind" AND t."subjectKey" = ${i.thread.subjectKey}
       AND u.kind = ${i.kind}::"CoachMessageKind" AND u.ply IS NOT DISTINCT FROM ${i.ply}::smallint
       AND u."createdAt" >= ${at(i.now)} - interval '${Prisma.raw(String(TWIN_WINDOW_SEC))} seconds'
       AND c.status = 'STREAMING'::"CoachMessageStatus" AND c."stopRequestedAt" IS NULL
       AND NOT ${leaseLapsedSql("c", at(i.now))}
       AND (CASE WHEN u.kind = 'WHATIF'::"CoachMessageKind" THEN u."whatIfUci" IS NOT DISTINCT FROM ${i.whatIfUci}
                 WHEN u.kind = 'CHIP'::"CoachMessageKind" THEN u."chipKey" IS NOT DISTINCT FROM ${i.chipKey}
                 ELSE lower(regexp_replace(u.text, '[^[:alnum:]]+', '', 'g')) = ${normalisedQuestion(i.question)} END)
     ORDER BY u."createdAt" DESC
     LIMIT 1`;
}

/**
 * A member's earlier question by `clientId` and its answer (read only; coach_messages_user_client_key, the thread PK).
 * CO-3 reads it when the member is at a fair-use cap: a resent POST of the question that reached the cap replays its
 * stored answer at no cost instead of a 429 (§7.5 "replayed at no cost").
 */
export function priorByClientIdSql(userId: bigint, clientId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT t."referenceId" AS "threadRef",
           (SELECT row_to_json(x) FROM (
              SELECT c."referenceId" AS ref, c.status::text AS status, c.sentences, c.fallback, c.annotations, c.verified,
                     p."referenceId" AS "userRef", c."promptVersion"
                FROM coach_messages c
               WHERE c."threadId" = p."threadId" AND c."questionId" = p.id
               ORDER BY c.id DESC
               LIMIT 1) x) AS prior
      FROM coach_messages p
      JOIN coach_threads t ON t.id = p."threadId"
     WHERE p."userId" = ${userId} AND p."clientId" = ${clientId}::uuid AND p."clientId" IS NOT NULL`;
}

export async function loadPriorByClientId(db: Db, userId: bigint, clientId: string): Promise<{ threadRef: string; answer: StoredAnswer | null } | null> {
  const rows = await db.$queryRaw<{ threadRef: string; prior: unknown }[]>(priorByClientIdSql(userId, clientId));
  const r = rows[0];
  return r ? { threadRef: r.threadRef, answer: storedAnswerOf(r.prior) } : null;
}

/** A Postgres unique violation (23505) of a raw statement, as Prisma reports it. */
export function isUniqueViolation(err: unknown, index?: string): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown; message?: unknown }; message?: unknown };
  const text = `${typeof e.message === "string" ? e.message : ""} ${typeof e.meta?.message === "string" ? e.meta.message : ""}`;
  const unique = e.code === "P2002" || e.meta?.code === "23505" || /\b23505\b|duplicate key value/.test(text);
  return unique && (!index || text.includes(index) || e.code === "P2002");
}

/**
 * A 23505 of coach_messages_streaming_key (one answer streaming per member). Postgres names the index in the error's
 * message, but Prisma sometimes reports only its detail, `Key ("userId")=(…) already exists.`: the index is the one
 * unique key of this table on "userId" alone, so that detail names it too. Without this a lost race answered 500, not
 * 409 in_flight (regression: streaming-key-detail-only; idempotency.int.test "two questions of one member at once").
 */
export function isStreamingKeyViolation(err: unknown): boolean {
  return isUniqueViolation(err, "coach_messages_streaming_key") || isUniqueViolation(err, 'Key ("userId")=(');
}

export async function runPrestream(db: Db, input: AskInsert): Promise<PrestreamResult> {
  const rows = await db.$queryRaw<PrestreamRow[]>(askPrestreamSql(input));
  const row = rows[0];
  if (!row) throw new Error("coach prestream returned no row");
  return prestreamResultOf(row);
}

/**
 * The prompt history from the tail rows (newest first): ≤ 10 pairs oldest → newest, each a USER question and the COACH
 * answer that points at it: the verified sentences of a COMPLETE, verified answer stored under the CURRENT prompt
 * version (FIX-C, staging run 3: a wrong answer fed back as context was copied word for word). Fallbacks (the engine
 * line, once written as "[engine line shown: …]", which a model then emitted as its answer), stopped, failed and
 * older-version answers are left out: the model only ever sees answers that pass today's verifier.
 */
/**
 * The prompt history (coach catalogue): for each earlier exchange, the question and the claim KEYS of the sentences
 * shown (`a.k` of the stored sentences), never their text. Only COMPLETE verified answers of the given prompt version
 * (older versions wrote prose and carry no keys); a fallback, a stopped or a failed turn is left out.
 */
export function historyPairsOf(rows: readonly HistoryRow[], promptVersion: number): { question: string; keys: string[] }[] {
  const users = new Map<number, string>();
  for (const r of rows) if (r.role === "USER" && r.text) users.set(Number(r.id), r.text);
  const pairs: { question: string; keys: string[] }[] = [];
  for (const r of [...rows].reverse()) {
    if (r.role !== "COACH" || r.questionId === null) continue;
    const question = users.get(Number(r.questionId));
    if (!question) continue;
    if (r.status !== "COMPLETE" || r.verified !== true || Number(r.promptVersion ?? 0) !== promptVersion) continue;
    const keys = (parseSentences(r.sentences)?.items ?? []).filter((s) => s.v).flatMap((s) => s.a?.k ?? []);
    if (keys.length > 0) pairs.push({ question, keys: [...new Set(keys)] });
  }
  return pairs.slice(-10);
}

/**
 * Round 10 (item 4): the sentences of the thread's last two shown answers (COMPLETE or stopped with text, any prompt
 * version), oldest first: what the member has just read, so the composer does not say it again.
 */
export function recentAnswerTexts(rows: readonly HistoryRow[], n = 2): string[] {
  const out: string[][] = [];
  for (const r of rows) {
    if (out.length >= n) break;
    if (r.role !== "COACH" || r.status !== "COMPLETE") continue;
    const texts = (parseSentences(r.sentences)?.items ?? []).filter((x) => x.v).map((x) => x.t);
    if (texts.length > 0) out.push(texts);
  }
  return out.reverse().flat();
}

// ── CO-4 retry ────────────────────────────────────────────────────────────────────────────────────────────────
export type RetryTarget = {
  coachMessageId: bigint;
  coachMessageRef: string;
  status: MessageStatusDb;
  /** When the answer row was (last) claimed: a STREAMING row older than STREAMING_STALE_SEC is a dead stream. */
  createdAt: Date;
  /** Coach round 11 (judge 11): a STREAMING answer whose lease lapsed (a dead stream: CO-4 may claim it). */
  lapsed: boolean;
  /**
   * Round 10 (item 10, run 9 #22: Stop after the first sentence, then Try again cost 2 questions): the attempt being
   * retried was stopped (ABORTED) after it had shown a chess claim, so it was counted: its retry is not counted again.
   */
  counted: boolean;
  /** Round 11 (judge 13): the prompt version the answer was written under (null: unknown). */
  promptVersion: number | null;
  threadId: bigint;
  threadRef: string;
  threadKind: ThreadKindDb;
  subjectKey: string;
  /** The thread's prompt history (newest first) without the retried exchange. */
  history: HistoryRow[];
  question: {
    id: bigint;
    ref: string;
    kind: MessageKindDb;
    chipKey: string | null;
    ply: number | null;
    text: string;
    whatIfUci: string | null;
  } | null;
};

/**
 * The viewer's coach row by ref with its thread, its question and the thread's prompt history without the retried
 * exchange (one statement; referenceId unique, PKs, coach_messages_threadId_createdAt_idx).
 */
export function retryTargetSql(userId: bigint, ref: string, now: Date = new Date()): Prisma.Sql {
  return Prisma.sql`
    SELECT c.id AS "coachMessageId", c."referenceId" AS "coachMessageRef",
           -- (Round 8: a stream the member stopped is over, whether or not its instance saw the beacon.)
           CASE WHEN c.status = 'STREAMING'::"CoachMessageStatus" AND c."stopRequestedAt" IS NOT NULL THEN 'ABORTED' ELSE c.status::text END AS status,
           c."createdAt", c.status::text AS "rawStatus", c.sentences AS "prevSentences", c."promptVersion",
           ${leaseLapsedSql("c", at(now))} AS lapsed,
           t.id AS "threadId", t."referenceId" AS "threadRef", t.kind::text AS "threadKind", t."subjectKey",
           q.id AS "qId", q."referenceId" AS "qRef", q.kind::text AS "qKind", q."chipKey" AS "qChipKey", q.ply AS "qPly",
           q.text AS "qText", q."whatIfUci" AS "qWhatIfUci",
           (SELECT COALESCE(json_agg(row_to_json(h)), '[]'::json) FROM (
              SELECT m.id, m.role::text AS role, m.status::text AS status, m.text, m.sentences, m.fallback, m."questionId",
                     m.verified, m."promptVersion"
                FROM coach_messages m
               WHERE m."threadId" = t.id
                 AND m.status IN ('COMPLETE'::"CoachMessageStatus", 'FALLBACK'::"CoachMessageStatus")
                 AND m.id <> c.id AND m.id IS DISTINCT FROM q.id
               ORDER BY m."createdAt" DESC, m.id DESC
               LIMIT ${HISTORY_ROWS}::int) h) AS history
      FROM coach_messages c
      JOIN coach_threads t ON t.id = c."threadId"
      LEFT JOIN coach_messages q ON q.id = c."questionId" AND q."userId" = c."userId"
     WHERE c."referenceId" = ${ref} AND c."userId" = ${userId} AND c.role = 'COACH'::"CoachRole"`;
}

type RetryRow = {
  coachMessageId: unknown;
  coachMessageRef: string;
  status: string;
  createdAt: Date | string;
  rawStatus?: string;
  prevSentences?: unknown;
  promptVersion?: unknown;
  lapsed?: unknown;
  threadId: unknown;
  threadRef: string;
  threadKind: string;
  subjectKey: string;
  qId: unknown;
  qRef: string | null;
  qKind: string | null;
  qChipKey: string | null;
  qPly: unknown;
  qText: string | null;
  qWhatIfUci: string | null;
  history: unknown;
};

/** A stored answer that showed a chess claim (a key outside `meta.*`): what makes a stopped answer counted. */
export function substantive(sentences: readonly Sentence[]): boolean {
  return sentences.some((x) => x.v && ((x as Sentence & { a?: { k?: string[] } }).a?.k ?? []).some((k) => !k.startsWith("meta.")));
}

export async function loadRetryTarget(db: Db, userId: bigint, ref: string, now: Date = new Date()): Promise<RetryTarget | null> {
  const rows = await db.$queryRaw<RetryRow[]>(retryTargetSql(userId, ref, now));
  const r = rows[0];
  if (!r) return null;
  return {
    coachMessageId: BigInt(num(r.coachMessageId)),
    coachMessageRef: r.coachMessageRef,
    status: (STATUSES.has(r.status) ? r.status : "FAILED") as MessageStatusDb,
    createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt),
    lapsed: r.lapsed === true,
    counted: r.rawStatus === "ABORTED" && substantive(parseSentences(r.prevSentences ?? null)?.items ?? []),
    promptVersion: r.promptVersion === null || r.promptVersion === undefined ? null : num(r.promptVersion),
    threadId: BigInt(num(r.threadId)),
    threadRef: r.threadRef,
    threadKind: r.threadKind === "GENERAL" ? "GENERAL" : "GAME",
    subjectKey: r.subjectKey,
    history: Array.isArray(r.history) ? (r.history as HistoryRow[]) : [],
    question:
      r.qId !== null && r.qId !== undefined && r.qRef && r.qText !== null
        ? {
            id: BigInt(num(r.qId)),
            ref: r.qRef,
            kind: (r.qKind ?? "TYPED") as MessageKindDb,
            chipKey: r.qChipKey,
            ply: r.qPly === null || r.qPly === undefined ? null : num(r.qPly),
            text: r.qText,
            whatIfUci: r.qWhatIfUci,
          }
        : null,
  };
}

/**
 * The claim of a retry (one statement, before any model call): the member's other stale streams swept, then the
 * answer back to STREAMING with its content cleared, only while it is FAILED / FALLBACK / ABORTED or a dead stream
 * (STREAMING for longer than STREAMING_STALE_SEC: its instance died, §7.4 lazy sweep). The target is kept out of the
 * sweep because one statement must not update a row twice, and the claim's own WHERE accepts it (the sweep CTE's
 * update is not visible to the claim CTE). The exchange moves to the
 * end of the thread (question at now − 1 ms, answer at now) so the 90-second staleness clock starts again and the
 * history stays in pairs. 0 rows: it changed meanwhile (the caller re-reads); a 23505 on the streaming key: 409.
 */
export function retryClaimSql(input: { userId: bigint; coachMessageId: bigint; questionId: bigint | null; now: Date; promptVersion: number }): Prisma.Sql {
  const now = at(input.now);
  return Prisma.sql`
    WITH sweep AS (
      UPDATE coach_messages m SET status = 'FAILED'::"CoachMessageStatus"
       WHERE m."userId" = ${input.userId} AND m.status = 'STREAMING'::"CoachMessageStatus" AND m.id <> ${input.coachMessageId}
         AND (m."createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds' OR ${leaseLapsedSql("m", now)})
      RETURNING id
    ), claim AS (
      UPDATE coach_messages
         SET status = 'STREAMING'::"CoachMessageStatus", "stopRequestedAt" = NULL, sentences = NULL, fallback = NULL,
             annotations = NULL, verified = false, regenerated = false, "firstSentenceMs" = NULL, "latencyMs" = NULL,
             -- Round 10 (item 10, run 9 #13: Stop in the engine phase, Try again 0.03 s later → an empty "stopped"
             -- answer): an attempt ABORTED by the page going away whose Stop beacon has not arrived yet; that beacon,
             -- when it lands, belongs to the old attempt and must not stop this one (threads.server.ts requestStop).
             "failedRules" = CASE WHEN status = 'ABORTED'::"CoachMessageStatus" AND "stopRequestedAt" IS NULL
                                  THEN ARRAY['${Prisma.raw(STOP_PENDING)}']::text[] ELSE '{}'::text[] END,
             "promptVersion" = ${input.promptVersion}::smallint, "createdAt" = ${now}
       WHERE id = ${input.coachMessageId} AND "userId" = ${input.userId}
         AND (status IN ('FAILED'::"CoachMessageStatus", 'FALLBACK'::"CoachMessageStatus", 'ABORTED'::"CoachMessageStatus")
              OR (status = 'STREAMING'::"CoachMessageStatus" AND "stopRequestedAt" IS NOT NULL)
              OR (status = 'STREAMING'::"CoachMessageStatus"
                  AND "createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds')
              OR ${leaseLapsedSql("coach_messages", now)})
         AND (SELECT count(*) FROM sweep) >= 0
      RETURNING id, "threadId"
    ), question AS (
      UPDATE coach_messages SET "createdAt" = ${now} - interval '1 millisecond'
       WHERE id = ${input.questionId} AND "userId" = ${input.userId} AND EXISTS (SELECT 1 FROM claim)
      RETURNING id
    ), thread AS (
      UPDATE coach_threads SET "lastMessageAt" = ${now}
       WHERE id = (SELECT "threadId" FROM claim) AND "userId" = ${input.userId}
      RETURNING id
    )
    SELECT (SELECT count(*) FROM claim)::int AS claimed, (SELECT count(*) FROM question)::int AS moved,
           (SELECT count(*) FROM thread)::int AS touched`;
}

// ── Mid-stream (D19) ──────────────────────────────────────────────────────────────────────────────────────────
export function midStreamSql(coachMessageId: bigint, sentences: readonly Sentence[], claimedAt?: Date): Prisma.Sql {
  return Prisma.sql`
    UPDATE coach_messages SET sentences = ${JSON.stringify(buildSentences(sentences))}::jsonb
     WHERE id = ${coachMessageId} AND status = 'STREAMING'::"CoachMessageStatus"${claimedAt ? Prisma.sql` AND "createdAt" <= ${at(claimedAt)} + interval '1 millisecond'` : Prisma.empty}
    RETURNING "stopRequestedAt", "createdAt"`;
}

export function stopProbeSql(coachMessageId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT "stopRequestedAt", "createdAt" FROM coach_messages WHERE id = ${coachMessageId}`;
}

/**
 * True when a Stop beacon has been recorded for the answer, or (round 10, item 10) when the row has been claimed again
 * by a Try again since this instance's own claim at claimedAt (a retry 0.03 s after a Stop): this attempt is over.
 */
export async function stopRequested(db: Db, sql: Prisma.Sql, claimedAt?: Date): Promise<boolean> {
  const rows = await db.$queryRaw<{ stopRequestedAt: unknown; createdAt?: unknown }[]>(sql);
  // (With a claim time, no row back means the row is no longer this attempt's STREAMING row.)
  if (claimedAt && rows.length === 0) return true;
  return rows.some((r) => asDate(r.stopRequestedAt) !== null || superseded(asDate(r.createdAt ?? null), claimedAt));
}

/** The row's claim time is later than this instance's own claim (CO-3 stores now + 1 ms): another attempt owns it. */
export function superseded(rowCreatedAt: Date | null, claimedAt: Date | undefined): boolean {
  return !!claimedAt && !!rowCreatedAt && rowCreatedAt.getTime() > claimedAt.getTime() + 1;
}

// ── The end-of-stream transaction ──────────────────────────────────────────────────────────────────────────────
export type FinalRecord = {
  userId: bigint;
  coachMessageId: bigint;
  threadId: bigint;
  now: Date;
  status: Exclude<MessageStatusDb, "STREAMING">;
  sentences: readonly Sentence[];
  verified: boolean;
  fallback: Omit<FallbackV1, "v"> | null;
  annotations: Omit<AnnotationsV1, "v"> | null;
  /** "stored", "template", the served OpenRouter model, or "mock". */
  model: string | null;
  tokens: ChargeTokens;
  costMicroUsd: number;
  latencyMs: number;
  firstSentenceMs: number | null;
  toolRounds: number;
  regenerated: boolean;
  failedRules: readonly string[];
  promptVersion: number;
  /** The member's local day (coach_usage_days) and whether the question counts (D5). */
  day: string;
  counted: boolean;
  /** Round 10 (item 10): when this attempt claimed the row (the request's now); absent: unconditional (tests). */
  claimedAt?: Date;
};

const clampInt = (n: number) => Math.max(0, Math.min(2_147_483_647, Math.round(n)));

export function finalSql(r: FinalRecord): Prisma.Sql[] {
  const sentences: SentencesV1 | null = r.sentences.length > 0 ? buildSentences(r.sentences) : null;
  const fallback = r.fallback ? buildFallback(r.fallback) : null;
  const annotations = r.annotations ? buildAnnotations(r.annotations) : null;
  // Round 10 (item 10): the row is still this attempt's (a Try again re-claims it with a later "createdAt"; CO-3 stores
  // now + 1 ms): an older instance that finishes late never overwrites the retry's answer nor counts its question.
  const current = r.claimedAt ? Prisma.sql`"createdAt" <= ${at(r.claimedAt)} + interval '1 millisecond'` : Prisma.sql`true`;
  return [
    Prisma.sql`
      UPDATE coach_messages
         SET status = ${r.status}::"CoachMessageStatus", sentences = ${jsonOrNull(sentences)}::jsonb, verified = ${r.verified},
             fallback = ${jsonOrNull(fallback)}::jsonb, annotations = ${jsonOrNull(annotations)}::jsonb,
             model = ${r.model === null ? null : r.model.slice(0, 100)}, "inputTokens" = ${clampInt(r.tokens.inputTokens)}::int,
             "outputTokens" = ${clampInt(r.tokens.outputTokens)}::int, "cacheRead" = ${clampInt(r.tokens.cacheReadTokens)}::int,
             "cacheWrite" = ${clampInt(r.tokens.cacheWriteTokens)}::int, "costMicroUsd" = ${clampInt(r.costMicroUsd)}::int,
             "latencyMs" = ${clampInt(r.latencyMs)}::int, "firstSentenceMs" = ${r.firstSentenceMs === null ? null : clampInt(r.firstSentenceMs)}::int,
             "toolRounds" = ${clampInt(r.toolRounds)}::smallint, regenerated = ${r.regenerated},
             "failedRules" = ${[...new Set(r.failedRules)]}::text[], "promptVersion" = ${r.promptVersion}::smallint
       WHERE id = ${r.coachMessageId} AND "userId" = ${r.userId} AND ${current}
      RETURNING id`,
    Prisma.sql`UPDATE coach_threads SET "lastMessageAt" = GREATEST("lastMessageAt", ${at(r.now)}) WHERE id = ${r.threadId} RETURNING id`,
    // (An attempt a Try again took over is charged its tokens and cost, never the question: the retry answers it.)
    ...chatChargeSql({ userId: r.userId, day: r.day, now: r.now, counted: r.counted, tokens: r.tokens, costMicroUsd: r.costMicroUsd, countedIf: r.counted ? Prisma.sql`EXISTS (SELECT 1 FROM coach_messages WHERE id = ${r.coachMessageId} AND ${current})` : undefined }),
  ];
}

export async function persistFinal(tx: SqlTransaction, record: FinalRecord): Promise<void> {
  await tx(finalSql(record));
}

// ── opening_lookup (general threads) ──────────────────────────────────────────────────────────────────────────
/** `openings` by name words (3,641 rows; parameterised; `%`/`_` in the query are literal). */
export function openingLookupSql(query: string): Prisma.Sql {
  const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return Prisma.sql`
    SELECT eco, name, pgn FROM openings
     WHERE "isActive" AND name ILIKE ${like}
     ORDER BY "moveCount" ASC, name ASC
     LIMIT 3`;
}

// ── General facts: the bank (P5's tables) ─────────────────────────────────────────────────────────────────────
/** Due and mastered BANK cards and the theme with the most bank items (training_cards_userId_deck_due_idx, PK). */
export function bankStatsSql(userId: bigint, now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*) FILTER (WHERE c.due <= ${at(now)} AND (c."suspendedUntil" IS NULL OR c."suspendedUntil" <= ${at(now)}))::int AS due,
           count(*) FILTER (WHERE c.mastery >= 5)::int AS mastered,
           (SELECT t.theme FROM theme_mastery t WHERE t."userId" = ${userId} AND t."bankCount" > 0
             ORDER BY t."bankCount" DESC, t.theme ASC LIMIT 1) AS "topTheme",
           count(*)::int AS total
      FROM training_cards c
     WHERE c."userId" = ${userId} AND c.deck = 'BANK'`;
}

export async function loadBankStats(db: Db, userId: bigint, now: Date): Promise<{ due: number; mastered: number; topTheme: string | null } | null> {
  const rows = await db.$queryRaw<{ due: unknown; mastered: unknown; topTheme: string | null; total: unknown }[]>(bankStatsSql(userId, now));
  const r = rows[0];
  if (!r || num(r.total) === 0) return null;
  return { due: num(r.due), mastered: num(r.mastered), topTheme: r.topTheme };
}
