// Install and update events (phase-11 plan §10.1, S22-S23; D13, D14; TST X6). Client events, consent-gated (D6).
// Waiting times are bucketed.
import { z } from "zod";

export const PWA_PLATFORMS = ["chromium", "android", "ios", "ipad"] as const;
export const PWA_PROMPT_TRIGGERS = ["visit2", "first_game", "menu", "settings"] as const;
export const PWA_INSTALL_OUTCOMES = ["accepted", "dismissed", "snoozed", "steps_done"] as const;
export const PWA_UPDATE_SOURCES = ["sw", "poll", "chunk", "socket"] as const;
/** How long an update waited before it was applied (a game in progress defers it). */
export const PWA_WAITED_MS_BUCKETS = ["lt_10s", "lt_1m", "lt_10m", "lt_1h", "gte_1h"] as const;

export const pwaClientEvents = {
  pwa_prompt_shown: z.object({ platform: z.enum(PWA_PLATFORMS), trigger: z.enum(PWA_PROMPT_TRIGGERS) }).strict(),
  pwa_install_result: z.object({ outcome: z.enum(PWA_INSTALL_OUTCOMES) }).strict(),
  /** `appinstalled`. */
  pwa_installed: z.object({}).strict(),
  /** App boot from `start_url=/home?source=pwa`. */
  pwa_launch: z.object({ source: z.literal("pwa") }).strict(),
  pwa_update_shown: z.object({ source: z.enum(PWA_UPDATE_SOURCES), deferred_in_game: z.boolean() }).strict(),
  pwa_update_applied: z.object({ deferred_in_game: z.boolean(), waited_ms_bucket: z.enum(PWA_WAITED_MS_BUCKETS) }).strict(),
  pwa_update_later: z.object({}).strict(),
} as const;

export const pwaEvents = { ...pwaClientEvents } as const;
