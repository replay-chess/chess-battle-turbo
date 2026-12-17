/**
 * Round 9 (the independent judge's run 8, REPORT-run8.md) on a real Postgres with the REAL analysis worker
 * (/engine/analyse, ENGINE=fake) and the mock provider:
 *   B  a best line shorter than LINE_MIN_PLIES is asked of the engine (the stored best move first);
 *   I  the server's direct answer is the first sentence, before the model's; every answer reports its stage timings;
 *   J  a Stop that lands just after the answer finished still stops it (ABORTED, Try again answers afresh, no 409); an
 *      attempt stopped before any text gives its `coach-burst` hit back; a reused answer is never counted, the counted
 *      ones exactly once (usage = counted answers).
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { askWorld, engineWorker, frameOf, framesOf, type Member } from "../../test/api/coach/ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("round 9: engine line, the lead first, Stop and counting (Postgres, real worker)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  let mod!: typeof import("./ask.server");
  const timings: Record<string, unknown>[] = [];
  let restoreSink: () => void = () => undefined;

  before(async () => {
    await engine.start();
    await w.setup({ engine });
    mod = await import("./ask.server");
    restoreSink = mod.setCoachTimingSink((t) => timings.push(t));
  });
  after(async () => {
    restoreSink();
    await w.teardown();
    if (engine.owned) await engine.stop();
  });

  async function fresh(label: string): Promise<{ m: Member; game: string }> {
    const m = await w.member(label);
    const refs = await w.games(m, ["GAME"]);
    return { m, game: refs.GAME! };
  }
  const ask = (game: string, ply: number, question: string, over: Record<string, unknown> = {}) => ({ clientId: randomUUID(), scope: "game", gameRef: game, ply, kind: "typed", question, ...over });
  const texts = (frames: Parameters<typeof framesOf>[0]) => framesOf(frames, "sentence").map((f) => f.data.text);

  it("B: at a ply with no stored line, the best line comes from the engine (more than the stored best move)", async () => {
    const { m, game } = await fresh("r9-line");
    const g = await w.coachGame(m, game);
    // A ply without a stored PV (the analysis keeps lines at flagged plies only).
    const ply = [...Array(g.input.moves.length).keys()].find((p) => p > 4 && !g.input.lines?.[String(p)] && g.input.best[p]) ?? 6;
    timings.length = 0;
    const r = await w.ask(m, ask(game, ply, "Show me the best line from here move by move"));
    assert.equal(r.status, 200, r.text);
    const line = texts(r.frames).find((t) => /engine's (?:best )?line/.test(t));
    assert.ok(line, texts(r.frames).join(" | "));
    const quoted = (/(?:is|line is) (.+?), about/.exec(line!)?.[1] ?? "").split(" ").filter((x) => !/^\d+\.$/.test(x));
    assert.ok(quoted.length >= 2, `a line, not one move: ${line}`);
    assert.ok(Number(timings.at(-1)?.engine_ms ?? -1) >= 0);
  });

  it("I: the first sentence is the server's direct answer, out before the model's first token; the timings are reported", async () => {
    const { m, game } = await fresh("r9-lead");
    timings.length = 0;
    const r = await w.ask(m, ask(game, 36, "Why was 19.Qd2 a miss?"));
    assert.equal(r.status, 200, r.text);
    const first = texts(r.frames)[0] ?? "";
    assert.match(first, /19\.Qd2/);
    const t = timings.at(-1)!;
    assert.ok(t.lead_at_ms !== null && t.lead_at_ms !== undefined, JSON.stringify(t));
    assert.ok(t.llm_first_token_at_ms === null || Number(t.lead_at_ms) <= Number(t.llm_first_token_at_ms), JSON.stringify(t));
    for (const k of ["prestream_ms", "catalogue_ms", "first_sentence_ms", "total_ms"]) assert.ok(k in t, k);
  });

  it("J: a Stop just after the answer finished still stops it: ABORTED, and Try again answers afresh (no 409)", async () => {
    const { m, game } = await fresh("r9-late-stop");
    const r = await w.ask(m, ask(game, 36, "What is the plan here?"));
    assert.equal(r.status, 200, r.text);
    const ref = frameOf(r.frames, "meta")!.data.coachMessageRef;
    const { requestStop } = await import("./threads.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { prisma } = await import("@/lib/prisma");
    assert.equal(await requestStop(rawDb(prisma), { id: m.id }, ref, new Date()), "stopped");
    assert.equal((await w.coachRow(ref)).status, "ABORTED");
    const again = await w.retry(m, ref);
    assert.equal(again.status, 200, again.text);
    assert.ok(texts(again.frames).length > 0);
    assert.equal(frameOf(again.frames, "done")?.data.stopped, false);
  });

  it("J: usage counts each counted answer once; a reused answer is never counted", async () => {
    const { m, game } = await fresh("r9-count");
    const a = await w.ask(m, ask(game, 36, "Why was 19.Qd2 a miss?"));
    const b = await w.ask(m, ask(game, 36, "Why was 19.Qd2 a miss?"));
    const c = await w.ask(m, ask(game, 36, "What is my opponent threatening?"));
    const counted = [a, b, c].map((x) => frameOf(x.frames, "done")?.data.counted === true);
    assert.deepEqual(counted, [true, false, true], "the repeat is reused, not counted");
    assert.equal(frameOf(b.frames, "meta")?.data.replay, true);
    const rows = await w.db.$queryRaw<{ q: number }[]>(Prisma.sql`SELECT COALESCE(sum(questions), 0)::int AS q FROM coach_usage_days WHERE "userId" = ${m.id}`);
    assert.equal(rows[0]?.q, 2, "usage = counted answers");
  });

  it("J (follow-up 2): a Stop while the coach is still thinking (no sentence shown) is never counted and gives its burst hit back", async () => {
    const { m, game } = await fresh("r9-stop-thinking");
    const clerk = `user_${m.ref}`;
    const key = `rl:coach-burst:c:${clerk}`;
    const bucket = async () => Number((await w.db.$queryRaw<{ c: number }[]>(Prisma.sql`SELECT COALESCE(max(count), 0)::int AS c FROM rate_limit_buckets WHERE key = ${key}`))[0]?.c ?? 0);
    // A normal question takes one hit (the limiter is real here).
    const first = await w.ask(m, ask(game, 36, "Why was 19.Qd2 a miss?"), { realRateLimit: true, viewer: w.viewerOf(m, { clerkUserId: clerk }) });
    assert.equal(first.status, 200);
    assert.equal(await bucket(), 1);
    const ac = new AbortController();
    const r = await w.ask(m, ask(game, 36, "Tell me something about this position."), {
      fault: "slow",
      signal: ac.signal,
      realRateLimit: true,
      viewer: w.viewerOf(m, { clerkUserId: clerk }),
      deps: { earlyLead: false },
      onFrame: (f) => {
        if (f.event === "status" && f.data.phase === "thinking") ac.abort("client");
      },
    });
    assert.equal(framesOf(r.frames, "sentence").length, 0, "no sentence was shown");
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    assert.equal(row.status, "ABORTED");
    const usage = await w.db.$queryRaw<{ q: number }[]>(Prisma.sql`SELECT COALESCE(sum(questions), 0)::int AS q FROM coach_usage_days WHERE "userId" = ${m.id}`);
    assert.equal(usage[0]?.q, 1, "only the first question is counted");
    // after(): the refund runs once the stream ended (the world runs the request's after() tasks).
    assert.equal(await bucket(), 1, "the stopped attempt's burst hit is given back");
  });
});
