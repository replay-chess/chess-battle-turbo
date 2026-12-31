// Socket → web internal tournament calls (phase-12 plan §7.4 INT-9/10/11, D12-4, D12-15; interface check §1.2): the
// schedule read, a pairing batch, the start and the finalize. Signed with the socket's OWN HMAC key (kid `ws`,
// `signInternal` over METHOD, the path and the exact body bytes; the web's WEB/lib/auth/internal-socket.ts verifies),
// so no static token is shared. The base URL is WEB_APP_URL. `AbortSignal.timeout(8000)` per call; the callers retry
// with 1, 2, 4 … 60 s backoff (every route is idempotent: INT-10 by `clientPairId`, INT-11a by status, INT-11b by
// `finalizedAt`). Responses are the web's envelope `{ data }`, validated with the contracts before use; a body that
// does not parse is a permanent failure (a deploy mismatch), never guessed at. A newer `v` than this image knows is
// logged and ignored (plan §14.3 "Versioned payloads"), never a crash.
import { signInternal, type KeyRing } from "@repo/contracts/internal/auth";
import {
  InternalFinalizeData,
  InternalStartData,
  PairingsData,
  ScheduleData,
  TOURNAMENT_INTERNAL_PATHS,
  TOURNAMENT_INTERNAL_V,
  type PairingResult,
  type PairingsBody,
  type ScheduleItem,
} from "@repo/contracts/internal/tournaments";
import { z } from "zod";
import type { Logger, Metrics } from "../ports";

/** The socket's signing kid (CT/internal/auth.ts INTERNAL_KIDS). */
export const SOCKET_KID = "ws";
/** Per-call budget (plan §7.4). */
export const WEB_CALL_TIMEOUT_MS = 8_000;

export class WebCallError extends Error {
  constructor(
    readonly op: string,
    readonly reason: "not_configured" | "no_key" | "http" | "network" | "invalid_body",
    readonly status: number | null = null,
  ) {
    super(`tournament ${op} failed: ${reason}${status ? ` ${status}` : ""}`);
    this.name = "WebCallError";
  }

  /**
   * Worth retrying: the network, a timeout, a 5xx, 408 or 429. A 4xx or a body that does not parse is not (a 401 has
   * already been signed again once inside `call`, see there).
   */
  get transient(): boolean {
    if (this.reason === "network") return true;
    if (this.reason === "http" && this.status !== null) return this.status >= 500 || this.status === 408 || this.status === 429;
    return false;
  }
}

/** What the runtime asks of the web (an interface so the unit tests and the integration test's stub server fit). */
export interface TournamentWeb {
  /** INT-9: every LOBBY arena starting within 7 days and every ACTIVE one. */
  schedule(): Promise<ScheduleItem[]>;
  /** INT-10: one transaction for the batch; one result per pair, in request order. */
  pairings(slug: string, pairs: PairingsBody["pairs"]): Promise<PairingResult[]>;
  /** INT-11a. */
  start(slug: string, at: Date): Promise<InternalStartData>;
  /** INT-11b. */
  finalize(slug: string, at: Date, forced: boolean): Promise<InternalFinalizeData>;
}

export interface WebClientDeps {
  /** WEB_APP_URL (no trailing slash); null = every call fails `not_configured`. */
  baseUrl: string | null;
  /** INTERNAL_API_SECRET: must hold the socket's `ws` key (the web's ring holds the same one). */
  keys: KeyRing;
  /** Wall clock for the signature timestamp (the web checks ±60 s). */
  now(): number;
  log: Logger;
  metrics: Metrics;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const Envelope = z.object({ data: z.unknown() });

export function createTournamentWeb(deps: WebClientDeps): TournamentWeb {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? WEB_CALL_TIMEOUT_MS;
  const signedSecond = new Map<string, number>();

  /**
   * The signing time for a request. The web refuses a replayed signature and `x-rc-ts` has 1 s resolution, so an
   * identical request (same method, path and body: an INT-11a or INT-10 retry) is never signed twice in one second.
   * Without this, a fast-profile retry 250 ms after a failure that reached the web would be refused (401, permanent).
   */
  async function freeSecond(key: string): Promise<number> {
    let now = deps.now();
    const last = signedSecond.get(key);
    if (last !== undefined && Math.floor(now / 1000) <= last) {
      const next = (last + 1) * 1000;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, next - now)));
      now = Math.max(deps.now(), next);
    }
    const second = Math.floor(now / 1000);
    for (const [k, s] of signedSecond) if (s < second - 1) signedSecond.delete(k);
    signedSecond.set(key, second);
    return now;
  }

  async function call<T>(op: string, method: "GET" | "POST", path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    const started = deps.now();
    const done = (result: string) => {
      deps.metrics.count("ws.tournament.web_call", { op, result });
      deps.metrics.sample("ws.tournament.web_call_ms", deps.now() - started, { op });
    };
    if (!deps.baseUrl) {
      done("not_configured");
      throw new WebCallError(op, "not_configured");
    }
    if (!deps.keys.keys.has(SOCKET_KID)) {
      done("no_key");
      throw new WebCallError(op, "no_key");
    }
    const text = body === undefined ? "" : JSON.stringify(body);
    let res!: Response;
    let raw = "";
    for (let attempt = 0; ; attempt++) {
      const nowMs = await freeSecond(`${method} ${path}\n${text}`);
      const headers = signInternal({ keys: deps.keys, method, path, body: text, nowMs, kid: SOCKET_KID });
      try {
        res = await fetchImpl(`${deps.baseUrl}${path}`, {
          method,
          headers: { ...headers, ...(text ? { "content-type": "application/json" } : {}), accept: "application/json" },
          ...(method === "POST" ? { body: text } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        done("network");
        deps.log.warn("tournament web call failed", { op, reason: error instanceof Error ? error.name : "unknown" });
        throw new WebCallError(op, "network");
      }
      raw = await res.text().catch(() => "");
      // A 401 can be the web's replay guard refusing a request that ANOTHER socket process signed identically in the
      // same second (every engine-on socket sends INT-9 at boot and INT-11a/b at the same scheduled instant: the e2e
      // sockets, or the old and new container around a redeploy). Signed again in a fresh second it is a new request;
      // a second 401 (a wrong or missing key on the web) is permanent. (INTEGRATE-2: the stack's fast socket lost its
      // INT-9 schedule this way.)
      if (res.status === 401 && attempt === 0) {
        deps.log.warn("tournament web call refused (401); signing again in a fresh second", { op });
        continue;
      }
      break;
    }
    if (!res.ok) {
      done(`http_${res.status}`);
      deps.log.warn("tournament web call answered an error", { op, status: res.status });
      throw new WebCallError(op, "http", res.status);
    }
    let json: unknown;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      done("invalid_body");
      throw new WebCallError(op, "invalid_body", res.status);
    }
    const envelope = Envelope.safeParse(json);
    const parsed = schema.safeParse(envelope.success ? envelope.data.data : json);
    if (!parsed.success) {
      done("invalid_body");
      deps.log.error("tournament web call answered an unexpected body", { op, status: res.status });
      throw new WebCallError(op, "invalid_body", res.status);
    }
    done("ok");
    return parsed.data;
  }

  return {
    async schedule() {
      // Items of a newer `v` than this image knows are dropped (logged), the rest kept: ScheduleData is strict, so
      // the list is filtered before it is parsed.
      const Loose = z.object({ items: z.array(z.unknown()) });
      const loose = await call("schedule", "GET", TOURNAMENT_INTERNAL_PATHS.schedule, undefined, Loose);
      const known = loose.items.filter((item) => {
        const v = (item as { v?: unknown } | null)?.v;
        if (v === TOURNAMENT_INTERNAL_V) return true;
        deps.log.warn("schedule item of an unknown version ignored", { v: String(v) });
        return false;
      });
      const parsed = ScheduleData.safeParse({ items: known });
      if (!parsed.success) {
        deps.log.error("INT-9 answered items that do not parse", { count: known.length });
        throw new WebCallError("schedule", "invalid_body", 200);
      }
      return parsed.data.items;
    },
    async pairings(slug, pairs) {
      const body: PairingsBody = { v: TOURNAMENT_INTERNAL_V, pairs: [...pairs] };
      const data = await call("pairings", "POST", TOURNAMENT_INTERNAL_PATHS.pairings(slug), body, PairingsData);
      return data.results;
    },
    start(slug, at) {
      return call("start", "POST", TOURNAMENT_INTERNAL_PATHS.start(slug), { v: TOURNAMENT_INTERNAL_V, at: at.toISOString() }, InternalStartData);
    },
    finalize(slug, at, forced) {
      return call(
        "finalize",
        "POST",
        TOURNAMENT_INTERNAL_PATHS.finalize(slug),
        { v: TOURNAMENT_INTERNAL_V, at: at.toISOString(), forced },
        InternalFinalizeData,
      );
    },
  };
}
