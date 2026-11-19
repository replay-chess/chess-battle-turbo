/**
 * CO-7 POST /api/coach/messages/{ref}/feedback on a real Postgres (phase-07 plan §7.2, §12.3 "CO-7 upserts"): thumbs
 * up then down with a reason and note (last write wins, the row holds the latest), a thumbs-up clears the reason and
 * note, 204 with no body, one statement; the member's own question (not an answer), another member's answer and an
 * unknown ref → 404; a bad body → 400; the route limiter's 429 (`coach-feedback` 10 / 60) on the real buckets table.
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

describe("CO-7 feedback (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let pair: Awaited<ReturnType<typeof w.qa>>;

  before(async () => {
    await w.setup();
    owner = await w.member("fb-owner");
    stranger = await w.member("fb-stranger");
    const refs = await w.games(owner, ["GAME"]);
    const t = await w.thread(owner, { gameRef: refs.GAME! });
    pair = await w.qa(owner, t.id, { question: "Why was 19.Qd2 a miss?", sentences: await w.verifiedG01(owner, refs.GAME!) });
  });
  after(() => w.teardown());

  const send = (m: Member, ref: string, body: unknown, init: Parameters<typeof w.call>[4] = {}) =>
    w.call("feedback", "POST", `/api/coach/messages/${ref}/feedback`, m, { params: { ref }, body, ...init });
  const stored = async () =>
    w.db.coachMessage.findUnique({ where: { referenceId: pair.coach.ref }, select: { rating: true, ratingReason: true, ratingNote: true } });

  it("upserts: up, then down with a reason and note (last write wins), then up clears the report", async () => {
    const up = await send(owner, pair.coach.ref, { rating: "up" });
    assert.equal(up.res.status, 204);
    assert.equal(await up.res.text(), "");
    assertNoMaxAge(up.res, "CO-7");
    assert.equal(up.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1);
    assert.deepEqual(await stored(), { rating: 1, ratingReason: null, ratingNote: null });
    assert.equal((await send(owner, pair.coach.ref, { rating: "down", reason: "wrong_eval", note: "  Rxf5 is not +2.7 here.  " })).res.status, 204);
    assert.deepEqual(await stored(), { rating: -1, ratingReason: "wrong_eval", ratingNote: "Rxf5 is not +2.7 here." });
    const view = ok(CoachMessageView).parse(await (await w.call("message", "GET", `/api/coach/messages/${pair.coach.ref}`, owner, { params: { ref: pair.coach.ref } })).json()).data;
    assert.equal(view.rating, "down");
    assert.equal((await send(owner, pair.coach.ref, { rating: "up", reason: "unclear" })).res.status, 204);
    assert.deepEqual(await stored(), { rating: 1, ratingReason: null, ratingNote: null });
  });

  it("404: the member's own question, another member's answer, an unknown ref, the flag off", async () => {
    for (const [m, ref, flags] of [[owner, pair.user.ref, undefined], [stranger, pair.coach.ref, undefined], [owner, "cunknown00000000000000000", undefined], [owner, pair.coach.ref, ""]] as const) {
      const r = await send(m, ref, { rating: "down" }, flags !== undefined ? { flags } : {});
      assert.equal(r.res.status, 404, `${ref} ${flags}`);
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "not_found");
    }
    assert.deepEqual(await stored(), { rating: 1, ratingReason: null, ratingNote: null }, "nothing changed");
  });

  it("400 on a bad body; 429 from the coach-feedback bucket (10 / 60) with Retry-After", async () => {
    for (const body of [{ rating: "meh" }, { rating: "down", reason: "rude" }, { rating: "down", note: "x".repeat(301) }, { rating: "up", extra: 1 }]) {
      const r = await send(owner, pair.coach.ref, body);
      assert.equal(r.res.status, 400, JSON.stringify(body));
    }
    const limiter = await w.member("fb-limit");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await send(limiter, pair.coach.ref, { rating: "up" }, { realRateLimit: true })).res.status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(404), "the first ten pass the limiter (not the member's answer)");
    const r = await send(limiter, pair.coach.ref, { rating: "up" }, { realRateLimit: true });
    assert.equal(r.res.status, 429);
    const err = ErrorEnvelope.parse(await r.json()).error;
    assert.equal(err.code, "rate_limited");
    assert.equal(r.res.headers.get("retry-after"), String(err.retryAfterSec));
  });
});
