import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceUrlAfterRouter } from "./replace-url";

const recorder = () => {
  const calls: unknown[][] = [];
  return { calls, history: { replaceState: (...args: unknown[]) => void calls.push(args) } };
};

test("the rewrite is deferred by a task and written with a null state", () => {
  const { calls, history } = recorder();
  const later: (() => void)[] = [];
  replaceUrlAfterRouter("/review/abc/legend?tab=explanation&ply=4", history, (fn) => later.push(fn), () => false);
  assert.deepEqual(calls, []);
  later.forEach((fn) => fn());
  assert.deepEqual(calls, [[null, "", "/review/abc/legend?tab=explanation&ply=4"]]);
});

test("regression: rewrite-drops-navigation: no rewrite while an in-app navigation is pending (Next would drop it)", () => {
  const { calls, history } = recorder();
  const later: (() => void)[] = [];
  let pending = false;
  replaceUrlAfterRouter("/review/abc/legend?tab=explanation&ply=4", history, (fn) => later.push(fn), () => pending);
  // The link is clicked after the page asked for the rewrite and before the deferred task runs.
  pending = true;
  later.forEach((fn) => fn());
  assert.deepEqual(calls, [], "the page is being left: its URL is not rewritten, the navigation is kept");
  // The same page, later, with no navigation on its way: the rewrite is written as before.
  pending = false;
  replaceUrlAfterRouter("/review/abc/legend?tab=explanation&ply=5", history, (fn) => fn(), () => pending);
  assert.deepEqual(calls, [[null, "", "/review/abc/legend?tab=explanation&ply=5"]]);
});
