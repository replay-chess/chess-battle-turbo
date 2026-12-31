// perf/analysis/enqueue.ts pure parts (verify-1 plan-completeness F4). The run itself was made against the local stack's
// worker (fake engine) on rc-p13 `replay`: FIX-1 hand-back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JOB_PRIORITY } from "../../packages/contracts/src/internal/jobs.ts";
import { GATE, main, parseArgs, percentile, summarise } from "./enqueue.ts";

test("parseArgs: the plan's defaults (200 + 5), bounds, an env name for the target", () => {
  assert.deepEqual(parseArgs([]), { apply: false, backlog: 200, gameEnded: 5, timeoutMin: 120, out: null, targetEnv: "REHEARSAL_DIRECT_URL" });
  assert.equal(parseArgs(["--backlog", "20", "--game-ended", "3", "--apply", "--rehearsal"]).backlog, 20);
  assert.throws(() => parseArgs(["--backlog", "0"]), /1\.\.1000/);
  assert.throws(() => parseArgs(["--target-env", "postgres://x"]), /variable name/);
  assert.throws(() => parseArgs(["--what"]), /unknown/);
});

test("summarise: games per hour over the run, GAME_ENDED readyMs and pickup p95, the gates", () => {
  const t0 = 1_000_000;
  const rows = [
    ...Array.from({ length: 20 }, (_, i) => ({ priority: JOB_PRIORITY.BACKLOG, status: "DONE", createdMs: t0, startedMs: t0 + i * 1000, finishedMs: t0 + (i + 1) * 1000 + (i >= 2 ? 3000 : 0), readyMs: null })),
    ...Array.from({ length: 3 }, (_, i) => ({ priority: JOB_PRIORITY.GAME_ENDED, status: "DONE", createdMs: t0 + 2000, startedMs: t0 + 2500 + i * 200, finishedMs: t0 + 4000 + i * 900, readyMs: 1500 + i * 500 })),
  ];
  const r = summarise({ target: "127.0.0.1", backlog: 20, gameEnded: 3, rows, startedMs: t0 });
  assert.equal(r.done, 23);
  assert.equal(r.elapsedMs, 23_000);
  assert.equal(r.gamesPerHour, Math.round((23 / 23_000) * 3_600_000));
  assert.equal(r.readyMsP95, 2500);
  assert.equal(r.pickupMsP95, 900);
  assert.equal(r.gameEndedOvertook, true);
  assert.equal(r.ok, true);
  const slow = summarise({ target: "x", backlog: 20, gameEnded: 3, rows: rows.map((x) => (x.priority === JOB_PRIORITY.GAME_ENDED ? { ...x, readyMs: GATE.readyP95MaxMs + 1 } : x)), startedMs: t0 });
  assert.equal(slow.ok, false);
  assert.deepEqual(slow.gates.filter((g) => !g.ok).map((g) => g.name), ["GAME_ENDED readyMs p95"]);
  const pending = summarise({ target: "x", backlog: 20, gameEnded: 3, rows: rows.map((x, i) => (i === 0 ? { ...x, status: "QUEUED", finishedMs: null } : x)), startedMs: t0 });
  assert.equal(pending.ok, false, "a run that did not finish every job is not a pass");
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([5, 1, 3], 50), 3);
});

test("main refuses a remote target without the rehearsal flags, before any connection", async () => {
  const lines: string[] = [];
  const code = await main(["--apply"], { REHEARSAL_DIRECT_URL: "postgresql://u:p@ep-x-1.us-east-1.aws.neon.tech/db" }, (l) => lines.push(l));
  assert.equal(code, 2);
  assert.match(lines.join("\n"), /LAUNCH_ALLOWED_HOSTS/);
});
