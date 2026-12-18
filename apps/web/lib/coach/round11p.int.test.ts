/**
 * Coach round 11, product findings (the independent judge's run on dev build 59201199) on a real Postgres with the REAL
 * analysis worker (/engine/analyse, ENGINE=fake) and the mock provider:
 *  11  a question whose first stream died (no lease renewal, no final write) is taken over by the page's resend of the
 *      same clientId as soon as the lease lapses: one answer, counted once, never a 409 for minutes;
 *  12  a reused repeat never suggests a question the thread already asked; a profile-dependent general question
 *      ("What should I study this week?") is not reused on another local day or after the Mistake Bank changed;
 *  13  an answer of an older prompt version is not offered for Try again (thread view `retryable: false`) and CO-4
 *      refuses it (409 not_retryable); one of this version is retryable;
 *  14  free answers (reused repeats, help, off-topic) give their coach-burst hit back: ten quick sends are not a 429;
 *      six new questions still are.
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { askWorld, engineWorker, frameOf, framesOf, type Member } from "../../test/api/coach/ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("coach round 11 (product): dead streams, next steps, profile reuse, retryable, burst", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  const engine = engineWorker();
  let PV = 0;

  before(async () => {
    await engine.start();
    await w.setup({ engine });
    PV = (await import("./prompts/system-v1")).PROMPT_VERSION;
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

  // ── 14 ────────────────────────────────────────────────────────────────────────────────────────────────────────
  it("14: a question, then nine quick free sends (repeats, help, off-topic) in the same minute: never a 429", async () => {
    const { m, game } = await fresh("r11p-burst-free");
    // (The viewer's Clerk id is the signed-in user's, as in production: the burst bucket and its refund key on it.)
    const rl = { realRateLimit: true, viewer: { ...w.viewerOf(m), clerkUserId: `user_${m.ref}` } };
    const first = await w.ask(m, typed(game, 36, "What is my opponent threatening?"), rl);
    assert.equal(first.status, 200, first.text);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await w.ask(m, typed(game, 36, "What is my opponent threatening?"), rl)).status);
    statuses.push((await w.ask(m, typed(game, 36, "help"), rl)).status);
    statuses.push((await w.ask(m, typed(game, 36, "help"), rl)).status);
    statuses.push((await w.ask(m, typed(game, 36, "Write me a poem about the weather"), rl)).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 200]);
    assert.equal(await usage(m), 1);
  });

  it("14: abuse protection stays: six new questions in a minute → the sixth is 429 coach-burst", async () => {
    const { m, game } = await fresh("r11p-burst-new");
    const rl = { realRateLimit: true, viewer: { ...w.viewerOf(m), clerkUserId: `user_${m.ref}` } };
    const qs = ["What is my opponent threatening?", "What is the plan here?", "Which of my pieces are undefended?", "Who is better here?", "What should I have played instead?", "Why was 19.Qd2 a miss?"];
    const statuses: number[] = [];
    for (const q of qs) statuses.push((await w.ask(m, typed(game, 36, q), rl)).status);
    assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);
    assert.equal(statuses[5], 429);
  });

  // ── 13 ────────────────────────────────────────────────────────────────────────────────────────────────────────
  it("13: a fallback of an older prompt version is not retryable (view and CO-4 agree); one of this version is", async () => {
    const { m, game } = await fresh("r11p-retryable");
    const a = await w.ask(m, typed(game, 36, "What is the plan here?"));
    assert.equal(a.status, 200, a.text);
    const meta = frameOf(a.frames, "meta")!.data;
    const { getThreadPage } = await import("./threads.server");
    const view = async () => (await getThreadPage(w.rawDb, { id: m.id }, meta.threadRef, { limit: 20 }))!.items.find((x) => x.ref === meta.coachMessageRef)!;
    // An earlier build's fallback (prompt version PV - 1).
    await w.db.coachMessage.update({ where: { referenceId: meta.coachMessageRef }, data: { status: "FALLBACK", verified: false, promptVersion: PV - 1 } });
    assert.equal((await view()).retryable, false);
    const refused = await w.retry(m, meta.coachMessageRef);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.text, /not_retryable/);
    assert.equal((await w.coachRow(meta.coachMessageRef)).status, "FALLBACK");
    // The same fallback written under this version: offered, and CO-4 answers it.
    await w.db.coachMessage.update({ where: { referenceId: meta.coachMessageRef }, data: { promptVersion: PV } });
    assert.equal((await view()).retryable, true);
    const again = await w.retry(m, meta.coachMessageRef);
    assert.equal(again.status, 200, again.text);
    assert.equal((await w.coachRow(meta.coachMessageRef)).status, "COMPLETE");
    assert.equal((await view()).retryable, false, "a complete answer has nothing to retry");
  });

  // ── 12 ────────────────────────────────────────────────────────────────────────────────────────────────────────
  it("12: a reused repeat never suggests a question the thread already asked", async () => {
    const { m, game } = await fresh("r11p-next-step");
    const q = "What is my opponent threatening?";
    await w.ask(m, typed(game, 36, q));
    // Not asked yet: the repeat ends with the next step.
    const r1 = await w.ask(m, typed(game, 36, q));
    assert.equal(frameOf(r1.frames, "meta")?.data.replay, true);
    assert.ok(texts(r1.frames).some((t) => t === "Next, you can ask how to stop it."), texts(r1.frames).join(" | "));
    // The member asks it, then repeats the threat question: no "how to stop it" again.
    const asked = await w.ask(m, typed(game, 36, "How do I stop it?"));
    assert.equal(asked.status, 200, asked.text);
    const r2 = await w.ask(m, typed(game, 36, q));
    assert.equal(frameOf(r2.frames, "meta")?.data.replay, true);
    assert.ok(!texts(r2.frames).some((t) => /how to stop it/.test(t)), texts(r2.frames).join(" | "));
  });

  /** The first instant of the UTC day after tomorrow, minus `min` minutes (later than every row the world wrote). */
  const nearMidnight = (min: number) => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 2) - min * 60_000);
  };

  it("12: 'What should I study this week?' is reused the same day, not on the next local day (UTC member)", async () => {
    const { m } = await fresh("r11p-profile-day");
    const q = "What should I study this week?";
    const t1 = nearMidnight(30);
    const a = await w.ask(m, general(q), { now: t1 });
    assert.equal(a.status, 200, a.text);
    const same = await w.ask(m, general(q), { now: new Date(t1.getTime() + 5 * 60_000) });
    assert.equal(frameOf(same.frames, "meta")?.data.replay, true, "the same day: reused");
    const next = await w.ask(m, general(q), { now: new Date(t1.getTime() + 60 * 60_000) });
    assert.equal(frameOf(next.frames, "meta")?.data.replay, false, "the next local day: a new answer");
  });

  it("12: a profile-dependent general answer is not reused after the Mistake Bank changed; a plain repeat still is", async () => {
    const { m } = await fresh("r11p-profile-bank");
    const q = "What should I study this week?";
    const t1 = nearMidnight(300);
    await w.ask(m, general(q), { now: t1 });
    const same = await w.ask(m, general(q), { now: new Date(t1.getTime() + 60_000) });
    assert.equal(frameOf(same.frames, "meta")?.data.replay, true);
    // A bank card comes due (the due count changes).
    await w.db.$executeRaw(Prisma.sql`
      INSERT INTO training_cards ("userId", deck, kind, "itemKey", theme, due, "createdAt", "updatedAt")
      VALUES (${m.id}, 'BANK', 'MISTAKE', ${`r11p-${randomUUID().slice(0, 8)}`}, 'fork', ${t1}, now(), now())`);
    const after = await w.ask(m, general(q), { now: new Date(t1.getTime() + 2 * 60_000) });
    assert.equal(frameOf(after.frames, "meta")?.data.replay, false, "the bank changed: a new answer");
  });

  // ── 11 ────────────────────────────────────────────────────────────────────────────────────────────────────────
  it("11: the first stream died without its final write; the resend of the same clientId takes it over within the lease: one answer, counted once", async () => {
    const { m, game } = await fresh("r11p-dead-stream");
    const body = typed(game, 36, "What is the plan here?");
    // The instance dies at its final write (no COMPLETE, no charge, no more lease renewals): the row stays STREAMING.
    const dying = await w.ask(m, body, { deps: { tx: (async () => { throw new Error("instance died"); }) as never } });
    const ref = frameOf(dying.frames, "meta")!.data.coachMessageRef;
    assert.equal((await w.coachRow(ref)).status, "STREAMING");
    assert.equal(await usage(m), 0);
    // The page's resend (same clientId): before round 11 it waited ~50 s and got 409 in_flight, again and again.
    const t0 = Date.now();
    const resend = await w.ask(m, body, { deps: { timeouts: { firstSentenceMs: 8_000, totalMs: 25_000, toolBudgetMs: 20_000 } } });
    const waited = Date.now() - t0;
    assert.equal(resend.status, 200, resend.text);
    assert.equal(frameOf(resend.frames, "meta")?.data.coachMessageRef, ref, "the same answer row");
    assert.ok(texts(resend.frames).length > 0);
    assert.equal(frameOf(resend.frames, "done")?.data.counted, true);
    assert.ok(waited < 25_000, `taken over in ${waited} ms`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await w.coachRow(ref)).status, "COMPLETE");
    assert.equal(await usage(m), 1, "counted once");
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id, status: "STREAMING" } }), 0);
  });

  it("11: a dead stream does not block a new question (swept to FAILED), and its Try again answers at once", async () => {
    const { m, game } = await fresh("r11p-dead-new");
    const dying = await w.ask(m, typed(game, 36, "What is the plan here?"), { deps: { tx: (async () => { throw new Error("instance died"); }) as never } });
    const ref = frameOf(dying.frames, "meta")!.data.coachMessageRef;
    // Its lease lapsed 20 s ago (no renewal since it was claimed).
    await w.db.coachMessage.update({ where: { referenceId: ref }, data: { createdAt: new Date(Date.now() - 20_000) } });
    const next = await w.ask(m, typed(game, 36, "Which of my pieces are undefended?"));
    assert.equal(next.status, 200, next.text);
    assert.equal((await w.coachRow(ref)).status, "FAILED");
    const again = await w.retry(m, ref);
    assert.equal(again.status, 200, again.text);
    assert.equal((await w.coachRow(ref)).status, "COMPLETE");
  });

  it("11: a live stream renews its lease while it streams (a resend waits for it and replays it)", async () => {
    const { m, game } = await fresh("r11p-live-lease");
    const body = typed(game, 36, "Why was 19.Qd2 a miss?");
    let ref = "";
    let beat: number | null = null;
    const first = w.ask(m, body, {
      fault: "slow",
      deps: { earlyLead: false, timeouts: { firstSentenceMs: 8_000, totalMs: 45_000, toolBudgetMs: 20_000, leaseRenewMs: 300 } as never },
      onFrame: async (f) => {
        if (f.event === "meta") ref = f.data.coachMessageRef;
        if (f.event === "sentence" && f.data.i === 1 && ref) beat = (await w.coachRow(ref)).latencyMs;
      },
    });
    await new Promise((r) => setTimeout(r, 500));
    const resend = await w.ask(m, body);
    const a = await first;
    assert.equal(a.status, 200, a.text);
    assert.ok(beat !== null && beat > 0, `the lease was renewed while streaming (latencyMs ${beat})`);
    assert.equal(resend.status, 200, resend.text);
    assert.equal(frameOf(resend.frames, "meta")?.data.replay, true);
    assert.equal(await usage(m), 1);
  });
});
