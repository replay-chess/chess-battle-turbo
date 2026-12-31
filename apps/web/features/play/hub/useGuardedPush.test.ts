import assert from "node:assert/strict";
import { test } from "node:test";
import { guardPush, PUSH_RETRY_MS, pushSuperseded } from "./useGuardedPush";

test("regression: superseded-navigation-pending (INTEGRATE-FULL §5.1): still on /play means the push was superseded", () => {
  assert.equal(pushSuperseded("/play", "/play"), true);
  assert.equal(pushSuperseded("/play", "/game/cabc"), false);
  assert.equal(pushSuperseded("/play", "/play/friend/ABCD2345"), false);
});

/** A page whose path changes only when the test says so, on node:test's mock clock. */
function page(initial = "/play") {
  let path = initial;
  const pushes: string[] = [];
  const pending: boolean[] = [];
  const deps = {
    push: (h: string) => pushes.push(h),
    setNavigating: (on: boolean) => pending.push(on),
    path: () => path,
    schedule: (fn: () => void, ms: number) => void setTimeout(fn, ms),
  };
  return { deps, pushes, pending, go: (p: string) => (path = p) };
}

test("regression (verify-2 N5): a superseded push is pushed again after 8 s, and the button is given back 8 s later", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page();
  guardPush("/game/cabc", p.deps);
  assert.deepEqual([p.pushes, p.pending], [["/game/cabc"], [true]]);
  t.mock.timers.tick(PUSH_RETRY_MS - 1);
  assert.equal(p.pushes.length, 1, "not before 8 s");
  t.mock.timers.tick(1);
  assert.deepEqual(p.pushes, ["/game/cabc", "/game/cabc"], "pushed once more");
  t.mock.timers.tick(PUSH_RETRY_MS - 1);
  assert.deepEqual(p.pending, [true], "still pending");
  t.mock.timers.tick(1);
  assert.deepEqual(p.pending, [true, false], "the button is given back");
  t.mock.timers.tick(PUSH_RETRY_MS * 4);
  assert.equal(p.pushes.length, 2, "never a third push");
});

test("a push that navigated: no retry, the button stays pending (the next page replaces it)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page();
  guardPush("/play/friend/ABCD2345", p.deps);
  p.go("/play/friend/ABCD2345");
  t.mock.timers.tick(PUSH_RETRY_MS * 3);
  assert.deepEqual([p.pushes.length, p.pending], [1, [true]]);
});

test("the retry navigated: the button is not given back", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page();
  guardPush("/queue/5%2B3", p.deps);
  t.mock.timers.tick(PUSH_RETRY_MS);
  assert.equal(p.pushes.length, 2);
  p.go("/play/online");
  t.mock.timers.tick(PUSH_RETRY_MS);
  assert.deepEqual(p.pending, [true]);
});
