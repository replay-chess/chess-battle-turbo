// P7's addition to the socket protocol (phase-07 plan §0 D10, §7.8, §7.9; interface check §2, §6.7): `review:text_ready`
// in the emit registry (user rooms only, no seq, a measured budget, live in production), its caller allow-list (the
// worker emits it under its existing `review:*` pattern, the web may too, nobody else) and the per-side dedupe key.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kidMayEmit } from "../../internal/auth";
import { EmitBody } from "../internal";
import { userEventFixtures, worstUserEventFixtures } from "../fixtures/user";
import { EMIT_EVENTS, emitEventFor, SERVER_EVENTS } from "../registry";
import {
  REVIEW_TEXT_PROMPT_VERSION_MAX,
  ReviewTextReadyEvent,
  reviewTextReadyDedupeKey,
  USER_EVENT_BUDGETS,
  USER_EVENTS,
} from "../user";

const NAME = "review:text_ready";
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");

describe("P7 emit registry entry: review:text_ready", () => {
  it("is registered with its schema, user rooms only, no seq, live in production", () => {
    const spec = EMIT_EVENTS[NAME];
    assert.equal(spec.schema, USER_EVENTS[NAME]);
    assert.equal(spec.schema, ReviewTextReadyEvent);
    assert.deepEqual([...spec.to], ["user"]);
    assert.equal(spec.seq, false);
    assert.equal(spec.budget, USER_EVENT_BUDGETS[NAME]);
    assert.equal("devOnly" in spec, false);
    assert.ok(NAME in SERVER_EVENTS);
  });

  it("the typical and worst fixtures parse in every environment; the worst case fits a measured 120 B budget", () => {
    const typical = userEventFixtures()[NAME];
    const worst = worstUserEventFixtures()[NAME];
    for (const env of ["dev", "test", "production"]) {
      const r = emitEventFor(NAME, env);
      assert.ok(r.ok, env);
      assert.equal(r.schema.safeParse(typical).success, true, `typical in ${env}`);
      assert.equal(r.schema.safeParse(worst).success, true, `worst in ${env}`);
    }
    assert.equal(USER_EVENT_BUDGETS[NAME], 120);
    const size = bytes(worst);
    assert.equal(size, 98);
    assert.ok(size <= USER_EVENT_BUDGETS[NAME] && size >= USER_EVENT_BUDGETS[NAME] * 0.7, `${size} B`);
  });

  it("only the worker and the web may emit it (the worker through its existing review:* pattern)", () => {
    assert.equal(kidMayEmit("wk", NAME), true);
    assert.equal(kidMayEmit("web", NAME), true);
    for (const kid of ["ops", "ws", "webwk", "opswk", "evil"]) assert.equal(kidMayEmit(kid, NAME), false, kid);
  });

  it("refuses a payload without v, a bad colour or status, a prompt version out of range and a non-cuid ref", () => {
    const ok = userEventFixtures()[NAME];
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, v: undefined }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, color: "white" }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, status: "template" }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, promptVersion: 0 }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, promptVersion: 1.5 }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, promptVersion: REVIEW_TEXT_PROMPT_VERSION_MAX + 1 }).success, false);
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, gameRef: "42" }).success, false, "refs, never bigint ids");
    // The socket server adds `useq` on delivery: the schema is not strict.
    assert.equal(ReviewTextReadyEvent.safeParse({ ...ok, useq: 7 }).success, true);
  });

  it("fits the /internal/emit body with the per-side, per-version dedupe key", () => {
    const body = {
      v: 1,
      targets: [{ userRef: "cm1a7rt0q0002ls8d9x0k4vze" }],
      event: NAME,
      data: userEventFixtures()[NAME],
      dedupeKey: reviewTextReadyDedupeKey(42n, "w", 1),
    };
    assert.equal(EmitBody.safeParse(body).success, true);
    assert.equal(reviewTextReadyDedupeKey(42n, "w", 1), "review_text_ready:42:w:v1");
    assert.equal(reviewTextReadyDedupeKey("9223372036854775807", "b", 12), "review_text_ready:9223372036854775807:b:v12");
    assert.notEqual(reviewTextReadyDedupeKey(42, "w", 1), reviewTextReadyDedupeKey(42, "b", 1));
    assert.notEqual(reviewTextReadyDedupeKey(42, "w", 1), reviewTextReadyDedupeKey(42, "w", 2));
    assert.throws(() => reviewTextReadyDedupeKey(42, "w", 0));
  });
});
