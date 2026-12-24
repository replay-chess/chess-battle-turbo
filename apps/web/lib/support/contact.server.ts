// Contact messages (phase-11 plan §7.3 A3, §6.3, §8.11, §9.5, D9, D20; owner WP-B). Server only.
//
// POST /api/contact runs `createSupportRequest` inside P2's idempotency helper, answers 202 with the reference, and
// schedules `deliverSupportRequest` in after(). The daily cron retries FAILED rows (`retryFailedSupportRequests`) and
// prunes old ones (`pruneSupportRequests`).
//
// - Durable limits (D20): one statement on support_requests_createdAt_idx counts the last hour's rows by the IP hash
//   (5), by the email (3) and by the signed-in user (5), SPAM rows included, so they survive the UNLOGGED rate_limit_buckets table emptying.
// - Honeypot: a filled `website` stores the row as SPAM and answers a real-looking reference; nothing is sent.
// - Reference `RC-<20000 + id>` (contactReference): sequential, it reveals only message volume, never an access key.
// - Delivery: the support copy (to SUPPORT_INBOX, reply-to the visitor) and, while fewer than 20 messages were sent
//   today, an acknowledgement to the visitor. At 40 sent today the support copy waits too: the row stays FAILED
//   (`daily_budget`, attempts unchanged) for the next run's retry. `CONTACT_EMAIL_DRY_RUN=1` (test hook, honoured
//   only with testHooksEnabled()) skips Resend and marks the row SENT.
// - Every statement is a Prisma.Sql sent through the caller's raw client (`rawDb(prisma)`: interface check
//   signatures §13.7), so this module never imports the Prisma client itself and its rules are unit-tested with fakes.
import { createHash } from "node:crypto";
import { Prisma } from "@repo/db";
import { buildContactContext, type ContactContextV1 } from "@repo/db/json";
import {
  CONTACT_LIMIT_PER_EMAIL_HOUR,
  CONTACT_LIMIT_PER_IP_HOUR,
  CONTACT_LIMIT_PER_USER_HOUR,
  CONTACT_TOPIC_DB,
  contactReference,
  type ContactRequest,
  type ContactTopic,
} from "@repo/contracts/http/contact";
import { ApiError } from "@/lib/api/api-error";
import { sendEmail, type EmailMessage, type SendResult } from "@/lib/email/send";
import { supportAckEmail } from "@/lib/email/templates/support-ack";
import { supportRequestEmail } from "@/lib/email/templates/support-request";
import { testHooksEnabled } from "@/lib/env-server";
import { SUPPORT_RETENTION_DAYS } from "./retention";

/** §9.5: acknowledgements stop when this many messages were sent today… */
export const SUPPORT_ACK_DAILY_BUDGET = 20;
/** …and the support copies too at this many (the rest wait as FAILED for the next retry). */
export const SUPPORT_SEND_DAILY_BUDGET = 40;
/** The cron retries a FAILED row while attempts < 3 and it is younger than 24 h, at most 20 rows a run. */
export const SUPPORT_RETRY_MAX_ATTEMPTS = 3;
export const SUPPORT_RETRY_WINDOW_HOURS = 24;
export const SUPPORT_RETRY_BATCH = 20;
/** §11 "PII retention": 180 days (lib/support/retention.ts, shared with the privacy page). */
export { SUPPORT_RETENTION_DAYS } from "./retention";
export const DAILY_BUDGET_ERROR = "daily_budget";

/**
 * A delivery claims its row before it sends (verify-2 correctness 3: two overlapping cron runs, or the after() send
 * and a hand-run retry, must never send one message twice). The claim is `"lastError" = 'sending:<ISO time>'` plus
 * `attempts + 1`, taken only from the attempts value the sender read; a claim older than this is a sender that died
 * mid-send, and the row may be claimed again.
 */
export const SUPPORT_CLAIM_STALE_MS = 10 * 60_000;
const CLAIM_PREFIX = "sending:";

export type SupportDb = {
  $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T>;
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
};

type Env = Readonly<Record<string, string | undefined>>;

// ---------------------------------------------------------------------------
// Pure helpers

/** `hex(sha256(pepper ‖ ip))[0:32]` (support_requests."ipHash", CHAR(32)): the raw IP never reaches the database. */
export function contactIpHash(ip: string, pepper: string): string {
  return createHash("sha256").update(pepper).update(ip).digest("hex").slice(0, 32);
}

/**
 * The idempotency scope of an anonymous sender (P2's idempotency_keys is keyed by a BIGINT user id): a negative number
 * from the IP hash, so it never collides with a real user id. Without an IP, -1 (the key's UUID still separates
 * requests).
 */
export function anonIdempotencyUserId(ipHash: string | null): bigint {
  if (!ipHash) return -1n;
  return -(BigInt(`0x${ipHash.slice(0, 15)}`) + 1n);
}

/** The coarse device class from the User-Agent (ContactContextV1; iPads are left out: the orientation is unknown). */
export function deviceClassOf(userAgent: string | null): ContactContextV1["deviceClass"] {
  if (!userAgent) return undefined;
  if (/iPad/.test(userAgent)) return undefined;
  if (/iPhone|Android.+Mobile|Mobile Safari|Mobi/i.test(userAgent)) return "phone";
  return "desktop";
}

export function appEnvOf(env: Env): ContactContextV1["appEnv"] {
  const v = env.NEXT_PUBLIC_APP_ENV;
  return v === "dev" || v === "test" || v === "production" ? v : "local";
}

/** Seconds until the oldest counted row is an hour old (≥ 1). */
export function retryAfterFromOldest(oldest: Date | null, now: Date): number {
  if (!oldest) return 60;
  return Math.max(1, Math.ceil((oldest.getTime() + 3_600_000 - now.getTime()) / 1000));
}

/** Dry-run (`CONTACT_EMAIL_DRY_RUN=1`) only where test hooks are on; a production build always sends. */
export function contactDryRun(env: Env): boolean {
  return env.CONTACT_EMAIL_DRY_RUN === "1" && testHooksEnabled(env);
}

// ---------------------------------------------------------------------------
// SQL (each one statement; the plans are in phase-11 plan §6.3)

/**
 * The address the per-email limit counts (FIX-1, verify-1 security F4): lower case, with any `+tag` dropped from the
 * local part, so `ana+1@x.io` and `ana@x.io` share one budget of acknowledgements. The row keeps what was typed.
 */
export function emailLimitKey(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at <= 0) return lower;
  const local = lower.slice(0, at);
  const plus = local.indexOf("+");
  // Everything from the first `+` goes, a leading one included (`+tag@x.io` → `@x.io`), exactly as EMAIL_KEY_SQL's
  // split_part does: the two rules must never disagree (verify-2 correctness 4).
  return `${plus >= 0 ? local.slice(0, plus) : local}${lower.slice(at)}`;
}

/** The same key in SQL (one `@`: the contract validated the address). */
const EMAIL_KEY_SQL = Prisma.sql`(split_part(split_part(email, '@', 1), '+', 1) || '@' || split_part(email, '@', 2))`;

/**
 * Counts of the last hour by IP hash, by email key and by signed-in user (`userId` null = signed out: no such limit),
 * and for each limit the row whose ageing out brings its count
 * back under the limit (FIX-1, verify-1 correctness 3): the (count − limit + 1)-th oldest of THAT limit's rows, so the
 * Retry-After of a 429 is never shorter than the wait the tripped limit needs.
 */
export function durableCountsSql(ipHash: string | null, email: string, now: Date, userId: bigint | null = null): Prisma.Sql {
  const key = emailLimitKey(email);
  return Prisma.sql`
    WITH recent AS (
      SELECT "ipHash" = ${ipHash} AS ip_hit, ${EMAIL_KEY_SQL} = ${key} AS email_hit,
             "userId" = ${userId}::bigint AS user_hit, "createdAt"
        FROM support_requests
       WHERE "createdAt" > ${now}::timestamp(3) - interval '1 hour'
    )
    SELECT count(*) FILTER (WHERE ip_hit)::int AS by_ip,
           count(*) FILTER (WHERE email_hit)::int AS by_email,
           count(*) FILTER (WHERE user_hit)::int AS by_user,
           (array_agg("createdAt" ORDER BY "createdAt") FILTER (WHERE ip_hit))
             [greatest(count(*) FILTER (WHERE ip_hit) - ${CONTACT_LIMIT_PER_IP_HOUR}::int + 1, 1)] AS frees_ip,
           (array_agg("createdAt" ORDER BY "createdAt") FILTER (WHERE email_hit))
             [greatest(count(*) FILTER (WHERE email_hit) - ${CONTACT_LIMIT_PER_EMAIL_HOUR}::int + 1, 1)] AS frees_email,
           (array_agg("createdAt" ORDER BY "createdAt") FILTER (WHERE user_hit))
             [greatest(count(*) FILTER (WHERE user_hit) - ${CONTACT_LIMIT_PER_USER_HOUR}::int + 1, 1)] AS frees_user
      FROM recent
     WHERE ip_hit OR email_hit OR user_hit`;
}

export type DurableCounts = {
  by_ip: number;
  by_email: number;
  /** Rows of the signed-in sender (0 signed out). */
  by_user?: number;
  frees_ip: Date | null;
  frees_email: Date | null;
  frees_user?: Date | null;
};

/** Null when the request may go on; else the Retry-After of the limit(s) it tripped (the longest wait). */
export function durableRetryAfter(counts: DurableCounts | undefined, now: Date): number | null {
  if (!counts) return null;
  const waits: number[] = [];
  if (counts.by_ip >= CONTACT_LIMIT_PER_IP_HOUR) waits.push(retryAfterFromOldest(counts.frees_ip ? new Date(counts.frees_ip) : null, now));
  if (counts.by_email >= CONTACT_LIMIT_PER_EMAIL_HOUR) waits.push(retryAfterFromOldest(counts.frees_email ? new Date(counts.frees_email) : null, now));
  if ((counts.by_user ?? 0) >= CONTACT_LIMIT_PER_USER_HOUR) waits.push(retryAfterFromOldest(counts.frees_user ? new Date(counts.frees_user) : null, now));
  return waits.length ? Math.max(...waits) : null;
}

export type SupportInsert = {
  userId: bigint | null;
  name: string;
  email: string;
  topic: ContactTopic;
  message: string;
  context: ContactContextV1;
  spam: boolean;
  ipHash: string | null;
  now: Date;
};

export function insertSupportRequestSql(row: SupportInsert): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO support_requests ("userId", name, email, topic, message, context, status, "ipHash", "createdAt")
    VALUES (${row.userId}, ${row.name}, ${row.email}, ${CONTACT_TOPIC_DB[row.topic]}::"SupportTopic", ${row.message},
            ${JSON.stringify(row.context)}::jsonb, ${row.spam ? "SPAM" : "RECEIVED"}::"SupportStatus", ${row.ipHash},
            ${row.now}::timestamp(3))
    RETURNING id`;
}

/** Messages sent today (UTC): the daily budget. A row sent today was created at most a day earlier (retry window). */
export function sentTodaySql(now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*)::int AS n FROM support_requests
     WHERE "createdAt" >= date_trunc('day', ${now}::timestamp(3)) - interval '1 day'
       AND status = 'SENT' AND "sentAt" >= date_trunc('day', ${now}::timestamp(3))`;
}

export function retryCandidatesSql(now: Date, limit = SUPPORT_RETRY_BATCH): Prisma.Sql {
  return Prisma.sql`
    SELECT id FROM support_requests
     WHERE status = 'FAILED' AND attempts < ${SUPPORT_RETRY_MAX_ATTEMPTS}
       AND "createdAt" > ${now}::timestamp(3) - (${SUPPORT_RETRY_WINDOW_HOURS}::int * interval '1 hour')
     ORDER BY id LIMIT ${limit}`;
}

export function pruneSupportRequestsSql(now: Date, days = SUPPORT_RETENTION_DAYS): Prisma.Sql {
  return Prisma.sql`DELETE FROM support_requests WHERE "createdAt" < ${now}::timestamp(3) - (${days}::int * interval '1 day')`;
}

// ---------------------------------------------------------------------------
// Create (inside the route's idempotent run)

export type CreateInput = {
  body: ContactRequest;
  viewer: { id: bigint } | null;
  ipHash: string | null;
  userAgent: string | null;
  now: Date;
  env: Env;
};

export type CreateOutcome = {
  reference: string;
  id: bigint;
  /** Honeypot hit: stored as SPAM, nothing to send. */
  spam: boolean;
};

export async function createSupportRequest(db: SupportDb, input: CreateInput): Promise<CreateOutcome> {
  const { body, now } = input;
  const [counts] = await db.$queryRaw<DurableCounts[]>(durableCountsSql(input.ipHash, body.email, now, input.viewer?.id ?? null));
  const retryAfterSec = durableRetryAfter(counts, now);
  if (retryAfterSec !== null) throw new ApiError("rate_limited", { retryAfterSec });
  const spam = !!body.website && body.website.trim().length > 0;
  const context = buildContactContext({
    v: 1,
    ...(body.context?.path ? { path: body.context.path } : {}),
    ...(body.context?.ref ? { ref: body.context.ref } : {}),
    appEnv: appEnvOf(input.env),
    ...(deviceClassOf(input.userAgent) ? { deviceClass: deviceClassOf(input.userAgent) } : {}),
  });
  const rows = await db.$queryRaw<{ id: bigint }[]>(
    insertSupportRequestSql({
      userId: input.viewer?.id ?? null,
      name: body.name,
      email: body.email,
      topic: body.topic,
      message: body.message,
      context,
      spam,
      ipHash: input.ipHash,
      now,
    }),
  );
  const id = BigInt(rows[0]!.id);
  return { reference: contactReference(id), id, spam };
}

// ---------------------------------------------------------------------------
// Deliver (after() and the cron retry)

export type DeliveryDeps = {
  db: SupportDb;
  env: Env;
  now: () => Date;
  send?: (message: EmailMessage) => Promise<SendResult>;
  /** A failed send, reported without any message content. */
  report?: (code: string) => void;
  /** A delivered message (the Sentry metric `contact.sent`, §9.5). */
  sent?: () => void;
};

export type DeliveryResult = "sent" | "failed" | "deferred" | "skipped";

type DeliveryRow = {
  id: bigint;
  name: string;
  email: string;
  topic: keyof typeof TOPIC_FROM_DB;
  message: string;
  context: unknown;
  userId: bigint | null;
  status: string;
  attempts: number;
  createdAt: Date;
};

/**
 * Claims row `id` for one sender (see SUPPORT_CLAIM_STALE_MS): RECEIVED or FAILED, still at the attempts value the
 * sender read, and not claimed by a live sender. One statement; RETURNING tells the caller whether it won.
 */
export function claimSupportRequestSql(id: bigint, seenAttempts: number, now: Date): Prisma.Sql {
  const stale = `${CLAIM_PREFIX}${new Date(now.getTime() - SUPPORT_CLAIM_STALE_MS).toISOString()}`;
  return Prisma.sql`
    UPDATE support_requests SET attempts = attempts + 1, "lastError" = ${`${CLAIM_PREFIX}${now.toISOString()}`}
     WHERE id = ${id} AND status IN ('RECEIVED', 'FAILED') AND attempts = ${seenAttempts}
       AND ("lastError" IS NULL OR "lastError" NOT LIKE ${`${CLAIM_PREFIX}%`} OR "lastError" < ${stale})
    RETURNING id`;
}

const TOPIC_FROM_DB = { BILLING: "billing", IMPORTING: "importing", COACH: "coach", BUG: "bug", OTHER: "other" } as const;

function ctxOf(raw: unknown): { path?: string; ref?: string; appEnv?: string; deviceClass?: string } | null {
  return raw && typeof raw === "object" ? (raw as Record<string, string>) : null;
}

/**
 * Sends one RECEIVED or FAILED row and records the outcome. `sent`: the support copy left (or dry-run);
 * `failed`: Resend refused or timed out (attempts + 1); `deferred`: today's send budget is spent (attempts unchanged);
 * `skipped`: the row is gone, SPAM, already SENT, or claimed by another sender (claimSupportRequestSql).
 */
export async function deliverSupportRequest(id: bigint, deps: DeliveryDeps): Promise<DeliveryResult> {
  const { db, env } = deps;
  const rows = await db.$queryRaw<DeliveryRow[]>(Prisma.sql`
    SELECT id, name, email, topic::text AS topic, message, context, "userId", status::text AS status, attempts::int AS attempts,
           "createdAt"
      FROM support_requests WHERE id = ${id} AND status IN ('RECEIVED', 'FAILED')`);
  const row = rows[0];
  if (!row) return "skipped";
  const now = deps.now();
  const reference = contactReference(id);

  const [{ n: sentToday } = { n: 0 }] = await db.$queryRaw<{ n: number }[]>(sentTodaySql(now));
  if (sentToday >= SUPPORT_SEND_DAILY_BUDGET) {
    await db.$executeRaw(Prisma.sql`
      UPDATE support_requests SET status = 'FAILED', "lastError" = ${DAILY_BUDGET_ERROR}
       WHERE id = ${id} AND status IN ('RECEIVED', 'FAILED') AND attempts = ${row.attempts}
         AND ("lastError" IS NULL OR "lastError" NOT LIKE ${`${CLAIM_PREFIX}%`})`);
    return "deferred";
  }

  // Another sender holds the row (or has just finished it): nothing to do.
  const claimed = await db.$queryRaw<{ id: bigint }[]>(claimSupportRequestSql(id, row.attempts, now));
  if (claimed.length === 0) return "skipped";

  if (contactDryRun(env)) {
    await db.$executeRaw(Prisma.sql`
      UPDATE support_requests SET status = 'SENT', "sentAt" = ${now}::timestamp(3), "lastError" = NULL
       WHERE id = ${id}`);
    deps.sent?.();
    return "sent";
  }

  const send = deps.send ?? ((m: EmailMessage) => sendEmail(m, { env }));
  const inbox = env.SUPPORT_INBOX;
  const result: SendResult = inbox
    ? await send(
        supportRequestEmail(
          {
            reference,
            name: row.name,
            email: row.email,
            topic: TOPIC_FROM_DB[row.topic],
            message: row.message,
            context: ctxOf(row.context),
            signedIn: row.userId !== null,
            receivedAt: new Date(row.createdAt),
          },
          inbox,
        ),
      )
    : { ok: false, code: "not_configured" };

  if (!result.ok) {
    await db.$executeRaw(Prisma.sql`
      UPDATE support_requests SET status = 'FAILED', "lastError" = ${result.code.slice(0, 300)}
       WHERE id = ${id}`);
    deps.report?.(result.code);
    return "failed";
  }
  await db.$executeRaw(Prisma.sql`
    UPDATE support_requests SET status = 'SENT', "emailId" = ${result.id}, "sentAt" = ${now}::timestamp(3), "lastError" = NULL
     WHERE id = ${id}`);
  deps.sent?.();
  // The acknowledgement is a courtesy: only under its budget, and its failure never fails the message.
  if (sentToday < SUPPORT_ACK_DAILY_BUDGET) await send(supportAckEmail(reference, row.email)).catch(() => undefined);
  return "sent";
}

// ---------------------------------------------------------------------------
// Cron (lib/cron/tasks/support.ts)

export type RetryReport = { picked: number; sent: number; failed: number; deferred: number };

/** FAILED rows younger than 24 h with attempts < 3, oldest first, at most 20; stops early once the budget is spent. */
export async function retryFailedSupportRequests(deps: DeliveryDeps & { deadlineMs?: number; clock?: () => number }): Promise<RetryReport> {
  const ids = await deps.db.$queryRaw<{ id: bigint }[]>(retryCandidatesSql(deps.now()));
  const report: RetryReport = { picked: ids.length, sent: 0, failed: 0, deferred: 0 };
  for (const { id } of ids) {
    if (deps.deadlineMs !== undefined && (deps.clock ?? Date.now)() > deps.deadlineMs) break;
    const r = await deliverSupportRequest(BigInt(id), deps);
    if (r === "sent") report.sent += 1;
    else if (r === "failed") report.failed += 1;
    else if (r === "deferred") {
      report.deferred += 1;
      break;
    }
  }
  return report;
}

export async function pruneSupportRequests(db: SupportDb, now: Date): Promise<number> {
  return db.$executeRaw(pruneSupportRequestsSql(now));
}
