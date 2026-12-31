/**
 * CO-2 GET /api/coach/threads/{ref}/messages on a real Postgres (phase-07 plan §5.1, §6.3, §7.2): the member's G-01
 * thread with 45 messages (verified answers earned on the stored game) paged back with the keyset cursor (items oldest
 * → newest, no gaps or repeats, `nextCursor` null at the start), CO-1's page 0 and CO-2's older pages joining up, a
 * streaming answer never listed, one statement per page, 404 for another member's thread or an unknown ref, 400 for a
 * malformed cursor or a limit over 30, never `max-age`.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CoachContext, CoachThreadPage } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-2 thread pages (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let threadRef: string;
  const stored: string[] = [];
  let streamingRef: string;

  before(async () => {
    await w.setup();
    owner = await w.member("thr-owner");
    stranger = await w.member("thr-stranger");
    const refs = await w.games(owner, ["GAME"]);
    const t = await w.thread(owner, { gameRef: refs.GAME! });
    threadRef = t.referenceId;
    const sentences = await w.verifiedG01(owner, refs.GAME!);
    for (let i = 0; i < 22; i++) {
      const pair = await w.qa(owner, t.id, { question: `Question ${i + 1}`, sentences: sentences.slice(0, 1 + (i % sentences.length)) });
      stored.push(pair.user.ref, pair.coach.ref);
    }
    const last = await w.qa(owner, t.id, { question: "Question 23", sentences, status: "STREAMING" });
    stored.push(last.user.ref);
    streamingRef = last.coach.ref;
  });
  after(() => w.teardown());

  const page = (m: Member, query: Record<string, string> = {}) =>
    w.call("threadMessages", "GET", `/api/coach/threads/${threadRef}/messages`, m, { params: { ref: threadRef }, query });

  it("CO-1 page 0 and CO-2's older pages cover the whole thread oldest → newest, one statement a page", async () => {
    const ctxRes = await w.call("context", "GET", "/api/coach/context", owner, { query: { scope: "game", gameRef: (await w.db.coachThread.findUnique({ where: { referenceId: threadRef } }))!.subjectKey } });
    const ctx = ok(CoachContext).parse(await ctxRes.json()).data;
    assert.equal(ctx.messages.length, 20);
    assert.ok(ctx.nextCursor);
    const seen = [...ctx.messages.map((m) => m.ref)];
    let cursor: string | null = ctx.nextCursor;
    let pages = 0;
    while (cursor) {
      const r = await page(owner, { before: cursor, limit: "10" });
      assert.equal(r.res.status, 200, await r.res.clone().text());
      assertNoMaxAge(r.res, "CO-2");
      assert.equal(r.res.headers.get("cache-control"), "private, no-store");
      assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1);
      const p = ok(CoachThreadPage).parse(await r.json()).data;
      seen.unshift(...p.items.map((m) => m.ref));
      cursor = p.nextCursor;
      pages++;
    }
    assert.equal(pages, 3);
    assert.deepEqual(seen, stored, "every stored message once, in order; the streaming answer is not listed");
    assert.ok(!seen.includes(streamingRef));
  });

  it("without a cursor: the newest page; the default limit is 20", async () => {
    const p = ok(CoachThreadPage).parse(await (await page(owner)).json()).data;
    assert.equal(p.items.length, 20);
    assert.deepEqual(p.items.map((m) => m.ref), stored.slice(-20));
    assert.equal(p.items.at(-1)!.role, "user");
    assert.equal(p.items.at(-2)!.verified, true);
  });

  it("404 for another member's thread and an unknown ref; 400 for a bad cursor or limit", async () => {
    for (const [m, ref] of [[stranger, threadRef], [owner, "cunknown00000000000000000"]] as const) {
      const r = await w.call("threadMessages", "GET", `/api/coach/threads/${ref}/messages`, m, { params: { ref } });
      assert.equal(r.res.status, 404);
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "not_found");
    }
    for (const query of [{ before: "not-a-cursor" }, { limit: "31" }, { limit: "0" }] as Record<string, string>[]) {
      const r = await page(owner, query);
      assert.equal(r.res.status, 400, JSON.stringify(query));
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "validation_failed");
    }
    assert.equal((await page(owner, {})).res.status, 200);
    assert.equal((await w.call("threadMessages", "GET", `/api/coach/threads/${threadRef}/messages`, owner, { params: { ref: threadRef }, flags: "" })).res.status, 404, "flag off");
  });
});
