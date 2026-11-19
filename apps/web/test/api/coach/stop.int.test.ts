/**
 * CO-9 POST /api/coach/messages/{ref}/stop on a real Postgres (phase-07 plan D19, §7.2, §11.1, §12.3): on a STREAMING
 * answer → 204 and `stopRequestedAt` set (a second beacon keeps the first time); on a COMPLETE answer → 204, a no-op;
 * another member's message or an unknown ref → 404; a lapsed member stopping their own stream → 204 (`owner` auth);
 * signed out → 401; the flag off → 404; one statement; never `max-age`.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-9 stop beacon (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let threadId: bigint;
  let gameRef: string;

  before(async () => {
    await w.setup();
    owner = await w.member("stop-owner");
    stranger = await w.member("stop-stranger");
    gameRef = (await w.games(owner, ["GAME"])).GAME!;
    threadId = (await w.thread(owner, { gameRef })).id;
  });
  after(() => w.teardown());

  const stop = (m: Member | null, ref: string, init: Parameters<typeof w.call>[4] = {}) =>
    w.call("stop", "POST", `/api/coach/messages/${ref}/stop`, m, { params: { ref }, ...init });
  /** What the stream loop does once it sees the stop: the answer leaves STREAMING (one stream per member, partial unique). */
  const settle = (ref: string) => w.db.coachMessage.update({ where: { referenceId: ref }, data: { status: "ABORTED" } });
  const stopAt = async (ref: string) => (await w.db.coachMessage.findUnique({ where: { referenceId: ref }, select: { stopRequestedAt: true } }))!.stopRequestedAt;

  it("a streaming answer: 204 and stopRequestedAt set at the request clock; a second beacon keeps the first time", async () => {
    const s = await w.qa(owner, threadId, { question: "What is Black threatening?", sentences: await w.verifiedG01(owner, gameRef), status: "STREAMING" });
    const first = new Date("2026-11-18T12:00:00.000Z");
    const r = await stop(owner, s.coach.ref, { now: first });
    assert.equal(r.res.status, 204);
    assertNoMaxAge(r.res, "CO-9");
    assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1);
    assert.equal((await stopAt(s.coach.ref))?.toISOString(), first.toISOString());
    assert.equal((await stop(owner, s.coach.ref, { now: new Date("2026-11-18T12:00:05.000Z") })).res.status, 204);
    assert.equal((await stopAt(s.coach.ref))?.toISOString(), first.toISOString());
    // The stream loop's own read (the mid-stream UPDATE … RETURNING of D19) sees it.
    const seen = await w.db.$queryRaw<{ stopRequestedAt: Date | null }[]>`SELECT "stopRequestedAt" FROM coach_messages WHERE id = ${s.coach.id}`;
    assert.ok(seen[0]?.stopRequestedAt);
    await settle(s.coach.ref);
    assert.equal((await stop(owner, s.coach.ref)).res.status, 204, "after the stream ended: a no-op");
  });

  it("a complete answer: 204, a no-op", async () => {
    const c = await w.qa(owner, threadId, { question: "Why was 19.Qd2 a miss?", sentences: await w.verifiedG01(owner, gameRef) });
    assert.equal((await stop(owner, c.coach.ref)).res.status, 204);
    assert.equal(await stopAt(c.coach.ref), null);
  });

  it("a lapsed member may stop their own stream (owner auth); signed out → 401", async () => {
    const s = await w.qa(owner, threadId, { question: "Again?", sentences: [], status: "STREAMING" });
    const r = await stop(owner, s.coach.ref, { viewer: w.lapsedViewerOf(owner) });
    assert.equal(r.res.status, 204);
    assert.ok(await stopAt(s.coach.ref));
    const anon = await stop(null, s.coach.ref, { signedOut: true });
    assert.equal(anon.res.status, 401);
    await settle(s.coach.ref);
  });

  it("404: another member's message, an unknown ref, the flag off (nothing written)", async () => {
    const s = await w.qa(owner, threadId, { question: "One more?", sentences: [], status: "STREAMING" });
    for (const [m, ref, flags] of [[stranger, s.coach.ref, undefined], [owner, "cunknown00000000000000000", undefined], [owner, s.coach.ref, ""]] as const) {
      const r = await stop(m, ref, flags !== undefined ? { flags } : {});
      assert.equal(r.res.status, 404);
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "not_found");
    }
    assert.equal(await stopAt(s.coach.ref), null);
    await settle(s.coach.ref);
  });
});
