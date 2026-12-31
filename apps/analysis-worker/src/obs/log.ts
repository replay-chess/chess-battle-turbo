// One JSON line per event on stdout/stderr (docker logs). Fields are values the caller chose: never a URL with a
// password, a key or a user's name (refs and ids only, plan §10.2 "no names").
import type { LogLevel } from "../config/env";

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function serialise(value: unknown): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message, code: (value as { code?: unknown }).code };
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** Where forwarded entries go (obs/telemetry.ts `log`: Sentry Logs). */
export type LogForwarder = (level: "info" | "warn" | "error", msg: string, fields: LogFields) => void;

/**
 * fix-r27 (audit item 5): which `info` entries are forwarded. Every `warn` and `error` is; of `info` only the job
 * lifecycle summaries (the runner's `job done` / `job failed` / `job released`, one per job) and the boot line, so
 * Sentry Logs gets a few lines per job, never the per-step chatter.
 */
export function forwardsInfo(msg: string): boolean {
  return /^job (done|failed|released)\b/.test(msg) || msg === "worker booting" || msg === "backup done";
}

export function createLogger(
  level: LogLevel,
  base: LogFields = {},
  write: (line: string, level: LogLevel) => void = (line, lvl) =>
    (lvl === "error" || lvl === "warn" ? process.stderr : process.stdout).write(`${line}\n`),
  /** Also called for every `warn` and `error` entry and the `info` ones `forwardsInfo` names, when they pass `level`. */
  forward?: LogForwarder,
): Logger {
  const min = RANK[level];
  const emit = (lvl: LogLevel, msg: string, fields?: LogFields) => {
    if (RANK[lvl] < min) return;
    const record: LogFields = { t: new Date().toISOString(), level: lvl, msg, ...base };
    for (const [k, v] of Object.entries(fields ?? {})) record[k] = serialise(v);
    write(JSON.stringify(record), lvl);
    if (!forward || lvl === "debug" || (lvl === "info" && !forwardsInfo(msg))) return;
    // Reporting must never break the caller.
    try {
      forward(lvl, msg, { ...base, ...fields });
    } catch {
      // ignored on purpose
    }
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (fields) => createLogger(level, { ...base, ...fields }, write, forward),
  };
}

/**
 * A log entry's fields as Sentry Logs attributes (strings, numbers, booleans). An Error becomes its name and code
 * (`<key>` and `<key>_code`), never its message (it can carry a provider's answer); a bigint its digits; other objects
 * are left out; strings are capped at 256 characters; undefined and null are dropped.
 */
export function logAttributesOf(fields: LogFields): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    if (v instanceof Error) {
      out[key] = v.name.slice(0, 64);
      const code = (v as { code?: unknown }).code;
      if (typeof code === "string" || typeof code === "number") out[`${key}_code`] = String(code).slice(0, 64);
    } else if (typeof v === "string") out[key] = v.slice(0, 256);
    else if (typeof v === "number") {
      if (Number.isFinite(v)) out[key] = v;
    } else if (typeof v === "boolean") out[key] = v;
    else if (typeof v === "bigint") out[key] = v.toString();
  }
  return out;
}

/** A logger that drops everything (unit tests). */
export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};
