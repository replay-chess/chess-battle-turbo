// Offline events (phase-11 plan §10.1, S19; TST X6). Client events, consent-gated (D6); `offline_viewed` is queued
// while offline and sent when the connection returns. Durations are bucketed.
import { z } from "zod";

/** Next.js route template, not the concrete URL. */
const routeTemplate = z.string().regex(/^\/[A-Za-z0-9_\-/[\]().]{0,127}$/);

export const OFFLINE_ITEM_KINDS = ["bank", "bot", "lessons", "review"] as const;
/** How long the device was offline. */
export const OFFLINE_MS_BUCKETS = ["lt_10s", "lt_1m", "lt_10m", "lt_1h", "gte_1h"] as const;

export const offlineClientEvents = {
  offline_viewed: z.object({ path_template: routeTemplate }).strict(),
  offline_item_opened: z.object({ kind: z.enum(OFFLINE_ITEM_KINDS) }).strict(),
  offline_back_online: z.object({ offline_ms_bucket: z.enum(OFFLINE_MS_BUCKETS) }).strict(),
} as const;

/** The bucket of an offline duration (ms). */
export function offlineMsBucket(ms: number): (typeof OFFLINE_MS_BUCKETS)[number] {
  if (ms < 10_000) return "lt_10s";
  if (ms < 60_000) return "lt_1m";
  if (ms < 600_000) return "lt_10m";
  if (ms < 3_600_000) return "lt_1h";
  return "gte_1h";
}

export const offlineEvents = { ...offlineClientEvents } as const;
