// The worker's interactive engine endpoint (phase-07 plan §7.7, D9; interface check §2): `POST /engine/analyse`, the
// coach's `analyse_position` / `play_moves` tools and the what-if pre-run. The web signs it with kid `webwk` (ops with
// `opswk` for the deploy smoke and k6) through ./auth.ts signInternal(); the worker verifies with verifyInternal() and
// WORKER_POLICY before it parses a body. It runs on a dedicated interactive Stockfish process (Threads=1, Hash=64,
// started lazily, exited after ENGINE_INTERACTIVE_IDLE_MS), one search at a time with a queue of ENGINE_QUEUE_MAX,
// and reads/writes P3's SQLite eval cache keyed (epd, multipv) with `nodes ≥ requested`.
//
// The response carries UCI only: the web converts PVs to SAN with chess.js. Errors are the worker's `{ error }` bodies
// (WK/src/http/server.ts convention), mapped by the web to tool `is_error` results or `fallback{engine_unavailable}`.
import { z } from "zod";
import { Uci } from "../http/common";

export { ENGINE_ANALYSE_PATH } from "./auth";

/** Node budget per search (§7.7): requests are clamped to this range; the default ≈ 0.3–0.5 s on 0.75 of an A1 core. */
export const ENGINE_NODES_MIN = 50_000;
export const ENGINE_NODES_MAX = 400_000;
export const ENGINE_NODES_DEFAULT = 250_000;
/** Lines per search (the coach asks for 1–3). */
export const ENGINE_MULTIPV_MAX = 3;
/** Moves the caller may play from `fen` before the search (`play_moves`), and the longest PV returned. */
export const ENGINE_MOVES_MAX = 12;
export const ENGINE_PV_MAX = 12;
/** One search may take this long before the worker answers 504 `timeout`. */
export const ENGINE_SEARCH_TIMEOUT_MS = 2_000;
/** Searches waiting behind the running one; a fuller queue, or a wait over ENGINE_QUEUE_WAIT_MS, answers 503 `busy`. */
export const ENGINE_QUEUE_MAX = 4;
export const ENGINE_QUEUE_WAIT_MS = 1_000;
/** The web's whole budget for one call (sign, send, queue, search); one retry on connect errors only (§7.6). */
export const ENGINE_CLIENT_TIMEOUT_MS = 2_500;
/** Bodies are tiny (a FEN and ≤ 12 UCI moves); the worker refuses larger ones (413). */
export const ENGINE_ANALYSE_BODY_MAX_BYTES = 1_024;
/** The default idle time after which the interactive process exits (`ENGINE_INTERACTIVE_IDLE_MS`). */
export const ENGINE_INTERACTIVE_IDLE_MS_DEFAULT = 600_000;

/** A request id the caller chooses (the coach request id + tool index): logs and spans only. */
export const EngineReqId = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

export const EngineAnalyseBody = z.strictObject({
  v: z.literal(1),
  /** Legality is checked by the worker with chess.js (422 `illegal_position`); the shape here only bounds it. */
  fen: z.string().min(1).max(100),
  moves: z.array(Uci).max(ENGINE_MOVES_MAX).optional(),
  multipv: z.int().min(1).max(ENGINE_MULTIPV_MAX),
  nodes: z.int().min(ENGINE_NODES_MIN).max(ENGINE_NODES_MAX).default(ENGINE_NODES_DEFAULT),
  reqId: EngineReqId,
});
export type EngineAnalyseBody = z.infer<typeof EngineAnalyseBody>;
/** What a caller builds (before the default `nodes`). */
export type EngineAnalyseBodyInput = z.input<typeof EngineAnalyseBody>;

/** One principal variation, White's view: exactly one of `cp` / `mate` is set (mate > 0 = White mates). */
export const EngineLineResult = z
  .object({
    cp: z.int().min(-100_000).max(100_000).nullable(),
    mate: z.int().min(-500).max(500).nullable(),
    pvUci: z.array(Uci).min(1).max(ENGINE_PV_MAX),
  })
  .refine((l) => (l.cp === null) !== (l.mate === null), { message: "exactly one of cp and mate", path: ["cp"] });
export type EngineLineResult = z.infer<typeof EngineLineResult>;

/** 200. `fen` = the searched position (after `moves`); `cached` = served from the eval cache with nodes ≥ requested. */
export const EngineAnalyseResponse = z.object({
  fen: z.string().min(1).max(100),
  nodes: z.int().min(0),
  depth: z.int().min(0).max(255),
  cached: z.boolean(),
  ms: z.int().min(0),
  lines: z.array(EngineLineResult).min(1).max(ENGINE_MULTIPV_MAX),
});
export type EngineAnalyseResponse = z.infer<typeof EngineAnalyseResponse>;

/**
 * The worker's error bodies for this path and their statuses. `invalid_json` / `invalid_body` are the worker's 400
 * spellings (the plan's `validation_failed`); a position the side to move has no legal move in (mate, stalemate) is
 * `illegal_position` too, since there is nothing to search.
 */
export const ENGINE_ANALYSE_ERROR_STATUS = {
  invalid_json: 400,
  invalid_body: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  payload_too_large: 413,
  illegal_position: 422,
  illegal_moves: 422,
  internal: 500,
  busy: 503,
  timeout: 504,
} as const;
export type EngineAnalyseErrorCode = keyof typeof ENGINE_ANALYSE_ERROR_STATUS;
export const ENGINE_ANALYSE_ERROR_CODES = Object.keys(ENGINE_ANALYSE_ERROR_STATUS) as [EngineAnalyseErrorCode, ...EngineAnalyseErrorCode[]];

export const EngineAnalyseError = z.object({
  error: z.enum(ENGINE_ANALYSE_ERROR_CODES),
  /** `illegal_moves`: the index of the first illegal move in `moves`. */
  at: z.int().min(0).max(ENGINE_MOVES_MAX - 1).optional(),
});
export type EngineAnalyseError = z.infer<typeof EngineAnalyseError>;
