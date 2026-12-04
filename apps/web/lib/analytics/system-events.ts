// System telemetry (plan §10.1): rate limits, session expiry, payment banner, API error toasts.
//
// Every event is declared in `@repo/analytics` (src/events/system.ts). This module imports TYPES only from it, so
// zod never reaches the browser bundle; the e2e telemetry fixture parses what is captured against the schemas.
//
// `trackSystem()`:
// - mirrors the event into the test sink first (`pushToTelemetrySink`, test builds only; CI has no PostHog key);
// - sends to PostHog only when it is loaded and the page is not a `/dev/**` demo;
// - never throws, and never sends query text, emails or ids other than refs (the schemas allow none).
import type { EventProps, SystemClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { ENDPOINT_IDS, endpoints } from "@/lib/api/endpoints";
import type { SlowRequestReport } from "@/lib/api/errors";
import type { SlowDocument } from "./slow-document";
import { pushToTelemetrySink } from "./shell-events";

export type { SystemClientEventName };
export type SystemEventProps<N extends SystemClientEventName> = EventProps<N>;

function onDevRoute(): boolean {
  if (typeof window === "undefined") return false;
  const p = window.location.pathname;
  return p === "/dev" || p.startsWith("/dev/");
}

export function trackSystem<N extends SystemClientEventName>(name: N, props: SystemEventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (onDevRoute()) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the UI.
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Property helpers (closed formats; see the regexes in packages/analytics/src/events/system.ts)
// ---------------------------------------------------------------------------------------------------------------

const PATH_TO_ROUTE_ID: ReadonlyMap<string, string> = new Map(
  (Object.keys(endpoints) as (keyof typeof endpoints)[]).map((k) => [endpoints[k], ENDPOINT_IDS[k]]),
);

/** The registry id (`catalog.openings.index`) of an `/api/*` path, or "unknown" when it is not registered. */
export function routeIdForPath(path: string | undefined): string {
  if (!path) return "unknown";
  const bare = path.split("?")[0] ?? path;
  return PATH_TO_ROUTE_ID.get(bare) ?? "unknown";
}

const BUCKET_RE = /^[a-z][a-z0-9_.:-]{0,63}$/;

/** A rate-limit bucket id from an error's `details.bucket`, or "unknown". */
export function bucketOf(details: Record<string, unknown> | undefined): string {
  const b = details?.bucket;
  return typeof b === "string" && BUCKET_RE.test(b) ? b : "unknown";
}

/**
 * Families whose second segment is an id, a ref or a slug: the template keeps the family and replaces the value
 * (`/game/abc123` → `/game/[id]`). Everything else keeps its static segments.
 */
const DYNAMIC_FAMILIES: ReadonlySet<string> = new Set([
  "game",
  "profile",
  "join",
  "join-tournament",
  "position",
  "tournament",
  "legends",
  "openings",
  "analysis",
  "challenge",
  "blog",
]);

const STATIC_SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The route template of a pathname for analytics (`route_template`): never the concrete URL, so no refs, slugs
 * or query text leave the browser. Unknown dynamic-looking segments become `[id]`.
 */
export function routeTemplateOf(pathname: string): string {
  const parts = pathname.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  const out: string[] = [];
  parts.slice(0, 6).forEach((seg, i) => {
    if (i === 1 && DYNAMIC_FAMILIES.has(parts[0]!)) out.push("[id]");
    else out.push(STATIC_SEGMENT.test(seg) ? seg : "[id]");
  });
  return `/${out.join("/")}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Slow requests (fix-r3, lost-request diagnostics)
// ---------------------------------------------------------------------------------------------------------------

/** Every static segment of a registered /api path: anything else in a request path is an id, a code or a slug. */
const STATIC_API_SEGMENTS: ReadonlySet<string> = new Set([
  ...Object.values(endpoints as Record<string, string>).flatMap((p) => p.split("/").filter((seg) => seg !== "" && !seg.startsWith("{"))),
  // Registry paths the client map does not list (search, the CHL-3/4 actions, the game sub-resources).
  ...["search", "legends", "accept", "decline", "status", "legend", "checkpoint", "complete", "pgn", "prefs", "challenges", "games"],
]);

/** `/api/challenges/AB12CD34/accept` → `/api/challenges/[id]/accept`: registered static segments only. */
export function apiRouteTemplateOf(path: string): string {
  const parts = (path.split("?")[0] ?? path).split("#")[0]!.split("/").filter(Boolean).slice(0, 8);
  if (parts.length === 0) return "/";
  // `api` and the family (`/api/<family>/…`) are never ids; deeper segments only when registered.
  return `/${parts.map((seg, i) => (STATIC_API_SEGMENTS.has(seg) || (i <= 1 && /^[a-z][a-z-]{0,30}$/.test(seg)) ? seg : "[id]")).join("/")}`;
}

const METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const MAX_DURATION_MS = 600_000;

/** `slow_request` for an api() call (lib/api/client.ts). Never throws. */
export function trackSlowRequest(report: SlowRequestReport): void {
  if (!METHODS.has(report.method)) return;
  trackSystem("slow_request", {
    kind: "api",
    route: apiRouteTemplateOf(report.path),
    method: report.method as "GET",
    cls: report.cls,
    phase: report.phase,
    attempt: report.attempt,
    hedged: report.hedged,
    hedge_won: report.hedgeWon,
    outcome: report.outcome,
    duration_ms: Math.min(MAX_DURATION_MS, Math.max(0, Math.round(report.durationMs))),
    ...(report.reachMs !== null ? { reach_ms: Math.round(report.reachMs) } : {}),
  });
}

/** `slow_request` for this page's own slow load (instrumentation-client.ts, ./slow-document.ts). Never throws. */
export function reportSlowDocument(slow: SlowDocument): void {
  try {
    trackSystem("slow_request", {
      kind: "document",
      route: routeTemplateOf(window.location.pathname),
      method: "GET",
      cls: "document",
      phase: slow.phase,
      attempt: 1,
      hedged: false,
      hedge_won: false,
      outcome: "ok",
      duration_ms: Math.min(MAX_DURATION_MS, Math.max(0, slow.durationMs)),
      sw: slow.sw,
      ...(slow.reachMs !== null ? { reach_ms: slow.reachMs } : {}),
    });
  } catch {
    // Telemetry never breaks the page.
  }
}
