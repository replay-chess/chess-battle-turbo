// D24 / task E4 against Postgres (phase-07 plan §13.1 E4 "REVIEW_TEXT never waits behind an ANALYZE_GAME job (test
// with a fake engine that blocks for 10 s)"): the whole worker boots (APP_ENV=test, REVIEW_LLM_TEXT on, the mock LLM,
// IMPORT_PAUSED on) with an engine whose every search blocks for 10 s. A higher-priority ANALYZE_GAME holds the engine
// lane; a REVIEW_TEXT job for an already analysed game (the G-01 design game, analysed by this worker's own pipeline
// with the plain FakeEngine first) is claimed by the I/O lane and finishes in well under the 10 s while the analysis
// is still RUNNING. Runs as replay_worker when TEST_WORKER_DATABASE_URL is set. Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { mockGradeInput } from "@repo/chess-analysis/fixtures/labels/design-mock";
import { JOB_PRIORITY, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { bootWorker } from "../boot";
import { loadEnv } from "../config/env";
import { EnginePool } from "../engine";
import { FakeEngine } from "../engine/fake";
import type { Engine, SearchRequest, SearchResult } from "../engine/types";
import { runJob } from "../jobs/runner";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { RecordingProductEvents } from "../obs/posthog";
import { RecordingTelemetry } from "../obs/telemetry";
import { analyzeGameHandler } from "../pipeline/analyze-game";
import { BatchAccumulator } from "../pipeline/batch-events";
import { configureReviewTextEnqueue } from "../pipeline/final-batch/p07-review-text";
import { OpeningBook } from "../pipeline/openings";
import { SqlAnalysisStore } from "../pipeline/sql-store";
import { REVIEW_PROMPT_VERSION } from "../prompts/review-system-v1";
import { realClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { insertJob, jobRow, makeGame, makeUser, setupInt, skipInt, type IntEnv } from "../testing/pg";
import { claimJob } from "./claim";

const BLOCK_MS = 10_000;
const G01 = mockGradeInput("GAME").replay.uci;
const k = () => randomBytes(32).toString("base64");

/** Every search waits BLOCK_MS (a slow Stockfish on a busy box), then answers like the FakeEngine. */
class BlockingEngine implements Engine {
  readonly kind = "fake" as const;
  readonly buildId = "fake";
  readonly name = "Blocking Fake";
  private readonly inner = new FakeEngine();
  private timers = new Set<NodeJS.Timeout>();
  /** When the first search started blocking (the window REVIEW_TEXT must finish in). */
  static blockedSince: number | null = null;
  async start() {
    await this.inner.start();
  }
  async newGame() {
    await this.inner.newGame();
  }
  async search(req: SearchRequest): Promise<SearchResult> {
    BlockingEngine.blockedSince ??= Date.now();
    await new Promise<void>((r) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        r();
      }, BLOCK_MS);
      this.timers.add(t);
    });
    return this.inner.search(req);
  }
  kill() {
    this.inner.kill();
  }
  async quit() {
    await this.inner.quit();
  }
}

describe("the I/O lane runs REVIEW_TEXT while the engine lane is blocked (Postgres, whole worker)", { skip: skipInt }, () => {
  let env: IntEnv;
  before(async () => {
    env = await setupInt("lanep7");
  });
  after(async () => {
    configureReviewTextEnqueue(false);
    await env?.close();
  });

  it("REVIEW_TEXT is DONE in well under the 10 s an analysis search holds the engine", async () => {
    const white = await makeUser(env.owner, "lw");
    const black = await makeUser(env.owner, "lb");
    // P7 review round 3 (FIX-3 B1) writes the model text for entitled members only (else TEMPLATE): the reviewed side
    // is a paying member, as on the review page this test stands for.
    await env.owner.query(`UPDATE users SET "subscriptionStatus" = 'active' WHERE id = $1::bigint`, [white.id]);
    const game = async () => {
      const g = await makeGame(env.owner, white, black, { plyCount: G01.length, analysisStatus: "QUEUED" });
      await env.owner.query(`UPDATE games SET moves = $2, "plyCount" = $3, "timeClass" = 'BLITZ' WHERE id = $1`, [g.id, G01.join(" "), G01.length]);
      await env.owner.query(
        `UPDATE game_players SET result = (CASE color WHEN 'w' THEN 'LOSS' ELSE 'WIN' END)::"PlayerResult", "endedAt" = now() WHERE "gameId" = $1`,
        [g.id],
      );
      return g;
    };
    // 1. an analysed game (BACKLOG: its final batch queues no text), by this worker's pipeline with the plain fake
    const done = await game();
    await insertJob(env, { gameId: done.id, priority: JOB_PRIORITY.BACKLOG, dedupeKey: `analyze:${done.id}`, payload: { v: 1, gameId: done.id, gameRef: done.ref, reason: "backfill" } });
    const clock = realClock();
    const metrics = new Metrics({ workerId: "int-lp7", bootId: "00000001", version: "0", profile: "sf18-v1" }, clock.now());
    const store = new SqlAnalysisStore(env.db, { training: true });
    const pool = new EnginePool({ factory: () => new FakeEngine(), log: silentLogger, metrics });
    await pool.start();
    const pre = await claimJob(env.db, "int-lp7-00000001", ["ANALYZE_GAME"], 1);
    const emitter = new RecordingEmitter();
    assert.equal(
      await runJob(pre!, {
        db: env.db,
        clock,
        log: silentLogger,
        metrics,
        telemetry: new RecordingTelemetry(),
        emitter,
        me: "int-lp7-00000001",
        appEnv: "test",
        handlers: {
          ANALYZE_GAME: analyzeGameHandler({
            store,
            book: new OpeningBook(() => store.openings(), silentLogger),
            batch: new BatchAccumulator({ emitter, clock, log: silentLogger, queuedFor: (r) => store.queuedFor(r) }),
            events: new RecordingProductEvents(),
          }),
        },
        engine: pool,
        evalCache: null,
        evalCacheMaxBytes: 0,
        lag: null,
        stopSignal: new AbortController().signal,
        isWatched: () => false,
        takeFault: () => null,
      }),
      "done",
    );
    await pool.stop();
    // 2. its text job (as the review page queues it) and a higher-priority analysis that will hold the engine
    const text = await insertJob(env, {
      kind: "REVIEW_TEXT",
      priority: JOB_PRIORITY.USER_OPENED,
      gameId: done.id,
      dedupeKey: reviewTextDedupeKey(done.id, "w", REVIEW_PROMPT_VERSION),
      payload: { v: 1, gameId: done.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: true },
      maxAttempts: 3,
    });
    const busy = await game();
    const analysis = await insertJob(env, {
      gameId: busy.id,
      priority: JOB_PRIORITY.USER_OPENED,
      dedupeKey: `analyze:${busy.id}`,
      payload: { v: 1, gameId: busy.id, gameRef: busy.ref, reason: "opened" },
    });

    // 3. the whole worker, every search blocking 10 s
    const workerEnv = loadEnv({
      APP_ENV: "test",
      IMPORT_PAUSED: "on",
      WORKER_DATABASE_URL: env.workerUrl,
      INTERNAL_API_SECRET: `wk:${k()},webwk:${k()}`,
      ENGINE: "fake",
      WORKER_ID: "int-lane-p7",
      PORT: "0",
      EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-lp7-")), "evals.sqlite"),
      REVIEW_LLM_TEXT: "on",
      COACH_LLM_PROVIDER: "mock",
    });
    const started = Date.now();
    const worker = await bootWorker(workerEnv, { engineFactory: () => new BlockingEngine(), log: silentLogger, emitter: new RecordingEmitter() });
    try {
      // Wait for the analysis to start blocking, then for REVIEW_TEXT, inside the 10 s the engine is held.
      let textDoneAt: number | null = null;
      while (Date.now() - started < 60_000) {
        const since = BlockingEngine.blockedSince;
        if ((await jobRow(env, text)).status === "DONE") {
          textDoneAt = Date.now();
          break;
        }
        if (since !== null && Date.now() > since + BLOCK_MS) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const since = BlockingEngine.blockedSince;
      assert.ok(textDoneAt !== null, "REVIEW_TEXT finished");
      assert.ok(since === null || textDoneAt < since + BLOCK_MS, `REVIEW_TEXT finished ${since === null ? "before" : textDoneAt - since} ms into the engine's 10 s block`);
      assert.equal((await jobRow(env, analysis)).status, "RUNNING", "the analysis still holds the engine lane");
      const review = await env.owner.query(`SELECT "textStatus", "promptVersion" FROM player_reviews WHERE "gameId" = $1 AND color = 'w'`, [done.id]);
      assert.ok(["READY", "FALLBACK"].includes(review.rows[0].textStatus));
      assert.equal(review.rows[0].promptVersion, REVIEW_PROMPT_VERSION);
    } finally {
      await worker.shutdown();
    }
  });
});
