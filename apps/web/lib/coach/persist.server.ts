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
import { isFollowUp } from "@repo/chess-analysis/coach/route";
import { newGameRef } from "@repo/db/games";
import { Prisma } from "@repo/db";
import { buildAnnotations, buildFallback, buildSentences, parseAnnotations, parseFallback, parseSentences } from "@repo/db/json";
import type { CoachSentence as Sentence } from "@repo/contracts/http/coach";
import type { AnnotationsV1, FallbackV1, SentencesV1 } from "@repo/db/json";
import type { GamesDb, SqlTransaction } from "@/lib/games/snapshot.server";
import { asDate, at, num } from "@/lib/train/db.server";
import { chatChargeSql, type ChargeTokens } from "./quota.server";

type Db = Pick<GamesDb, "$queryRaw">;

/** A STREAMING row older than this is a crashed stream (the lazy sweep; the worker's housekeeping is the backstop). */
export const STREAMING_STALE_SEC = 90;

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
};

const jsonOrNull = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

export function askPrestreamSql(i: AskInsert): Prisma.Sql {
  const now = at(i.now);
  return Prisma.sql`
    WITH sweep AS (
      UPDATE coach_messages SET status = 'FAILED'::"CoachMessageStatus"
       WHERE "userId" = ${i.userId} AND status = 'STREAMING'::"CoachMessageStatus"
         AND "createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds'
      RETURNING id
    ), stopped AS (
      -- Round 8: an answer the member stopped is over for the one-answer-at-a-time rule, whether or not its instance
      -- is still alive to see the beacon (a Vercel function never sees the page go away): ABORTED now; its own final
      -- write, if it comes, finds it no longer STREAMING.
      UPDATE coach_messages SET status = 'ABORTED'::"CoachMessageStatus"
       WHERE "userId" = ${i.userId} AND status = 'STREAMING'::"CoachMessageStatus" AND "stopRequestedAt" IS NOT NULL
      RETURNING id
    ), busy AS (
      SELECT id FROM coach_messages
       WHERE "userId" = ${i.userId} AND status = 'STREAMING'::"CoachMessageStatus" AND "stopRequestedAt" IS NULL
         AND "createdAt" >= ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds'
         AND id NOT IN (SELECT id FROM stopped)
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
             c."promptVersion"
        FROM prior p JOIN coach_messages c ON c."threadId" = p."threadId" AND c."questionId" = p.id
       ORDER BY c.id DESC
       LIMIT 1
    ), reuse AS (
      -- A chip: the same chip at the same ply, or (FIX-C round 6, run 4 Q20) a typed question with the chip's own
      -- words (case, spaces and punctuation aside), answered and verified under this prompt version.
      SELECT c.sentences, c.annotations
        FROM coach_messages c JOIN coach_messages u ON u.id = c."questionId", thread
       -- Round 8 (run 6 #6: the same typed question at the same ply was answered and counted again): a TYPED question
       -- with the same words as an earlier one at this ply is reused too.
       -- (Not a follow-up such as "and after that?": its answer depends on the answer before it.)
       WHERE ${(i.kind === "CHIP" && i.chipKey !== null) || (i.kind === "TYPED" && !isFollowUp(i.question))}::boolean
         AND c."threadId" = thread.id AND c.role = 'COACH'::"CoachRole"
         AND (
           (${i.kind === "CHIP"}::boolean AND c.kind = 'CHIP'::"CoachMessageKind" AND c."chipKey" = ${i.chipKey})
           OR (c.kind = 'TYPED'::"CoachMessageKind"
               AND lower(regexp_replace(u.text, '[^[:alnum:]]+', '', 'g')) = lower(regexp_replace(${i.question}, '[^[:alnum:]]+', '', 'g')))
         )
         AND c.ply = ${i.ply}::smallint AND c."promptVersion" = ${i.promptVersion}::smallint
         AND c.status = 'COMPLETE'::"CoachMessageStatus" AND c.verified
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
  };
}

/**
 * FIX-C round 6 (the client's hedged retry, same clientId): the answer row of a question sent before, as the
 * pre-stream CTE reads it, polled while it is still STREAMING.
 */
export async function answerByClientId(db: Db, userId: bigint, clientId: string): Promise<StoredAnswer | null> {
  const rows = await db.$queryRaw<{ prior: unknown }[]>(Prisma.sql`
    SELECT row_to_json(x) AS prior FROM (
      SELECT c."referenceId" AS ref, c.status::text AS status, c.sentences, c.fallback, c.annotations, c.verified,
             p."referenceId" AS "userRef", c."promptVersion"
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

// ── CO-4 retry ────────────────────────────────────────────────────────────────────────────────────────────────
export type RetryTarget = {
  coachMessageId: bigint;
  coachMessageRef: string;
  status: MessageStatusDb;
  /** When the answer row was (last) claimed: a STREAMING row older than STREAMING_STALE_SEC is a dead stream. */
  createdAt: Date;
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
export function retryTargetSql(userId: bigint, ref: string): Prisma.Sql {
  return Prisma.sql`
    SELECT c.id AS "coachMessageId", c."referenceId" AS "coachMessageRef",
           -- (Round 8: a stream the member stopped is over, whether or not its instance saw the beacon.)
           CASE WHEN c.status = 'STREAMING'::"CoachMessageStatus" AND c."stopRequestedAt" IS NOT NULL THEN 'ABORTED' ELSE c.status::text END AS status,
           c."createdAt",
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

export async function loadRetryTarget(db: Db, userId: bigint, ref: string): Promise<RetryTarget | null> {
  const rows = await db.$queryRaw<RetryRow[]>(retryTargetSql(userId, ref));
  const r = rows[0];
  if (!r) return null;
  return {
    coachMessageId: BigInt(num(r.coachMessageId)),
    coachMessageRef: r.coachMessageRef,
    status: (STATUSES.has(r.status) ? r.status : "FAILED") as MessageStatusDb,
    createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt),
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
      UPDATE coach_messages SET status = 'FAILED'::"CoachMessageStatus"
       WHERE "userId" = ${input.userId} AND status = 'STREAMING'::"CoachMessageStatus" AND id <> ${input.coachMessageId}
         AND "createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds'
      RETURNING id
    ), claim AS (
      UPDATE coach_messages
         SET status = 'STREAMING'::"CoachMessageStatus", "stopRequestedAt" = NULL, sentences = NULL, fallback = NULL,
             annotations = NULL, verified = false, regenerated = false, "failedRules" = '{}', "firstSentenceMs" = NULL,
             "promptVersion" = ${input.promptVersion}::smallint, "createdAt" = ${now}
       WHERE id = ${input.coachMessageId} AND "userId" = ${input.userId}
         AND (status IN ('FAILED'::"CoachMessageStatus", 'FALLBACK'::"CoachMessageStatus", 'ABORTED'::"CoachMessageStatus")
              OR (status = 'STREAMING'::"CoachMessageStatus" AND "stopRequestedAt" IS NOT NULL)
              OR (status = 'STREAMING'::"CoachMessageStatus"
                  AND "createdAt" < ${now} - interval '${Prisma.raw(String(STREAMING_STALE_SEC))} seconds'))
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
export function midStreamSql(coachMessageId: bigint, sentences: readonly Sentence[]): Prisma.Sql {
  return Prisma.sql`
    UPDATE coach_messages SET sentences = ${JSON.stringify(buildSentences(sentences))}::jsonb
     WHERE id = ${coachMessageId} AND status = 'STREAMING'::"CoachMessageStatus"
    RETURNING "stopRequestedAt"`;
}

export function stopProbeSql(coachMessageId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT "stopRequestedAt" FROM coach_messages WHERE id = ${coachMessageId}`;
}

/** True when a Stop beacon has been recorded for the answer. */
export async function stopRequested(db: Db, sql: Prisma.Sql): Promise<boolean> {
  const rows = await db.$queryRaw<{ stopRequestedAt: unknown }[]>(sql);
  return rows.some((r) => asDate(r.stopRequestedAt) !== null);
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
};

const clampInt = (n: number) => Math.max(0, Math.min(2_147_483_647, Math.round(n)));

export function finalSql(r: FinalRecord): Prisma.Sql[] {
  const sentences: SentencesV1 | null = r.sentences.length > 0 ? buildSentences(r.sentences) : null;
  const fallback = r.fallback ? buildFallback(r.fallback) : null;
  const annotations = r.annotations ? buildAnnotations(r.annotations) : null;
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
       WHERE id = ${r.coachMessageId} AND "userId" = ${r.userId}
      RETURNING id`,
    Prisma.sql`UPDATE coach_threads SET "lastMessageAt" = GREATEST("lastMessageAt", ${at(r.now)}) WHERE id = ${r.threadId} RETURNING id`,
    ...chatChargeSql({ userId: r.userId, day: r.day, now: r.now, counted: r.counted, tokens: r.tokens, costMicroUsd: r.costMicroUsd }),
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
