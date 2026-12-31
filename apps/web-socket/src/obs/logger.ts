// Structured JSON logs (phase-02 plan 10.2): one line per entry with `game`, `ply`, `user`, `phase` fields, never
// emails or tokens. Errors also go to Sentry (game ref and op as tags only; no payloads).
import { createConsoleLogger, type LogFields, type Logger } from "../ports";

export interface LoggerOptions {
  level?: "debug" | "info" | "warn" | "error";
  base?: LogFields;
  /** Called for every `error` entry (src/obs/sentry.ts `reportError`). */
  onError?: (message: string, fields: LogFields | undefined, error: unknown) => void;
  /**
   * Called for every `info`, `warn` and `error` entry that passes `level` (src/obs/sentry.ts `forwardLog`: Sentry Logs).
   * `debug` entries stay on stdout only.
   */
  onLog?: (level: "info" | "warn" | "error", message: string, fields: LogFields | undefined) => void;
}

const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 } as const;

export function createLogger(options: LoggerOptions = {}): Logger {
  const consoleLogger = createConsoleLogger({
    ...(options.level ? { level: options.level } : {}),
    ...(options.base ? { base: options.base } : {}),
  });
  if (!options.onError && !options.onLog) return consoleLogger;
  const onError = options.onError;
  const onLog = options.onLog;
  const min = LEVEL_ORDER[options.level ?? "info"];
  const base = options.base;
  // Reporting must never break the caller, and only entries the console logger would print are forwarded.
  const forward = (level: "info" | "warn" | "error", message: string, fields: LogFields | undefined) => {
    if (!onLog || LEVEL_ORDER[level] < min) return;
    try {
      onLog(level, message, base ? { ...base, ...fields } : fields);
    } catch {
      // ignored on purpose
    }
  };
  return {
    debug: consoleLogger.debug,
    info(message, fields) {
      consoleLogger.info(message, fields);
      forward("info", message, fields);
    },
    warn(message, fields) {
      consoleLogger.warn(message, fields);
      forward("warn", message, fields);
    },
    error(message, fields, error) {
      consoleLogger.error(message, fields, error);
      forward("error", message, fields);
      if (!onError) return;
      try {
        onError(message, fields, error);
      } catch {
        // reporting must never break the caller
      }
    },
  };
}
