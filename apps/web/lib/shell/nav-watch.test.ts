// fix-r13 (the lost-navigation regression): the navigation watch, independent of React.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NAV_WATCHDOG_MS } from "./hairline";
import { createNavWatch } from "./nav-watch";

function env(start = "/home?") {
  let route = start;
  let now = 1_000;
  const timers = new Map<number, () => void>();
  let n = 0;
  const acted: string[] = [];
  return {
    acted,
    timers,
    setRoute: (r: string) => (route = r),
    tick: (ms: number) => (now += ms),
    fire: () => [...timers.values()].forEach((f) => f()),
    e: {
      route: () => route,
      href: () => `https://app.test${route.replace(/\?$/, "")}`,
      now: () => now,
      set: (fn: () => void, ms: number) => {
        assert.equal(ms, NAV_WATCHDOG_MS);
        timers.set(++n, fn);
        return n;
      },
      clear: (id: number) => void timers.delete(id),
      act: (a: { kind: string; href?: string }) => acted.push(a.kind === "reload" ? "reload" : `${a.kind} ${a.href}`),
    },
  };
}

test("a navigation that never commits is pending and gets its full load", () => {
  const t = env();
  const w = createNavWatch(t.e);
  let told = 0;
  w.subscribe(() => told++);
  w.start("/train", "push");
  assert.deepEqual(w.pending(), { url: "/train", navigationType: "push", from: "/home?", at: 1_000 });
  assert.equal(told, 1);
  t.fire();
  assert.deepEqual(t.acted, ["assign https://app.test/train"]);
});

test("a committed navigation ends the watch, and Back to the start route within 8 s reloads nothing (fix-r11 rule)", () => {
  const t = env("/train/puzzles?s=a");
  const w = createNavWatch(t.e);
  w.start("/train/weakness", "push");
  t.setRoute("/train/weakness?");
  w.routeChanged();
  assert.equal(w.pending(), null);
  t.setRoute("/train/puzzles?s=a");
  w.routeChanged();
  t.fire();
  assert.deepEqual(t.acted, []);
});

test("a same-URL write is not a commit; a hash-only change starts nothing", () => {
  const t = env();
  const w = createNavWatch(t.e);
  w.start("/train", "push");
  w.routeChanged(); // replaceState of the same route (Next's own sync)
  assert.notEqual(w.pending(), null);
  const u = env();
  const w2 = createNavWatch(u.e);
  w2.start("/home#x", "push");
  assert.equal(w2.pending(), null);
});
