// REVIEW_TEXT against Postgres (phase-07 plan §12.1 `WK/src/jobs/review-text.test.ts`, §7.8, §8.8; tasks E2):
// real games (the G-01 design game vs tal_fan_77 and CC0 Lichess games of @repo/chess-fixtures) analysed by this
// worker's own ANALYZE_GAME with the FakeEngine through SqlAnalysisStore (template review + P5 bank rows written by the
// product's code), then REVIEW_TEXT through the runner as role replay_worker (TEST_WORKER_DATABASE_URL after the P7
// role script). The only fakes are outside parties: the LLM (the worker's mock provider, and a scripted WorkerLlm for
// the regenerate cases) and the socket (RecordingEmitter). Checks:
//   - an analysis at GAME_ENDED queues REVIEW_TEXT for each member side in its own final batch (dedupe key, payload,
//     priority); a BACKLOG analysis queues none; with the switch off none; a second enqueue is a no-op (dedupe);
//   - structured output → verified → ONE batch: player_reviews (content/textStatus/model/promptVersion through
//     review-text.ts), mistakes.texts in P5's MistakeTextV1 shape, bgCost on the member's local day and today's spend
//     row, the job DONE; `review:text_ready` emitted after the commit with P2's body fields;
//   - per-field regenerate: a false sentence in one field → one regenerate → the field is model text; a field that
//     fails twice keeps the template (`v:false`), the others stay model text, FALLBACK;
//   - refusal → the templates for everything (FALLBACK, source template);
//   - the breaker tripped, REVIEW_LLM_TEXT off, a payload with `llm:false` → TEMPLATE with no LLM call;
//   - an LLM outage: retried (30 s back-off), terminal after the last attempt → FALLBACK templates + `fallback` emit.
// Skipped without TEST_DATABASE_URL.
import type { Fault } from "../config/faults";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { mockGradeInput } from "@repo/chess-analysis/fixtures/labels/design-mock";
import { replaySan } from "@repo/chess-analysis/replay";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { JOB_PRIORITY, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { ReviewTextReadyEvent } from "@repo/contracts/socket/user";
import { MistakeTextV1, ReviewContentV1 } from "@repo/db/json";
import { EnginePool } from "../engine";
import { FakeEngine } from "../engine/fake";
import { createMockTextClient } from "../llm/mock";
import type { JsonRequest, JsonResult, WorkerLlm } from "../llm";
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
import { claimJob } from "../queue/claim";
import { FakeClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { jobRow, makeGame, makeUser, setupInt, skipInt, type IntEnv, type TestUser } from "../testing/pg";
import { runJob, type HandlerMap } from "./runner";
import { coachInputOf, reviewTextHandler, scopesOf, toLoaded, loadStatement, type ReviewTextDeps } from "./review-text";

const ME = "int-rtext-00000001";
const G01 = mockGradeInput("GAME").replay.uci;
const require_ = createRequire(import.meta.url);
const POOL = JSON.parse(readFileSync(require_.resolve("@repo/chess-fixtures/import/source/cc0-pool.json"), "utf8")) as {
  games: { moves: string; speed: string; winner?: string; status: string }[];
};
const INITIAL = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** CC0 Lichess games long enough to have key moments (real moves, real results). */
const CC0 = POOL.games
  .filter((g) => g.moves.split(" ").length >= 40 && g.moves.split(" ").length <= 90)
  .slice(0, 3)
  .map((g) => ({ uci: replaySan(INITIAL, g.moves.trim().split(/\s+/)).uci, winner: g.winner ?? null, speed: g.speed }));

/** A WorkerLlm that answers from a script (per call) through the real mock's interpretation, and counts calls. */
class ScriptedLlm implements WorkerLlm {
  readonly name = "mock" as const;
  calls: JsonRequest<unknown>[] = [];
  private readonly inner = createMockTextClient();
  constructor(private readonly script: ((answer: Record<string, unknown>, call: number) => unknown)[]) {}
  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    this.calls.push(req as JsonRequest<unknown>);
    const step = this.script[Math.min(this.calls.length - 1, this.script.length - 1)];
    const answer = step ? step(structuredClone(req.mock?.answer) as Record<string, unknown>, this.calls.length) : req.mock?.answer;
    return this.inner.completeJson({ ...req, mock: { answer, fault: req.mock?.fault ?? "normal" } });
  }
}

describe("REVIEW_TEXT through the real batch (Postgres, mock LLM)", { skip: skipInt }, () => {
  let env: IntEnv;
  const clock = new FakeClock(Date.now());
  const metrics = new Metrics({ workerId: ME, bootId: "00000001", version: "0", profile: "sf18-v1" }, clock.now());

  before(async () => {
    // testing/pg.ts gives this file private copies of jobs, game_analyses and the coach counter tables (granted as
    // replay_worker.p7.sql grants the public ones), so today's spend row is this file's own.
    env = await setupInt("rtext");
    configureReviewTextEnqueue(true);
  });
  after(async () => {
    configureReviewTextEnqueue(false);
    await env?.close();
  });

  async function q<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await env.owner.query(text, values)).rows as T[];
  }

  async function game(white: TestUser, black: TestUser, uci: readonly string[], winner: string | null, timeClass = "BLITZ") {
    const g = await makeGame(env.owner, white, black, { plyCount: uci.length, analysisStatus: "QUEUED" });
    await q(`UPDATE games SET moves = $2, "plyCount" = $3, "timeClass" = $4::"TimeClass", "completedAt" = (now() AT TIME ZONE 'UTC') - interval '5 seconds' WHERE id = $1`, [
      g.id,
      uci.join(" "),
      uci.length,
      timeClass,
    ]);
    await q(
      `UPDATE game_players gp SET result = (CASE WHEN $2::text IS NULL THEN 'DRAW' WHEN gp.color = left($2, 1) THEN 'WIN' ELSE 'LOSS' END)::"PlayerResult",
              "endedAt" = g."completedAt", "opponentName" = CASE gp.color WHEN 'w' THEN 'tal_fan_77' ELSE 'knightowl_88' END
         FROM games g WHERE g.id = gp."gameId" AND gp."gameId" = $1`,
      [g.id, winner],
    );
    return g;
  }

  function runner(
    handlers: HandlerMap,
    emitter = new RecordingEmitter(),
    takeFault: (ref: string) => Fault | null = () => null,
    telemetry: RecordingTelemetry = new RecordingTelemetry(),
  ) {
    const engine = new EnginePool({ factory: () => new FakeEngine(), log: silentLogger, metrics });
    return {
      emitter,
      async run(kinds: ("ANALYZE_GAME" | "REVIEW_TEXT")[]) {
        if (engine.state === "starting") await engine.start();
        const job = await claimJob(env.db, ME, kinds, 1);
        if (!job) return null;
        return runJob(job, {
          db: env.db,
          clock,
          log: silentLogger,
          metrics,
          telemetry,
          emitter,
          me: ME,
          appEnv: "test",
          handlers,
          engine,
          evalCache: null,
          evalCacheMaxBytes: 0,
          lag: null,
          stopSignal: new AbortController().signal,
          isWatched: () => true,
          takeFault,
        });
      },
    };
  }

  const store = () => new SqlAnalysisStore(env.db, { training: true });
  function analyseHandlers(): HandlerMap {
    const s = store();
    const emitter = new RecordingEmitter();
    return {
      ANALYZE_GAME: analyzeGameHandler({
        store: s,
        book: new OpeningBook(() => s.openings(), silentLogger),
        batch: new BatchAccumulator({ emitter, clock, log: silentLogger, queuedFor: (r) => s.queuedFor(r) }),
        events: new RecordingProductEvents(),
        bank: { enabled: true, lineNodes: 20_000 },
      }),
    };
  }
  function textHandlers(deps: Partial<ReviewTextDeps> = {}): { handlers: HandlerMap; events: RecordingProductEvents } {
    const events = new RecordingProductEvents();
    const s = store();
    return {
      events,
      handlers: {
        REVIEW_TEXT: reviewTextHandler({
          llm: createMockTextClient(),
          llmEnabled: true,
          budgetFloorMicroUsd: 5_000_000,
          events,
          book: new OpeningBook(() => s.openings(), silentLogger),
          ...deps,
        }),
      },
    };
  }

  async function analyse(g: { id: string; ref: string }, priority: number = JOB_PRIORITY.GAME_ENDED) {
    await q(
      `INSERT INTO ${env.schema}.jobs (kind, status, priority, "fairSeq", "runAt", payload, "dedupeKey", "gameId", "maxAttempts")
       VALUES ('ANALYZE_GAME', 'QUEUED', $2, 0, (now() AT TIME ZONE 'UTC') - interval '1 second',
               jsonb_build_object('v', 1, 'gameId', $1::text, 'gameRef', $3::text, 'reason', 'live_end'), 'analyze:' || $1, $1::bigint, 4)`,
      [g.id, priority, g.ref],
    );
    assert.equal(await runner(analyseHandlers()).run(["ANALYZE_GAME"]), "done");
  }

  const textJobs = (gameId: string) =>
    q<{ id: string; status: string; priority: number; payload: Record<string, unknown>; dedupeKey: string; runAtMs: number }>(
      `SELECT id::text, status::text, priority, payload, "dedupeKey", (extract(epoch FROM "runAt") * 1000)::float8 AS "runAtMs"
         FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1 ORDER BY "dedupeKey"`,
      [gameId],
    );
  const review = async (gameId: string, color: string) =>
    (
      await q<{ content: unknown; textStatus: string; model: string | null; promptVersion: number | null }>(
        `SELECT content, "textStatus", model, "promptVersion" FROM player_reviews WHERE "gameId" = $1 AND color = $2`,
        [gameId, color],
      )
    )[0]!;
  /** Drops the other side's queued text job so a test runs exactly the side it names. */
  const only = async (gameId: string, color: string) =>
    q(`DELETE FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1 AND payload->>'color' <> $2 AND status = 'QUEUED'`, [gameId, color]);
  const reset = (gameId: string) =>
    q(`UPDATE player_reviews SET "textStatus" = 'TEMPLATE', model = NULL, "promptVersion" = NULL WHERE "gameId" = $1`, [gameId]);
  const requeue = (gameId: string, color: string, payload?: Record<string, unknown>) =>
    q(
      `UPDATE ${env.schema}.jobs SET status = 'QUEUED', attempts = 0, "lockedBy" = NULL, "runAt" = (now() AT TIME ZONE 'UTC') - interval '1 second',
              payload = COALESCE($3::jsonb, payload)
        WHERE "dedupeKey" = $1 || ':' || $2 || ':v1'`,
      [`review_text:${gameId}`, color, payload ? JSON.stringify(payload) : null],
    );

  /** Every model-written sentence of a stored document passes the verifier again on the stored facts. */
  async function assertVerified(gameId: string, color: "w" | "b") {
    const rows = await env.db.query(loadStatement(gameId, color));
    const loaded = toLoaded(rows[0]!);
    const scopes = scopesOf(coachInputOf(loaded, color));
    const c = ReviewContentV1.parse(loaded.content);
    for (const s of [...c.summary, ...(c.coachLine ? [c.coachLine] : [])]) if (s.v) assert.ok(verifySentence(s.t, scopes.game).ok, s.t);
    for (const m of c.moments) for (const s of m.why) if (s.v) assert.ok(verifySentence(s.t, scopes.moment(m.ply)).ok, s.t);
    return c;
  }

  let white: TestUser;
  let black: TestUser;
  let g01: { id: string; ref: string };

  it("an analysis at GAME_ENDED queues REVIEW_TEXT per member side in its final batch; BACKLOG and a second run queue none", async () => {
    white = await makeUser(env.owner, "rtw");
    black = await makeUser(env.owner, "rtb");
    await q(`UPDATE users SET "timeZone" = 'Asia/Kolkata' WHERE id = $1`, [white.id]);
    g01 = await game(white, black, G01, "black");
    await analyse(g01);
    const jobs = await textJobs(g01.id);
    assert.deepEqual(
      jobs.map((j) => [j.dedupeKey, j.status, j.priority]),
      [
        [reviewTextDedupeKey(g01.id, "b", REVIEW_PROMPT_VERSION), "QUEUED", JOB_PRIORITY.GAME_ENDED],
        [reviewTextDedupeKey(g01.id, "w", REVIEW_PROMPT_VERSION), "QUEUED", JOB_PRIORITY.GAME_ENDED],
      ],
    );
    assert.deepEqual(jobs[1]!.payload, { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: true });

    const backlog = await game(white, black, CC0[0]!.uci, CC0[0]!.winner);
    await analyse(backlog, JOB_PRIORITY.BACKLOG);
    assert.equal((await textJobs(backlog.id)).length, 0, "a backlog analysis waits for the page open");

    configureReviewTextEnqueue(false);
    const off = await game(white, black, CC0[1]!.uci, CC0[1]!.winner);
    await analyse(off);
    configureReviewTextEnqueue(true);
    assert.equal((await textJobs(off.id)).length, 0, "REVIEW_LLM_TEXT off: nothing queued");
  });

  it("mock LLM: verified text in ONE batch with the bank texts and the background cost; text_ready after the commit", async () => {
    await only(g01.id, "w");
    const { handlers, events } = textHandlers();
    let seenAtEmit: string | null = null;
    const emitter = new RecordingEmitter();
    const emit = emitter.emit.bind(emitter);
    emitter.emit = async (event, data, refs, options) => {
      seenAtEmit = (await review(g01.id, "w")).textStatus;
      return emit(event, data, refs, options);
    };
    assert.equal(await runner(handlers, emitter).run(["REVIEW_TEXT"]), "done");
    const row = await review(g01.id, "w");
    assert.ok(row.textStatus === "READY" || row.textStatus === "FALLBACK", row.textStatus);
    assert.equal(row.promptVersion, REVIEW_PROMPT_VERSION);
    const c = await assertVerified(g01.id, "w");
    assert.equal(c.source, "llm");
    assert.equal(row.model, "mock");
    assert.ok(c.summary.some((s) => s.v), "the summary is model text that passed the verifier");
    if (row.textStatus === "READY") {
      assert.ok([...c.summary, ...c.moments.flatMap((m) => m.why)].every((s) => s.v));
    }
    // emitted after the commit, with the contract payload and dedupe key
    assert.equal(seenAtEmit, row.textStatus, "the row was committed when the event went out");
    const sent = emitter.sent.filter((s) => s.event === "review:text_ready");
    assert.equal(sent.length, 1);
    assert.deepEqual(ReviewTextReadyEvent.parse(sent[0]!.data), {
      v: 1,
      gameRef: g01.ref,
      color: "w",
      status: row.textStatus === "READY" ? "ready" : "fallback",
      promptVersion: REVIEW_PROMPT_VERSION,
    });
    assert.deepEqual(sent[0]!.userRefs, [white.ref]);
    assert.equal(sent[0]!.dedupeKey, `review_text_ready:${g01.id}:w:v${REVIEW_PROMPT_VERSION}`);
    assert.equal(events.named("review_text_generated").length, 1);
    // the background cost: the member's local day (Asia/Kolkata) and today's breaker row
    const usage = await q<{ day: string; bg: number }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, "bgCostMicroUsd" AS bg FROM ${env.schema}.coach_usage_days WHERE "userId" = $1`,
      [white.id],
    );
    const kolkata = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(clock.now()));
    assert.equal(usage.length, 1);
    assert.equal(usage[0]!.day, kolkata);
    assert.ok(usage[0]!.bg > 0);
    const spend = await q<{ bg: string }>(`SELECT "bgCostMicroUsd"::text AS bg FROM ${env.schema}.coach_spend_days WHERE day = (now() AT TIME ZONE 'UTC')::date`);
    assert.equal(Number(spend[0]!.bg), usage[0]!.bg);
    // P5's MistakeTextV1 for the verified bank texts of this game
    const texts = await q<{ texts: unknown; at: Date | null }>(
      `SELECT m.texts, m."textVerifiedAt" AS at FROM mistakes m JOIN mistake_occurrences mo ON mo."mistakeId" = m.id
        WHERE mo."gameId" = $1 AND m."userId" = $2 AND m.texts IS NOT NULL`,
      [g01.id, white.id],
    );
    for (const t of texts) {
      const parsed = MistakeTextV1.parse(t.texts);
      assert.equal(parsed.model, "mock");
      assert.ok(t.at);
    }
    const job = (await textJobs(g01.id)).find((j) => j.dedupeKey.endsWith(":w:v1"))!;
    assert.equal(job.status, "DONE");
  });

  it("test fault pause_at:reviewtext holds the model call for its game (one-shot kick); another phase is ignored", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w");
    const taken: string[] = [];
    const pause: Fault = { kind: "pause_at", phase: "reviewtext", ms: 400 };
    const t0 = Date.now();
    assert.equal(await runner(textHandlers().handlers, new RecordingEmitter(), (ref) => (taken.push(ref), pause)).run(["REVIEW_TEXT"]), "done");
    assert.ok(Date.now() - t0 >= 400, "the job waited for the pause");
    assert.deepEqual(taken, [g01.ref], "the fault is taken once, for this game");
    await assertVerified(g01.id, "w");
    await reset(g01.id);
    await requeue(g01.id, "w");
    const other: Fault = { kind: "pause_at", phase: "writing", ms: 60_000 };
    const t1 = Date.now();
    assert.equal(await runner(textHandlers().handlers, new RecordingEmitter(), () => other).run(["REVIEW_TEXT"]), "done");
    assert.ok(Date.now() - t1 < 30_000, "a pause for another phase is ignored");
  });

  it("dedupe: queuing the same side again (page open, backfill) adds no row", async () => {
    await q(
      `INSERT INTO ${env.schema}.jobs (kind, priority, "dedupeKey", payload, "gameId", "runAt", "maxAttempts")
       VALUES ('REVIEW_TEXT', 100, $1, '{"v":1}', $2, now(), 3) ON CONFLICT ("dedupeKey") DO NOTHING`,
      [reviewTextDedupeKey(g01.id, "w", REVIEW_PROMPT_VERSION), g01.id],
    );
    assert.equal((await textJobs(g01.id)).filter((j) => j.dedupeKey.endsWith(":w:v1")).length, 1);
  });

  it("per-field regenerate: a false sentence is rewritten once; a field that fails twice keeps the template", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w");
    const bad = "Your opponent missed 1.e4 which wins the queen by force.";
    // call 1: a false summary; call 2: the summary fixed
    const fixed = new ScriptedLlm([(a) => ({ ...a, summary: [bad, ...(a.summary as string[])].slice(0, 4) }), (a) => a]);
    const telemetry = new RecordingTelemetry();
    assert.equal(await runner(textHandlers({ llm: fixed }).handlers, new RecordingEmitter(), () => null, telemetry).run(["REVIEW_TEXT"]), "done");
    assert.equal(fixed.calls.length, 2, "one regenerate");
    // §10.2: review_text.job → llm.parse (each call) and review_text.verify (each check)
    const spans = telemetry.spans.filter((x) => x.name !== "job");
    assert.deepEqual(
      spans.map((x) => [x.name, x.parent]),
      [
        ["review_text.job", spans[0]!.parent],
        ["llm.parse", "review_text.job"],
        ["review_text.verify", "review_text.job"],
        ["llm.parse", "review_text.job"],
        ["review_text.verify", "review_text.job"],
      ],
    );
    // §9.1 / §10.2: the time from the job's queueing to the text, as the Sentry distribution worker.review_text_ms
    const readyMs = telemetry.metrics.filter((m) => m.name === "worker.review_text_ms");
    assert.equal(readyMs.length, 1);
    assert.equal(readyMs[0]!.kind, "distribution");
    assert.ok(readyMs[0]!.value >= 0 && readyMs[0]!.value < 86_400_000, String(readyMs[0]!.value));
    assert.deepEqual({ ...readyMs[0]!.attributes, priority: undefined }, { status: "ready", source: "llm", priority: undefined });
    const regen = fixed.calls[1]!.messages.at(-1)!;
    assert.match(String(regen.content), /summary/);
    const c1 = ReviewContentV1.parse((await review(g01.id, "w")).content);
    assert.ok(!c1.summary.some((s) => s.t === bad));
    assert.ok(c1.summary.some((s) => s.v), "the regenerated summary is model text");

    // both calls false in the coach line → that field keeps the template, the summary stays model text, FALLBACK
    await reset(g01.id);
    await requeue(g01.id, "w");
    const stubborn = new ScriptedLlm([(a) => ({ ...a, coachLine: bad })]);
    assert.equal(await runner(textHandlers({ llm: stubborn }).handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal(stubborn.calls.length, 2);
    const row = await review(g01.id, "w");
    const c2 = ReviewContentV1.parse(row.content);
    assert.equal(row.textStatus, "FALLBACK");
    assert.equal(c2.coachLine?.v ?? false, false, "the coach line is the template (v:false)");
    assert.notEqual(c2.coachLine?.t, bad);
    assert.equal(c2.source, "llm");
  });

  it("a refusal → the templates for everything (FALLBACK, source template)", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w");
    assert.equal(await runner(textHandlers({ mockFault: "refusal" }).handlers).run(["REVIEW_TEXT"]), "done");
    const row = await review(g01.id, "w");
    const c = ReviewContentV1.parse(row.content);
    assert.equal(row.textStatus, "FALLBACK");
    assert.equal(c.source, "template");
    assert.ok([...c.summary, ...c.moments.flatMap((m) => m.why)].every((s) => !s.v));
    assert.equal(row.model, null);
  });

  it("breaker tripped, REVIEW_LLM_TEXT off, payload llm:false → TEMPLATE with no LLM call", async () => {
    const spy = new ScriptedLlm([(a) => a]);
    // the breaker: today's spend at the budget
    await q(`INSERT INTO ${env.schema}.coach_spend_days (day, "chatCostMicroUsd", "budgetMicroUsd") VALUES ((now() AT TIME ZONE 'UTC')::date, 9000000, 1000)
             ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = 9000000, "budgetMicroUsd" = 1000`);
    for (const deps of [{ llm: spy }, { llm: spy, llmEnabled: false }]) {
      await reset(g01.id);
      await requeue(g01.id, "w");
      const emitter = new RecordingEmitter();
      assert.equal(await runner(textHandlers(deps).handlers, emitter).run(["REVIEW_TEXT"]), "done");
      const row = await review(g01.id, "w");
      assert.equal(row.textStatus, "TEMPLATE");
      assert.equal(ReviewContentV1.parse(row.content).source, "template");
      assert.equal((emitter.sent[0]!.data as { status: string }).status, "fallback");
      if (!("llmEnabled" in deps)) await q(`DELETE FROM ${env.schema}.coach_spend_days`);
    }
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: 1, llm: false });
    assert.equal(await runner(textHandlers({ llm: spy }).handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal((await review(g01.id, "w")).textStatus, "TEMPLATE");
    assert.equal(spy.calls.length, 0, "no model call in any of the three");
  });

  it("an LLM outage: the attempt is retried after 30 s; after the last attempt the templates are written as FALLBACK", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: 1, llm: true });
    const { handlers } = textHandlers({ mockFault: "llm_down" });
    const emitter = new RecordingEmitter();
    const r = runner(handlers, emitter);
    assert.equal(await r.run(["REVIEW_TEXT"]), "failed");
    const key = reviewTextDedupeKey(g01.id, "w", REVIEW_PROMPT_VERSION);
    const id = (await textJobs(g01.id)).find((j) => j.dedupeKey === key)!.id;
    let job = await jobRow(env, id);
    assert.equal(job.status, "QUEUED");
    assert.ok(job.runAtMs - job.nowMs > 25_000 && job.runAtMs - job.nowMs <= 31_000, "back-off 30 s");
    assert.equal(emitter.sent.length, 0);
    for (let attempt = 2; attempt <= 3; attempt++) {
      await q(`UPDATE ${env.schema}.jobs SET "runAt" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = $1`, [id]);
      assert.equal(await r.run(["REVIEW_TEXT"]), "failed");
    }
    job = await jobRow(env, id);
    assert.equal(job.status, "FAILED");
    const row = await review(g01.id, "w");
    assert.equal(row.textStatus, "FALLBACK");
    assert.equal(ReviewContentV1.parse(row.content).source, "template");
    assert.equal((emitter.sent.at(-1)!.data as { status: string }).status, "fallback");
  });

  it("a failed attempt after a paid call still charges that call to the member's bg cost and the breaker's day", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: 1, llm: true });
    await q(`DELETE FROM ${env.schema}.coach_spend_days`);
    const bg = async () => {
      const [u] = await q<{ bg: string | null }>(`SELECT sum("bgCostMicroUsd")::text AS bg FROM ${env.schema}.coach_usage_days WHERE "userId" = $1`, [white.id]);
      const [d] = await q<{ bg: string | null }>(`SELECT sum("bgCostMicroUsd")::text AS bg FROM ${env.schema}.coach_spend_days`);
      return { member: Number(u?.bg ?? 0), day: Number(d?.bg ?? 0) };
    };
    const before = await bg();
    // call 1: a false summary (a paid call that forces the regenerate); call 2: the provider is down
    const bad = "Your opponent missed 1.e4 which wins the queen by force.";
    const inner = createMockTextClient();
    const costs: number[] = [];
    const flaky: WorkerLlm = {
      name: "mock",
      async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
        const answer = structuredClone(req.mock?.answer) as Record<string, unknown>;
        if (costs.length === 0) {
          const r = await inner.completeJson({ ...req, mock: { answer: { ...answer, summary: [bad, ...(answer.summary as string[])].slice(0, 4) }, fault: "normal" } });
          costs.push(r.cost.microUsd);
          return r;
        }
        costs.push(0);
        return inner.completeJson({ ...req, mock: { answer, fault: "llm_down" } });
      },
    };
    assert.equal(await runner(textHandlers({ llm: flaky }).handlers).run(["REVIEW_TEXT"]), "failed");
    assert.equal(costs.length, 2, "the regenerate call was made and failed");
    assert.ok(costs[0]! > 0, "the first call was priced");
    const after_ = await bg();
    assert.equal(after_.member - before.member, costs[0], "the member's bg cost carries the paid first call");
    assert.equal(after_.day - before.day, costs[0], "the breaker's day carries it too");
    assert.equal((await review(g01.id, "w")).promptVersion, null, "nothing was written: the attempt failed");
  });

  it("real CC0 games (black and white sides): every model sentence stored passes the verifier", async () => {
    for (const g of CC0.slice(2)) {
      const real = await game(white, black, g.uci, g.winner, g.speed === "rapid" ? "RAPID" : "BLITZ");
      await analyse(real);
      for (const color of ["w", "b"] as const) {
        assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
        const row = await review(real.id, color);
        assert.ok(["READY", "FALLBACK"].includes(row.textStatus), row.textStatus);
        await assertVerified(real.id, color);
      }
    }
  });
});
