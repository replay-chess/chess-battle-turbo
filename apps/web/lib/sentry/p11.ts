// Phase 11 Sentry additions (phase-11 plan §10.3, §11 "Telemetry minimisation"; owner WP-G). Pure, so it is
// unit-tested and safe in the browser, the server and the edge configs.
//
// - `scrubClientEvent`: the browser's beforeSend step after the share-code redaction: drops `request.cookies`, strips
//   the query values `redirect_url`, `email`, `token`, `code`, `session_id` from request URLs, query strings and
//   breadcrumb URLs, and drops an event whose message or exception text carries an email address.
// - `withP11Sampling`: the server/edge tracesSampler gains `0` for P11's polled public route (`/api/system/notice`,
//   WP-F, plan §10.3 "0 for … /api/system/notice, polls"); every other path keeps today's rate.
// Both are safe with every switch off: they only remove data or sample new routes.
import { samplingPath, type SamplerContext } from "./traces-sampler";

/** Query parameters whose values never reach Sentry. */
export const SCRUBBED_QUERY_PARAMS = ["redirect_url", "email", "token", "code", "session_id"] as const;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

/** P11 paths never traced (polls). */
export const P11_UNSAMPLED_PATHS = ["/api/system/notice"] as const;

/** `https://x/a?email=a@b.co&tab=2` → `https://x/a?email=%5Bredacted%5D&tab=2` (relative URLs and bare queries too). */
export function scrubQueryValues(value: string): string {
  if (!value.includes("=")) return value;
  const qIndex = value.indexOf("?");
  const bareQuery = qIndex === -1 && !value.includes("/") && value.includes("=");
  if (qIndex === -1 && !bareQuery) return value;
  const head = bareQuery ? "" : value.slice(0, qIndex + 1);
  const rest = bareQuery ? value : value.slice(qIndex + 1);
  const hashAt = rest.indexOf("#");
  const query = hashAt === -1 ? rest : rest.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : rest.slice(hashAt);
  const params = new URLSearchParams(query);
  let changed = false;
  for (const key of SCRUBBED_QUERY_PARAMS) {
    if (params.has(key)) {
      params.set(key, "[redacted]");
      changed = true;
    }
  }
  return changed ? `${head}${params.toString()}${hash}` : value;
}

type ScrubbableClientEvent = {
  message?: string;
  request?: { url?: string; query_string?: unknown; cookies?: unknown; headers?: Record<string, unknown> };
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { data?: Record<string, unknown> }[];
};

function hasEmail(event: ScrubbableClientEvent): boolean {
  if (event.message && EMAIL_RE.test(event.message)) return true;
  return (event.exception?.values ?? []).some((v) => typeof v.value === "string" && EMAIL_RE.test(v.value));
}

/** The browser's beforeSend step (after the share-code redaction). Returns null to drop the event. */
export function scrubClientEvent<E extends ScrubbableClientEvent>(event: E): E | null {
  if (!event) return event;
  if (hasEmail(event)) return null;
  const req = event.request;
  if (req) {
    delete req.cookies;
    if (req.headers) {
      for (const k of Object.keys(req.headers)) if (k.toLowerCase() === "cookie") delete req.headers[k];
    }
    if (typeof req.url === "string") req.url = scrubQueryValues(req.url);
    if (typeof req.query_string === "string") req.query_string = scrubQueryValues(req.query_string);
  }
  for (const crumb of event.breadcrumbs ?? []) {
    const data = crumb.data;
    if (!data) continue;
    for (const key of ["url", "from", "to"]) {
      if (typeof data[key] === "string") data[key] = scrubQueryValues(data[key] as string);
    }
  }
  return event;
}

/** Wraps a tracesSampler: 0 for P11's unsampled paths, else the base decision. */
export function withP11Sampling(base: (ctx: SamplerContext) => number) {
  return (ctx: SamplerContext): number => {
    const path = samplingPath(ctx);
    if (path && (P11_UNSAMPLED_PATHS as readonly string[]).includes(path)) return 0;
    return base(ctx);
  };
}
