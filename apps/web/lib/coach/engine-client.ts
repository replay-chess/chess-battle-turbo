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
  /** ANALYSIS_WORKER_URL or the `webwk` key is missing. */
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

/** One signed `/engine/analyse` call. Never throws. */
export async function analysePosition(input: EngineAnalyseBodyInput, options: EngineClientOptions = {}): Promise<EngineResult> {
  const env = options.env ?? process.env;
  const perf = options.perf ?? (() => performance.now());
  const started = perf();
  const elapsed = () => Math.max(0, Math.round(perf() - started));
  const parsed = EngineAnalyseBody.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "bad_response", ms: elapsed() };
  const origin = workerOrigin(env);
  if (!origin) return { ok: false, reason: "not_configured", detail: "ANALYSIS_WORKER_URL is not set", ms: elapsed() };
  const text = JSON.stringify(parsed.data);
  let headers: Record<string, string>;
  try {
    headers = { ...workerSignature(env, "POST", ENGINE_ANALYSE_PATH, text, (options.nowMs ?? Date.now)()), "content-type": "application/json" };
  } catch (err) {
    if (err instanceof InternalFetchConfigError) return { ok: false, reason: "not_configured", detail: "INTERNAL_API_SECRET has no webwk key", ms: elapsed() };
    throw err;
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
      return { ok: false, reason: "unavailable", detail: budget.aborted ? `no answer within ${options.timeoutMs ?? ENGINE_CLIENT_TIMEOUT_MS} ms` : isConnectError(err) ? "connect error" : "fetch failed", ms: elapsed() };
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
  logEngineFailure(r, body.reqId?.split("-")[0] ?? "engine");
  return r;
};
