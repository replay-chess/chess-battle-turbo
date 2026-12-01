// Error-page events (phase-11 plan §10.1, S16-S18; TST X6). Client events, consent-gated (D6). Route templates
// (`/game/[gameId]`), never the concrete URL; the referrer's host only; search lengths and counts, never the query.
import { z } from "zod";

/** Next.js route template, not the concrete URL (same rule as ./system.ts). */
const routeTemplate = z.string().regex(/^\/[A-Za-z0-9_\-/[\]().]{0,127}$/);
/** A referrer hostname, or `direct` / `internal`. */
const referrerHost = z.string().regex(/^(direct|internal|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)$/).max(253);
const count = (max = 1000) => z.number().int().min(0).max(max);

export const ERROR_404_VARIANTS = ["signed_out", "signed_in", "missing_game"] as const;
export const ERROR_500_BOUNDARIES = ["app", "marketing", "root"] as const;
/** Search result types (CT http/search SearchType). */
export const ERROR_SEARCH_TYPES = ["page", "help", "legend", "position", "opening", "game"] as const;

export const errorsClientEvents = {
  error_404_viewed: z
    .object({ path_template: routeTemplate, variant: z.enum(ERROR_404_VARIANTS), referrer_host: referrerHost })
    .strict(),
  error_404_search: z.object({ q_len: count(64), results: count(30) }).strict(),
  error_404_result_clicked: z.object({ type: z.enum(ERROR_SEARCH_TYPES), rank: count(30) }).strict(),
  error_500_viewed: z
    .object({ boundary: z.enum(ERROR_500_BOUNDARIES), route_template: routeTemplate, digest_present: z.boolean() })
    .strict(),
  error_500_retry: z.object({ attempt: count(20), succeeded: z.boolean() }).strict(),
  error_500_report_sent: z.object({ has_message: z.boolean(), via: z.enum(["sentry", "api"]) }).strict(),
} as const;

export const errorsEvents = { ...errorsClientEvents } as const;
