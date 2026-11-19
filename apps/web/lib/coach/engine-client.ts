// The web's client of the worker's interactive engine (phase-07 plan §7.6, §7.7, §8.6; D9): `POST
// {ANALYSIS_WORKER_URL}/engine/analyse`, signed with the shared HMAC scheme under the web's worker-only kid `webwk`
// (`workerSignature()` / `workerOrigin()` of lib/services/analysis/kick.ts, the same signing every web → worker call
// uses). The coach's `analyse_position` / `play_moves` tools and the what-if pre-run call it.
//
// Budget: ENGINE_CLIENT_TIMEOUT_MS (2.5 s) for the whole call; one retry on a connect error only (nothing was sent to
// the engine), inside that budget. The worker clamps `nodes` and answers from its eval cache when it can (`cached`).
// Never throws: every failure is a typed result the caller maps to a tool `is_error` or `fallback{engine_unavailable}`.
// Server-only by its imports (the key ring lives in INTERNAL_API_SECRET).
import {
  ENGINE_ANALYSE_PATH,
  ENGINE_CLIENT_TIMEOUT_MS,
  EngineAnalyseBody,
  EngineAnalyseError,
  EngineAnalyseResponse,
  type EngineAnalyseBodyInput,
} from "@repo/contracts/internal/engine";
import { InternalFetchConfigError } from "@/lib/internal/fetch";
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
  | { ok: false; reason: EngineFailure; status?: number; at?: number; ms: number };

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
  if (!origin) return { ok: false, reason: "not_configured", ms: elapsed() };
  const text = JSON.stringify(parsed.data);
  let headers: Record<string, string>;
  try {
    headers = { ...workerSignature(env, "POST", ENGINE_ANALYSE_PATH, text, (options.nowMs ?? Date.now)()), "content-type": "application/json" };
  } catch (err) {
    if (err instanceof InternalFetchConfigError) return { ok: false, reason: "not_configured", ms: elapsed() };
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
      return { ok: false, reason: "unavailable", ms: elapsed() };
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
    return { ok: false, status: res.status, ...failureOf(res.status, body), ms: elapsed() };
  }
  return { ok: false, reason: "unavailable", ms: elapsed() };
}

/** The production engine client (env from the process). */
export const workerEngine: EngineClient = (body, opts) => analysePosition(body, opts?.signal ? { signal: opts.signal } : {});
