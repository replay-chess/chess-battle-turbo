/**
 * Webhook idempotency (plan phase-01 §7.7, API §8.1; table `webhook_events`, migration M1).
 *
 * Every webhook route verifies the signature first, then calls `claimWebhook()`: that INSERT is the
 * first database statement. After handling, `finishWebhook()` writes the outcome. A delivery that is not
 * claimed is either a DUPLICATE (the row has an outcome: the route answers `200 { duplicate: true }` with
 * no other work) or IN FLIGHT (another attempt claimed it less than one lease ago and has no outcome yet:
 * the route answers a retryable 503, so a provider retry finishes the work if that attempt was killed).
 * The claim re-admits failed deliveries and ones left without an outcome for longer than the lease (a
 * crashed or timed-out attempt). The lease is the caller's: just over the route's maxDuration, so a live
 * attempt is never run twice and a dead one is re-admitted soon (security review M1).
 *
 * Clerk payloads are never stored (PII); billing payloads are stored trimmed by the provider adapter (ids, statuses,
 * times, amounts) and kept 180 days (cron `webhook-retention`). `effect` rows are the billing pipeline's exactly-once
 * claims for provider calls (lib/billing/webhook-apply.ts), kept 180 days, never with a payload.
 */
import type { EventProps } from "@repo/analytics";
import { withSentry } from "@/lib/sentry/lazy";

/** `clerk`, `effect` (billing effect claims), or the billing adapter id (e.g. the provider's `info.id`). ≤ 16 chars. */
export type WebhookProvider = string;
export type WebhookStatus = "applied" | "ignored" | "stale" | "unmatched" | "error";

export interface WebhookOutcome {
  status: WebhookStatus;
  /** users.id once resolved. */
  userId?: bigint | null;
  /** False when the event was applied but changed nothing (no write, no claims sync). */
  changed?: boolean;
  /** Safe message, never a stack or a payload. Cut to 500 characters. */
  error?: string | null;
}

/**
 * The claim statement of plan §7.7 (times stored as UTC `timestamp(3)`), with the lease ($6, seconds) and, in the same
 * statement, the status of a row it did not claim: an outcome = a duplicate; NULL = in flight. A row a concurrent
 * delivery inserted after this statement's snapshot reads as NULL too (in flight, the retryable answer).
 */
export const CLAIM_SQL = `WITH claim AS (
  INSERT INTO webhook_events (provider, "eventId", type, "eventTime", payload)
  VALUES ($1, $2, $3, ($4::timestamptz AT TIME ZONE 'UTC'), $5::jsonb)
  ON CONFLICT (provider, "eventId") DO UPDATE
    SET "receivedAt" = (now() AT TIME ZONE 'UTC'), status = NULL, error = NULL
    WHERE webhook_events.status = 'error'
       OR (webhook_events.status IS NULL AND webhook_events."receivedAt" < (now() AT TIME ZONE 'UTC') - ($6::int * interval '1 second'))
  RETURNING 1 AS claimed
)
SELECT EXISTS (SELECT 1 FROM claim) AS claimed,
  (SELECT w.status FROM webhook_events w WHERE w.provider = $1 AND w."eventId" = $2) AS status`;

/** The lease when a caller names none (the plan's original 2 minutes). Routes pass maxDuration + 15 s. */
export const DEFAULT_LEASE_SEC = 120;

/** What a claim found: this caller owns the event, it already has an outcome, or another attempt is running it. */
export type ClaimResult = "claimed" | "duplicate" | "in_flight";

/** The outcome statement (plan §6.3: PK index scan). */
export const FINISH_SQL = `UPDATE webhook_events
SET status = $3, "userId" = $4, error = $5, "processedAt" = (now() AT TIME ZONE 'UTC')
WHERE provider = $1 AND "eventId" = $2`;

/** Column limits from the schema. */
export const EVENT_ID_MAX = 100;
export const TYPE_MAX = 64;
export const ERROR_MAX = 500;

export interface WebhookSql {
  query(sql: string, ...params: unknown[]): Promise<unknown[]>;
  execute(sql: string, ...params: unknown[]): Promise<number>;
}

async function defaultSql(): Promise<WebhookSql> {
  const { prisma } = await import("@/lib/prisma");
  return {
    query: (sql, ...params) => prisma.$queryRawUnsafe<unknown[]>(sql, ...params),
    execute: (sql, ...params) => prisma.$executeRawUnsafe(sql, ...params),
  };
}

/** The parameters of the claim statement, in order. Pure, for tests. */
export function claimParams(
  provider: WebhookProvider,
  eventId: string,
  type: string,
  eventTime: Date | null,
  payload: unknown,
  leaseSec: number = DEFAULT_LEASE_SEC,
): [string, string, string, string | null, string | null, number] {
  if (!eventId || eventId.length > EVENT_ID_MAX) throw new Error(`webhook event id must be 1..${EVENT_ID_MAX} characters`);
  const time = eventTime && !Number.isNaN(eventTime.getTime()) ? eventTime.toISOString() : null;
  if (!provider || provider.length > 16) throw new Error("webhook provider must be 1..16 characters");
  // Clerk payloads carry names and emails: never stored, whatever the caller passes. Effect claims carry none.
  const body = provider === "clerk" || provider === "effect" || payload === undefined || payload === null ? null : JSON.stringify(payload);
  const lease = Math.max(1, Math.round(Number.isFinite(leaseSec) ? leaseSec : DEFAULT_LEASE_SEC));
  return [provider, eventId, (type || "unknown").slice(0, TYPE_MAX), time, body, lease];
}

/**
 * Claims an event: `claimed` (this caller owns it and must process it), `duplicate` (it has an outcome) or `in_flight`
 * (another attempt claimed it less than `leaseSec` ago and has not finished: answer something the sender retries).
 */
export async function claimWebhook(
  provider: WebhookProvider,
  eventId: string,
  type: string,
  eventTime: Date | null,
  payload: unknown,
  options: { sql?: WebhookSql; leaseSec?: number } = {},
): Promise<ClaimResult> {
  const db = options.sql ?? (await defaultSql());
  const rows = (await db.query(CLAIM_SQL, ...claimParams(provider, eventId, type, eventTime, payload, options.leaseSec))) as {
    claimed?: unknown;
    status?: unknown;
  }[];
  const row = rows[0];
  if (row?.claimed === true || row?.claimed === 1) return "claimed";
  // No row, or no outcome yet: someone is (or was, until the lease runs out) working on it.
  return row && typeof row.status === "string" && row.status !== "error" ? "duplicate" : "in_flight";
}

/** `claimWebhook` as a boolean: true only when this caller owns the event (default lease). */
export async function recordWebhook(
  provider: WebhookProvider,
  eventId: string,
  type: string,
  eventTime: Date | null,
  payload: unknown,
  sql?: WebhookSql,
): Promise<boolean> {
  return (await claimWebhook(provider, eventId, type, eventTime, payload, { sql })) === "claimed";
}

/** The parameters of the outcome statement, in order. Pure, for tests. */
export function finishParams(
  provider: WebhookProvider,
  eventId: string,
  outcome: WebhookOutcome,
): [string, string, string, bigint | null, string | null] {
  const error = outcome.error ? outcome.error.slice(0, ERROR_MAX) : null;
  return [provider, eventId, outcome.status, outcome.userId ?? null, error];
}

/** Writes the outcome onto the claimed row. */
export async function finishWebhook(
  provider: WebhookProvider,
  eventId: string,
  outcome: WebhookOutcome,
  sql?: WebhookSql,
): Promise<void> {
  const db = sql ?? (await defaultSql());
  await db.execute(FINISH_SQL, ...finishParams(provider, eventId, outcome));
}

/** `logger.error` that never throws (a logging failure must not change a webhook's answer). */
export function safeLogError(message: string, err?: unknown, context?: Record<string, string>): void {
  void import("@/lib/logger")
    .then(({ logger }) => logger.error(message, err, context))
    .catch(() => {});
}

/** A short, safe description of a handler failure for `webhook_events.error` (no stack, no payload). */
export function safeErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string") {
    return `${(err as { name?: string }).name ?? "Error"} ${(err as { code: string }).code}`.slice(0, ERROR_MAX);
  }
  return (err instanceof Error ? err.name : "Error").slice(0, ERROR_MAX);
}

// ── Telemetry: server event `webhook_processed` (plan §10.1) ─────────────────────────────────────

export type WebhookProcessedProps = EventProps<"webhook_processed">;

/** Event props from an outcome. `lag_ms = receivedAt − eventTime` (0 when the provider sent no time). */
export function webhookProcessedProps(
  provider: WebhookProvider,
  type: string,
  outcome: WebhookStatus | "duplicate",
  changed: boolean,
  eventTime: Date | null,
  receivedAt: Date,
): WebhookProcessedProps {
  const safeType = /^[a-z][a-z0-9_.]{0,63}$/.test(type) ? type : "unknown";
  const lag = eventTime ? Math.max(0, Math.round(receivedAt.getTime() - eventTime.getTime())) : 0;
  return { provider: provider === "clerk" ? "clerk" : "billing", type: safeType, outcome, changed, lag_ms: lag };
}

// ── Telemetry: Sentry counter `webhook.event{provider,type,outcome}` (fix-r27, audit item 8) ─────────────────────

/** ok · duplicate · refused (signature, version, configuration) · ignored (unknown type, stale) · unmatched · in_flight · error */
export type WebhookMetricOutcome = "ok" | "duplicate" | "refused" | "ignored" | "unmatched" | "in_flight" | "error";

/** The counter's outcome for a recorded status. */
export function webhookMetricOutcome(status: WebhookStatus | "duplicate"): WebhookMetricOutcome {
  if (status === "applied") return "ok";
  if (status === "stale") return "ignored";
  return status;
}

/** The counter's attributes: provider `clerk` | `billing`, a well-formed event type or `unknown`. */
export function webhookMetricAttributes(provider: WebhookProvider, type: string | null, outcome: WebhookMetricOutcome): { provider: string; type: string; outcome: string } {
  return {
    provider: provider === "clerk" ? "clerk" : "billing",
    type: type !== null && /^[a-z][a-z0-9_.]{0,63}$/.test(type) ? type : "unknown",
    outcome,
  };
}

/**
 * Counts one webhook delivery. `type` is null for a delivery refused before its signature was verified (an unverified
 * body names nothing). Never throws.
 */
export function countWebhookEvent(provider: WebhookProvider, type: string | null, outcome: WebhookMetricOutcome): void {
  const attributes = webhookMetricAttributes(provider, type, outcome);
  withSentry((Sentry) => Sentry.metrics.count("webhook.event", 1, { attributes }));
}

type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};
let capturer: Capturer | null | undefined;

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, {
    host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
    disableGeoip: true,
  });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/**
 * Sends `webhook_processed` to PostHog. Call it inside `after()`. Never throws. `distinctId` is the
 * user's public reference id when known, else a fixed system id (never an email or a Clerk id).
 */
export async function captureWebhookProcessed(props: WebhookProcessedProps, distinctId?: string | null): Promise<void> {
  try {
    const client = await getCapturer();
    if (!client) return;
    client.capture({
      distinctId: distinctId || `system:webhook:${props.provider}`,
      event: "webhook_processed",
      properties: { ...props, app_env: appEnv() },
    });
    await client.flush();
  } catch {
    // Telemetry must never fail a webhook.
  }
}

// ── The shared flow both webhook routes run after verifying the signature ─────────────────────────

/** Thrown by `processWebhook` when the handler failed; the event is already marked `error`. */
export class WebhookHandlerError extends Error {
  constructor(readonly provider: WebhookProvider, readonly original: unknown) {
    super(`${provider} webhook handler failed`);
    this.name = "WebhookHandlerError";
  }
}

/**
 * The event (or one of its effects) is being processed by another attempt that has not finished: the route answers a
 * retryable 503 (Retry-After = the lease) so the sender's retry completes the work if that attempt died.
 */
export class WebhookInFlightError extends Error {
  constructor(readonly provider: WebhookProvider, readonly retryAfterSec: number) {
    super(`${provider} webhook is in flight`);
    this.name = "WebhookInFlightError";
  }
}

export interface ProcessWebhookInput<O extends WebhookOutcome> {
  provider: WebhookProvider;
  eventId: string;
  type: string;
  eventTime: Date | null;
  /** Stored for billing (already trimmed by the adapter); ignored for Clerk. */
  payload: unknown;
  /** Request time (ctx.now), for `lag_ms`. */
  receivedAt: Date;
  handle: () => Promise<O>;
  /** Seconds an unfinished claim keeps other deliveries out: just over the route's maxDuration. */
  leaseSec: number;
  /** route()'s `after()`: side effects run after the response. */
  after: (task: () => unknown) => void;
  /** Extra side effect for a processed (non-duplicate) event, run inside after(). */
  onProcessed?: (outcome: O) => unknown;
  /** The user's reference id for the telemetry distinct id. */
  userRefOf?: (outcome: O) => string | null | undefined;
  sql?: WebhookSql;
  capture?: typeof captureWebhookProcessed;
  /** Test seam for the `webhook.event` counter. */
  count?: typeof countWebhookEvent;
}

/**
 * Claim → handle → record the outcome → side effects in after() (plan §7.7 shared rules).
 * Returns `{ duplicate: true }` with no other work when the event already has an outcome. An event another attempt
 * is still running (inside the lease) throws `WebhookInFlightError` with no other work (the route answers 503). A
 * handler exception marks the event `error` and throws `WebhookHandlerError` (the route answers 500, so the provider
 * retries and the claim re-admits the retry); a handler that hit an effect in flight (`WebhookInFlightError`) marks it
 * `error` the same way and rethrows that error (503).
 */
export async function processWebhook<O extends WebhookOutcome>(input: ProcessWebhookInput<O>): Promise<{ duplicate: boolean }> {
  const { provider, eventId, type, eventTime, receivedAt } = input;
  const capture = input.capture ?? captureWebhookProcessed;

  const claim = await claimWebhook(provider, eventId, type, eventTime, input.payload, { sql: input.sql, leaseSec: input.leaseSec });
  const count = input.count ?? countWebhookEvent;
  if (claim === "duplicate") {
    count(provider, type, "duplicate");
    input.after(() => capture(webhookProcessedProps(provider, type, "duplicate", false, eventTime, receivedAt)));
    return { duplicate: true };
  }
  if (claim === "in_flight") {
    count(provider, type, "in_flight");
    throw new WebhookInFlightError(provider, input.leaseSec);
  }

  let outcome: O;
  try {
    outcome = await input.handle();
  } catch (err) {
    await finishWebhook(provider, eventId, { status: "error", error: safeErrorMessage(err) }, input.sql);
    input.after(() => capture(webhookProcessedProps(provider, type, "error", false, eventTime, receivedAt)));
    count(provider, type, err instanceof WebhookInFlightError ? "in_flight" : "error");
    if (err instanceof WebhookInFlightError) throw err;
    throw new WebhookHandlerError(provider, err);
  }

  await finishWebhook(provider, eventId, outcome, input.sql);
  count(provider, type, webhookMetricOutcome(outcome.status));
  const changed = outcome.changed ?? outcome.status === "applied";
  const ref = input.userRefOf?.(outcome) ?? null;
  input.after(async () => {
    if (input.onProcessed) await input.onProcessed(outcome);
    await capture(webhookProcessedProps(provider, type, outcome.status, changed, eventTime, receivedAt), ref);
  });
  if (outcome.status === "error") {
    // e.g. the billing compare-and-set gave up: answer 500 so the provider retries.
    throw new WebhookHandlerError(provider, new Error(outcome.error ?? "error"));
  }
  return { duplicate: false };
}
