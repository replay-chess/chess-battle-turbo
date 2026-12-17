/**
 * Round 10 (the independent judge's run 9 on the deployed round 9 build, REPORT-run9.md) on a real Postgres with the
 * REAL analysis worker (/engine/analyse, ENGINE=fake) and the mock provider:
 *   1  an exact repeat is reused, labelled (meta.replay) and not counted: on the general thread (no new finished or
 *      analysed game since the earlier answer) and on a game thread (same ply; a board what-if of the same move too);
 *  11  the same question again within 10 s with a NEW clientId while the first answer streams waits for that answer
 *      and replays it: counted once;
 *  10  Stop in the "Checking … with the engine" phase, then Try again at once (the engine call in flight): the retry
 *      answers (never an empty "stopped" answer), even when the Stop beacon lands after the retry claimed the answer;
 *      the old attempt never overwrites nor counts; the retry of an answer stopped after a chess claim (counted) is not
 *      counted again.
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { askWorld, engineWorker, frameOf, framesOf, type Member } from "../../test/api/coach/ask-world";
import type { EngineClient } from "./engine-client";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("round 10: reuse, twin sends, Stop then Try again (Postgres, real worker)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  let mod!: typeof import("./ask.server");

  before(async () => {
    await engine.start();
    await w.setup({ engine });
    mod = await import("./ask.server");
  });
  after(async () => {
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  async function fresh(label: string): Promise<{ m: Member; game: string }> {
    const m = await w.member(label);
    const refs = await w.games(m, ["GAME"]);
    return { m, game: refs.GAME! };
  }
  const usage = async (m: Member) => Number((await w.db.$queryRaw<{ q: number }[]>(Prisma.sql`SELECT COALESCE(sum(questions), 0)::int AS q FROM coach_usage_days WHERE "userId" = ${m.id}`))[0]?.q ?? 0);
  const texts = (frames: Parameters<typeof framesOf>[0]) => framesOf(frames, "sentence").map((f) => f.data.text);
  const general = (question: string) => ({ clientId: randomUUID(), scope: "general", kind: "typed", question });
  const typed = (game: string, ply: number, question: string, over: Record<string, unknown> = {}) => ({ clientId: randomUUID(), scope: "game", gameRef: game, ply, kind: "typed", question, ...over });

  it("1: the general thread: 'Why did I lose my last game?' three times is answered once (counted), then reused twice, labelled; a game finished since makes it new", async () => {
    const { m } = await fresh("r10-general-repeat");
    const q = "Why did I lose my last game?";
    const a = await w.ask(m, general(q));
    const b = await w.ask(m, general(q));
    const c = await w.ask(m, general("why did I lose my last game"));
    for (const r of [a, b, c]) assert.equal(r.status, 200, r.text);
    assert.deepEqual([a, b, c].map((r) => frameOf(r.frames, "done")?.data.counted), [true, false, false]);
    assert.deepEqual([a, b, c].map((r) => frameOf(r.frames, "meta")?.data.replay), [false, true, true]);
    assert.equal(texts(b.frames)[0], texts(a.frames)[0]);
    assert.equal(await usage(m), 1);
    // A game finished after the answer: the same question is a new one.
    await w.db.$executeRaw(Prisma.sql`UPDATE game_players SET "endedAt" = now() WHERE "userId" = ${m.id}`);
    const d = await w.ask(m, general(q));
    assert.equal(frameOf(d.frames, "meta")?.data.replay, false);
    assert.equal(frameOf(d.frames, "done")?.data.counted, true);
    assert.equal(await usage(m), 2);
  });

  it("1: a game thread: the same typed question and the same board what-if at the same ply are reused and not counted; another ply is a new question", async () => {
    const { m, game } = await fresh("r10-game-repeat");
    const q1 = await w.ask(m, typed(game, 36, "What is my opponent threatening?"));
    const q2 = await w.ask(m, typed(game, 36, "what is my opponent threatening"));
    const wi = { kind: "whatif", whatIfUci: "a2a3", question: "What if a3?" };
    const w1 = await w.ask(m, typed(game, 36, "What if a3?", wi));
    const w2 = await w.ask(m, typed(game, 36, "What if a3?", wi));
    const other = await w.ask(m, typed(game, 34, "What is my opponent threatening?"));
    assert.deepEqual([q1, q2, w1, w2, other].map((r) => frameOf(r.frames, "done")?.data.counted), [true, false, true, false, true]);
    assert.equal(frameOf(w2.frames, "meta")?.data.replay, true);
    assert.equal(await usage(m), 3);
  });

  it("11: the same question with a new clientId while the first answer streams waits for it and replays it: counted once", async () => {
    const { m, game } = await fresh("r10-twin");
    const first = w.ask(m, typed(game, 36, "Why was 19.Qd2 a miss?"), { fault: "slow", deps: { earlyLead: false } });
    await new Promise((r) => setTimeout(r, 400));
    const second = await w.ask(m, typed(game, 36, "Why was 19.Qd2 a miss?"));
    const a = await first;
    assert.equal(a.status, 200, a.text);
    assert.equal(second.status, 200, second.text);
    assert.equal(frameOf(second.frames, "meta")?.data.replay, true);
    assert.equal(frameOf(second.frames, "done")?.data.counted, false);
    assert.deepEqual(texts(second.frames).slice(0, texts(a.frames).length), texts(a.frames));
    assert.equal(await usage(m), 1);
    // A different question at that moment still gets 409 in_flight (one answer at a time).
    const slow = w.ask(m, typed(game, 36, "What is the plan here?"), { fault: "slow", deps: { earlyLead: false } });
    await new Promise((r) => setTimeout(r, 400));
    const busy = await w.ask(m, typed(game, 36, "Which of my pieces are undefended?"));
    assert.equal(busy.status, 409);
    await slow;
  });

  /** The worker's engine with each call held `ms` first (the "Checking … with the engine" phase), abortable. */
  const slowEngine = async (ms: number): Promise<EngineClient> => {
    const { workerEngine } = await import("./engine-client");
    return async (req, opts) => {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        opts?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
      if (opts?.signal?.aborted) return { ok: false, reason: "unavailable", ms };
      return workerEngine(req, opts);
    };
  };

  it("10: Stop while the engine checks a what-if, then Try again at once: the retry answers (not an empty 'stopped'), counted once; the old attempt never overwrites it", async () => {
    const { m, game } = await fresh("r10-stop-engine");
    const eng = await slowEngine(1_500);
    const ac = new AbortController();
    let ref = "";
    const { requestStop } = await import("./threads.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { prisma } = await import("@/lib/prisma");
    const r = await w.ask(m, typed(game, 36, "What if a3?", { kind: "whatif", whatIfUci: "a2a3" }), {
      signal: ac.signal,
      deps: { engine: eng },
      onFrame: async (f) => {
        if (f.event === "meta") ref = f.data.coachMessageRef;
        if (f.event === "status" && f.data.phase === "engine") ac.abort("client");
      },
    });
    assert.equal(texts(r.frames).length, 0);
    // The Stop is recorded (the client waits for it), then Try again at once while the old engine call is in flight.
    await requestStop(rawDb(prisma), { id: m.id }, ref, new Date());
    const again = await w.retry(m, ref, { deps: { engine: eng } });
    assert.equal(again.status, 200, again.text);
    assert.ok(texts(again.frames).length > 0, again.text);
    assert.equal(frameOf(again.frames, "done")?.data.stopped, false);
    assert.equal(frameOf(again.frames, "done")?.data.counted, true);
    await new Promise((res) => setTimeout(res, 300));
    const row = await w.coachRow(ref);
    assert.equal(row.status, "COMPLETE");
    assert.equal(await usage(m), 1);
  });

  it("10: a Stop beacon that lands AFTER the Try again claimed the answer does not stop the retry", async () => {
    const { m, game } = await fresh("r10-late-beacon");
    const eng = await slowEngine(1_200);
    const ac = new AbortController();
    let ref = "";
    const { requestStop } = await import("./threads.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { prisma } = await import("@/lib/prisma");
    await w.ask(m, typed(game, 36, "What if a3?", { kind: "whatif", whatIfUci: "a2a3" }), {
      signal: ac.signal,
      deps: { engine: eng },
      onFrame: (f) => {
        if (f.event === "meta") ref = f.data.coachMessageRef;
        if (f.event === "status" && f.data.phase === "engine") ac.abort("client");
      },
    });
    // The page went away (ABORTED by the disconnect), the beacon is still on its way; Try again claims the answer…
    for (let i = 0; i < 20 && (await w.coachRow(ref)).status === "STREAMING"; i++) await new Promise((res) => setTimeout(res, 100));
    const retry = w.retry(m, ref, { deps: { engine: eng } });
    await new Promise((res) => setTimeout(res, 300));
    // …and the old attempt's beacon lands now.
    await requestStop(rawDb(prisma), { id: m.id }, ref, new Date());
    const again = await retry;
    assert.equal(again.status, 200, again.text);
    assert.ok(texts(again.frames).length > 0, again.text);
    assert.equal(frameOf(again.frames, "done")?.data.stopped, false);
    // A Stop the member presses on the retry itself later is a real one (the marker is consumed).
    assert.equal(await usage(m), 1);
  });

  it("10: Stop after the first sentence (counted), then Try again: the retry is not counted again", async () => {
    const { m, game } = await fresh("r10-stop-counted");
    const { requestStop } = await import("./threads.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { prisma } = await import("@/lib/prisma");
    let ref = "";
    let stopped = false;
    const r = await w.ask(m, typed(game, 36, "Why was 19.Qd2 a miss?"), {
      fault: "slow",
      onFrame: async (f) => {
        if (f.event === "meta") ref = f.data.coachMessageRef;
        if (f.event === "sentence" && !stopped) {
          stopped = true;
          await requestStop(rawDb(prisma), { id: m.id }, ref, new Date());
        }
      },
    });
    assert.ok(texts(r.frames).length >= 1);
    assert.equal(frameOf(r.frames, "done")?.data.stopped, true);
    assert.equal(frameOf(r.frames, "done")?.data.counted, true);
    assert.equal(await usage(m), 1);
    const again = await w.retry(m, ref);
    assert.equal(again.status, 200, again.text);
    assert.ok(texts(again.frames).length > 0);
    assert.equal(frameOf(again.frames, "done")?.data.counted, false);
    assert.equal(await usage(m), 1, "one question, however many tries");
    void mod;
  });
});
