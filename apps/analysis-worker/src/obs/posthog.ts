// The worker's PostHog events (phase-03 plan §10, §10.1): `analysis_started`, `analysis_ready`, `analysis_failed`
// and `analysis_retry_succeeded`; phase-04 plan 10.1 adds the import events (`import_started`, `import_finished`,
// `import_failed`, `import_rate_limited`, `import_backlog_released`, `account_purge_completed`). Sent with posthog-node to the HTTP `/batch` endpoint, batched every 5 s.
// `distinct_id` = the member's `User.referenceId` (ARCH X14); every event carries `app_env`.
//
// Every event is checked against the registry (`@repo/analytics` reviewServerEvents / importServerEvents, strict schemas) before it is
// queued: an event that would fail the e2e telemetry fixture is dropped and logged here instead, and the PII guard
// (`findPii`) refuses FEN/PGN/SAN shapes. Unset POSTHOG_PROJECT_KEY (local runs, tests) → nothing is sent.
//
// Then it waits for the member's stored consent (@repo/domain/consent/analytics; docs/native/BACKEND-COMPLIANCE.md C1):
// one statement per batch reads who allows analytics. Without it `notification_sent` / `notification_failed` go out as
// delivery counts with no reference to the member, and every other event is dropped. The same happens when the choice
// cannot be read (replay_worker needs packages/db/scripts/roles/replay_worker.p14.sql).
import {
  findPii,
  isConsentExempt,
  parseEvent,
  type ImportServerEventName,
  type ReviewServerEventName,
  type WeaknessServerEventName,
} from "@repo/analytics";
import type { z } from "zod";
import type { importServerEvents, reviewServerEvents, trainServerEvents, weaknessServerEvents } from "@repo/analytics";
import type { coachServerEvents } from "@repo/analytics";
import type { accountServerEvents } from "@repo/analytics";
import { analyticsConsentSql, createConsentQueue, type AnalyticsConsentLookup } from "@repo/domain/consent/analytics";
import { PostHog } from "posthog-node";
import type { AppEnvName } from "../config/env";
import { fromPrisma, type Db } from "../db/client";
import type { Logger } from "./log";

type WorkerReviewEventName = Extract<
  ReviewServerEventName,
  "analysis_started" | "analysis_ready" | "analysis_failed" | "analysis_retry_succeeded"
>;
/** P5's worker event (phase-05 plan §10.1): `mistakes_extracted`, one per extracted member side. */
type WorkerTrainEventName = "mistakes_extracted";
/** P7's worker event (phase-07 plan §10.1): `review_text_generated`, one per REVIEW_TEXT job. */
type WorkerCoachEventName = "review_text_generated";
/**
 * P10's worker events (phase-10 plan §10.1, server events): `notification_sent` / `notification_failed` per medium of a
 * notification the dispatcher settled, `data_export_ready` per finished export.
 */
type WorkerAccountEventName = "notification_sent" | "notification_failed" | "data_export_ready";
/**
 * P3's analysis events, P4's import events (phase-04 plan 10.1, `importServerEvents`), P5's extraction event, P6's
 * recompute events (phase-06 plan §10.1: `weakness_snapshot_computed`, `weakness_first_ready`,
 * `weakness_recompute_failed`) and P7's review-text event.
 */
export type WorkerEventName =
  | WorkerReviewEventName
  | ImportServerEventName
  | WorkerTrainEventName
  | WeaknessServerEventName
  | WorkerCoachEventName
  | WorkerAccountEventName;
type WorkerEventSchemas = Pick<typeof reviewServerEvents, WorkerReviewEventName> &
  typeof importServerEvents &
  Pick<typeof trainServerEvents, WorkerTrainEventName> &
  typeof weaknessServerEvents &
  Pick<typeof coachServerEvents, WorkerCoachEventName> &
  Pick<typeof accountServerEvents, WorkerAccountEventName>;
export type WorkerEventProps<N extends WorkerEventName> = z.input<WorkerEventSchemas[N]>;

export interface ProductEvents {
  capture<N extends WorkerEventName>(event: N, distinctId: string, props: WorkerEventProps<N>): void;
  /** Sends what is queued (drain end, shutdown). */
  flush(): Promise<void>;
  shutdown(timeoutMs?: number): Promise<void>;
}

export const noopProductEvents: ProductEvents = {
  capture: () => undefined,
  flush: async () => undefined,
  shutdown: async () => undefined,
};

/** Validates one event against the registry and the PII guard. Returns the reason it is refused, or null. */
export function refuseEvent(event: string, props: Record<string, unknown>): string | null {
  const parsed = parseEvent(event, props);
  if (!parsed.ok) return parsed.error;
  const pii = findPii(props);
  return pii.length ? `${event}: PII-shaped value in ${pii.map((p) => p.path).join(", ")}` : null;
}

/** Batches every 5 s (§10). */
export const POSTHOG_FLUSH_INTERVAL_MS = 5_000;

/** Who of these members allows analytics (one round trip per batch of events). */
export function workerConsentLookup(db: Pick<Db, "query">): AnalyticsConsentLookup {
  return async (refs) => new Set((await db.query<{ ref: string }>(fromPrisma(analyticsConsentSql(refs)))).map((r) => r.ref));
}

export function createProductEvents(
  config: { key: string; host: string } | null,
  appEnv: AppEnvName,
  log: Logger,
  options: { allowed: AnalyticsConsentLookup; flushAt?: number; flushIntervalMs?: number; untraced?: <T>(fn: () => T) => T },
): ProductEvents {
  if (!config) return noopProductEvents;
  const untraced = options.untraced;
  // The batch requests are not part of the job that happened to be running (Telemetry.untraced).
  const untracedFetch: NonNullable<ConstructorParameters<typeof PostHog>[1]>["fetch"] = untraced
    ? (url, init) => untraced(() => fetch(url, init as RequestInit))
    : undefined;
  const client = new PostHog(config.key, {
    host: config.host,
    flushAt: options.flushAt ?? 20,
    flushInterval: options.flushIntervalMs ?? POSTHOG_FLUSH_INTERVAL_MS,
    ...(untracedFetch ? { fetch: untracedFetch } : {}),
  });
  client.on("error", (error: unknown) => log.warn("posthog delivery failed", { error }));
  const queue = createConsentQueue({
    allowed: options.allowed,
    isServiceEvent: isConsentExempt,
    send: (event) => client.capture(event),
    onError: (error) => log.warn("posthog events not sent (the consent lookup or the capture failed)", { error }),
    delayMs: Math.min(1_000, options.flushIntervalMs ?? POSTHOG_FLUSH_INTERVAL_MS),
    ...(untraced ? { untraced } : {}),
  });
  return {
    capture(event, distinctId, props) {
      const properties = { ...(props as Record<string, unknown>), app_env: appEnv };
      const refused = refuseEvent(event, properties);
      if (refused) {
        log.error("telemetry event refused", { event, reason: refused });
        return;
      }
      queue.push({ distinctId, event, properties });
    },
    async flush() {
      try {
        await queue.drain();
        await client.flush();
      } catch (error) {
        log.warn("posthog flush failed", { error });
      }
    },
    async shutdown(timeoutMs = 3_000) {
      try {
        await Promise.race([queue.drain(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs / 2).unref())]);
        await client.shutdown(timeoutMs / 2);
      } catch (error) {
        log.warn("posthog shutdown failed", { error });
      }
    },
  };
}

/** Collects events in memory (unit tests), validating each exactly like the real client. */
export class RecordingProductEvents implements ProductEvents {
  readonly events: { event: WorkerEventName; distinctId: string; props: Record<string, unknown> }[] = [];
  readonly refused: string[] = [];

  constructor(private readonly appEnv: AppEnvName = "test") {}

  capture<N extends WorkerEventName>(event: N, distinctId: string, props: WorkerEventProps<N>): void {
    const properties = { ...(props as Record<string, unknown>), app_env: this.appEnv };
    const refused = refuseEvent(event, properties);
    if (refused) {
      this.refused.push(refused);
      return;
    }
    this.events.push({ event, distinctId, props: properties });
  }

  async flush(): Promise<void> {}
  async shutdown(): Promise<void> {}

  named(event: WorkerEventName) {
    return this.events.filter((e) => e.event === event);
  }
}
