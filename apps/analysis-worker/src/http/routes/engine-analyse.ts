// POST /engine/analyse (phase-07 plan §7.7, D9, task E1): the coach's interactive engine search. The web signs it with
// kid `webwk` (ops with `opswk`: the post-deploy smoke and k6), and http/server.ts checks size (≤ 1 KB, 413), the HMAC
// (401) and the caller allow-list (403) before this file sees a byte. Here:
//
//   1. JSON (400 `invalid_json`);
//   2. the node budget: a numeric `nodes` is clamped into [ENGINE_NODES_MIN, ENGINE_INTERACTIVE_NODES_MAX] (the env
//      ceiling, ≤ ENGINE_NODES_MAX) instead of refused, and an absent one takes ENGINE_INTERACTIVE_NODES_DEFAULT, so a
//      caller asking for more than this box allows still gets an answer at the budget it allows;
//   3. the contract body (`EngineAnalyseBody`, strict: 400 `invalid_body`);
//   4. a per-caller token bucket (30 requests a second, §7.7 "Limits"; only Vercel and ops call it) → 503 `busy`;
//   5. the interactive lane (engine/interactive.ts): 200, 422 `illegal_position` / `illegal_moves {at}`, 503 `busy`,
//      504 `timeout`.
// The reqId is logged; the FEN is not (a position is not personal, but logs stay lean).
import {
  ENGINE_NODES_DEFAULT,
  ENGINE_NODES_MAX,
  ENGINE_NODES_MIN,
  EngineAnalyseBody,
  type EngineAnalyseError,
  type EngineAnalyseResponse,
} from "@repo/contracts/internal/engine";
import type { InteractiveEngine } from "../../engine/interactive";
import type { Logger } from "../../obs/log";
import type { Clock } from "../../scheduler/clock";

/** §7.7 "Limits": requests per second per caller (an in-process token bucket; Caddy has no per-route limiter). */
export const ENGINE_RATE_PER_SEC = 30;

export type EngineAnalyseOutcome =
  | { status: 200; body: EngineAnalyseResponse }
  | { status: 400 | 422 | 500 | 503 | 504; body: EngineAnalyseError };

export interface EngineAnalyseSettings {
  /** ENGINE_INTERACTIVE_NODES_DEFAULT (the budget of a request without `nodes`). */
  nodesDefault: number;
  /** ENGINE_INTERACTIVE_NODES_MAX (the ceiling a request is clamped to). */
  nodesMax: number;
  ratePerSec?: number;
}

/** The node budget a request gets (see the header, step 2). Non-numbers are left for the schema to refuse. */
export function clampNodes(raw: unknown, settings: Pick<EngineAnalyseSettings, "nodesDefault" | "nodesMax">): unknown {
  const ceiling = Math.max(ENGINE_NODES_MIN, Math.min(ENGINE_NODES_MAX, settings.nodesMax));
  if (raw === undefined) return Math.max(ENGINE_NODES_MIN, Math.min(ceiling, settings.nodesDefault));
  if (typeof raw !== "number" || !Number.isInteger(raw)) return raw;
  return Math.max(ENGINE_NODES_MIN, Math.min(ceiling, raw));
}

/** A token bucket per caller kid: `ratePerSec` tokens, refilled continuously. */
export class CallerBuckets {
  private readonly buckets = new Map<string, { tokens: number; atMs: number }>();
  constructor(
    private readonly ratePerSec: number,
    private readonly nowMs: () => number,
  ) {}

  take(caller: string): boolean {
    const now = this.nowMs();
    const b = this.buckets.get(caller) ?? { tokens: this.ratePerSec, atMs: now };
    b.tokens = Math.min(this.ratePerSec, b.tokens + ((now - b.atMs) / 1000) * this.ratePerSec);
    b.atMs = now;
    if (b.tokens < 1) {
      this.buckets.set(caller, b);
      return false;
    }
    b.tokens -= 1;
    this.buckets.set(caller, b);
    return true;
  }
}

export type EngineAnalyseRoute = (json: unknown, caller: string) => Promise<EngineAnalyseOutcome>;

export function engineAnalyseRoute(
  engine: Pick<InteractiveEngine, "analyse">,
  settings: EngineAnalyseSettings,
  deps: { clock: Clock; log: Logger },
): EngineAnalyseRoute {
  const buckets = new CallerBuckets(settings.ratePerSec ?? ENGINE_RATE_PER_SEC, () => deps.clock.now());
  return async (json, caller) => {
    if (json === undefined) return { status: 400, body: { error: "invalid_json" } };
    const withNodes =
      json !== null && typeof json === "object" && !Array.isArray(json)
        ? { ...(json as Record<string, unknown>), nodes: clampNodes((json as Record<string, unknown>).nodes, settings) }
        : json;
    const parsed = EngineAnalyseBody.safeParse(withNodes);
    if (!parsed.success) return { status: 400, body: { error: "invalid_body" } };
    if (!buckets.take(caller)) {
      deps.log.warn("engine analyse rate limited", { caller, reqId: parsed.data.reqId });
      return { status: 503, body: { error: "busy" } };
    }
    const body = parsed.data;
    const out = await engine.analyse({
      fen: body.fen,
      moves: body.moves ?? [],
      multipv: body.multipv,
      nodes: body.nodes ?? ENGINE_NODES_DEFAULT,
      reqId: body.reqId,
    });
    if (out.status !== 200) deps.log.info("engine analyse refused", { reqId: body.reqId, status: out.status, error: out.body.error });
    return out;
  };
}
