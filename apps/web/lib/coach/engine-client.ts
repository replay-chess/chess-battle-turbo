// The web's client of the worker's interactive engine (phase-07 plan §7.6, §7.7, §8.6; D9): `POST
// {ANALYSIS_WORKER_URL}/engine/analyse`, signed with the shared HMAC scheme under the web's worker-only kid `webwk`
// (`workerSignature()` / `workerOrigin()` of lib/services/analysis/kick.ts, the same signing every web → worker call
// uses). The coach's `analyse_position` / `play_moves` tools and the what-if pre-run call it.
//
// Budget: COACH_ENGINE_TIMEOUT_MS (default 5 s; was the contract's fixed 2.5 s, too short from US East to a busy 1-CPU
// worker in Mumbai: the 2026-12 dev browser pass) for the whole call; one retry on a connect error only (nothing was
// sent to the engine), inside that budget. The coach's what-ifs ask for COACH_WHATIF_NODES (default 100k) nodes. The worker clamps `nodes` and answers from its eval cache when it can (`cached`).
// Never throws: every failure is a typed result the caller maps to a tool `is_error` or `fallback{engine_unavailable}`.
// Server-only by its imports (the key ring lives in INTERNAL_API_SECRET).
import {
  ENGINE_ANALYSE_PATH,
  ENGINE_CLIENT_TIMEOUT_MS,
  ENGINE_NODES_MAX,
  ENGINE_NODES_MIN,
  EngineAnalyseBody,
  EngineAnalyseError,
  EngineAnalyseResponse,
  type EngineAnalyseBodyInput,
} from "@repo/contracts/internal/engine";
import { InternalFetchConfigError } from "@/lib/internal/fetch";
import { logger } from "@/lib/logger";
import { workerOrigin, workerSignature } from "@/lib/services/analysis/kick";

type Env = Readonly<Record<string, string | undefined>>;

export type EngineFailure =
  /** ANALYSIS_WORKER_URL or the `webwk` key is missing or unusable (`detail`: an EngineConfigReason), or 401/403. */
  | "not_configured"
  /** The worker did not answer (connection refused, reset, the 2.5 s budget ran out). */
  | "unavailable"
  /** 503 `busy`: the interactive queue is full. */
  | "busy"
  /** 504 `timeout`: the search took over 2 s. */
  | "timeout"
  /** 422: the FEN is not a legal position with a move to search. */
  | "illegal_position"
  /** 422: a move of `moves` is not legal (`at` = its index). */
  | "illegal_moves"
  /** Any other status, or a body that does not match the contract. */
  | "bad_response"
  /** The caller's signal fired (a stop or a deadline). */
  | "aborted";

export type EngineResult =
  | { ok: true; result: EngineAnalyseResponse; ms: number }
  | { ok: false; reason: EngineFailure; status?: number; at?: number; ms: number; detail?: string };

export type EngineTransport = (url: string, init: RequestInit) => Promise<Response>;

export type EngineClientOptions = {
  env?: Env;
  signal?: AbortSignal;
  transport?: EngineTransport;
  /** Wall clock for the signature timestamp (the receiver checks it against its own clock, ±60 s). */
  nowMs?: () => number;
  /** Elapsed-time clock. */
  perf?: () => number;
  timeoutMs?: number;
};

export type EngineClient = (body: EngineAnalyseBodyInput, opts?: { signal?: AbortSignal }) => Promise<EngineResult>;

const CONNECT_ERROR = /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND|UND_ERR_SOCKET|UND_ERR_CONNECT|other side closed/i;

/** True for a fetch failure where nothing reached the engine (a connect error), the one case worth one retry. */
export function isConnectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = (err as Error & { cause?: unknown }).cause;
  const text = `${err.message} ${cause instanceof Error ? `${cause.message} ${(cause as Error & { code?: string }).code ?? ""}` : ""}`;
  return CONNECT_ERROR.test(text);
}

function failureOf(status: number, body: unknown): { reason: EngineFailure; at?: number } {
  const parsed = EngineAnalyseError.safeParse(body);
  const code = parsed.success ? parsed.data.error : null;
  if (status === 503 || code === "busy") return { reason: "busy" };
  if (status === 504 || code === "timeout") return { reason: "timeout" };
  if (code === "illegal_moves") return { reason: "illegal_moves", ...(parsed.success && parsed.data.at !== undefined ? { at: parsed.data.at } : {}) };
  if (code === "illegal_position") return { reason: "illegal_position" };
  if (status === 401 || status === 403) return { reason: "not_configured" };
  return { reason: "bad_response" };
}

/**
 * Why the engine is not configured, by name only (round 7 E): `no_url` (ANALYSIS_WORKER_URL unset or blank),
 * `bad_url` (not an http(s) URL: fetch would fail at once), `no_secret` (INTERNAL_API_SECRET unset), `secret_malformed`
 * (it does not parse as a key ring), `no_webwk_key` (no `webwk` key: the worker would refuse every call).
 */
export type EngineConfigReason = "no_url" | "bad_url" | "no_secret" | "secret_malformed" | "no_webwk_key";

/** The engine's configuration as names only: never a URL, a key or a key id other than the fixed `webwk`. */
export function engineConfig(env: Env = process.env): { configured: true } | { configured: false; reason: EngineConfigReason } {
  const origin = workerOrigin(env);
  if (!origin) return { configured: false, reason: "no_url" };
  if (!isHttpUrl(origin)) return { configured: false, reason: "bad_url" };
  try {
    workerSignature(env, "POST", ENGINE_ANALYSE_PATH, "{}", Date.now());
  } catch (err) {
    if (!(err instanceof InternalFetchConfigError)) return { configured: false, reason: "secret_malformed" };
    if (!env.INTERNAL_API_SECRET?.trim() || /is not set/.test(err.message)) return { configured: false, reason: "no_secret" };
    return { configured: false, reason: /has no webwk key/.test(err.message) ? "no_webwk_key" : "secret_malformed" };
  }
  return { configured: true };
}

function isHttpUrl(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** A fetch failure's error code (`ECONNREFUSED`, `UND_ERR_CONNECT_TIMEOUT`, `CERT_HAS_EXPIRED`, …): a name, never text. */
export function fetchErrorCode(err: unknown): string | null {
  const codeOf = (e: unknown) => {
    const c = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
    return typeof c === "string" && /^[A-Z0-9_]{2,48}$/.test(c) ? c : null;
  };
  const cause = err && typeof err === "object" ? (err as { cause?: unknown }).cause : undefined;
  return codeOf(cause) ?? codeOf(err) ?? (err instanceof Error && /^[A-Za-z]{2,40}$/.test(err.name) && err.name !== "Error" ? err.name : null);
}

/** One signed `/engine/analyse` call. Never throws. */
export async function analysePosition(input: EngineAnalyseBodyInput, options: EngineClientOptions = {}): Promise<EngineResult> {
  const env = options.env ?? process.env;
  const perf = options.perf ?? (() => performance.now());
  const started = perf();
  const elapsed = () => Math.max(0, Math.round(perf() - started));
  const parsed = EngineAnalyseBody.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "bad_response", ms: elapsed() };
  const config = engineConfig(env);
  if (!config.configured) return { ok: false, reason: "not_configured", detail: config.reason, ms: elapsed() };
  const origin = workerOrigin(env) as string;
  const text = JSON.stringify(parsed.data);
  let headers: Record<string, string>;
  try {
    headers = { ...workerSignature(env, "POST", ENGINE_ANALYSE_PATH, text, (options.nowMs ?? Date.now)()), "content-type": "application/json" };
  } catch {
    return { ok: false, reason: "not_configured", detail: "secret_malformed", ms: elapsed() };
  }
  const budget = AbortSignal.timeout(options.timeoutMs ?? ENGINE_CLIENT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, budget]) : budget;
  const transport = options.transport ?? ((url, init) => fetch(url, init));
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (options.signal?.aborted) return { ok: false, reason: "aborted", ms: elapsed() };
    let res: Response;
    try {
      res = await transport(`${origin}${ENGINE_ANALYSE_PATH}`, { method: "POST", headers, body: text, signal, cache: "no-store" });
    } catch (err) {
      if (options.signal?.aborted) return { ok: false, reason: "aborted", ms: elapsed() };
      if (attempt === 1 && !budget.aborted && isConnectError(err)) continue;
      const code = fetchErrorCode(err);
      const what = budget.aborted ? `no answer within ${options.timeoutMs ?? ENGINE_CLIENT_TIMEOUT_MS} ms` : isConnectError(err) ? "connect error" : "fetch failed";
      return { ok: false, reason: "unavailable", detail: code && !budget.aborted ? `${what} (${code})` : what, ms: elapsed() };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.ok) {
      const result = EngineAnalyseResponse.safeParse(body);
      return result.success ? { ok: true, result: result.data, ms: elapsed() } : { ok: false, reason: "bad_response", status: res.status, ms: elapsed() };
    }
    const f = failureOf(res.status, body);
    const detail =
      res.status === 401 ? "the worker refused the signature (401: the webwk key, the signed path or the clock)" : res.status === 403 ? "the worker does not allow this caller (403)" : undefined;
    return { ok: false, status: res.status, ...f, ...(detail ? { detail } : {}), ms: elapsed() };
  }
  return { ok: false, reason: "unavailable", detail: "connect error twice", ms: elapsed() };
}

/**
 * FIX-C round 6 (run 4: a legal what-if on dev got "the engine could not evaluate"): one server log line per failed
 * engine call, with the reason in names only (which env name is missing, the status, the time), never a key or URL.
 */
export function logEngineFailure(r: EngineResult, purpose: string): void {
  if (r.ok || r.reason === "aborted") return;
  logger.warn("coach.engine_call_failed", { purpose, reason: r.reason, status: r.status ?? null, ms: r.ms, detail: r.detail ?? null });
}

/**
 * Round 7 E: the last engine call of this server instance, for `GET /api/health?deep=1` (names and numbers only: the
 * reason enum, the HTTP status, the time it took, when, and which feature asked). Per instance: on Vercel another
 * instance may answer the health call, so ask a what-if and read health a few times.
 */
export type EngineLastCall = { ok: boolean; reason: EngineFailure | null; status: number | null; ms: number; at: string; purpose: string; detail: string | null };

let lastCall: EngineLastCall | null = null;

/** Records a finished call (an aborted one says nothing about the engine and is skipped). */
export function recordEngineCall(r: EngineResult, purpose: string, at: Date = new Date()): void {
  if (!r.ok && r.reason === "aborted") return;
  lastCall = {
    ok: r.ok,
    reason: r.ok ? null : r.reason,
    status: r.ok ? 200 : (r.status ?? null),
    ms: r.ms,
    at: at.toISOString(),
    purpose: /^[a-z_]{1,24}$/.test(purpose) ? purpose : "engine",
    detail: r.ok ? null : (r.detail ?? null)?.slice(0, 120) ?? null,
  };
}

/** The last recorded call, or null (none since this instance started). */
export function engineLastCall(): EngineLastCall | null {
  return lastCall;
}

/** Test seam. */
export function resetEngineLastCallForTests(): void {
  lastCall = null;
}

/** The deep health check's engine block: configuration by name, and this instance's last call. No network. */
export function engineHealth(env: Env = process.env): { configured: boolean; reason?: EngineConfigReason; timeoutMs: number } {
  // (Round 8: no `lastCall`: on Vercel the health route is another function instance than the coach route.)
  const c = engineConfig(env);
  return { configured: c.configured, ...(c.configured ? {} : { reason: c.reason }), timeoutMs: engineTimeoutMs(env) };
}

/** Default COACH_ENGINE_TIMEOUT_MS: the web's whole budget for one engine call. */
export const COACH_ENGINE_TIMEOUT_DEFAULT_MS = 5_000;
/** Default COACH_WHATIF_NODES: a small search for a what-if (an answer in about a second on the 1-CPU worker). */
export const COACH_WHATIF_NODES_DEFAULT = 100_000;

function intEnv(raw: string | undefined, min: number, max: number, fallback: number): number {
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** COACH_ENGINE_TIMEOUT_MS (1–15 s; a bad value reads as the default). */
export function engineTimeoutMs(env: Env = process.env): number {
  return intEnv(env.COACH_ENGINE_TIMEOUT_MS, 1_000, 15_000, Math.max(ENGINE_CLIENT_TIMEOUT_MS, COACH_ENGINE_TIMEOUT_DEFAULT_MS));
}

/** COACH_WHATIF_NODES, clamped into the contract's range (a bad value reads as the default). */
export function whatIfNodes(env: Env = process.env): number {
  return intEnv(env.COACH_WHATIF_NODES, ENGINE_NODES_MIN, ENGINE_NODES_MAX, COACH_WHATIF_NODES_DEFAULT);
}

/** The production engine client (env from the process). */
export const workerEngine: EngineClient = async (body, opts) => {
  const r = await analysePosition(body, { timeoutMs: engineTimeoutMs(), ...(opts?.signal ? { signal: opts.signal } : {}) });
  const purpose = body.reqId?.split("-")[0] ?? "engine";
  logEngineFailure(r, purpose);
  recordEngineCall(r, purpose);
  return r;
};
