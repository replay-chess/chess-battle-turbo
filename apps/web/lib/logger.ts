import { loadedSentry, withSentry } from "@/lib/sentry/lazy";

// The one logger for web code (server, edge and client). `lib/sentry/logger.ts` was merged
// into this file (plan §3.2 H7, AA F-05). Sentry is reached through lib/sentry/lazy.ts, so this module (imported by
// browser components) never puts the SDK into a route's first load (FIX-2).
//
// Rules:
// - Never log bodies, emails, tokens or exception text into a response; context values are
//   ids and small enums only.
// - `error(msg, err, ctx)` sends the error object to Sentry as an exception, so production
//   500s arrive with a stack, the request trace and the context as `extra`.

const isDev = process.env.NODE_ENV === "development";

/**
 * Round 7 E (dev: `coach.engine_call_failed` never showed in the Vercel runtime logs): the console was written only in
 * development, so a deployed server's warn and error lines went to Sentry Logs alone (lazily loaded, and dropped when
 * the function ends first). Vercel's runtime logs are the function's stdout/stderr, so on the server warn and error
 * lines always go to the console as well (info stays Sentry-only, so the logs are not one line per request). The
 * browser's console stays quiet outside development. Context values are ids and small enums only (the rule above).
 */
const serverConsole = typeof window === "undefined" && process.env.NODE_ENV !== "test";

export type LogContext = Record<string, string | number | boolean | null | undefined>;

function getTraceId(): string | undefined {
  const Sentry = loadedSentry();
  const span = Sentry?.getActiveSpan();
  if (!Sentry || !span) return undefined;
  const rootSpan = Sentry.getRootSpan(span);
  return rootSpan?.spanContext().traceId ?? span.spanContext().traceId;
}

function formatPrefix(context?: LogContext): string {
  const parts: string[] = [];
  const traceId = getTraceId();
  if (traceId) parts.push(`trace=${traceId}`);
  if (context) {
    for (const [key, value] of Object.entries(context)) {
      if (value !== undefined) parts.push(`${key}=${value}`);
    }
  }
  return parts.length > 0 ? `[${parts.join(" ")}]` : "";
}

/**
 * fix-r27 (audit item 11): what Sentry Logs gets. The message alone (`api`, `billing.activation_unknown_checkout`), so
 * every line of one kind groups and can be counted, and the context as structured attributes (`route`, `status`,
 * `durationMs`, …) that can be filtered and aggregated. Before, the context and the trace id were baked into the
 * message, which made every line unique. Sentry attaches the trace itself. Null and undefined values are left out
 * (an attribute is a string, a number or a boolean). The console line keeps the `[k=v …] message` form.
 */
export function logAttributes(context?: LogContext): Record<string, string | number | boolean> | undefined {
  if (!context) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * fix-r27 (audit item 1): Sentry counted ~3,100 web error items in 30 days as discarded by the SDK (`network_error`),
 * each paired with a discarded log item, at every hour of the day, and a third of the server errors of the 31 Dec
 * database incident; spans and metrics were never discarded, and the browser tunnel was measured working. The pair is
 * what `logger.error(msg, err)` sends, so the likely source is a server report made after the SDK's end-of-request
 * flush (from after(), a streamed server component, a fire-and-forget promise): still in flight when the platform
 * suspends the function, failed when it resumes. A server-side error report now keeps the function alive (the
 * platform's waitUntil, Vercel's request context) until it is sent, at most 2 s. Never throws; a no-op in the browser
 * and where there is no waitUntil.
 */
export function keepAliveUntilSent(
  Sentry: { flush(timeout?: number): PromiseLike<boolean> },
  waitUntil: ((task: Promise<unknown>) => void) | undefined = platformWaitUntil(),
): void {
  if (typeof window !== "undefined") return;
  try {
    const sent = Promise.resolve(Sentry.flush(2000)).then(
      () => undefined,
      () => undefined,
    );
    waitUntil?.(sent);
  } catch {
    // Telemetry never breaks the app.
  }
}

/** Vercel's `waitUntil` for the request in flight (what @vercel/functions reads), or undefined. */
function platformWaitUntil(): ((task: Promise<unknown>) => void) | undefined {
  try {
    const store = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as
      | { get?: () => { waitUntil?: (task: Promise<unknown>) => void } | undefined }
      | undefined;
    const ctx = store?.get?.();
    return typeof ctx?.waitUntil === "function" ? ctx.waitUntil.bind(ctx) : undefined;
  } catch {
    return undefined;
  }
}

function prefixed(message: string, context?: LogContext): string {
  const prefix = formatPrefix(context);
  return prefix ? `${prefix} ${message}` : message;
}

/**
 * Sends `err` to Sentry as an exception. A non-Error value (a string, a rejected plain
 * object) is wrapped so Sentry still gets a stack for the call site; the original value's
 * type is kept in `extra`, never its content (it can carry user input).
 */
function captureError(message: string, err: unknown, context?: LogContext): void {
  const extra: Record<string, unknown> = { ...context, log_message: message };
  if (err instanceof Error) {
    withSentry((Sentry) => {
      Sentry.captureException(err, { extra });
      keepAliveUntilSent(Sentry);
    });
    return;
  }
  extra.thrown_type = err === null ? "null" : typeof err;
  const wrapped = new Error(message);
  withSentry((Sentry) => {
    Sentry.captureException(wrapped, { extra });
    keepAliveUntilSent(Sentry);
  });
}

export const logger = {
  info(message: string, context?: LogContext): void {
    const formatted = prefixed(message, context);
    if (isDev) console.log(formatted);
    withSentry((Sentry) => Sentry.logger.info(message, logAttributes(context)));
  },

  warn(message: string, context?: LogContext): void {
    const formatted = prefixed(message, context);
    if (isDev || serverConsole) console.warn(formatted);
    withSentry((Sentry) => Sentry.logger.warn(message, logAttributes(context)));
  },

  /**
   * Logs at error level. With `err`, also reports it to Sentry as an exception with
   * `context` as `extra` (AA F-05). Without `err`, it is a log line only.
   */
  error(message: string, err?: unknown, context?: LogContext): void {
    const formatted = prefixed(message, context);
    if (isDev) {
      if (err !== undefined) {
        console.error(formatted, err);
      } else {
        console.error(formatted);
      }
    } else if (serverConsole) {
      // The error's name only (its message or stack can carry user input; Sentry gets the object itself).
      console.error(err instanceof Error ? `${formatted} (${err.name})` : formatted);
    }
    withSentry((Sentry) => {
      Sentry.logger.error(message, logAttributes(context));
      keepAliveUntilSent(Sentry);
    });
    if (err !== undefined) captureError(message, err, context);
  },

  debug(message: string, context?: LogContext): void {
    if (isDev) {
      const formatted = prefixed(message, context);
      console.log(formatted);
    }
  },
};
