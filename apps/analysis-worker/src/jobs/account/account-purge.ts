// ACCOUNT_PURGE (phase-10 plan §7.8, §8.12 "ACCOUNT_PURGE step machine", §11.3; priority ACCOUNT_PURGE 90, dedupe
// purge:<accountDeletionId>): the deletion outbox. The user row is already gone (the web's one deletion transaction
// wrote `account_deletions` with the hashes, the sealed address and the step states, and queued this job); what is left
// lives at outside parties, one step each (@repo/domain/account/deletion-plan PURGE_STEPS, in order):
//
//   billing_cancel    web (INT-P1): cancels the subscription through the provider seam; the web nulls the subscription id.
//                     A subscription of a retired billing provider is recorded `retired_provider` by the web (never
//                     sent to the current provider; Sentry there): settled here, the deletion stays open for the owner
//   billing_customer_delete web (INT-P1): deletes and anonymises the provider's customer once the cancel is settled
//                     (the email is free again for a later account); the web nulls the customer id
//   clerk_delete      web (INT-P1): deletes the Clerk user (a fake below production); the web nulls clerkUserId
//   lichess_revoke    worker: P4 keeps no Lichess token (F-API-3), so this is `skipped` at creation; a pending one with
//                     no token left settles `skipped` here too
//   r2_delete         worker: lists and deletes `avatars/{ref}/` (R2_BUCKET) and `exports/{ref}/` (R2_PRIVATE_BUCKET);
//                     done when both listings are empty; `skipped` without R2 credentials
//   posthog_delete    worker: looks the person up by the old ref (`posthogDistinctId`) and deletes it with the
//                     persons-scoped personal key; no person = done; `skipped` without POSTHOG_PERSONAL_API_KEY; the
//                     distinct id is nulled after
//   confirmation_email worker: opens `emailEnc` (ACCOUNT_DATA_KEYS, @repo/domain/account/seal), renders
//                     `accountDeletedEmail` and sends it through `emailTransportFor` (dry-run locally); `emailEnc`
//                     nulled after
//
// Each step's state `{status, attempts, lastError, doneAt}` is written with its own `jsonb_set` statement (guarded by
// the job lock). A web step's success is written by the web route itself (it answers `{status: "done"|"skipped"}`
// only after its own write), so the worker re-reads that step and never counts the attempt twice; a web failure (5xx,
// timeout, refused) is written here. A failed step retries through `applyStepResult`'s back-off (1 min … 6 h): the job
// row is rescheduled to the earliest retry (a future-dated row, attempts reset; never a sleep), and only the steps
// still pending run again. After PURGE_MAX_ATTEMPTS a step is `failed` for good and the fatal hook fires (Sentry with
// the deletion id only: for `billing_cancel` the person could still be charged; the runbook covers it). `completedAt`
// is set when every step is done or skipped.
import { ACCOUNT_INTERNAL_PATHS, WEB_PURGE_STEPS, type WebPurgeStep } from "@repo/contracts/internal/account";
import {
  applyStepResult,
  isPurgeComplete,
  normalisePurgeSteps,
  purgeStepStateOf,
  PURGE_STEPS,
  type PurgeStep,
  type PurgeSteps,
  type StepResult,
  type StepState,
} from "@repo/domain/account/deletion-plan";
import { openSealed } from "@repo/domain/account/seal";
import { stmt, type Statement } from "../../db/client";
import { NOW } from "../../queue/claim";
import { doneStatement, isLockLost, lockGuardStatement, rescheduleStatement, rescheduleToken } from "../../queue/outcome";
import { accountDeletedEmail } from "../../notify/email";
import { emailTransportFor, type EmailTransport } from "../../notify/transport";
import { deletePrefix, r2Client } from "../../r2/client";
import { JobAborted, throwIfAborted, type JobContext, type JobHandler } from "../types";
import type { AccountDeps } from "./deps";
import { callWeb } from "./web-call";

/** PostHog's private API host (US cloud); the persons API lives on the app host, not the ingestion host. */
export const POSTHOG_API_HOST_DEFAULT = "https://us.posthog.com";
export const POSTHOG_TIMEOUT_MS = 10_000;

export interface PurgeFatal {
  deletionId: string;
  step: PurgeStep;
  attempts: number;
}

export interface AccountPurgeOptions {
  /** The PostHog API host (tests: a local fake). */
  posthogHost?: string;
  /** The email transport (default `emailTransportFor(deps.settings)`). */
  transport?: EmailTransport;
  /** Called once when a step fails for good (default: a Sentry exception tagged severity=fatal with the deletion id). */
  onFatal?: (f: PurgeFatal, ctx: JobContext<"ACCOUNT_PURGE">) => void;
}

/** A step that failed PURGE_MAX_ATTEMPTS times (the Sentry issue; never PII). */
export class PurgeStepFatalError extends Error {
  constructor(readonly fatal: PurgeFatal) {
    super(`account purge step ${fatal.step} failed ${fatal.attempts} times (deletion ${fatal.deletionId})`);
    this.name = "PurgeStepFatalError";
  }
}

interface DeletionRow {
  id: string;
  steps: unknown;
  r2Prefixes: string[] | null;
  posthogDistinctId: string | null;
  emailEnc: string | null;
  hasLichessToken: boolean;
  completed: boolean;
}

export function deletionRowStatement(deletionId: string): Statement {
  return stmt(
    `SELECT id, steps, "r2Prefixes", "posthogDistinctId", encode("emailEnc", 'base64') AS "emailEnc",
            ("lichessTokenEnc" IS NOT NULL) AS "hasLichessToken", ("completedAt" IS NOT NULL) AS completed
       FROM account_deletions WHERE id = $1`,
    [deletionId],
  );
}

export function stepStateStatement(deletionId: string, step: PurgeStep): Statement {
  return stmt(`SELECT steps -> $2::text AS state FROM account_deletions WHERE id = $1`, [deletionId, step]);
}

/** Writes one step's state (and, for a failure, the row's `lastError`, never PII). */
export function writeStepStatement(deletionId: string, step: PurgeStep, state: StepState): Statement {
  return stmt(
    `UPDATE account_deletions
        SET steps = jsonb_set(COALESCE(steps, '{}'::jsonb), ARRAY[$2::text], $3::jsonb, true),
            "lastError" = CASE WHEN $4::text IS NULL THEN "lastError" ELSE $4::text END
      WHERE id = $1`,
    [deletionId, step, JSON.stringify(state), state.lastError === null ? null : `${step}: ${state.lastError}`.slice(0, 500)],
  );
}

/** The secret a settled worker step leaves behind goes (plan §6.3: "nulled after …"). */
export function clearSecretStatement(deletionId: string, step: PurgeStep): Statement | null {
  const column = step === "posthog_delete" ? `"posthogDistinctId"` : step === "confirmation_email" ? `"emailEnc"` : step === "lichess_revoke" ? `"lichessTokenEnc"` : null;
  return column ? stmt(`UPDATE account_deletions SET ${column} = NULL WHERE id = $1`, [deletionId]) : null;
}

/** §10.2 `account.purge.open_max_age_s`: the oldest open deletion's age (`account_deletions_open_idx`), 0 when none. */
export function openMaxAgeStatement(): Statement {
  return stmt(
    `SELECT COALESCE(extract(epoch FROM (now() AT TIME ZONE 'UTC') - min("requestedAt")), 0)::float8 AS age FROM account_deletions WHERE "completedAt" IS NULL`,
  );
}

export function completedStatement(deletionId: string): Statement {
  return stmt(`UPDATE account_deletions SET "completedAt" = ${NOW}, "lastError" = NULL WHERE id = $1 AND "completedAt" IS NULL`, [deletionId]);
}

/**
 * The stored steps, every PURGE_STEPS key present (a missing or malformed one reads as pending; a deletion opened before
 * the billing provider move reads its settled `<provider>_cancel` as `billing_cancel`: @repo/domain normalisePurgeSteps).
 */
export function normaliseSteps(raw: unknown): PurgeSteps {
  return normalisePurgeSteps(raw);
}

/** The domain's reader: every status this build knows (`retired_provider` included, never mistaken for missing). */
const stateOf = purgeStepStateOf;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
const isWebStep = (s: PurgeStep): s is WebPurgeStep => (WEB_PURGE_STEPS as readonly string[]).includes(s);
/** Only `avatars/<ref>/` and `exports/<ref>/` are ever deleted (a corrupted row must not empty a bucket). */
const PREFIX_RE = /^(avatars|exports)\/c[a-z0-9]{20,31}\/$/;

export function webStepPath(deletionId: string, step: WebPurgeStep): string {
  return ACCOUNT_INTERNAL_PATHS.purgeStep.replace("{deletionId}", deletionId).replace("{step}", step);
}

async function r2Delete(deps: AccountDeps, prefixes: readonly string[], signal: AbortSignal): Promise<StepResult> {
  const r2 = deps.settings.r2;
  if (!r2) return { ok: true, skipped: true };
  const client = r2Client(r2);
  let configured = 0;
  for (const prefix of prefixes) {
    if (!PREFIX_RE.test(prefix)) return { ok: false, error: "refusing an unexpected R2 prefix" };
    const bucket = prefix.startsWith("avatars/") ? r2.bucket : r2.privateBucket;
    if (!bucket) continue;
    configured++;
    await deletePrefix(client, bucket, prefix, signal);
  }
  return configured === 0 ? { ok: true, skipped: true } : { ok: true };
}

async function posthogDelete(deps: AccountDeps, host: string, distinctId: string | null, signal: AbortSignal): Promise<StepResult> {
  const admin = deps.settings.posthogAdmin;
  if (!admin || !distinctId) return { ok: true, skipped: true };
  const f = deps.fetchImpl ?? fetch;
  const base = `${host.replace(/\/+$/, "")}/api/projects/${admin.projectId}/persons`;
  const headers = { authorization: `Bearer ${admin.personalApiKey}`, accept: "application/json" };
  const call = (url: string, method: "GET" | "DELETE") =>
    f(url, { method, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(POSTHOG_TIMEOUT_MS)]) });
  const found = await call(`${base}/?distinct_id=${encodeURIComponent(distinctId)}`, "GET");
  if (found.status === 404) return { ok: true };
  if (!found.ok) return { ok: false, error: `posthog lookup answered ${found.status}` };
  const body = (await found.json().catch(() => null)) as { results?: { uuid?: unknown; id?: unknown }[] } | null;
  const persons = (body?.results ?? []).map((p) => (typeof p.uuid === "string" ? p.uuid : typeof p.id === "string" ? p.id : null)).filter((p): p is string => !!p);
  for (const id of persons) {
    const res = await call(`${base}/${encodeURIComponent(id)}/`, "DELETE");
    if (!res.ok && res.status !== 404) return { ok: false, error: `posthog delete answered ${res.status}` };
  }
  return { ok: true };
}

async function confirmationEmail(deps: AccountDeps, transport: EmailTransport, deletionId: string, sealedB64: string | null): Promise<StepResult> {
  if (!sealedB64) return { ok: true, skipped: true };
  if (deps.settings.accountDataKeys.length === 0) return { ok: false, error: "ACCOUNT_DATA_KEYS is not set: the address cannot be opened" };
  let to: string;
  try {
    to = openSealed(Buffer.from(sealedB64, "base64"), deps.settings.accountDataKeys);
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
  const built = accountDeletedEmail({ to, name: null, deletionId }, deps.settings);
  if (!built.ok) return { ok: false, error: `email not sendable: ${built.skip}` };
  const sent = await transport.send(built.message);
  if (sent.ok) return { ok: true };
  // A permanent refusal (4xx: a bad address) will never succeed: settle it instead of retrying for days.
  if (!sent.retryable) return { ok: true, skipped: true };
  return { ok: false, error: `email transport ${sent.status ?? "error"}: ${sent.error}`.slice(0, 300) };
}

export function accountPurgeHandler(deps: AccountDeps, opts: AccountPurgeOptions = {}): JobHandler<"ACCOUNT_PURGE"> {
  let transport: EmailTransport | null = opts.transport ?? null;
  const posthogHost = opts.posthogHost ?? POSTHOG_API_HOST_DEFAULT;
  const onFatal =
    opts.onFatal ??
    ((f: PurgeFatal, ctx: JobContext<"ACCOUNT_PURGE">) =>
      ctx.telemetry.captureException(new PurgeStepFatalError(f), { severity: "fatal", kind: "ACCOUNT_PURGE", deletionId: f.deletionId, step: f.step }));

  return {
    kind: "ACCOUNT_PURGE",
    async run(ctx) {
      const deletionId = ctx.payload.deletionId;
      const guard = () => lockGuardStatement(ctx.job.id, ctx.me);
      const [row] = (await ctx.db.query(deletionRowStatement(deletionId))) as unknown as DeletionRow[];
      if (!row) {
        await ctx.db.batch([guard(), doneStatement(ctx.job.id, ctx.me, { skipped: "no_deletion" })]);
        return "done";
      }
      if (row.completed) {
        await ctx.db.batch([guard(), doneStatement(ctx.job.id, ctx.me, { skipped: "already_complete" })]);
        return "done";
      }
      const steps = normaliseSteps(row.steps);
      // Mutated inside settle(): an object, so the type is not narrowed to null at the end.
      const retry: { at: Date | null } = { at: null };
      const fatal: PurgeStep[] = [];

      const settle = async (step: PurgeStep, result: StepResult) => {
        const t = applyStepResult(steps[step], result, new Date(ctx.clock.now()));
        steps[step] = t.state;
        const clear = t.state.status === "done" || t.state.status === "skipped" ? clearSecretStatement(deletionId, step) : null;
        await ctx.db.batch([guard(), writeStepStatement(deletionId, step, t.state), ...(clear ? [clear] : [])]);
        ctx.heartbeat.noteWrite();
        if (t.retryAt && (!retry.at || t.retryAt < retry.at)) retry.at = t.retryAt;
        // §10.2 `account.purge.step{step,outcome}` (outcome: done, skipped, retry, failed).
        ctx.telemetry.metric("count", "account.purge.step", 1, { step, outcome: t.state.status === "pending" ? "retry" : t.state.status });
        if (t.fatal) {
          fatal.push(step);
          onFatal({ deletionId, step, attempts: t.state.attempts }, ctx);
        }
      };

      for (const step of PURGE_STEPS) {
        if (steps[step].status !== "pending") continue;
        throwIfAborted(ctx.signal);
        if (isWebStep(step)) {
          try {
            const { data } = await callWeb<{ status?: string }>(deps, webStepPath(deletionId, step), { v: 1 }, ctx.signal);
            // The web wrote the step on success; read it back (never count the attempt twice).
            const [fresh] = await ctx.db.query(stepStateStatement(deletionId, step));
            const state = stateOf(fresh?.state);
            if (state && state.status !== "pending") {
              steps[step] = state;
              ctx.telemetry.metric("count", "account.purge.step", 1, { step, outcome: state.status });
            } else await settle(step, { ok: true, skipped: data?.status === "skipped" });
          } catch (error) {
            if (ctx.signal.aborted || error instanceof JobAborted || isLockLost(error)) throw error;
            await settle(step, { ok: false, error: errorText(error) });
          }
          continue;
        }
        let result: StepResult;
        try {
          if (step === "lichess_revoke") {
            // P4 stores no Lichess token (F-API-3): nothing to revoke. A token here would be a schema this build does not know.
            result = row.hasLichessToken ? { ok: false, error: "a stored Lichess token cannot be revoked by this build" } : { ok: true, skipped: true };
          } else if (step === "r2_delete") {
            result = await r2Delete(deps, row.r2Prefixes ?? [], ctx.signal);
          } else if (step === "posthog_delete") {
            result = await posthogDelete(deps, posthogHost, row.posthogDistinctId, ctx.signal);
          } else {
            transport ??= emailTransportFor(deps.settings, { ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.metric ? { metric: deps.metric } : {}) });
            result = await confirmationEmail(deps, transport, deletionId, row.emailEnc);
          }
        } catch (error) {
          if (ctx.signal.aborted || error instanceof JobAborted || isLockLost(error)) throw error;
          result = { ok: false, error: errorText(error) };
        }
        await settle(step, result);
      }

      const complete = isPurgeComplete(steps);
      const summary = Object.fromEntries(PURGE_STEPS.map((s) => [s, steps[s].status]));
      const next = retry.at;
      const result = { steps: summary, complete, ...(fatal.length ? { fatal } : {}), ...(next ? { retryAt: next.toISOString() } : {}) };
      await ctx.db.batch([
        guard(),
        ...(complete ? [completedStatement(deletionId)] : []),
        next
          ? rescheduleStatement({
              jobId: ctx.job.id,
              me: ctx.me,
              runAt: next,
              priority: ctx.job.priority,
              payload: ctx.payload,
              token: rescheduleToken(ctx.me, ctx.job.id, ctx.job.attempts),
            })
          : doneStatement(ctx.job.id, ctx.me, result),
      ]);
      if (next) ctx.wakeIo?.(next.getTime());
      const [open] = await ctx.db.query(openMaxAgeStatement());
      ctx.telemetry.metric("gauge", "account.purge.open_max_age_s", Math.round(Number(open?.age ?? 0)));
      ctx.log.info(complete ? "account purge complete" : "account purge step(s) pending", { jobId: ctx.job.id, ...result });
      return "done";
    },
  };
}
