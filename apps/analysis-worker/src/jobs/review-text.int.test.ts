// REVIEW_TEXT against Postgres (phase-07 plan §12.1 `WK/src/jobs/review-text.test.ts`, §7.8, §8.8; tasks E2):
// real games (the G-01 design game vs tal_fan_77 and CC0 Lichess games of @repo/chess-fixtures) analysed by this
// worker's own ANALYZE_GAME with the FakeEngine through SqlAnalysisStore (template review + P5 bank rows written by the
// product's code), then REVIEW_TEXT through the runner as role replay_worker (TEST_WORKER_DATABASE_URL after the P7
// role script). The only fakes are outside parties: the LLM (the worker's mock provider, and a scripted WorkerLlm for
// the regenerate cases) and the socket (RecordingEmitter). Checks:
//   - an analysis at GAME_ENDED queues REVIEW_TEXT for each member side in its own final batch (dedupe key, payload,
//     priority); a BACKLOG analysis queues none; with the switch off none; a second enqueue is a no-op (dedupe);
//   - structured output → verified → ONE batch: player_reviews (content/textStatus/model/promptVersion through
//     review-text.ts), mistakes.texts in P5's MistakeTextV1 shape, the model cost on the member's review-text budget
//     (coach_review_text_days, UTC day; never the chat meter coach_usage_days, FIX-3 S3) and today's spend row, the
//     job DONE; `review:text_ready` emitted after the commit with P2's body fields;
//   - per-field regenerate: a false sentence in one field → one regenerate → the field is model text; a field that
//     fails twice keeps the template (`v:false`), the others stay model text, FALLBACK;
//   - refusal → the templates for everything (FALLBACK, source template);
//   - the breaker tripped, REVIEW_LLM_TEXT off, a payload with `llm:false` → TEMPLATE with no LLM call;
//   - an LLM outage: retried (30 s back-off), terminal after the last attempt → FALLBACK templates + `fallback` emit;
//   - FIX-3 (verify-3 B1/S3): a non-entitled member's side is never queued by the final batch and, queued another way,
//     runs without a model call (TEMPLATE, `not_entitled`); a member at the per-day, per-month or monthly cost cap is
//     neither queued nor called (TEMPLATE, `member_cap`); concurrent reservations never pass the cap.
// Skipped without TEST_DATABASE_URL.
import type { Fault } from "../config/faults";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import pg from "pg";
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
import { silentLogger, type Logger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { RecordingProductEvents } from "../obs/posthog";
import { RecordingTelemetry } from "../obs/telemetry";
import { analyzeGameHandler } from "../pipeline/analyze-game";
import { BatchAccumulator } from "../pipeline/batch-events";
import { configureReviewTextEnqueue } from "../pipeline/final-batch/p07-review-text";
import { OpeningBook } from "../pipeline/openings";
import { SqlAnalysisStore } from "../pipeline/sql-store";
import { REVIEW_PROMPT_VERSION } from "../prompts/review-system-v2";
import { claimJob } from "../queue/claim";
import { FakeClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { jobRow, makeGame, makeUser, setupInt, skipInt, type IntEnv, type TestUser } from "../testing/pg";
import { runJob, type HandlerMap } from "./runner";
import { endingSentence } from "@repo/chess-analysis/text/ending";
import { BANK_TEXT_MODEL, coachInputOf, reserveReviewTextStatement, reviewTextHandler, scopesOf, toLoaded, loadStatement, type ReviewTextDeps } from "./review-text";

/** Room for every attempt this file makes for one member in a day (the budget cases set their own limits). */
const WIDE = { perDay: 1_000, perMonth: 10_000, costMicroUsdPerMonth: 1_000_000_000 };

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
    configureReviewTextEnqueue(true, WIDE);
  });
  after(async () => {
    configureReviewTextEnqueue(false);
    await env?.close();
  });

  async function q<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await env.owner.query(text, values)).rows as T[];
  }
  /** A paying member (status `active`), as the webhook writes it: what entitled-sql.ts reads. */
  const entitle = (u: TestUser) => q(`UPDATE users SET "subscriptionStatus" = 'active', "currentPeriodEnd" = now() + interval '30 days' WHERE id = $1`, [u.id]);
  const budgetRows = (u: TestUser) =>
    q<{ day: string; texts: number; cost: number }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, texts, "costMicroUsd" AS cost FROM ${env.schema}.coach_review_text_days WHERE "userId" = $1 ORDER BY day`,
      [u.id],
    );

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
    logs?: { msg: string; fields: Record<string, unknown> }[],
  ) {
    const engine = new EnginePool({ factory: () => new FakeEngine(), log: silentLogger, metrics });
    const record = (msg: string, fields?: Record<string, unknown>) => void logs?.push({ msg, fields: fields ?? {} });
    const log: Logger = logs ? { debug: record, info: record, warn: record, error: record, child: () => log } : silentLogger;
    return {
      emitter,
      async run(kinds: ("ANALYZE_GAME" | "REVIEW_TEXT")[]) {
        if (engine.state === "starting") await engine.start();
        const job = await claimJob(env.db, ME, kinds, 1);
        if (!job) return null;
        return runJob(job, {
          db: env.db,
          clock,
          log,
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
          limits: WIDE,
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
  /** Round 8: earlier tests' jobs still queued (a retry 30 s out that came due) are set aside, so a runner here takes
   *  only this test's jobs (the runner takes the most urgent due job, whatever its game). */
  const onlyThisGame = (gameId: string) =>
    q(`UPDATE ${env.schema}.jobs SET status = 'DONE', "lockedBy" = NULL WHERE kind = 'REVIEW_TEXT' AND status = 'QUEUED' AND "gameId" <> $1`, [gameId]);
  /** Round 8: the final batch's server-only text (llm:false, BACKLOG) for these sides; removed so later runs drain less. */
  const serverOnly = async (gameId: string, colors: ("w" | "b")[], why: string) => {
    const jobs = await textJobs(gameId);
    assert.deepEqual(jobs.map((j) => [j.dedupeKey, j.priority, j.payload.llm]), colors.map((c) => [reviewTextDedupeKey(gameId, c, REVIEW_PROMPT_VERSION), JOB_PRIORITY.BACKLOG, false]), why);
    await q(`DELETE FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`, [gameId]);
  };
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
        WHERE "dedupeKey" = $1 || ':' || $2 || ':v' || $4::text`,
      [`review_text:${gameId}`, color, payload ? JSON.stringify(payload) : null, String(REVIEW_PROMPT_VERSION)],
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

  it("an analysis at GAME_ENDED queues REVIEW_TEXT per member side in its final batch; BACKLOG queues the server's text only, a second run none", async () => {
    white = await makeUser(env.owner, "rtw");
    black = await makeUser(env.owner, "rtb");
    await entitle(white);
    await entitle(black);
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
    // Round 8 (run 6: an imported game kept the old template): a backlog analysis queues the server's own text at once
    // (no model call); the model text waits for the page open.
    await serverOnly(backlog.id, ["b", "w"], "a backlog analysis: the server's text only");

    configureReviewTextEnqueue(false);
    const off = await game(white, black, CC0[1]!.uci, CC0[1]!.winner);
    await analyse(off);
    configureReviewTextEnqueue(true, WIDE);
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
    // (Round 9 clean-up item 1: READY keeps the contract's key; any other status gets its own, so a later READY frame
    // is never swallowed by the socket's 60 s dedupe.)
    assert.equal(sent[0]!.dedupeKey, `review_text_ready:${g01.id}:w:v${REVIEW_PROMPT_VERSION}${row.textStatus === "READY" ? "" : `:${row.textStatus.toLowerCase()}`}`);
    assert.equal(events.named("review_text_generated").length, 1);
    // FIX-3 S3: the model cost goes to the member's review-text budget (UTC day, one reserved attempt) and today's
    // breaker row; the member's chat meter (coach_usage_days, the $1.50 cost cap) is untouched.
    const budget = await budgetRows(white);
    const [utcToday] = await q<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`);
    assert.equal(budget.length, 1);
    assert.equal(budget[0]!.day, utcToday!.d);
    assert.equal(budget[0]!.texts, 1, "one reserved attempt");
    assert.ok(budget[0]!.cost > 0);
    const chatMeter = await q(`SELECT 1 FROM ${env.schema}.coach_usage_days WHERE "userId" = $1`, [white.id]);
    assert.equal(chatMeter.length, 0, "review text never reaches the chat cost cap");
    const spend = await q<{ bg: string }>(`SELECT "bgCostMicroUsd"::text AS bg FROM ${env.schema}.coach_spend_days WHERE day = (now() AT TIME ZONE 'UTC')::date`);
    assert.equal(Number(spend[0]!.bg), budget[0]!.cost);
    // P5's MistakeTextV1 for the verified bank texts of this game
    const texts = await q<{ texts: unknown; at: Date | null }>(
      `SELECT m.texts, m."textVerifiedAt" AS at FROM mistakes m JOIN mistake_occurrences mo ON mo."mistakeId" = m.id
        WHERE mo."gameId" = $1 AND m."userId" = $2 AND m.texts IS NOT NULL`,
      [g01.id, white.id],
    );
    for (const t of texts) {
      const parsed = MistakeTextV1.parse(t.texts);
      // coach catalogue: P5's own explainer texts, stored only when they pass the verifier (the model no longer writes them)
      assert.equal(parsed.model, BANK_TEXT_MODEL);
      assert.ok(t.at);
    }
    // coach catalogue: the summary states how the game ended (the ending claim), and ask / plan are P3's templates
    const ending = endingSentence((await q<{ m: string | null }>(`SELECT "endMethod"::text AS m FROM games WHERE id = $1`, [g01.id]))[0]!.m, "loss");
    if (ending) assert.ok(c.summary.some((s) => s.t === ending), "the ending is stated");
    const job = (await textJobs(g01.id)).find((j) => j.dedupeKey.endsWith(`:w:v${REVIEW_PROMPT_VERSION}`))!;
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
    assert.equal((await textJobs(g01.id)).filter((j) => j.dedupeKey.endsWith(`:w:v${REVIEW_PROMPT_VERSION}`)).length, 1);
  });

  it("Round 7: a bad model summary or coach line needs no regenerate: the server composes them (READY, every line verified)", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w");
    // a summary of unknown ids and a connective with chess in it: the summary is the server's anyway
    const bad = "Your opponent missed 1.e4 which wins the queen by force.";
    const fixed = new ScriptedLlm([(a) => ({ ...a, summary: [{ claim: null, say: bad }, { claim: "g999", say: null }] })]);
    const telemetry = new RecordingTelemetry();
    assert.equal(await runner(textHandlers({ llm: fixed }).handlers, new RecordingEmitter(), () => null, telemetry).run(["REVIEW_TEXT"]), "done");
    assert.equal(fixed.calls.length, 1, "no regenerate");
    // §10.2: review_text.job → llm.parse and review_text.verify
    const spans = telemetry.spans.filter((x) => x.name !== "job");
    assert.deepEqual(
      spans.map((x) => [x.name, x.parent]),
      [
        ["review_text.job", spans[0]!.parent],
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
    const c1 = ReviewContentV1.parse((await review(g01.id, "w")).content);
    assert.ok(!c1.summary.some((s) => s.t.includes(bad)));
    assert.ok(c1.summary.length > 0 && c1.summary.every((s) => s.v), "the summary is composed from claims");
    await assertVerified(g01.id, "w");

    // the coach line is unknown ids only → no regenerate: the server's coach line (verified), READY
    await reset(g01.id);
    await requeue(g01.id, "w");
    const stubborn = new ScriptedLlm([(a) => ({ ...a, coachLine: [{ claim: "g999", say: null }] })]);
    assert.equal(await runner(textHandlers({ llm: stubborn }).handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal(stubborn.calls.length, 1);
    const row = await review(g01.id, "w");
    const c2 = ReviewContentV1.parse(row.content);
    assert.equal(row.textStatus, "READY");
    assert.equal(c2.coachLine?.v, true, "the server's coach line, verified");
    assert.equal(c2.source, "llm");
    await assertVerified(g01.id, "w");
  });

  it("FIX-C two-player test: the member who LEFT is never told the opponent abandoned; the facts say who ended it", async () => {
    // The member (white) lost by leaving the game: the ending is theirs.
    const before = (await q<{ m: string | null }>(`SELECT "endMethod"::text AS m FROM games WHERE id = $1`, [g01.id]))[0]!.m;
    await q(`UPDATE games SET "endMethod" = 'ABANDONED' WHERE id = $1`, [g01.id]);
    try {
      await reset(g01.id);
      await requeue(g01.id, "w");
      await only(g01.id, "w");
      // The sentence the two-player test quoted, offered by the model as a connective on every call: refused (chess
      // words), never shown; the summary is rendered from claims, and the ending claim is the member's own.
      const quoted = "The turning point came when your opponent abandoned, but the position was still roughly equal.";
      const llm = new ScriptedLlm([(a) => ({ ...a, summary: [{ claim: null, say: quoted }, ...(a.summary as unknown[])] })]);
      assert.equal(await runner(textHandlers({ llm }).handlers).run(["REVIEW_TEXT"]), "done");
      assert.equal(llm.calls.length, 1, "the summary rendered from its claims: no regenerate");
      // The claims the model saw say who ended the game, from this member's side.
      const facts = llm.calls[0]!.messages.map((m) => String(m.content)).join("\n");
      assert.match(facts, /g\d+: You left the game and did not come back in time, so it counted as a loss\./, "the ending claim is in the facts");
      assert.ok(!/your opponent left the game/i.test(facts));
      const row = await review(g01.id, "w");
      assert.equal(row.promptVersion, REVIEW_PROMPT_VERSION);
      const c = ReviewContentV1.parse(row.content);
      assert.ok(!c.summary.some((s) => /abandon/i.test(s.t) && /opponent/i.test(s.t)), "the false ending never reaches the review");
      assert.ok(c.summary.some((s) => s.t === "You left the game and did not come back in time, so it counted as a loss." && s.v), "the ending is stated");
      await assertVerified(g01.id, "w");
    } finally {
      await q(`UPDATE games SET "endMethod" = $2::"GameEndMethod" WHERE id = $1`, [g01.id, before]);
    }
  });

  it("a refusal → the server's text for everything (FALLBACK, source template: the model wrote nothing; every line verified)", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w");
    assert.equal(await runner(textHandlers({ mockFault: "refusal" }).handlers).run(["REVIEW_TEXT"]), "done");
    const row = await review(g01.id, "w");
    const c = ReviewContentV1.parse(row.content);
    assert.equal(row.textStatus, "FALLBACK");
    assert.equal(c.source, "template");
    assert.ok([...c.summary, ...c.moments.flatMap((m) => m.why)].every((s) => s.v), "no unverified template line (round 7)");
    assert.equal(row.model, null);
  });

  it("breaker tripped → TEMPLATE; REVIEW_LLM_TEXT off or payload llm:false → the server's COMPOSED text (round 9); no LLM call", async () => {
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
      // (The breaker is checked first: tripped → TEMPLATE; with the spend row gone, the switch off → COMPOSED.)
      assert.equal(row.textStatus, "llmEnabled" in deps ? "COMPOSED" : "TEMPLATE");
      assert.equal(ReviewContentV1.parse(row.content).source, "template");
      assert.equal((emitter.sent[0]!.data as { status: string }).status, "fallback");
      if (!("llmEnabled" in deps)) await q(`DELETE FROM ${env.schema}.coach_spend_days`);
    }
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: 1, llm: false });
    assert.equal(await runner(textHandlers({ llm: spy }).handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal((await review(g01.id, "w")).textStatus, "COMPOSED");
    assert.equal(spy.calls.length, 0, "no model call in any of the three");
  });

  it("round 9 clean-up item 1: the model's READY text always wins over the server's COMPOSED text, in either order and run at once", async () => {
    /** One REVIEW_TEXT row for white of G-01: the model's (llm:true) or the server's (llm:false), under its own key. */
    const textJob = (llm: boolean, key: string) =>
      q(
        `INSERT INTO ${env.schema}.jobs (kind, status, priority, "fairSeq", "runAt", payload, "dedupeKey", "gameId", "userId", "maxAttempts")
         VALUES ('REVIEW_TEXT', 'QUEUED', $2, 0, (now() AT TIME ZONE 'UTC') - interval '1 second',
                 jsonb_build_object('v', 1, 'gameId', $1::text, 'color', 'w', 'promptVersion', $3::int, 'llm', $4::boolean), $5, $1::bigint, $6::bigint, 4)`,
        [g01.id, llm ? JOB_PRIORITY.USER_OPENED : JOB_PRIORITY.BACKLOG, REVIEW_PROMPT_VERSION, llm, `${key}:${Math.random().toString(36).slice(2, 8)}`, white.id],
      );
    // (Only this test's own rows: the side's real row stays for the tests after this one, which requeue it.)
    const clear = () => q(`DELETE FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1 AND "dedupeKey" LIKE 'it1-%'`, [g01.id]);
    const status = async () => (await review(g01.id, "w")).textStatus;
    await entitle(white);
    await onlyThisGame(g01.id);
    await clear();

    // The model first, then the server's job (a backlog row, a lazy "server" enqueue under another path): READY stays.
    await reset(g01.id);
    await textJob(true, "it1-model");
    const emitter = new RecordingEmitter();
    assert.equal(await runner(textHandlers().handlers, emitter).run(["REVIEW_TEXT"]), "done");
    assert.equal(await status(), "READY");
    const readyContent = JSON.stringify((await review(g01.id, "w")).content);
    await textJob(false, "it1-server");
    assert.equal(await runner(textHandlers().handlers, emitter).run(["REVIEW_TEXT"]), "done");
    assert.equal(await status(), "READY", "a COMPOSED write never replaces READY of the same prompt version");
    assert.equal(JSON.stringify((await review(g01.id, "w")).content), readyContent, "the model's text itself is untouched");
    assert.equal(emitter.sent.filter((s) => s.event === "review:text_ready").length, 1, "nothing is announced for a write that did not happen");
    await clear();

    // The server first (interim), then the model: READY.
    await reset(g01.id);
    await textJob(false, "it1-server");
    assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal(await status(), "COMPOSED");
    await textJob(true, "it1-model");
    assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal(await status(), "READY");
    await clear();

    // Both queued and run at once (the server's job started 0–80 ms after the model's, so its commit lands before,
    // during and after the model's): always READY.
    for (const offset of [0, 5, 20, 40, 80, 0]) {
      await reset(g01.id);
      await textJob(true, "it1-model");
      await textJob(false, "it1-server");
      const outcomes = await Promise.all([
        runner(textHandlers().handlers).run(["REVIEW_TEXT"]),
        new Promise((r) => setTimeout(r, offset)).then(() => runner(textHandlers().handlers).run(["REVIEW_TEXT"])),
      ]);
      assert.deepEqual(outcomes, ["done", "done"], `offset ${offset}`);
      assert.equal(await status(), "READY", `offset ${offset}`);
      const left = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1 AND status <> 'DONE'`, [g01.id]);
      assert.equal(left[0]!.n, 0, "both jobs ran to DONE: neither cancelled the other");
      await clear();
    }

    // A server enqueue on the side's own key while the model's job is still queued never replaces it (the final batch's
    // server row is ON CONFLICT DO NOTHING; the web's `raise` keeps a live row's payload).
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: true });
    const { enqueueJobSql } = await import("@repo/db/jobs");
    const { fromPrisma } = await import("../db/client");
    await env.db.query(
      fromPrisma(
        enqueueJobSql({
          kind: "REVIEW_TEXT",
          priority: JOB_PRIORITY.BACKLOG,
          dedupeKey: reviewTextDedupeKey(g01.id, "w", REVIEW_PROMPT_VERSION),
          userId: BigInt(white.id),
          gameId: BigInt(g01.id),
          payload: { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: false },
          onConflict: "raise",
        }),
      ),
    );
    const own = (await textJobs(g01.id)).filter((j) => j.dedupeKey === reviewTextDedupeKey(g01.id, "w", REVIEW_PROMPT_VERSION));
    assert.deepEqual(own.map((j) => [j.status, j.payload.llm]), [["QUEUED", true]], "the queued model job keeps llm:true");
    await only(g01.id, "w");
    assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal(await status(), "READY");
    await clear();
  });

  it("round 9 clean-up item 1: with the model text disabled, the server's job ends COMPOSED (and READY is never claimed)", async () => {
    await onlyThisGame(g01.id);
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: false });
    const spy = new ScriptedLlm([(a) => a]);
    assert.equal(await runner(textHandlers({ llm: spy, llmEnabled: false }).handlers).run(["REVIEW_TEXT"]), "done");
    const row = await review(g01.id, "w");
    assert.equal(row.textStatus, "COMPOSED");
    assert.equal(ReviewContentV1.parse(row.content).source, "template");
    assert.equal(spy.calls.length, 0);
  });

  it("coach round 11 (judge 10): text shown once stays: a gate TEMPLATE of the same prompt version never replaces the server's COMPOSED text", async () => {
    await onlyThisGame(g01.id);
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: false });
    assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
    assert.equal((await review(g01.id, "w")).textStatus, "COMPOSED");
    const shown = JSON.stringify((await review(g01.id, "w")).content);
    // A breaker day: the model's job (template_retry) stops at the gate, which writes TEMPLATE.
    await q(`INSERT INTO ${env.schema}.coach_spend_days (day, "chatCostMicroUsd", "budgetMicroUsd") VALUES ((now() AT TIME ZONE 'UTC')::date, 9000000, 1000)
             ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = 9000000, "budgetMicroUsd" = 1000`);
    try {
      await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: true });
      const emitter = new RecordingEmitter();
      assert.equal(await runner(textHandlers().handlers, emitter).run(["REVIEW_TEXT"]), "done");
      assert.equal((await review(g01.id, "w")).textStatus, "COMPOSED", "the shown text keeps its status");
      assert.equal(JSON.stringify((await review(g01.id, "w")).content), shown, "and its words");
      assert.equal(emitter.sent.filter((x) => x.event === "review:text_ready").length, 0, "nothing new to announce");
    } finally {
      await q(`DELETE FROM ${env.schema}.coach_spend_days`);
    }
  });

  it("coach round 11 (judge 9): the text job rewrites a stale archive headline (game_players and the review) by today's rule", async () => {
    await onlyThisGame(g01.id);
    const headline = async () =>
      (await q<{ gp: string | null; doc: string | null }>(
        `SELECT gp.headline AS gp, pr.content->>'headline' AS doc FROM game_players gp JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
          WHERE gp."gameId" = $1 AND gp.color = 'w'`,
        [g01.id],
      ))[0]!;
    const today = await headline();
    assert.ok(today.gp && today.gp === today.doc, JSON.stringify(today));
    // An analysis of an earlier build named the member's worst moment instead of the move that decided the game.
    await q(`UPDATE game_players SET headline = 'Missed Bd2 · move 9' WHERE "gameId" = $1 AND color = 'w'`, [g01.id]);
    await q(`UPDATE player_reviews SET content = jsonb_set(content, '{headline}', '"Missed Bd2 · move 9"') WHERE "gameId" = $1 AND color = 'w'`, [g01.id]);
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: false });
    assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
    assert.deepEqual(await headline(), today);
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

  it("a failed attempt after a paid call still charges that call to the member's review-text budget and the breaker's day", async () => {
    await reset(g01.id);
    await requeue(g01.id, "w", { v: 1, gameId: g01.id, color: "w", promptVersion: 1, llm: true });
    await q(`DELETE FROM ${env.schema}.coach_spend_days`);
    const bg = async () => {
      const [u] = await q<{ bg: string | null }>(`SELECT sum("costMicroUsd")::text AS bg FROM ${env.schema}.coach_review_text_days WHERE "userId" = $1`, [white.id]);
      const [d] = await q<{ bg: string | null }>(`SELECT sum("bgCostMicroUsd")::text AS bg FROM ${env.schema}.coach_spend_days`);
      return { member: Number(u?.bg ?? 0), day: Number(d?.bg ?? 0) };
    };
    const before = await bg();
    // call 1: an answer that cannot be read (a paid call that forces the regenerate); call 2: the provider is down
    const inner = createMockTextClient();
    const costs: number[] = [];
    const flaky: WorkerLlm = {
      name: "mock",
      async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
        const answer = structuredClone(req.mock?.answer) as Record<string, unknown>;
        if (costs.length === 0) {
          const r = await inner.completeJson({ ...req, mock: { answer: { ...answer, summary: "not a list" }, fault: "normal" } });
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
    assert.equal(after_.member - before.member, costs[0], "the member's review-text budget carries the paid first call");
    assert.equal(after_.day - before.day, costs[0], "the breaker's day carries it too");
    assert.equal((await review(g01.id, "w")).promptVersion, null, "nothing was written: the attempt failed");
  });

  it("real CC0 games (black and white sides): every model sentence stored passes the verifier", async () => {
    for (const g of CC0.slice(2)) {
      const real = await game(white, black, g.uci, g.winner, g.speed === "rapid" ? "RAPID" : "BLITZ");
      await analyse(real);
      await onlyThisGame(real.id);
      for (const color of ["w", "b"] as const) {
        assert.equal(await runner(textHandlers().handlers).run(["REVIEW_TEXT"]), "done");
        const row = await review(real.id, color);
        assert.ok(["READY", "FALLBACK"].includes(row.textStatus), row.textStatus);
        await assertVerified(real.id, color);
      }
    }
  });
  it("FIX-3 B1: a non-member's side is never queued by the final batch; queued another way it runs with no model call", async () => {
    const nonMember = await makeUser(env.owner, "rtn");
    const g = await game(white, nonMember, G01, "black");
    await analyse(g);
    assert.deepEqual(
      (await textJobs(g.id)).map((j) => j.dedupeKey),
      [reviewTextDedupeKey(g.id, "w", REVIEW_PROMPT_VERSION)],
      "only the entitled member's side",
    );
    // A job for the non-member's side from elsewhere (an old row, a script): the worker re-checks entitlement.
    await q(`DELETE FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`, [g.id]);
    await q(
      `INSERT INTO ${env.schema}.jobs (kind, priority, "fairSeq", "dedupeKey", payload, "userId", "gameId", "runAt", "maxAttempts")
       VALUES ('REVIEW_TEXT', $3, 0, $1, $4::jsonb, $5, $2, (now() AT TIME ZONE 'UTC') - interval '1 second', 3)`,
      [reviewTextDedupeKey(g.id, "b", REVIEW_PROMPT_VERSION), g.id, JOB_PRIORITY.GAME_ENDED, JSON.stringify({ v: 1, gameId: g.id, color: "b", promptVersion: REVIEW_PROMPT_VERSION, llm: true }), nonMember.id],
    );
    await onlyThisGame(g.id);
    const spy = new ScriptedLlm([(a) => a]);
    const telemetry = new RecordingTelemetry();
    assert.equal(await runner(textHandlers({ llm: spy }).handlers, new RecordingEmitter(), () => null, telemetry).run(["REVIEW_TEXT"]), "done");
    assert.equal(spy.calls.length, 0, "no model call for a non-member");
    assert.equal((await review(g.id, "b")).textStatus, "TEMPLATE");
    assert.equal((await budgetRows(nonMember)).length, 0, "nothing reserved or charged");
    const job = (await textJobs(g.id))[0]!;
    assert.equal(job.status, "DONE");
    const [res] = await q<{ result: { reason?: string } }>(`SELECT result FROM ${env.schema}.jobs WHERE id = $1`, [job.id]);
    assert.equal(res!.result.reason, "not_entitled");
  });

  it("docs/native R16: a declined member, and an app account that has not answered, get the server's text; no model call", async () => {
    const m = await makeUser(env.owner, "rta");
    await entitle(m);
    const g = await game(m, await makeUser(env.owner, "rtq"), G01, "black");
    await analyse(g);
    const setAi = (ai: Record<string, unknown> | null) =>
      q(
        `INSERT INTO user_settings ("userId", prefs, "updatedAt") VALUES ($1, $2::jsonb, now()) ON CONFLICT ("userId") DO UPDATE SET prefs = EXCLUDED.prefs`,
        [m.id, JSON.stringify(ai ? { v: 1, ai } : { v: 1 })],
      );
    const cases: [ai: Record<string, unknown> | null, everyone: boolean, called: boolean, why: string][] = [
      [{ permission: "declined", version: 1 }, false, false, "declined"],
      [{ app: true }, false, false, "an app account without an answer"],
      [null, true, false, "COACH_AI_PERMISSION=everyone, no answer"],
      [null, false, true, "a web account that was never asked: as before"],
      [{ app: true, permission: "allowed", version: 1 }, true, true, "allowed"],
    ];
    for (const [ai, everyone, called, why] of cases) {
      await setAi(ai);
      await reset(g.id);
      await q(`DELETE FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`, [g.id]);
      await q(
        `INSERT INTO ${env.schema}.jobs (kind, priority, "fairSeq", "dedupeKey", payload, "userId", "gameId", "runAt", "maxAttempts")
         VALUES ('REVIEW_TEXT', $3, 0, $1, $4::jsonb, $5, $2, (now() AT TIME ZONE 'UTC') - interval '1 second', 3)`,
        [reviewTextDedupeKey(g.id, "w", REVIEW_PROMPT_VERSION), g.id, JOB_PRIORITY.GAME_ENDED, JSON.stringify({ v: 1, gameId: g.id, color: "w", promptVersion: REVIEW_PROMPT_VERSION, llm: true }), m.id],
      );
      await onlyThisGame(g.id);
      const spy = new ScriptedLlm([(a) => a, (a) => a]);
      const before = (await budgetRows(m)).at(-1)?.texts ?? 0;
      assert.equal(await runner(textHandlers({ llm: spy, aiPermissionForEveryone: everyone }).handlers).run(["REVIEW_TEXT"]), "done", why);
      assert.equal(spy.calls.length > 0, called, why);
      if (called) continue;
      assert.ok(["COMPOSED", "TEMPLATE"].includes((await review(g.id, "w")).textStatus), why);
      assert.equal((await budgetRows(m)).at(-1)?.texts ?? 0, before, `${why}: nothing reserved`);
      const [res] = await q<{ result: { reason?: string } }>(`SELECT result FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`, [g.id]);
      assert.equal(res!.result.reason, "ai_permission", why);
    }
  });

  it("FIX-3 B1/S3 + round 8: a member at the per-day, per-month or monthly cost cap gets no model text queued and no call (the server's own text only)", async () => {
    const m = await makeUser(env.owner, "rtc");
    await entitle(m);
    const nonEntitledOpp = await makeUser(env.owner, "rto");
    const limits = { perDay: 2, perMonth: 3, costMicroUsdPerMonth: 50_000 };
    const setToday = (texts: number, cost: number) =>
      q(
        `INSERT INTO ${env.schema}.coach_review_text_days ("userId", day, texts, "costMicroUsd") VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2, $3)
         ON CONFLICT ("userId", day) DO UPDATE SET texts = EXCLUDED.texts, "costMicroUsd" = EXCLUDED."costMicroUsd"`,
        [m.id, texts, cost],
      );
    // Enqueue: at the day cap the final batch queues nothing for this member.
    configureReviewTextEnqueue(true, limits);
    try {
      await setToday(2, 0);
      const capped = await game(m, nonEntitledOpp, G01, "black");
      await analyse(capped);
      // (Round 8: over the cap the server's own text is still queued: llm:false, no model call.)
      await serverOnly(capped.id, ["w"], "day cap: no model text queued");
      await setToday(1, 50_000);
      const costCapped = await game(m, nonEntitledOpp, G01, "black");
      await analyse(costCapped);
      await serverOnly(costCapped.id, ["w"], "monthly cost cap: no model text queued");
      // last month's rows do not count against this month
      await setToday(0, 0);
      await q(
        `INSERT INTO ${env.schema}.coach_review_text_days ("userId", day, texts, "costMicroUsd")
         VALUES ($1, date_trunc('month', now() AT TIME ZONE 'UTC')::date - 1, 99, 9999999)`,
        [m.id],
      );
      const fresh = await game(m, nonEntitledOpp, G01, "black");
      await analyse(fresh);
      assert.equal((await textJobs(fresh.id)).length, 1, "under budget: queued (last month's rows are not this month)");

      // Run: the queued job of `fresh` meets a budget spent since it was queued (a backlog) → TEMPLATE, no call.
      await onlyThisGame(fresh.id);
      const spy = new ScriptedLlm([(a) => a]);
      for (const [texts, cost, why] of [
        [2, 0, "day"],
        [1, 50_000, "cost"],
      ] as const) {
        await setToday(texts, cost);
        await q(`UPDATE player_reviews SET "textStatus" = 'TEMPLATE', model = NULL, "promptVersion" = NULL WHERE "gameId" = $1`, [fresh.id]);
        await q(
          `UPDATE ${env.schema}.jobs SET status = 'QUEUED', attempts = 0, "lockedBy" = NULL, "runAt" = (now() AT TIME ZONE 'UTC') - interval '1 second'
            WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`,
          [fresh.id],
        );
        assert.equal(await runner(textHandlers({ llm: spy, limits }).handlers).run(["REVIEW_TEXT"]), "done", why);
        assert.equal((await review(fresh.id, "w")).textStatus, "TEMPLATE", why);
        const [res] = await q<{ result: { reason?: string } }>(`SELECT result FROM ${env.schema}.jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = $1`, [fresh.id]);
        assert.equal(res!.result.reason, "member_cap", why);
        const today = (await budgetRows(m)).at(-1)!;
        assert.equal(today.texts, texts, `${why}: nothing reserved`);
      }
      assert.equal(spy.calls.length, 0, "no model call over budget");

      // The month cap: earlier days of this month count with today (only when today is not the 1st).
      const [{ dom }] = (await q<{ dom: number }>(`SELECT extract(day FROM now() AT TIME ZONE 'UTC')::int AS dom`)) as [{ dom: number }];
      await setToday(0, 0);
      if (dom > 1) {
        await q(
          `INSERT INTO ${env.schema}.coach_review_text_days ("userId", day, texts) VALUES ($1, (now() AT TIME ZONE 'UTC')::date - 1, 3)
           ON CONFLICT ("userId", day) DO UPDATE SET texts = 3`,
          [m.id],
        );
        assert.equal((await env.db.query(reserveReviewTextStatement(m.id, limits))).length, 0, "month cap from earlier days");
        await q(`DELETE FROM ${env.schema}.coach_review_text_days WHERE "userId" = $1 AND day = (now() AT TIME ZONE 'UTC')::date - 1`, [m.id]);
      }
      // ... and today's own attempts: perMonth 3 with perDay large.
      await setToday(3, 0);
      assert.equal((await env.db.query(reserveReviewTextStatement(m.id, { ...limits, perDay: 100 }))).length, 0, "month cap from today's row");
      await setToday(0, 0);
      assert.equal((await env.db.query(reserveReviewTextStatement(m.id, limits))).length, 1, "under every cap: reserved");
    } finally {
      configureReviewTextEnqueue(true, WIDE);
    }
  });

  it("FIX-3: concurrent reservations of one member never pass the day cap (12 at once, cap 3)", async () => {
    const m = await makeUser(env.owner, "rtr");
    const pool = new pg.Pool({ connectionString: env.workerUrl, max: 8 });
    try {
      const st = reserveReviewTextStatement(m.id, { perDay: 3, perMonth: 100, costMicroUsdPerMonth: 1_000_000 });
      const results = await Promise.all(Array.from({ length: 12 }, () => pool.query(st.text, st.values as unknown[])));
      assert.equal(results.filter((r) => r.rows.length > 0).length, 3, "exactly the cap's worth reserved");
      const rows = await budgetRows(m);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.texts, 3);
    } finally {
      await pool.end();
    }
  });
});
