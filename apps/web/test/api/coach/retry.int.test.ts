/**
 * CO-4 POST /api/coach/messages/{ref}/retry on a real Postgres (phase-07 plan §7.2, §7.4 "CO-4 retry", §12.3):
 * a FALLBACK, FAILED or ABORTED answer is regenerated in place (same coachMessageRef, same question, same thread) and
 * counted only on `done`; a COMPLETE answer → 409 `conflict {reason: "already_completed"}`; an answer still streaming
 * → 409 `in_flight`; another member's or an unknown message → 404; signed out 401, lapsed 402, the flag off 404.
 *
 * Data: answers produced by CO-3 itself (the mock provider's fault modes make the FALLBACK / FAILED / ABORTED rows) on
 * the P3 review seed's G-01 game, read back from Postgres. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { askWorld, frameOf, framesOf, g01Ask, type Member, type StreamResult } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-4 retry (Postgres, SSE)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  let member: Member;
  let stranger: Member;
  let game: string;

  before(async () => {

    // Round 9: the model's paths (fallback, regenerate) on a question with a direct answer: the lead waits for the model.

    (await import("@/lib/coach/ask.server")).setAskDepsForTests({ earlyLead: false });
    await w.setup();
    member = await w.member("retry");
    stranger = await w.member("retry-stranger");
    game = (await w.games(member, ["GAME"])).GAME!;
  });
  after(() => w.teardown());

  const meta = (r: StreamResult) => frameOf(r.frames, "meta")!.data;
  const today = () => new Date().toISOString().slice(0, 10);
  const code = (r: StreamResult) => ErrorEnvelope.parse(r.json).error;

  it("a FALLBACK answer: regenerated in place with the same refs, COMPLETE, counted once", async () => {
    // (Round 8: two unusable drafts on a question with a direct answer give that answer, not a fallback; the model
    // being down still falls back.)
    const first = await w.ask(member, g01Ask(game), { fault: "llm_down" });
    assert.ok(frameOf(first.frames, "fallback"), JSON.stringify(first.frames.map((f) => f.event)));
    const ref = meta(first).coachMessageRef;
    const before = (await w.usageDay(member, today())).questions;
    const r = await w.retry(member, ref);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.deepEqual(w.problems(r.frames), []);
    assert.deepEqual(meta(r), { ...meta(first), model: "llm", replay: false });
    assert.ok(framesOf(r.frames, "sentence").length >= 2);
    assert.deepEqual(frameOf(r.frames, "done")!.data, { verified: true, counted: true, truncated: false, stopped: false }, framesOf(r.frames, "sentence").map((f) => f.data.text).join(" | "));
    const row = await w.coachRow(ref);
    assert.equal(row.status, "COMPLETE");
    assert.equal(row.fallback, null, "the old fallback is cleared");
    assert.equal((await w.usageDay(member, today())).questions, before + 1);
    // The exchange moved to the end of the thread together (question just before the answer).
    const q = await w.db.coachMessage.findUniqueOrThrow({ where: { referenceId: meta(first).userMessageRef } });
    assert.ok(q.createdAt < row.createdAt);
    const newest = await w.db.coachMessage.findMany({ where: { threadId: row.threadId }, orderBy: { createdAt: "desc" }, take: 2 });
    assert.deepEqual(newest.map((m) => m.referenceId), [ref, q.referenceId]);
  });

  it("a COMPLETE answer → 409 conflict already_completed", async () => {
    const done = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" }));
    const r = await w.retry(member, meta(done).coachMessageRef);
    assert.equal(r.status, 409);
    assert.equal(code(r).code, "conflict");
    assert.equal(code(r).details?.reason, "already_completed");
  });

  it("an ABORTED answer (client gone) and a FAILED one (a crashed stream swept by the next question) are retried", async () => {
    const ac = new AbortController();
    const stopped = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, in short?" }), {
      fault: "slow",
      signal: ac.signal,
      onFrame: (f) => {
        if (f.event === "sentence") ac.abort();
      },
    });
    const abortedRef = meta(stopped).coachMessageRef;
    assert.equal((await w.coachRow(abortedRef)).status, "ABORTED");
    const r1 = await w.retry(member, abortedRef);
    assert.equal(r1.status, 200, r1.text);
    assert.equal((await w.coachRow(abortedRef)).status, "COMPLETE");
    assert.equal((await w.coachRow(abortedRef)).stopRequestedAt, null);

    // An instance died mid-answer: its row is still STREAMING two minutes later. The member's next question sweeps it
    // to FAILED (the lazy sweep in the pre-stream statement), and Retry regenerates it.
    const crashed = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, once more?" }));
    const crashedRef = meta(crashed).coachMessageRef;
    await w.db.coachMessage.update({ where: { referenceId: crashedRef }, data: { status: "STREAMING", sentences: undefined, createdAt: new Date(Date.now() - 120_000) } });
    const next = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, today?" }));
    assert.equal(next.status, 200, "the stale stream does not block the next question");
    assert.equal((await w.coachRow(crashedRef)).status, "FAILED");
    const r2 = await w.retry(member, crashedRef);
    assert.equal(r2.status, 200, r2.text);
    assert.deepEqual(w.problems(r2.frames), []);
    assert.equal((await w.coachRow(crashedRef)).status, "COMPLETE");
  });

  it("a crashed answer (STREAMING past the 90 s window, nothing swept it) is retried; a live one is not", async () => {
    const crashed = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, after a crash?" }));
    const ref = meta(crashed).coachMessageRef;
    // The instance died mid-answer five minutes ago; the tab got stream_error and offers Try again (§4.2.3).
    await w.db.coachMessage.update({ where: { referenceId: ref }, data: { status: "STREAMING", sentences: undefined, createdAt: new Date(Date.now() - 5 * 60_000) } });
    const r = await w.retry(member, ref);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(w.problems(r.frames), []);
    assert.equal(meta(r).coachMessageRef, ref);
    const row = await w.coachRow(ref);
    assert.equal(row.status, "COMPLETE");
    assert.equal(await w.db.coachMessage.count({ where: { userId: member.id, status: "STREAMING" } }), 0);

    // 30 s old and its instance renewed the lease 1 s ago (coach round 11: "latencyMs" is the last sign of life): still
    // a live stream → 409 in_flight, row untouched.
    await w.db.coachMessage.update({ where: { referenceId: ref }, data: { status: "STREAMING", createdAt: new Date(Date.now() - 30_000), latencyMs: 29_000 } });
    const live = await w.retry(member, ref);
    assert.equal(live.status, 409);
    assert.equal(code(live).code, "in_flight");
    assert.equal((await w.coachRow(ref)).status, "STREAMING");
    await w.db.coachMessage.update({ where: { referenceId: ref }, data: { status: "FAILED" } });
  });

  it("a stream still running → 409 in_flight; another member's or an unknown ref → 404; auth and the flag", async () => {
    let inFlight: StreamResult | null = null;
    const running = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, slowly?" }), {
      fault: "slow",
      onFrame: async (f) => {
        if (f.event === "meta" && !inFlight) inFlight = await w.retry(member, f.data.coachMessageRef);
      },
    });
    assert.equal(running.status, 200);
    const s = inFlight as StreamResult | null;
    assert.equal(s?.status, 409);
    assert.equal(code(s!).code, "in_flight");
    const ref = meta(running).coachMessageRef;
    await w.db.coachMessage.update({ where: { referenceId: ref }, data: { status: "FALLBACK" } });
    assert.equal((await w.retry(stranger, ref)).status, 404);
    assert.equal((await w.retry(member, "cunknown00000000000000000")).status, 404);
    assert.equal((await w.retry(member, meta(running).userMessageRef)).status, 404, "a question is not an answer");
    assert.equal((await w.retry(member, ref, { signedOut: true })).status, 401);
    assert.equal((await w.retry(member, ref, { viewer: w.lapsedViewerOf(member) })).status, 402);
    assert.equal((await w.retry(member, ref, { flags: "" })).status, 404);
    assert.equal((await w.retry(member, ref, { body: { extra: 1 } })).status, 400);
  });
});
