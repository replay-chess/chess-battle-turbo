/**
 * CO-5 GET /api/coach/messages/{ref} on a real Postgres (phase-07 plan §5.3 recovery, §7.2): the member's own
 * question and answer (complete with earned sentences, a streaming answer in its persisted state, an aborted one), one
 * statement, `private, no-store`; another member's message and an unknown ref → 404; the flag off → 404.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CoachMessageView } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-5 one message (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let complete: Awaited<ReturnType<typeof w.qa>>;
  let streaming: Awaited<ReturnType<typeof w.qa>>;
  let aborted: Awaited<ReturnType<typeof w.qa>>;
  let sentences: { t: string; v: true }[];

  before(async () => {
    await w.setup();
    owner = await w.member("msg-owner");
    stranger = await w.member("msg-stranger");
    const refs = await w.games(owner, ["GAME"]);
    const t = await w.thread(owner, { gameRef: refs.GAME! });
    sentences = await w.verifiedG01(owner, refs.GAME!);
    complete = await w.qa(owner, t.id, { question: "Why was 19.Qd2 a miss?", sentences });
    aborted = await w.qa(owner, t.id, { question: "What’s the plan here?", sentences: sentences.slice(0, 1), status: "ABORTED" });
    streaming = await w.qa(owner, t.id, { question: "What is Black threatening?", sentences: sentences.slice(0, 2), status: "STREAMING" });
  });
  after(() => w.teardown());

  const get = (m: Member, ref: string, flags?: string) => w.call("message", "GET", `/api/coach/messages/${ref}`, m, { params: { ref }, ...(flags !== undefined ? { flags } : {}) });

  it("the member's question, complete answer, aborted and streaming answers", async () => {
    const q = await get(owner, complete.user.ref);
    assert.equal(q.res.status, 200);
    assert.equal(q.res.headers.get("cache-control"), "private, no-store");
    assertNoMaxAge(q.res, "CO-5");
    assert.equal(q.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1);
    const question = ok(CoachMessageView).parse(await q.json()).data;
    assert.deepEqual([question.role, question.text, question.kind, question.ply], ["user", "Why was 19.Qd2 a miss?", "chip", 36]);
    const answer = ok(CoachMessageView).parse(await (await get(owner, complete.coach.ref)).json()).data;
    assert.deepEqual([answer.role, answer.status, answer.verified, answer.sentences], ["coach", "complete", true, sentences]);
    const stopped = ok(CoachMessageView).parse(await (await get(owner, aborted.coach.ref)).json()).data;
    assert.deepEqual([stopped.status, stopped.sentences.length], ["aborted", 1]);
    const live = ok(CoachMessageView).parse(await (await get(owner, streaming.coach.ref)).json()).data;
    assert.deepEqual([live.status, live.sentences.length, live.verified], ["streaming", 2, false]);
  });

  it("404: another member's message, an unknown ref, the flag off", async () => {
    for (const [m, ref, flags] of [[stranger, complete.coach.ref, undefined], [owner, "cunknown00000000000000000", undefined], [owner, complete.coach.ref, ""]] as const) {
      const r = await get(m, ref, flags);
      assert.equal(r.res.status, 404);
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "not_found");
    }
  });
});
