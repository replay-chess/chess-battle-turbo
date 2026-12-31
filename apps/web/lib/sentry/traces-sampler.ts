// Server and edge `tracesSampler` (plan §10.2, AA F-13). Pure, so it is unit-tested and safe
// to import from `sentry.edge.config.ts`.
//
//   /api/health*                                           0
//   /api/webhook/*, /api/checkout, /api/subscription*,
//   /api/billing/*                                         1.0
//   /api/accounts/lichess/callback                         1.0 (auth: the OAuth link, P4 plan §10.2)
//   other /api/accounts/*                                  0.2 (P4 plan §10.2)
//   /api/import/status                                     0.1, and 0 for its 304 polls (dropped after the response,
//                                                          dropNotModifiedPoll: the status is known only then)
//   /api/me                                                0.1
//   /api/train/attempts                                    0.05 (volume: every outbox flush; phase-05 plan §10.2)
//   GET /api/train/weakness with If-None-Match             0 (phase-06 plan §10.2: the TR-5 polling fallback while
//                                                          computing and every revalidation; its 304s are also dropped
//                                                          after the response, dropNotModifiedPoll)
//   other /api/train/*                                     0.1 (phase-05 plan §10.2)
//   /api/coach/*, /coach, /review/<ref>/coach              0.2, and 1.0 when NEXT_PUBLIC_APP_ENV=dev (phase-07 plan §10.2)
//   P8 catalogue reads (CAT-*: /api/legends, /api/openings*,
//   /api/positions*, /api/legacy/pickers)                  0.01, 1.0 when NEXT_PUBLIC_APP_ENV=dev (phase-08 §10.2)
//   /api/learn/* (LRN-*) and POST /api/games (PLAY-1)      0.2, 1.0 when NEXT_PUBLIC_APP_ENV=dev (phase-08 §10.2)
//   /api/internal/tournaments/{slug}/{pairings,start,
//   finalize} (INT-10, INT-11a/b)                          1.0 (phase-12 plan §10.2: joined to the socket's spans)
//   other /api/*                                           0.1
//   pages                                                  1.0 when NEXT_PUBLIC_APP_ENV=dev, else 0.1
//
// An incoming trace (the socket server forwards `sentry-trace`) keeps its parent's decision
// unless the path's rate is 0.

export const DEFAULT_TRACE_RATE = 0.1;
/** `/api/accounts/*` apart from the OAuth callback (phase-04 plan §10.2). */
export const ACCOUNTS_TRACE_RATE = 0.2;
/** `POST /api/train/attempts`, the outbox flush: the busiest P5 route (phase-05 plan §10.2 "train.attempts 0.05"). */
export const TRAIN_ATTEMPTS_TRACE_RATE = 0.05;
/** The coach's API and pages (phase-07 plan §10.2: 0.2 in production, 1.0 on dev). */
export const COACH_TRACE_RATE = 0.2;
const COACH_PAGE = /^\/(?:coach|review\/[^/]+\/coach)$/;
/** P8 catalogue reads: high volume and CDN-cached (phase-08 plan §10.2 "CAT-* 0.01 in production"). */
export const CATALOG_TRACE_RATE = 0.01;
/** P8 member writes and reads: LRN-* and PLAY-1 (phase-08 plan §10.2 "LRN-* and PLAY-1 0.2"). */
export const LEARN_TRACE_RATE = 0.2;
/** P12 INT-10 pairings, INT-11a start, INT-11b finalize: every one traced (phase-12 plan §10.2). */
const TOURNAMENT_INTERNAL = /^\/api\/internal\/tournaments\/[^/]+\/(?:pairings|start|finalize)$/;
/** Polled routes whose 304 answers are never kept (phase-04 plan §10.2: "0 for import.status 304s"). */
const NOT_MODIFIED_DROPPED = ["/api/import/status", "/api/train/weakness"] as const;
/** Conditional GETs of these paths are polls (phase-06 plan §10.2 "0 for the polling fallback"): never sampled. */
const CONDITIONAL_POLLS = ["/api/train/weakness"] as const;

export type SamplerContext = {
  name?: string;
  attributes?: Record<string, unknown>;
  normalizedRequest?: { url?: string; headers?: Record<string, string | string[] | undefined> };
  inheritOrSampleWith?: (fallbackSampleRate: number) => number;
};

const HTTP_METHOD_PREFIX = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s+/i;

function toPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const raw = value.replace(HTTP_METHOD_PREFIX, "");
  if (raw.startsWith("/")) return raw.split(/[?#]/)[0] ?? raw;
  try {
    return new URL(raw).pathname;
  } catch {
    return null;
  }
}

/** The HTTP method of the span being sampled ("POST"), when the span says it. */
export function samplingMethod(ctx: SamplerContext): string | null {
  const attrs = ctx.attributes ?? {};
  const fromAttr = attrs["http.request.method"] ?? attrs["http.method"];
  if (typeof fromAttr === "string" && fromAttr) return fromAttr.toUpperCase();
  const m = typeof ctx.name === "string" ? HTTP_METHOD_PREFIX.exec(ctx.name) : null;
  return m ? m[1]!.toUpperCase() : null;
}

/** P8's public catalogue reads (CAT-1…6) and the legacy /play pickers. `/api/legends/*` are P1's admin routes. */
function isCatalogRead(path: string): boolean {
  return path === "/api/legends" || under(path, "/api/openings") || under(path, "/api/positions") || path === "/api/legacy/pickers";
}

/** The request path of the span being sampled, from the richest source available. */
export function samplingPath(ctx: SamplerContext): string | null {
  const attrs = ctx.attributes ?? {};
  return (
    toPath(ctx.normalizedRequest?.url) ??
    toPath(attrs["url.path"]) ??
    toPath(attrs["http.target"]) ??
    toPath(attrs["http.route"]) ??
    toPath(attrs["next.route"]) ??
    toPath(ctx.name)
  );
}

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function sampleRateForPath(path: string | null, appEnv: string | undefined, method: string | null = null): number {
  if (path === null) return DEFAULT_TRACE_RATE;
  if (path.startsWith("/api/health")) return 0;
  // P10 (plan §10.2; verify-1 M10): the one-click unsubscribe and the push click are token endpoints hit from mail and
  // notifications (never sampled); the account deletion is always traced.
  if (path === "/api/push/clicked" || path === "/api/email/unsubscribe") return 0;
  if (path === "/api/me" && method === "DELETE") return 1;
  if (
    under(path, "/api/webhook") ||
    under(path, "/api/checkout") ||
    path.startsWith("/api/subscription") ||
    under(path, "/api/billing")
  ) {
    return 1;
  }
  if (path === "/api/accounts/lichess/callback") return 1;
  if (under(path, "/api/accounts")) return ACCOUNTS_TRACE_RATE;
  if (isCatalogRead(path)) return appEnv === "dev" ? 1 : CATALOG_TRACE_RATE;
  if (under(path, "/api/learn") || (path === "/api/games" && method === "POST")) return appEnv === "dev" ? 1 : LEARN_TRACE_RATE;
  if (under(path, "/api/me")) return DEFAULT_TRACE_RATE;
  if (path === "/api/train/attempts") return TRAIN_ATTEMPTS_TRACE_RATE;
  if (under(path, "/api/coach") || COACH_PAGE.test(path)) return appEnv === "dev" ? 1 : COACH_TRACE_RATE;
  if (TOURNAMENT_INTERNAL.test(path)) return 1;
  if (under(path, "/api")) return DEFAULT_TRACE_RATE;
  return appEnv === "dev" ? 1 : DEFAULT_TRACE_RATE;
}

/** A conditional request (If-None-Match) to a polled route: the polling fallback, never sampled. */
export function isConditionalPoll(ctx: SamplerContext, path: string | null): boolean {
  if (path === null || !(CONDITIONAL_POLLS as readonly string[]).includes(path)) return false;
  const headers = ctx.normalizedRequest?.headers ?? {};
  const fromAttrs = ctx.attributes?.["http.request.header.if_none_match"];
  return Object.keys(headers).some((k) => k.toLowerCase() === "if-none-match" && headers[k]) || (fromAttrs !== undefined && fromAttrs !== "");
}

export function tracesSampler(ctx: SamplerContext, appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV): number {
  const path = samplingPath(ctx);
  if (isConditionalPoll(ctx, path)) return 0;
  const rate = sampleRateForPath(path, appEnv, samplingMethod(ctx));
  if (rate === 0) return 0;
  return ctx.inheritOrSampleWith ? ctx.inheritOrSampleWith(rate) : rate;
}

type TransactionLike = {
  type?: string;
  transaction?: string;
  request?: { url?: unknown };
  contexts?: { trace?: { data?: Record<string, unknown> }; response?: { status_code?: unknown } };
};

function responseStatus(event: TransactionLike): number | null {
  const fromTrace = event.contexts?.trace?.data?.["http.response.status_code"];
  const fromResponse = event.contexts?.response?.status_code;
  const status = typeof fromTrace === "number" ? fromTrace : typeof fromResponse === "number" ? fromResponse : Number(fromTrace ?? fromResponse);
  return Number.isFinite(status) ? status : null;
}

/**
 * True for a finished transaction the sampler would have given 0 had it known the status: a 304 answer of a polled
 * route (`GET /api/import/status`, phase-04 plan §10.2; `GET /api/train/weakness`, phase-06 plan §10.2).
 * `beforeSendTransaction` drops it (lib/sentry/scrub.ts).
 */
export function dropNotModifiedPoll(event: TransactionLike): boolean {
  if (responseStatus(event) !== 304) return false;
  const path = toPath(event.request?.url) ?? toPath(event.transaction);
  return path !== null && (NOT_MODIFIED_DROPPED as readonly string[]).includes(path);
}
