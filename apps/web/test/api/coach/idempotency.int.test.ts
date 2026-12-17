/**
 * CO-3 idempotency and one-answer-in-flight on a real Postgres (phase-07 plan §7.4 step 6, §11.4, §12.3
 * "Idempotency"; data-model §5.8): the same `clientId` twice → the second is a replay (`meta.replay: true`, the same
 * refs, not counted, no new rows); concurrent questions of one member → exactly one streams, the other 409
 * `in_flight` with `retryAfterSec`; the same `clientId` while its answer streams → 409 `in_flight`; a replay of a
 * stopped answer says `stopped`; members never see each other's clientIds.
 *
 * Data: answers written by the pipeline itself on the P3 review seed's G-01 game. Skipped unless TEST_DATABASE_URL.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { askWorld, frameOf, framesOf, g01Ask, type StreamResult } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-3 idempotency (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  // Round 9: the model's paths (fallback, regenerate) on a question with a direct answer: the lead waits for the model.
  before(async () => {
    (await import("@/lib/coach/ask.server")).setAskDepsForTests({ earlyLead: false });
  });
  before(() => w.setup());
  after(() => w.teardown());

  const meta = (r: StreamResult) => frameOf(r.frames, "meta")!.data;
  const today = () => new Date().toISOString().slice(0, 10);

  it("the same clientId twice: the second is a replay with the same refs and sentences, not counted, no new rows", async () => {
    const m = await w.member("idem-replay");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const body = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" });
    const first = await w.ask(m, body);
    const rows = await w.db.coachMessage.count({ where: { userId: m.id } });
    const second = await w.ask(m, body);
    assert.equal(second.status, 200);
    assert.deepEqual(w.problems(second.frames), []);
    assert.deepEqual(meta(second), { ...meta(first), replay: true });
    assert.deepEqual(framesOf(second.frames, "sentence").map((s) => s.data.text), framesOf(first.frames, "sentence").map((s) => s.data.text));
    assert.deepEqual(frameOf(second.frames, "done")!.data, { verified: true, counted: false, truncated: false, stopped: false });
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id } }), rows);
    assert.equal((await w.usageDay(m, today())).questions, 1);
  });

  it("a replay of a fallback answer shows the fallback again; a stopped one is answered afresh (round 9 item J: Try again re-sends its clientId)", async () => {
    const m = await w.member("idem-fallback");
    const game = (await w.games(m, ["GAME"])).GAME!;
    // (Round 8: a question with a direct answer gets that answer after two unusable drafts; this one has none.)
    const fb = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Tell me something." });
    await w.ask(m, fb, { fault: "unverified_twice", faultAt: 0 });
    const again = await w.ask(m, fb);
    assert.equal(frameOf(again.frames, "fallback")?.data.reason, "unverified");
    assert.equal(meta(again).model, "template");
    const stoppedBody = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss, briefly?" });
    const ac = new AbortController();
    await w.ask(m, stoppedBody, { fault: "slow", signal: ac.signal, onFrame: (f) => void (f.event === "sentence" && ac.abort()) });
    const replay = await w.ask(m, stoppedBody);
    assert.deepEqual(w.problems(replay.frames), []);
    assert.equal(frameOf(replay.frames, "done")?.data.stopped, false);
    assert.ok(framesOf(replay.frames, "sentence").length >= 1);
    // A second re-send of that clientId now replays the finished answer (never a third model call).
    const third = await w.ask(m, stoppedBody);
    assert.equal(frameOf(third.frames, "meta")?.data.replay, true);
  });

  it("two questions of one member at once: exactly one streams, the other gets 409 in_flight with retryAfterSec", async () => {
    const m = await w.member("idem-race");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const results = await Promise.all([
      w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss? (A)" }), { fault: "slow" }),
      w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss? (B)" }), { fault: "slow" }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], results.map((r) => r.text.slice(0, 200)).join(" | "));
    const refused = results.find((r) => r.status === 409)!;
    const err = ErrorEnvelope.parse(refused.json).error;
    assert.equal(err.code, "in_flight");
    assert.equal(err.retryAfterSec, 2);
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id, role: "USER" } }), 1, "the refused question left no row");
  });

  it("FIX-C round 6: the same clientId while its answer still streams (the client's hedged re-send) waits and replays it: no second model call", async () => {
    const m = await w.member("idem-streaming");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const body = g01Ask(game);
    let during: Promise<StreamResult> | null = null;
    const first = await w.ask(m, body, {
      fault: "slow",
      onFrame: async (f) => {
        if (f.event === "sentence" && !during) during = w.ask(m, body);
      },
    });
    const d = await (during as Promise<StreamResult> | null);
    assert.equal(first.status, 200, first.text);
    assert.equal(d?.status, 200, d?.text);
    assert.equal(frameOf(d!.frames, "meta")?.data.replay, true);
    assert.equal(frameOf(d!.frames, "meta")?.data.coachMessageRef, frameOf(first.frames, "meta")?.data.coachMessageRef);
    assert.deepEqual(framesOf(d!.frames, "sentence").map((x) => x.data.text), framesOf(first.frames, "sentence").map((x) => x.data.text));
    assert.equal(frameOf(d!.frames, "done")?.data.counted, false, "the replay is not counted again");
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id, role: "COACH" } }), 1, "one answer row: one model call");
  });

  it("a clientId is per member: another member's identical clientId is a new question", async () => {
    const a = await w.member("idem-a");
    const b = await w.member("idem-b");
    const ga = (await w.games(a, ["GAME"])).GAME!;
    const gb = (await w.games(b, ["GAME"])).GAME!;
    const body = g01Ask(ga);
    const ra = await w.ask(a, body);
    const rb = await w.ask(b, { ...body, gameRef: gb });
    assert.equal(meta(rb).replay, false);
    assert.notEqual(meta(rb).coachMessageRef, meta(ra).coachMessageRef);
  });
});
