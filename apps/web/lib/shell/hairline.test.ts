import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldStartHairline, watchdogAction } from "./hairline";

const here = "https://app.test/legends?x=1#top";

test("the same path with a different hash does not start the hairline", () => {
  assert.equal(shouldStartHairline(here, "https://app.test/legends?x=1#other"), false);
  assert.equal(shouldStartHairline(here, "#other"), false);
});

test("a different search or pathname starts it", () => {
  assert.equal(shouldStartHairline(here, "https://app.test/legends?x=2"), true);
  assert.equal(shouldStartHairline(here, "/openings"), true);
  assert.equal(shouldStartHairline(here, "/legends"), true, "dropping the search counts");
});

test("another origin or a broken URL does not", () => {
  assert.equal(shouldStartHairline(here, "https://other.test/legends"), false);
  assert.equal(shouldStartHairline("not a url", "/play"), false);
});

test("fix-r3: a stuck in-app navigation is taken over by a full load of the same URL", () => {
  assert.deepEqual(watchdogAction("https://app.test/home", "/train/bank", "push"), { kind: "assign", href: "https://app.test/train/bank" });
  assert.deepEqual(watchdogAction("https://app.test/home", "/play?tab=friend", "replace"), { kind: "replace", href: "https://app.test/play?tab=friend" });
  assert.deepEqual(watchdogAction("https://app.test/play", "https://app.test/play", "push"), { kind: "reload" });
  assert.deepEqual(watchdogAction("https://app.test/home", "/play", "traverse"), { kind: "reload" }, "Back/Forward already moved the address bar");
  assert.equal(watchdogAction("https://app.test/home", "https://other.test/x", "push"), null);
  assert.equal(watchdogAction("nope", "/x", "push"), null);
});
