// Request scrubbing for server and edge Sentry events (plan §10.2, AA F-13: no IPs, cookies or request bodies).
//
// `sendDefaultPii: false` in @sentry/nextjs 10 removes only the IP. Its requestData integration still copies every
// request header and the parsed cookies into `event.request` (core `DEFAULT_INCLUDE = { cookies, data, headers }`,
// "TODO(v11)"). Those carry the Clerk `__session` JWT, `authorization: Bearer <CRON_SECRET>`, `x-internal-token`
// and, on dev, `x-e2e-token` / `x-perf-token`. This runs as `beforeSend` and `beforeSendTransaction`, so the
// guarantee lives in code and not in Sentry's server-side scrubbing settings.

import { PII_PARAM_NAMES } from "@repo/chess-import/redact";
import { redactShareDeep } from "@/lib/analytics/share-redaction";
import { dropNotModifiedPoll } from "./traces-sampler";

/** Headers kept on events: none of them identify a person or carry a credential. */
export const SENTRY_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  "accept",
  "content-type",
  "content-length",
  "user-agent",
  "x-request-id",
  "x-vercel-id",
  "x-rc-build",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "next-router-prefetch",
  "rsc",
]);

/**
 * Query parameter names whose values are dropped (tokens, tickets, keys, emails; `t`, exactly: P10's one-click
 * unsubscribe token, verify-1 F3, also a lone `query_string` without the path that names it).
 */
const SECRET_PARAM = /token|secret|key|jwt|ticket|code|password|session|auth|email|__clerk|signature|^t$/i;
export const REDACTED = "[redacted]";

type Dict = Record<string, unknown>;
type ScrubbableRequest = {
  headers?: Dict;
  cookies?: unknown;
  data?: unknown;
  query_string?: unknown;
  url?: string;
  env?: unknown;
};
type ScrubbableEvent = { request?: ScrubbableRequest; user?: Dict | null; transaction?: string; extra?: Dict; contexts?: Dict };

// ── The coach (phase-07 plan §10.2 "Scrubbing", §11.3) ─────────────────────────────────────────────────────────
// A coach event never carries the member's question, the prompt or the model's answer: the request body is dropped
// for every route already; on coach URLs (`/api/coach/*`, `/coach`, `/review/<ref>/coach`) the `q` parameter (the
// palette's question) is redacted too, and any `extra` / `contexts` entry named like coach text is removed. The
// context of a verification failure carries rule ids and token types only (lib/coach/ask.server.ts).
const COACH_PATH = /^(?:https?:\/\/[^/]+)?(?:\/api\/coach(?:\/|$|\?)|\/coach(?:\/|$|\?)|\/review\/[^/?#]+\/coach(?:\/|$|\?))/;
/** Keys whose values are coach text (question, prompt, answer) or a position. */
export const COACH_TEXT_KEYS: ReadonlySet<string> = new Set(["question", "q", "prompt", "messages", "answer", "sentences", "text", "content", "fen", "body"]);

/** True for a coach page or API URL (absolute or a path). */
export function isCoachUrl(url: string | undefined | null): boolean {
  return typeof url === "string" && COACH_PATH.test(url.replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+/i, ""));
}

function dropCoachText(bag: Dict | undefined): void {
  if (!bag || typeof bag !== "object") return;
  for (const key of Object.keys(bag)) {
    const value = bag[key];
    if (COACH_TEXT_KEYS.has(key.toLowerCase())) delete bag[key];
    else if (value && typeof value === "object" && !Array.isArray(value)) dropCoachText(value as Dict);
  }
}

// ── Tournament invites (phase-12 D12-8; verify-1-cycle-2 security 1) ─────────────────────────────────────────────
// The join page carries the invite code in `c` (`/t/<slug>/join?c=<code>`): on that URL `c` is dropped like a token,
// also from a lone `query_string` whose event names the join page.
const TOURNAMENT_JOIN_PATH = /^(?:(?:GET|POST|PUT|PATCH|DELETE)\s+)?(?:https?:\/\/[^/]+)?\/t\/[^/?#]+\/join(?:$|[/?#])/i;

/** True for the tournament join page (absolute or a path, or a transaction name such as `GET /t/[slug]/join`). */
export function isTournamentJoinUrl(url: string | undefined | null): boolean {
  return typeof url === "string" && TOURNAMENT_JOIN_PATH.test(url);
}

/** A credential, or a personal value (a provider handle `u`, an email: plan §11.3, FIX-1). */
const dropParam = (name: string) => SECRET_PARAM.test(name) || PII_PARAM_NAMES.has(name.toLowerCase());

function scrubQuery(qs: string, coach = false, join = false): string {
  const params = new URLSearchParams(qs.startsWith("?") ? qs.slice(1) : qs);
  for (const name of [...params.keys()]) if (dropParam(name) || (coach && name === "q") || (join && name === "c")) params.set(name, REDACTED);
  return params.toString();
}

function scrubUrl(url: string, coach = isCoachUrl(url), join = isTournamentJoinUrl(url)): string {
  const q = url.indexOf("?");
  if (q < 0) return url;
  return `${url.slice(0, q)}?${scrubQuery(url.slice(q + 1), coach, join)}`;
}

/**
 * Strips cookies, the body, non-allow-listed headers, secret query values and the IP, and rewrites share codes
 * (`/r/<code>` → `/r/:code`, lib/analytics/share-redaction.ts) anywhere in the event. Mutates and returns.
 */
export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  redactShareDeep(event);
  const req = event.request;
  const coach = isCoachUrl(req?.url) || isCoachUrl(event.transaction);
  const join = isTournamentJoinUrl(req?.url) || isTournamentJoinUrl(event.transaction);
  if (coach) {
    dropCoachText(event.extra);
    dropCoachText(event.contexts);
  }
  if (req) {
    delete req.cookies;
    delete req.data;
    delete req.env;
    if (req.headers && typeof req.headers === "object") {
      const kept: Dict = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (SENTRY_HEADER_ALLOWLIST.has(name.toLowerCase())) kept[name] = value;
      }
      req.headers = kept;
    }
    const drop = (k: string) => dropParam(k) || (coach && k === "q") || (join && k === "c");
    if (typeof req.query_string === "string") req.query_string = scrubQuery(req.query_string, coach, join);
    else if (req.query_string && typeof req.query_string === "object") {
      const q = req.query_string as Dict | [string, string][];
      req.query_string = Array.isArray(q)
        ? q.map(([k, v]) => [k, drop(k) ? REDACTED : v])
        : Object.fromEntries(Object.entries(q).map(([k, v]) => [k, drop(k) ? REDACTED : v]));
    }
    if (typeof req.url === "string") req.url = scrubUrl(req.url, coach, join || isTournamentJoinUrl(req.url));
  }
  if (event.user && typeof event.user === "object") {
    delete event.user.ip_address;
    delete event.user.email;
  }
  return event;
}

type ScrubbableBreadcrumb = { category?: string; message?: string; data?: Dict };

/**
 * Breadcrumbs (fetch, http, navigation): secret query values dropped from their URLs, and on a coach URL the `q`
 * parameter and any coach text in `data` (the question never rides along in a later event's trail).
 */
export function scrubBreadcrumb<B extends ScrubbableBreadcrumb>(crumb: B): B {
  const data = crumb.data;
  if (data && typeof data === "object") {
    for (const key of ["url", "to", "from"]) {
      const value = data[key];
      if (typeof value === "string") data[key] = scrubUrl(value);
    }
    if (isCoachUrl(typeof data.url === "string" ? data.url : null) || isCoachUrl(typeof data.to === "string" ? data.to : null)) dropCoachText(data);
  }
  if (typeof crumb.message === "string" && isCoachUrl(crumb.message)) crumb.message = scrubUrl(crumb.message, true);
  return crumb;
}

/** Sentry.init options for server and edge: one place, both configs. A 304 poll of `/api/import/status` is dropped
 * (phase-04 plan §10.2 "0 for import.status 304s"; the sampler runs before the status is known). */
export const sentryScrubOptions = {
  beforeSend: <E extends ScrubbableEvent>(event: E): E => scrubEvent(event),
  beforeBreadcrumb: <B extends ScrubbableBreadcrumb>(crumb: B): B => scrubBreadcrumb(crumb),
  beforeSendTransaction: <E extends ScrubbableEvent>(event: E): E | null =>
    dropNotModifiedPoll(event as Parameters<typeof dropNotModifiedPoll>[0]) ? null : scrubEvent(event),
};
