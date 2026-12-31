/**
 * The SSE stream of CO-3 / CO-4 on a real Postgres (phase-07 plan D1, §7.3, §12.3 "SSE stream"): on every path the
 * body is `id:` / `event:` / `data:` frames with ids 0, 1, 2 …, no `retry:` field, every frame parses with the
 * contract's `CoachStreamEvent`, and the order rules hold (meta first, a status before the first sentence, `i` from 0
 * and +1 except after a retract, annotations name a sent sentence, quota right before done, exactly one terminal frame
 * and nothing after it). Only verified sentences ever appear (`verified: true`).
 *
 * Paths: a verified answer, a regenerate, the two fallbacks (unverified, refusal), truncation (max_tokens), a stored
 * explanation, a chip reuse, an idempotent replay, the paused breaker, a what-if (engine status), a retry.
 * Data: the P3 review seed's G-01 game; answers written by the pipeline. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { writeReviewText } from "@repo/db/review-text";
import { askWorld, engineWorker, frameOf, g01Ask, type StreamInit, type StreamResult } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-3 / CO-4 SSE stream (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  before(async () => {
    await engine.start();
    await w.setup({ engine });
  });
  after(async () => {
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  /** The raw body: frames of three lines and a blank line, ids 0…n-1, no retry field, events = the parsed frames. */
  function wellFormed(r: StreamResult, label: string) {
    assert.equal(r.status, 200, `${label}: ${r.text}`);
    assert.equal(r.res.headers.get("content-type"), "text/event-stream; charset=utf-8", label);
    assert.equal(r.res.headers.get("cache-control"), "no-cache, no-transform", label);
    assert.equal(r.res.headers.get("x-accel-buffering"), "no", label);
    assert.ok(r.res.headers.get("x-request-id"), label);
    assert.deepEqual(w.problems(r.frames), [], label);
    assert.ok(r.frames.every((f) => f.event !== "sentence" || f.data.verified === true), label);
    const terminal = r.frames.filter((f) => f.event === "done" || f.event === "error");
    assert.equal(terminal.length, 1, label);
    assert.equal(r.frames.at(-1), terminal[0], `${label}: the terminal frame is last`);
  }

  it("every path: well-formed frames, the order rules, one terminal frame", async () => {
    const m = await w.member("sse-paths");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const g = await w.coachGame(m, game);
    const why = await w.verifiedG01(m, game);
    await writeReviewText(w.db, { gameId: g.gameId, color: "w", promptVersion: 1, model: "mock", source: "llm", textStatus: "READY", patch: { moments: [{ ply: 36, why: why.slice(0, 2) }] } });
    const typed = (q: string, over = {}) => g01Ask(game, { kind: "typed", chipKey: undefined, question: q, ...over });
    const repeat = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, for the replay?" });
    const cases: [string, unknown, StreamInit][] = [
      ["verified chip", g01Ask(game), {}],
      ["chip reuse", g01Ask(game), {}],
      ["regenerate", typed("Why was 19.Qd2 a miss? (regen)"), { fault: "unverified_once" }],
      ["fallback unverified", typed("Why was 19.Qd2 a miss? (fb)"), { fault: "unverified_twice", faultAt: 0 }],
      ["truncated after 2", typed("Why was 19.Qd2 a miss? (trunc)"), { fault: "unverified_twice", faultAt: 2 }],
      ["refusal", typed("Why was 19.Qd2 a miss? (refusal)"), { fault: "refusal" }],
      ["max tokens", typed("Why was 19.Qd2 a miss? (max)"), { fault: "max_tokens" }],
      ["llm down", typed("Why was 19.Qd2 a miss? (down)"), { fault: "llm_down" }],
      ["stored explanation", typed("Explain 19.Qd2", { kind: "explain" }), {}],
      ["what-if", typed("What if a3?", { kind: "whatif", whatIfUci: "a2a3" }), {}],
      ["engine down", typed("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }), { fault: "engine_down" }],
      ["first answer to replay", repeat, {}],
      ["replay", repeat, {}],
    ];
    for (const [label, body, init] of cases) {
      const r = await w.ask(m, body, init);
      wellFormed(r, label);
      assert.equal((r.body.match(/^id: \d+$/gm) ?? []).length, r.frames.length, label);
    }
  });

  it("the bytes: `id: n` from 0 by one, `event:`, one-line JSON `data:`, a blank line; no `retry:`", async () => {
    const m = await w.member("sse-bytes");
    const game = (await w.games(m, ["GAME"])).GAME!;
    for (const init of [{}, { fault: "unverified_once" }, { fault: "refusal" }] as StreamInit[]) {
      const r = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: `Why was 19.Qd2 a miss? (${init.fault ?? "plain"})` }), init);
      wellFormed(r, init.fault ?? "plain");
      const blocks = r.body.split("\n\n").filter((b) => b && !b.startsWith(": ping"));
      assert.equal(blocks.length, r.frames.length);
      blocks.forEach((b, k) => {
        const lines = b.split("\n");
        assert.equal(lines.length, 3, b);
        assert.equal(lines[0], `id: ${k}`, b);
        assert.equal(lines[1], `event: ${r.frames[k]!.event}`);
        assert.match(lines[2]!, /^data: \{.*\}$/);
        assert.deepEqual(JSON.parse(lines[2]!.slice(6)), r.frames[k]!.data);
      });
      assert.ok(r.body.endsWith("\n\n"));
      assert.ok(!/^retry:/m.test(r.body));
    }
  });

  it("the paused breaker and a retry stream the same frame grammar", async () => {
    const m = await w.member("sse-paused");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const { createBreaker, readSpendRow } = await import("@/lib/coach/breaker.server");
    const now = new Date("2027-04-02T10:00:00.000Z");
    await w.db.$executeRaw(Prisma.sql`INSERT INTO coach_spend_days (day, "chatCostMicroUsd", "budgetMicroUsd") VALUES ('2027-04-02'::date, 9000000, 5000000)
      ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = 9000000, "budgetMicroUsd" = 5000000`);
    try {
      const paused = await w.ask(m, g01Ask(game), { now, deps: { breaker: createBreaker({ read: readSpendRow, floorMicroUsd: () => 5_000_000, clock: () => Date.now() }) } });
      wellFormed(paused, "paused");
      assert.equal(frameOf(paused.frames, "fallback")?.data.reason, "paused");
      const retried = await w.retry(m, frameOf(paused.frames, "meta")!.data.coachMessageRef);
      wellFormed(retried, "retry");
    } finally {
      await w.db.$executeRaw(Prisma.sql`DELETE FROM coach_spend_days WHERE day = '2027-04-02'::date`);
    }
  });
});
