// Queue metrics and server events (phase-09 plan 9.7, 10.2, 10.4). Metric names are the plan's; samples are pushed
// as p50/p99/max gauges by the 60 s Sentry push (obs/metrics.ts).
import type { QueueGroup } from "@repo/game-core/matchmaking/types";
import type { Metrics, Telemetry } from "../ports";

export const QUEUE_METRICS = {
  joinMs: "ws.queue.join_ms",
  size: "ws.queue.size",
  waitMs: "ws.queue.wait_ms",
  matchCreateMs: "ws.match_create_ms",
  matchToJoinMs: "ws.match_to_join_ms",
  createFailures: "ws.queue.create_failures",
  createTransient: "ws.queue.create_transient",
  /** A matched game whose statement committed after its budget and that no retry adopted: aborted (stale). */
  orphanAborted: "ws.queue.orphan_aborted",
  /** createMatchedGame inserted nothing on purpose: a member already plays a live game ("busy") or a friend game for
   *  one of them is being created ("locked"). FIX-3. */
  createRefused: "ws.queue.create_refused",
} as const;

/** The queue size is sampled at most this often per bucket while it is non-empty. */
export const QUEUE_SIZE_EVERY_MS = 10_000;

export type WaitOutcome = "matched" | "timeout" | "cancelled" | "disconnected" | "moved" | "error";

export function sampleWait(metrics: Metrics, ms: number, group: QueueGroup, outcome: WaitOutcome, merged = false): void {
  metrics.sample(QUEUE_METRICS.waitMs, ms, { group, outcome, merged });
}

/** Server product events of the queue (AN `playServerEvents`): `app_env` is stamped like the game events. */
export function captureQueueEvent(
  telemetry: Telemetry,
  appEnv: string,
  event: "queue_matched" | "queue_no_show" | "game_created" | "rating_changed" | "ratings_repaired",
  distinctId: string,
  props: Record<string, string | number | boolean | null>,
): void {
  telemetry.capture(event, distinctId, { app_env: appEnv, ...props });
}
