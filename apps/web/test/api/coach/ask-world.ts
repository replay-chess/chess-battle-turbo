// The ask pipeline's test world (phase-07 plan §12.1 ask.pipeline, §12.3): D1's coach world (members on a throwaway
// Docker Postgres, the P3 review seed's G-01 game written by its own persona writer and read back by
// lib/coach/context.server.ts) plus CO-3 / CO-4 calls whose SSE body is read to the end through the client's own
// parser (lib/sse.ts) and every frame parsed with the contract's `CoachStreamEvent`.
//
// The LLM is the mock provider (COACH_LLM_PROVIDER=mock, `x-rc-fault` modes under the test-hook guard) or the real
// OpenRouter client against the local OpenRouter fake (e2e/mocks/openrouter-server.ts, in process on
// 4013 + E2E_PORT_OFFSET). The engine is the REAL analysis worker (apps/analysis-worker, ENGINE=fake by default) over
// its signed `/engine/analyse`: ANALYSIS_WORKER_URL + INTERNAL_API_SECRET (a `webwk` ring) in the test run's env name a
// running one, otherwise `engineWorker()` starts one on TEST_WORKER_DATABASE_URL (loopback only, never Neon) and stops
// it after the file.
//
// Modules that load lib/prisma are imported dynamically in setup(), after DATABASE_URL points at the test database.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { CoachStreamEvent, coachStreamProblems, type CoachAskInput } from "@repo/contracts/http/coach";
import { NextRequest } from "next/server";
import type { RouteHandler } from "@/lib/api/route";
import type { AskDeps } from "@/lib/coach/ask.server";
import { readSse } from "@/lib/sse";
import { installTestDeps, jsonOf, noParams, request, type Recorded } from "../../helpers/route-harness";
import { COACH_ON, coachWorld, type CallInit, type Member } from "./coach-world";

// lib/coach/llm (and its providers) start with `import "server-only"`, which only Next.js resolves: stub it before any
// of them loads (they are imported dynamically in setup()).
const SERVER_ONLY_STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: SERVER_ONLY_STUB, shortCircuit: true } : next(specifier, context)),
});

export { COACH_ON };
export type { Member };

/** The token the coach fault header needs (x-e2e-token), set for every stream call. */
export const TEST_E2E_TOKEN = "p7d2-e2e-token";
const ENV_KEYS = [
  "NEXT_PUBLIC_APP_ENV",
  "ALLOW_TEST_HOOKS",
  "FLAGS_OVERRIDE",
  "E2E_TEST_TOKEN",
  "COACH_LLM_PROVIDER",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_API_KEY",
  "COACH_CHAT_MODEL",
  "COACH_TEXT_MODEL",
  "COACH_MODEL_PRICES",
  "ANALYSIS_WORKER_URL",
  "INTERNAL_API_SECRET",
  "COACH_LIMIT_BURST",
] as const;

export type StreamInit = CallInit & {
  /** `x-rc-fault` coach mode (mock provider) or `engine_down`. */
  fault?: string;
  faultAt?: number;
  /** Extra env for the call (e.g. the OpenRouter client against the fake). */
  env?: Record<string, string | undefined>;
  /** The request's own signal (a client that goes away). */
  signal?: AbortSignal;
  /** Called with each frame as it arrives (abort the request, set a stop, …). */
  onFrame?: (frame: CoachStreamEvent, index: number) => void | Promise<void>;
  deps?: Partial<AskDeps>;
};

export type StreamResult = {
  res: Response;
  status: number;
  /** Frames parsed with CoachStreamEvent (an unparsable frame throws). */
  frames: CoachStreamEvent[];
  /** `event data` per frame (SSE) or the JSON envelope (pre-stream errors). */
  text: string;
  /** The exact bytes of an SSE body, as the client received them. */
  body: string;
  json: unknown;
  recorded: Recorded;
  /** The `api` log line of route() (status, dbStatements …). */
  log: Record<string, unknown> | undefined;
};

export function frameOf<N extends CoachStreamEvent["event"]>(frames: readonly CoachStreamEvent[], event: N): Extract<CoachStreamEvent, { event: N }> | undefined {
  return frames.find((f) => f.event === event) as Extract<CoachStreamEvent, { event: N }> | undefined;
}
export function framesOf<N extends CoachStreamEvent["event"]>(frames: readonly CoachStreamEvent[], event: N): Extract<CoachStreamEvent, { event: N }>[] {
  return frames.filter((f) => f.event === event) as Extract<CoachStreamEvent, { event: N }>[];
}

/** The ask body for G-01's design question at ply 36 (`why_marked` chip). */
export function g01Ask(gameRef: string, over: Partial<CoachAskInput> = {}): CoachAskInput {
  return { clientId: randomUUID(), scope: "game", gameRef, ply: 36, kind: "chip", chipKey: "why_marked", question: "Why was 19.Qd2 a miss?", ...over };
}

// ── The engine: a real analysis worker ─────────────────────────────────────────────────────────────────────────
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function loopbackOnly(url: string): void {
  if (/neon\.tech/i.test(url) || !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) throw new Error("refusing to start a worker on a database that is not a local throwaway Postgres");
}

export type EngineWorker = { url: string; secret: string; owned: boolean; stop(): Promise<void>; start(): Promise<void> };

/**
 * The worker the engine client talks to: the run's ANALYSIS_WORKER_URL (+ INTERNAL_API_SECRET, a ring with the `webwk`
 * key) when set, else a worker started here on TEST_WORKER_DATABASE_URL with ENGINE=fake, a fresh key ring and imports
 * paused.
 */
export function engineWorker(): EngineWorker {
  const external = process.env.ANALYSIS_WORKER_URL;
  if (external) {
    return {
      url: external.replace(/\/+$/, ""),
      secret: process.env.INTERNAL_API_SECRET ?? "",
      owned: false,
      async start() {},
      async stop() {
        throw new Error("an external worker (ANALYSIS_WORKER_URL) is never stopped by a test");
      },
    };
  }
  const key = () => randomBytes(32).toString("base64");
  const wk = key();
  const webwk = key();
  let child: ChildProcess | null = null;
  let port = 0;
  const w: EngineWorker = {
    url: "",
    secret: `webwk:${webwk}`,
    owned: true,
    async start() {
      const dbUrl = process.env.TEST_WORKER_DATABASE_URL;
      if (!dbUrl) throw new Error("TEST_WORKER_DATABASE_URL is not set (the worker runs as replay_worker)");
      loopbackOnly(dbUrl);
      port = port || (await freePort());
      w.url = `http://127.0.0.1:${port}`;
      const cwd = path.resolve(process.cwd(), "../analysis-worker");
      const env: NodeJS.ProcessEnv = {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k === "PATH" || k === "HOME")),
        NODE_ENV: "test",
        WORKER_DATABASE_URL: dbUrl,
        APP_ENV: "test",
        ENGINE: "fake",
        INTERNAL_API_SECRET: `wk:${wk},webwk:${webwk}`,
        PORT: String(port),
        WORKER_ID: `p7d2-test-${port}`,
        LOG_LEVEL: "warn",
        IMPORT_PAUSED: "on",
        // Only the engine route is needed here. The worker shares the int database with every other suite running at
        // the same time (P6's backfill and weakness tests write ANALYZE_GAME `weakness_lines` rows and assert they stay
        // QUEUED): its engine lane claims nothing (the P7-on-P6 merge's regression: p06-backfills B-W1).
        WORKER_FAULT: "hold_queue",
        REVIEW_LLM_TEXT: "off",
        COACH_LLM_PROVIDER: "mock",
        EVAL_CACHE_PATH: path.join(tmpdir(), `p7d2-evals-${port}.sqlite`),
      };
      const proc = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd, env, stdio: "pipe" });
      proc.stdout?.resume();
      child = proc;
      let stderr = "";
      proc.stderr?.on("data", (b: Buffer) => {
        stderr = (stderr + b.toString()).slice(-2000);
      });
      for (let i = 0; i < 120; i += 1) {
        if (proc.exitCode !== null) throw new Error(`worker exited: ${stderr.replace(/postgres(ql)?:\/\/\S+/g, "<db-url>")}`);
        try {
          const r = await fetch(`${w.url}/ready`, { signal: AbortSignal.timeout(1_000) });
          if (r.ok) return;
        } catch {
          // not listening yet
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error("worker did not become ready in 60 s");
    },
    async stop() {
      const c = child;
      child = null;
      if (!c || c.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        c.once("exit", () => resolve());
        c.kill("SIGTERM");
        setTimeout(() => c.kill("SIGKILL"), 10_000).unref();
      });
    },
  };
  return w;
}

// ── The world ──────────────────────────────────────────────────────────────────────────────────────────────────
export function askWorld(url: string) {
  const w = coachWorld(url);
  let askRoute!: { POST: RouteHandler };
  let retryRoute!: { POST: RouteHandler };
  let askMod!: typeof import("@/lib/coach/ask.server");
  let llmMod!: typeof import("@/lib/coach/llm");
  let engine: EngineWorker | null = null;

  async function setup(opts: { engine?: EngineWorker } = {}) {
    await w.setup();
    askRoute = (await import("@/app/api/coach/messages/route")) as { POST: RouteHandler };
    retryRoute = (await import("@/app/api/coach/messages/[ref]/retry/route")) as { POST: RouteHandler };
    askMod = await import("@/lib/coach/ask.server");
    llmMod = await import("@/lib/coach/llm");
    engine = opts.engine ?? null;
  }

  async function teardown() {
    await w.teardown();
  }

  /** CO-3 (`ask`) or CO-4 (`retry`), the whole body read. */
  async function stream(which: "ask" | "retry", m: Member | null, init: StreamInit & { ref?: string }): Promise<StreamResult> {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    const env: Record<string, string | undefined> = {
      NEXT_PUBLIC_APP_ENV: "test",
      ALLOW_TEST_HOOKS: "1",
      FLAGS_OVERRIDE: init.flags ?? COACH_ON,
      E2E_TEST_TOKEN: TEST_E2E_TOKEN,
      COACH_LLM_PROVIDER: "mock",
      OPENROUTER_BASE_URL: undefined,
      OPENROUTER_API_KEY: undefined,
      COACH_CHAT_MODEL: undefined,
      COACH_TEXT_MODEL: undefined,
      COACH_MODEL_PRICES: undefined,
      ANALYSIS_WORKER_URL: engine?.url || undefined,
      INTERNAL_API_SECRET: engine?.secret || undefined,
      COACH_LIMIT_BURST: undefined,
      ...init.env,
    };
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    llmMod.resetLlmForTests();
    const realLimiter = init.realRateLimit ? (await import("@/lib/rate-limit-db")).checkRateLimit : undefined;
    const t = installTestDeps({
      userId: init.signedOut || !m ? null : `user_${m.ref}`,
      viewer: init.signedOut || !m ? null : init.viewer === undefined ? w.viewerOf(m) : init.viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1", ALLOW_TEST_HOOKS: "1", E2E_TEST_TOKEN: TEST_E2E_TOKEN },
      clock: (init.now ?? new Date()).getTime(),
      ...(init.rateLimit ? { rateLimit: init.rateLimit } : {}),
      ...(realLimiter ? { overrides: { checkRateLimit: realLimiter } } : {}),
    });
    const restoreDeps = init.deps ? askMod.setAskDepsForTests(init.deps) : () => undefined;
    try {
      const headers: Record<string, string> = { "content-type": "application/json", "x-e2e-token": TEST_E2E_TOKEN, ...init.headers };
      if (init.fault) headers["x-rc-fault"] = init.fault;
      if (init.faultAt !== undefined) headers["x-rc-fault-at"] = String(init.faultAt);
      const ref = init.ref ?? init.params?.ref ?? "";
      const pathName = which === "ask" ? "/api/coach/messages" : `/api/coach/messages/${ref}/retry`;
      const body = init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
      const req = init.signal
        ? new NextRequest(new URL(pathName, "http://localhost:3000"), { method: "POST", headers, body, signal: init.signal })
        : request(pathName, { method: "POST", headers, body });
      const handler = which === "ask" ? askRoute.POST : retryRoute.POST;
      const res = await handler(req, noParams(which === "retry" ? { ref } : (init.params ?? {})));
      const log = t.recorded.logs.find((l) => l.message === "api")?.context;
      const isSse = (res.headers.get("content-type") ?? "").startsWith("text/event-stream");
      if (!isSse) {
        const json = res.status === 204 ? null : await jsonOf(res);
        await w.runAfter(t.recorded, init.now ?? new Date());
        return { res, status: res.status, frames: [], text: JSON.stringify(json), body: "", json, recorded: t.recorded, log };
      }
      const frames: CoachStreamEvent[] = [];
      const raw: string[] = [];
      const [forParser, forBytes] = res.body!.tee();
      const bytes = new Response(forBytes).text();
      try {
        for await (const msg of readSse({ body: forParser }, { idleMs: 60_000 })) {
          raw.push(`${msg.event} ${msg.data}`);
          const frame = CoachStreamEvent.parse({ event: msg.event, data: JSON.parse(msg.data) });
          frames.push(frame);
          await init.onFrame?.(frame, frames.length - 1);
        }
      } catch (err) {
        if (!init.signal?.aborted) throw err;
      }
      // after(): the answer's telemetry waits for the stream's end, as on Vercel.
      await w.runAfter(t.recorded, init.now ?? new Date());
      return { res, status: res.status, frames, text: raw.join("\n"), body: await bytes.catch(() => ""), json: null, recorded: t.recorded, log };
    } finally {
      restoreDeps();
      t.restore();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      llmMod.resetLlmForTests();
    }
  }

  const ask = (m: Member | null, body: unknown, init: StreamInit = {}) => stream("ask", m, { ...init, body });
  const retry = (m: Member | null, ref: string, init: StreamInit = {}) => stream("retry", m, { ...init, ref, body: init.body ?? {} });

  /** The stored COACH row of an answer. */
  async function coachRow(ref: string) {
    return w.db.coachMessage.findUniqueOrThrow({ where: { referenceId: ref } });
  }

  /** The member's usage row of a local day. */
  async function usageDay(m: Member, day: string) {
    const rows = await w.db.$queryRaw<{ questions: number; chatCostMicroUsd: number; inputTokens: number; outputTokens: number }[]>`
      SELECT questions::int, "chatCostMicroUsd"::int, "inputTokens"::int, "outputTokens"::int
        FROM coach_usage_days WHERE "userId" = ${m.id} AND day = ${day}::date`;
    return rows[0] ?? { questions: 0, chatCostMicroUsd: 0, inputTokens: 0, outputTokens: 0 };
  }

  return {
    setup,
    teardown,
    stream,
    ask,
    retry,
    coachRow,
    usageDay,
    problems: coachStreamProblems,
    member: w.member,
    games: w.games,
    viewerOf: w.viewerOf,
    trialViewerOf: w.trialViewerOf,
    lapsedViewerOf: w.lapsedViewerOf,
    thread: w.thread,
    qa: w.qa,
    usage: w.usage,
    coachGame: w.coachGame,
    verifiedG01: w.verifiedG01,
    get db() {
      return w.db;
    },
    get rawDb() {
      return w.rawDb;
    },
    get engine() {
      return engine;
    },
  };
}

export type AskWorld = ReturnType<typeof askWorld>;
