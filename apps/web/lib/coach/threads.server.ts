// Coach threads and messages (phase-07 plan §6.3, §7.2 CO-2, CO-5, CO-7, CO-9, §11.1): the reads of a member's own
// thread pages and messages, the thumbs, and the Stop beacon. Every statement is scoped by `"userId" = $viewer` in
// SQL (never by comparing ids from the payload), so another member's ref is a 404 exactly like an unknown one, and
// BigInt ids never leave the server: cursors carry the message's `createdAt` and ref.
//
// History shows every message that is not STREAMING (complete, fallback, failed and aborted answers alike, so a
// question never loses the answer it got and a stopped answer can offer Retry); an answer still streaming belongs to
// the tab that asked it. Items run oldest → newest within a page; older pages come from `nextCursor`.
import type { CoachMessageView, CoachThreadPage } from "@repo/contracts/http/coach";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import { parseAnnotations, parseFallback, parseSentences } from "@repo/db/json";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { asDate, at, num } from "@/lib/train/db.server";
import { STOP_PENDING, STOP_PENDING_SEC } from "./persist.server";
import { PROMPT_VERSION } from "./prompts/system-v1";

type Db = Pick<GamesDb, "$queryRaw">;

/** The message columns every view read selects (aliased `m`). */
export const MESSAGE_COLUMNS = Prisma.sql`
  m."referenceId" AS ref, m.role::text AS role, m.kind::text AS kind, m.status::text AS status, m.ply, m.text,
  m.sentences, m.verified, m.fallback, m.annotations, m.rating, m."createdAt", m."promptVersion", m."questionId"`;

export type MessageRow = {
  ref: string;
  role: string;
  kind: string;
  status: string;
  ply: unknown;
  text: string | null;
  sentences: unknown;
  verified: boolean;
  fallback: unknown;
  annotations: unknown;
  rating: unknown;
  createdAt: unknown;
  /** Round 11 (judge 13): the prompt version the answer was written under and the question it answers. */
  promptVersion?: unknown;
  questionId?: unknown;
};

const RETRYABLE_STATUSES = new Set(["FALLBACK", "FAILED", "ABORTED"]);

/**
 * Round 11 (judge finding 13: an old fallback's "Try again" from an earlier build was still offered): CO-4 answers a
 * fallback, failed or stopped answer again only when it was written under this PROMPT_VERSION and still has its
 * question. Anything else is not offered (the view says `retryable: false`) and CO-4 refuses it (409 not_retryable).
 */
export function isRetryable(row: Pick<MessageRow, "role" | "status" | "promptVersion" | "questionId">): boolean {
  if (row.role !== "COACH" || !RETRYABLE_STATUSES.has(row.status)) return false;
  if (row.questionId === null || row.questionId === undefined) return false;
  return row.promptVersion !== null && row.promptVersion !== undefined && num(row.promptVersion) === PROMPT_VERSION;
}

const KINDS = new Set(["chip", "typed", "whatif", "explain"]);
const STATUSES = new Set(["streaming", "complete", "fallback", "failed", "aborted"]);

/** One stored row → the wire view (lowercase enums, `v`-less JSON, ISO instant). */
export function messageViewOf(row: MessageRow): CoachMessageView {
  const kind = row.kind.toLowerCase();
  const status = row.status.toLowerCase();
  const fallback = parseFallback(row.fallback);
  const annotations = parseAnnotations(row.annotations);
  const rating = row.rating === null || row.rating === undefined ? null : num(row.rating);
  return {
    ref: row.ref,
    role: row.role === "USER" ? "user" : "coach",
    kind: (KINDS.has(kind) ? kind : "typed") as CoachMessageView["kind"],
    status: (STATUSES.has(status) ? status : "failed") as CoachMessageView["status"],
    ply: row.ply === null || row.ply === undefined ? null : num(row.ply),
    text: row.role === "USER" ? row.text : null,
    sentences: parseSentences(row.sentences)?.items ?? [],
    verified: row.verified,
    fallback: fallback ? { reason: fallback.reason, text: fallback.text, engineLine: fallback.engineLine } : null,
    annotations: annotations ? { arrows: annotations.arrows, squares: annotations.squares, line: annotations.line } : null,
    rating: rating === 1 ? "up" : rating === -1 ? "down" : null,
    createdAt: (asDate(row.createdAt) ?? new Date(0)).toISOString(),
    retryable: isRetryable(row),
  };
}

// ── Cursors ────────────────────────────────────────────────────────────────────────────────────────────────────
type Cursor = { at: Date; ref: string };

/** The keyset cursor of the oldest message of a page: its `createdAt` and ref. */
export function messageCursor(row: Pick<MessageRow, "createdAt" | "ref">): string {
  return encodeCursor([(asDate(row.createdAt) ?? new Date(0)).toISOString(), row.ref]);
}

/** A cursor back to its parts; a malformed one is a 400 `validation_failed` on `before`. */
export function parseMessageCursor(raw: string | undefined): Cursor | null {
  if (raw === undefined) return null;
  const parts = decodeCursor<[string, string]>(raw, 2);
  const when = parts && typeof parts[0] === "string" ? new Date(parts[0]) : null;
  if (!parts || !when || Number.isNaN(when.getTime()) || typeof parts[1] !== "string" || !/^c[a-z0-9]{20,31}$/.test(parts[1])) {
    throw new ApiError("validation_failed", { fields: { before: "Invalid cursor" } });
  }
  return { at: when, ref: parts[1] };
}

/**
 * The newest `limit + 1` visible messages of thread `t` (aliased) before the cursor: (createdAt, id) keyset on
 * `coach_messages_threadId_createdAt_idx`. The cursor's id is looked up by its ref inside the thread; a cursor whose
 * message was pruned keeps the `createdAt` bound.
 */
export function tailSql(limit: number, cursor: Cursor | null): Prisma.Sql {
  const before = cursor
    ? Prisma.sql`AND (m."createdAt", m.id) < (${at(cursor.at)},
        COALESCE((SELECT c.id FROM coach_messages c WHERE c."referenceId" = ${cursor.ref} AND c."threadId" = t.id), 0::bigint))`
    : Prisma.empty;
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT ${MESSAGE_COLUMNS}, m.id
        FROM coach_messages m
       WHERE m."threadId" = t.id AND m.status <> 'STREAMING'::"CoachMessageStatus" ${before}
       ORDER BY m."createdAt" DESC, m.id DESC
       LIMIT ${limit + 1}::int) m ON true`;
}

export type TailRow = { threadRef: string } & ({ ref: null } | MessageRow);

/** Rows of a tail statement (newest first, ≤ limit + 1) → a page oldest → newest and the cursor to older ones. */
export function pageOf(rows: readonly TailRow[], limit: number): CoachThreadPage {
  const messages = rows.filter((r): r is { threadRef: string } & MessageRow => r.ref !== null);
  const page = messages.slice(0, limit);
  const nextCursor = messages.length > limit ? messageCursor(page[page.length - 1]!) : null;
  return { items: page.reverse().map(messageViewOf), nextCursor };
}

// ── CO-2 ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** One statement: the viewer's thread by ref and its page before `before`; null when it is not the viewer's. */
export async function getThreadPage(
  db: Db,
  viewer: Pick<Viewer, "id">,
  threadRef: string,
  opts: { before?: string; limit: number },
): Promise<CoachThreadPage | null> {
  const cursor = parseMessageCursor(opts.before);
  const rows = await db.$queryRaw<TailRow[]>(Prisma.sql`
    SELECT t."referenceId" AS "threadRef", m.*
      FROM coach_threads t ${tailSql(opts.limit, cursor)}
     WHERE t."referenceId" = ${threadRef} AND t."userId" = ${viewer.id}
     ORDER BY m."createdAt" DESC NULLS LAST, m.id DESC NULLS LAST`);
  if (rows.length === 0) return null;
  return pageOf(rows, opts.limit);
}

// ── CO-5 ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** One of the viewer's messages (any status: CO-5 is the recovery read after a dropped stream). */
export async function getMessage(db: Db, viewer: Pick<Viewer, "id">, ref: string): Promise<CoachMessageView | null> {
  const rows = await db.$queryRaw<MessageRow[]>(Prisma.sql`
    SELECT ${MESSAGE_COLUMNS} FROM coach_messages m WHERE m."referenceId" = ${ref} AND m."userId" = ${viewer.id}`);
  return rows[0] ? messageViewOf(rows[0]) : null;
}

// ── CO-7 ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type FeedbackInput = { rating: "up" | "down"; reason?: "wrong_move" | "wrong_eval" | "unclear" | "other"; note?: string };

/**
 * Thumbs on one of the viewer's coach answers (upsert, last write wins). The reason and note belong to a thumbs-down
 * (the "Report a wrong answer" path); a thumbs-up clears them. False when the ref is not one of the viewer's answers.
 */
export async function setFeedback(db: Db, viewer: Pick<Viewer, "id">, ref: string, input: FeedbackInput): Promise<boolean> {
  const down = input.rating === "down";
  const note = down && input.note && input.note.trim() !== "" ? input.note.trim().slice(0, 300) : null;
  const reason = down ? (input.reason ?? null) : null;
  const rows = await db.$queryRaw<{ ok: number }[]>(Prisma.sql`
    UPDATE coach_messages
       SET rating = ${down ? -1 : 1}::smallint, "ratingReason" = ${reason}, "ratingNote" = ${note}
     WHERE "referenceId" = ${ref} AND "userId" = ${viewer.id} AND role = 'COACH'::"CoachRole"
     RETURNING 1 AS ok`);
  return rows.length > 0;
}

// ── CO-9 ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type StopOutcome = "stopped" | "noop" | "not_found";

/**
 * The Stop beacon (D19), one statement: sets `stopRequestedAt` (first stop wins) while the message is STREAMING; a
 * finished message is a no-op; a message that is not the viewer's is `not_found`.
 */
export async function requestStop(db: Db, viewer: Pick<Viewer, "id">, ref: string, now: Date): Promise<StopOutcome> {
  // Round 8 (run 6: Stop at 0.4 s, before `meta`, then Try again → 409 for two minutes): the page that has no ref yet
  // stops by its question's clientId; the answer row is the one whose question carries it.
  const byClient = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const target = byClient
    ? Prisma.sql`SELECT c.id, c.status, c."stopRequestedAt", c."failedRules", c."createdAt" FROM coach_messages c JOIN coach_messages u ON u.id = c."questionId"
                  WHERE u."clientId" = ${ref}::uuid AND u."userId" = ${viewer.id} AND c."userId" = ${viewer.id} AND c.role = 'COACH'::"CoachRole"`
    : Prisma.sql`SELECT id, status, "stopRequestedAt", "failedRules", "createdAt" FROM coach_messages WHERE "referenceId" = ${ref} AND "userId" = ${viewer.id}`;
  const once = async () =>
    (
      await db.$queryRaw<{ found: unknown; stopped: unknown }[]>(Prisma.sql`
    WITH target AS (
      ${target}
    ), pending AS (
      -- Round 10 (item 10, run 9 #13): the beacon of an attempt a Try again has already replaced (the claim marked it
      -- STOP_PENDING, a few seconds ago): it is consumed here and the new attempt runs on.
      UPDATE coach_messages c SET "failedRules" = array_remove(c."failedRules", ${STOP_PENDING})
        FROM target WHERE c.id = target.id AND target.status = 'STREAMING'::"CoachMessageStatus"
         AND ${STOP_PENDING} = ANY(target."failedRules") AND target."createdAt" > ${at(now)} - interval '${Prisma.raw(String(STOP_PENDING_SEC))} seconds'
      RETURNING c.id
    ), stop AS (
      UPDATE coach_messages c SET "stopRequestedAt" = COALESCE(c."stopRequestedAt", ${at(now)})
        FROM target WHERE c.id = target.id AND target.status = 'STREAMING'::"CoachMessageStatus"
         AND NOT (${STOP_PENDING} = ANY(target."failedRules") AND target."createdAt" > ${at(now)} - interval '${Prisma.raw(String(STOP_PENDING_SEC))} seconds')
      RETURNING c.id
    ), gone AS (
      -- (Round 10: an attempt already ABORTED by the page going away records the Stop too, so a Try again after it
      -- knows no beacon is still on its way.)
      UPDATE coach_messages c SET "stopRequestedAt" = ${at(now)}
        FROM target WHERE c.id = target.id AND target.status = 'ABORTED'::"CoachMessageStatus" AND target."stopRequestedAt" IS NULL
      RETURNING c.id
    ), late AS (
      -- Round 9 item J (run 8: Stop after the first sentence, the server had already finished; Try again → 409 and the
      -- bubble silently became the whole answer): a Stop that comes just after the answer finished still stops it for
      -- the member: the answer is ABORTED (what was shown stays, Try again asks afresh).
      UPDATE coach_messages c SET status = 'ABORTED'::"CoachMessageStatus", "stopRequestedAt" = ${at(now)}
        FROM target WHERE c.id = target.id AND target.status = 'COMPLETE'::"CoachMessageStatus"
         AND c."createdAt" > ${at(now)} - interval '${Prisma.raw(String(LATE_STOP_SEC))} seconds'
      RETURNING c.id
    )
    SELECT (SELECT count(*) FROM target) AS found,
           (SELECT count(*) FROM stop) + (SELECT count(*) FROM late) + (SELECT count(*) FROM pending) AS stopped,
           (SELECT count(*) FROM gone) AS gone`)
    )[0];
  let r = await once();
  // A Stop by clientId can arrive before the ask has stored its question (a Stop at 0.4 s, the ask still in auth or
  // context): the beacon's request waits for it, up to STOP_WAIT_MS (the page has gone on; nobody waits on this).
  for (let waited = 0; byClient && (!r || num(r.found) === 0) && waited < STOP_WAIT_MS; waited += STOP_POLL_MS) {
    await new Promise((res) => setTimeout(res, STOP_POLL_MS));
    r = await once();
  }
  if (!r || num(r.found) === 0) return "not_found";
  return num(r.stopped) > 0 ? "stopped" : "noop";
}

/** Round 9 item J: a Stop this soon after the answer was claimed still stops a finished answer (45 s answer + 30 s). */
export const LATE_STOP_SEC = 75;

/** How long a Stop by clientId waits for its question to be stored, and how often it looks (round 8). */
const STOP_WAIT_MS = 4_000;
const STOP_POLL_MS = 250;
