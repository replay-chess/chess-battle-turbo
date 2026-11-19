// Phase 6 and Phase 7 on one queue (the merge of P7 onto P6, against Postgres). P6 FIX-3 made the payload-version
// ceiling per kind (ANALYZE_GAME 2 for the `weakness_lines` refresh, every other kind 1) and kept a lines refresh's
// failure, release and reap away from its game; P6 FIX-1 lets at most one RECOMPUTE_WEAKNESS run on the I/O lane at a
// time. P7 adds REVIEW_TEXT to that lane. Checked together:
//   - REVIEW_TEXT `v: 1` is claimed under the build's ceiling, a `v: 2` REVIEW_TEXT (a newer build's) never is, while
//     the engine lane still claims the `v: 2` lines refresh; readJobPayload reads the same per-kind rule;
//   - a REVIEW_TEXT's failure (retry and terminal), release and reap never touch its game's analysis, as for a lines
//     refresh, and an ANALYZE_GAME's still does;
//   - REVIEW_TEXT runs on the second I/O slot while a RECOMPUTE_WEAKNESS holds the first, and does not wait for a
//     second weakness job (it is not a one-at-a-time kind).
// Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { JOB_PRIORITY, PAYLOAD_V_MAX, P3_JOB_KINDS, P5_JOB_KINDS, readJobPayload, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { realClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { insertJob, jobRow, makeGame, makeUser, setupInt, skipInt, type IntEnv } from "../testing/pg";
import { claimJob, type ClaimedJob } from "./claim";
import { bootLockIds, IO_KINDS, IO_ONE_AT_A_TIME, IoLane } from "./lanes";
import { failStatement, reapStatement, releaseStatement, toFailedJob } from "./outcome";

const WORKER = "merge-worker";
const [ME] = bootLockIds("merge-worker-abcd1234") as [string, string, string];
const ENGINE_KINDS = [...P3_JOB_KINDS, ...P5_JOB_KINDS];

describe("P6 + P7 on one queue (Postgres)", { skip: skipInt }, () => {
  let env: IntEnv;
  before(async () => {
    env = await setupInt("lanemerge");
  });
  after(async () => {
    await env?.close();
  });
  beforeEach(async () => {
    await env.owner.query(`DELETE FROM ${env.schema}.jobs`);
  });

  const game = async (analysisStatus = "DONE") => {
    const white = await makeUser(env.owner, "mw");
    const black = await makeUser(env.owner, "mb");
    return makeGame(env.owner, white, black, { analysisStatus });
  };
  const reviewText = (gameId: string, v: number, color: "w" | "b" = "w") =>
    insertJob(env, {
      kind: "REVIEW_TEXT",
      priority: JOB_PRIORITY.USER_OPENED,
      gameId,
      dedupeKey: `${reviewTextDedupeKey(gameId, color, 1)}${v === 1 ? "" : `:new${v}`}`,
      payload: { v, gameId, color, promptVersion: 1, llm: false },
      maxAttempts: 3,
    });
  const analysisStatus = async (gameId: string) =>
    (await env.owner.query<{ s: string }>(`SELECT "analysisStatus"::text AS s FROM games WHERE id = $1`, [gameId])).rows[0]!.s;

  it("the per-kind payload ceiling: REVIEW_TEXT v1 claimed, a newer build's v2 never; the v2 lines refresh still is", async () => {
    const g = await game();
    const v2 = await reviewText(g.id, 2, "b");
    const v1 = await reviewText(g.id, 1);
    const lines = await insertJob(env, {
      gameId: g.id,
      priority: JOB_PRIORITY.WEAKNESS,
      dedupeKey: `weaklines:${g.id}`,
      payload: { v: 2, gameId: g.id, gameRef: g.ref, reason: "weakness_lines" },
    });
    assert.equal(PAYLOAD_V_MAX, 2, "the claim's filter admits v 2 of some kind");
    const first = await claimJob(env.db, ME, IO_KINDS, PAYLOAD_V_MAX);
    assert.equal(first?.id, v1);
    assert.equal(await claimJob(env.db, ME, IO_KINDS, PAYLOAD_V_MAX, [v1]), null, "a REVIEW_TEXT v 2 is never claimed by this build");
    assert.equal((await jobRow(env, v2)).status, "QUEUED");
    assert.equal((await claimJob(env.db, ME, ENGINE_KINDS, PAYLOAD_V_MAX))?.id, lines, "the engine lane takes the v 2 lines refresh");
    assert.deepEqual(readJobPayload("REVIEW_TEXT", { v: 2, gameId: g.id, color: "w", promptVersion: 1, llm: false }), { ok: false, reason: "newer" });
    assert.equal(readJobPayload("REVIEW_TEXT", { v: 1, gameId: g.id, color: "w", promptVersion: 1, llm: false }).ok, true);
    assert.equal(readJobPayload("ANALYZE_GAME", { v: 2, gameId: g.id, gameRef: g.ref, reason: "weakness_lines" }).ok, true);
  });

  it("a REVIEW_TEXT's failure, release and reap never touch its game; an ANALYZE_GAME's still do", async () => {
    // 1. failure: a retry, then the terminal attempt.
    const g = await game("DONE");
    const id = await reviewText(g.id, 1);
    let job = (await claimJob(env.db, ME, IO_KINDS, PAYLOAD_V_MAX))!;
    let [row] = await env.db.query(failStatement({ jobId: id, me: ME, code: "llm_failed", message: "the model failed", attempt: job.attempts, kind: job.kind }));
    assert.equal(toFailedJob(row!).status, "QUEUED");
    assert.equal(toFailedJob(row!).game, null);
    await env.owner.query(`UPDATE ${env.schema}.jobs SET "runAt" = now() AT TIME ZONE 'UTC' - interval '1 second' WHERE id = $1`, [id]);
    job = (await claimJob(env.db, ME, IO_KINDS, PAYLOAD_V_MAX))!;
    [row] = await env.db.query(failStatement({ jobId: id, me: ME, code: "llm_failed", message: "the model failed", attempt: job.attempts, kind: job.kind, terminal: true }));
    assert.equal(toFailedJob(row!).status, "FAILED");
    assert.equal(toFailedJob(row!).game, null, "no analysis:failed for a text job");
    assert.equal(await analysisStatus(g.id), "DONE", "the game's analysis stays DONE");

    // 2. release (a drain): back to QUEUED, the game untouched.
    const g2 = await game("RUNNING");
    const id2 = await reviewText(g2.id, 1);
    await claimJob(env.db, ME, IO_KINDS, PAYLOAD_V_MAX);
    const [rel] = await env.db.query(releaseStatement(id2, ME));
    assert.equal(Number(rel!.gamesRequeued), 0);
    assert.equal(await analysisStatus(g2.id), "RUNNING");

    // 3. reap (a stalled worker on the last attempt): FAILED, the game untouched.
    const g3 = await game("DONE");
    const id3 = await insertJob(env, {
      kind: "REVIEW_TEXT",
      status: "RUNNING",
      priority: JOB_PRIORITY.USER_OPENED,
      gameId: g3.id,
      dedupeKey: reviewTextDedupeKey(g3.id, "b", 1),
      payload: { v: 1, gameId: g3.id, color: "b", promptVersion: 1, llm: true },
      attempts: 3,
      maxAttempts: 3,
      lockedBy: `${WORKER}-deadbeef`,
      heartbeatSec: -600,
    });
    const reaped = (await env.db.query(reapStatement({ workerId: WORKER, me: ME }))).map(toFailedJob);
    const r3 = reaped.find((j) => j.id === id3);
    assert.equal(r3?.status, "FAILED");
    assert.equal(r3?.game, null);
    assert.equal(await analysisStatus(g3.id), "DONE");

    // Control: the same failure of an ANALYZE_GAME still marks its game FAILED.
    const g4 = await game("RUNNING");
    const a4 = await insertJob(env, { gameId: g4.id, dedupeKey: `analyze:${g4.id}`, payload: { v: 1, gameId: g4.id, gameRef: g4.ref, reason: "live_end" }, maxAttempts: 1 });
    const aj = (await claimJob(env.db, ME, ENGINE_KINDS, PAYLOAD_V_MAX))!;
    assert.equal(aj.id, a4);
    const [arow] = await env.db.query(failStatement({ jobId: a4, me: ME, code: "engine_failed", message: "x", attempt: aj.attempts, kind: aj.kind }));
    assert.equal(toFailedJob(arow!).game?.ref, g4.ref);
    assert.equal(await analysisStatus(g4.id), "FAILED");
  });

  it("REVIEW_TEXT runs on the other I/O slot while a RECOMPUTE_WEAKNESS holds one, ahead of a second weakness job", async () => {
    assert.ok(IO_KINDS.includes("REVIEW_TEXT") && IO_KINDS.includes("RECOMPUTE_WEAKNESS"));
    assert.ok(!IO_ONE_AT_A_TIME.includes("REVIEW_TEXT"), "REVIEW_TEXT is not one-at-a-time");
    const weak = (n: number, runAtSec: number) =>
      insertJob(env, { kind: "RECOMPUTE_WEAKNESS", priority: JOB_PRIORITY.WEAKNESS, runAtSec, payload: { v: 1, trigger: "weekly" }, dedupeKey: `weakness:merge${n}`, maxAttempts: 3 });
    const w1 = await weak(1, -120);
    const w2 = await weak(2, -110);
    const g = await game();
    const text = await reviewText(g.id, 1);
    // The text job is the newest row: it is claimed after w1 by the sibling slot, never after w2.
    await env.owner.query(`UPDATE ${env.schema}.jobs SET priority = $2 WHERE id = $1`, [text, JOB_PRIORITY.WEAKNESS]);
    await env.owner.query(`UPDATE ${env.schema}.jobs SET "runAt" = now() AT TIME ZONE 'UTC' - interval '10 seconds' WHERE id = $1`, [text]);
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const clock = realClock();
    const lane = new IoLane({
      db: env.db,
      clock,
      log: silentLogger,
      metrics: new Metrics({ workerId: WORKER, bootId: "abcd1234", version: "0", profile: "sf18-v1" }, clock.now()),
      emitter: new RecordingEmitter(),
      me: ME,
      workerId: WORKER,
      kinds: IO_KINDS,
      payloadVMax: PAYLOAD_V_MAX,
      runJob: (job: ClaimedJob, slotMe: string) =>
        new Promise<void>((resolve) => {
          started.push(job.kind);
          const done = async () => {
            await env.owner.query(`UPDATE ${env.schema}.jobs SET status = 'DONE', "finishedAt" = (now() AT TIME ZONE 'UTC') WHERE id = $1 AND "lockedBy" = $2`, [job.id, slotMe]);
            resolve();
          };
          if (job.kind === "RECOMPUTE_WEAKNESS") finish.set(job.id, () => void done());
          else void done();
        }),
    });
    const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check()) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`timed out; started ${started.join(",")}`);
    };
    try {
      lane.start();
      await until(async () => (await jobRow(env, text)).status === "DONE");
      assert.deepEqual([...started].sort(), ["RECOMPUTE_WEAKNESS", "REVIEW_TEXT"], "the text ran while one weakness job held a slot");
      assert.equal((await jobRow(env, w2)).status, "QUEUED", "the second weakness job still waits for the first");
      finish.get(w1)!();
      await until(() => finish.has(w2));
      finish.get(w2)!();
      await until(async () => (await jobRow(env, w2)).status === "DONE");
    } finally {
      for (const f of finish.values()) f();
      await lane.stop(2_000);
    }
  });
});
