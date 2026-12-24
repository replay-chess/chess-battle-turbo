// NOTIFY_DISPATCH (phase-10 plan §7.8, §8.11): one drain of the due notifications (notify/dispatcher.ts). Every
// producer (web routes, the worker's reminder/weekly/analysis hooks, P10-WP4/WP5's billing and account producers)
// upserts one of these at the notification's runAt (`notify-drain:<minute>`) and the drain re-arms itself at the
// earliest row still pending, so nothing waits on a timer (D9). Retries are per notification row; the job itself
// ends DONE with the drain's counts.
import type { AppEnvName } from "../../config/env";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import { drainNotifications, type DrainStats } from "../../notify/dispatcher";
import { emailTransportFor, type EmailTransport } from "../../notify/transport";
import { pushSenderFor } from "../../notify/sender";
import type { PushSender } from "../../notify/webpush";
import type { JobContext, JobHandler } from "../types";
import type { AccountDeps } from "../account/deps";

/** Test and harness seams: the email transport and the push sender (or its fetch) of this worker. */
export interface NotifyOptions {
  transport?: EmailTransport;
  /** A sender; `null` = push not configured. Default: from the settings (PUSH_CLICK_SECRET + VAPID, APNs or FCM keys). */
  push?: PushSender | null;
  /** The fetch the default push sender uses. */
  pushFetch?: typeof fetch;
  /** Test seam only (boot never sets it): the members whose rows the drain and the reminder/weekly runs consider. */
  scopeUserIds?: readonly string[];
}

export interface NotifyRuntime {
  transport: EmailTransport;
  scopeUserIds: readonly string[] | null;
  pushFor(ctx: Pick<JobContext, "appEnv">): PushSender | null;
}

/** One transport per handler (a worker boot). */
export function notifyRuntime(deps: AccountDeps, opts: NotifyOptions = {}): NotifyRuntime {
  const transport = opts.transport ?? emailTransportFor(deps.settings);
  // One sender for the handler's life, so its APNs connection serves every drain.
  let sender: { appEnv: AppEnvName; push: PushSender | null } | null = null;
  return {
    transport,
    scopeUserIds: opts.scopeUserIds ?? deps.scopeUserIds ?? null,
    pushFor(ctx) {
      if (opts.push !== undefined) return opts.push;
      if (sender?.appEnv !== ctx.appEnv) {
        sender = { appEnv: ctx.appEnv, push: pushSenderFor(deps.settings, ctx.appEnv, opts.pushFetch ? { fetchImpl: opts.pushFetch } : {}) };
      }
      return sender.push;
    },
  };
}

/** Runs one drain inside a job (the job's lock guard first in every settle batch). */
export function drainForJob(ctx: JobContext, deps: AccountDeps, runtime: NotifyRuntime): Promise<DrainStats> {
  return drainNotifications({
    db: ctx.db,
    settings: deps.settings,
    appEnv: ctx.appEnv,
    transport: runtime.transport,
    push: runtime.pushFor(ctx),
    log: ctx.log,
    telemetry: ctx.telemetry,
    events: deps.events ?? null,
    now: () => ctx.clock.now(),
    signal: ctx.signal,
    guard: lockGuardStatement(ctx.job.id, ctx.me),
    scopeUserIds: runtime.scopeUserIds,
    online: deps.online ?? null,
  });
}

export function notifyDispatchHandler(deps: AccountDeps, opts: NotifyOptions = {}): JobHandler<"NOTIFY_DISPATCH"> {
  const runtime = notifyRuntime(deps, opts);
  return {
    kind: "NOTIFY_DISPATCH",
    async run(ctx) {
      const stats = await drainForJob(ctx, deps, runtime);
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, { minute: ctx.payload.minute, ...stats })]);
      ctx.heartbeat.noteWrite();
      ctx.log.info("notify drain done", { minute: ctx.payload.minute, ...stats });
      return "done";
    },
  };
}
