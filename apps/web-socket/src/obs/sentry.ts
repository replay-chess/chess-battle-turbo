// Sentry adapters of the socket server (phase-02 plan 10.2). `Sentry.init` runs first in src/instrument.ts
// (errors 100 %, traces 10 %, `sendDefaultPii: false`, metrics on); without SENTRY_DSN every call here is a no-op.
// The per-game `continueTrace` of v1 is gone (socket F-40): errors carry the game ref as a tag instead.
import * as Sentry from "@sentry/node";
import type { LogFields } from "../ports";
import type { MetricsSink } from "./metrics";

/** Only these log fields become Sentry tags (refs, plies and enums; never names, emails or tokens). */
const TAG_FIELDS = ["game", "ply", "phase", "op", "reason", "event", "code"] as const;

function tagsOf(fields: LogFields | undefined): Record<string, string> {
  const tags: Record<string, string> = {};
  if (!fields) return tags;
  for (const key of TAG_FIELDS) {
    const v = fields[key];
    if (v !== undefined && v !== null) tags[key] = String(v).slice(0, 64);
  }
  return tags;
}

/**
 * fix-r27 (audit item 13): the Sentry user of an entry: `{ id }` = the log field `user`, the connection's opaque user
 * reference (`socket.data.userRef`). Never an email or a name; null when the entry names no user.
 */
export function sentryUserOf(fields: LogFields | undefined): { id: string } | null {
  const user = fields?.user;
  return typeof user === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(user) ? { id: user } : null;
}

/** An `error` log entry → a Sentry issue (the logger's `onError`). */
export function reportError(message: string, fields: LogFields | undefined, error: unknown): void {
  Sentry.withScope((scope) => {
    scope.setTags(tagsOf(fields));
    const user = sentryUserOf(fields);
    if (user) scope.setUser(user);
    scope.setExtra("message", message);
    if (error instanceof Error) Sentry.captureException(error);
    else Sentry.captureMessage(error === undefined ? message : `${message}: ${String(error)}`, "error");
  });
}

/** A warning that should be visible in Sentry without an exception (e.g. `ws.restore{result:"journal_newer"}`). */
export function reportWarning(message: string, fields?: LogFields): void {
  Sentry.withScope((scope) => {
    scope.setTags(tagsOf(fields));
    const user = sentryUserOf(fields);
    if (user) scope.setUser(user);
    Sentry.captureMessage(message, "warning");
  });
}

/**
 * An `info` / `warn` / `error` log entry → Sentry Logs (the logger's `onLog`; `enableLogs` in src/instrument.ts).
 * The fields are the structured log fields the JSON line already carries (refs, plies, enums, counts: never emails
 * or tokens, src/obs/logger.ts); undefined and null are dropped, strings are capped.
 */
export function forwardLog(level: "info" | "warn" | "error", message: string, fields: LogFields | undefined): void {
  const attributes: Record<string, string | number | boolean> = {};
  if (fields) {
    for (const [key, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      attributes[key] = typeof v === "string" ? v.slice(0, 256) : v;
    }
  }
  Sentry.logger[level](message, attributes);
}

/** Metrics sink for the 60 s push (src/obs/metrics.ts). */
export function sentryMetricsSink(): MetricsSink {
  return {
    count(name, value, tags) {
      Sentry.metrics.count(name, value, { attributes: tags });
    },
    gauge(name, value, tags, unit) {
      Sentry.metrics.gauge(name, value, { attributes: tags, ...(unit ? { unit } : {}) });
    },
  };
}

export function flushSentry(timeoutMs: number): Promise<boolean> {
  return Sentry.flush(timeoutMs);
}
