import assert from "node:assert/strict";
import { test } from "node:test";
import { createNavWatchdog, NAV_WATCHDOG_MS, shouldStartHairline, watchdogAction } from "./hairline";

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

// fix-r11 item 1 (staging 380c3cda: Back to a puzzle session within 8 s of the sidebar's Weakness Profile, and the
// watchdog loaded the profile over the session's entry): a committed navigation ends the watch.
test("the navigation watchdog: a route change ends it; only a route that never moved gets the full load", () => {
  let route = "/train/puzzles?s=a";
  const timers = new Map<number, () => void>();
  let n = 0;
  const acted: string[] = [];
  const w = createNavWatchdog({
    set: (fn, ms) => {
      assert.equal(ms, NAV_WATCHDOG_MS);
      timers.set(++n, fn);
      return n;
    },
    clear: (id) => void timers.delete(id),
    route: () => route,
    act: (a) => acted.push(a.kind === "reload" ? "reload" : `${a.kind} ${a.href}`),
  });
  const fire = () => [...timers.values()].forEach((f) => f());

  // Profile commits, then Back to the session before the timer: no full load.
  w.start(route, "https://app.test/train/puzzles?s=a", "/train/weakness", "push");
  route = "/train/weakness?";
  w.routeChanged(route);
  route = "/train/puzzles?s=a";
  w.routeChanged(route);
  fire();
  assert.deepEqual(acted, []);
  assert.equal(w.pending, false);

  // A navigation that never commits still gets its full load.
  w.start(route, "https://app.test/train/puzzles?s=a", "/train/bank", "push");
  w.routeChanged(route); // the same route: not a commit
  fire();
  assert.deepEqual(acted, ["assign https://app.test/train/bank"]);
});
