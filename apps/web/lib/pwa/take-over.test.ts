// lib/pwa/take-over.ts (fix-r4, staging 2026-12-15 finding 6): every page asks a waiting worker to check the open
// windows again: after its load, when a new worker finishes installing, when the page becomes visible, and on a timer
// while visible. Only a waiting worker is asked; nothing is asked after stop.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TAKE_OVER_MESSAGE, askWaitingWorker, watchWaitingWorker, type RegistrationLike, type TakeOverEnv } from "./take-over";

type Listener = () => void;

function worker(state: string) {
  const posts: unknown[] = [];
  const listeners = new Set<Listener>();
  return {
    state,
    posts,
    postMessage: (m: unknown) => void posts.push(m),
    addEventListener: (_t: string, fn: Listener) => void listeners.add(fn),
    removeEventListener: (_t: string, fn: Listener) => void listeners.delete(fn),
    setState(next: string) {
      this.state = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

function registration() {
  const found = new Set<Listener>();
  const reg = {
    waiting: null as ReturnType<typeof worker> | null,
    installing: null as ReturnType<typeof worker> | null,
    addEventListener: (_t: "updatefound", fn: Listener) => void found.add(fn),
    removeEventListener: (_t: "updatefound", fn: Listener) => void found.delete(fn),
    fireUpdateFound: () => {
      for (const fn of [...found]) fn();
    },
    listeners: () => found.size,
  };
  return reg;
}

function env(reg: ReturnType<typeof registration>) {
  let visibleNow = true;
  const visibles = new Set<Listener>();
  const timers = new Set<Listener>();
  const e: TakeOverEnv = {
    registration: async () => reg as unknown as RegistrationLike,
    visible: () => visibleNow,
    onVisible: (fn) => {
      visibles.add(fn);
      return () => visibles.delete(fn);
    },
    every: (_ms, fn) => {
      timers.add(fn);
      return () => timers.delete(fn);
    },
  };
  return {
    e,
    becomeVisible: () => {
      visibleNow = true;
      for (const fn of [...visibles]) fn();
    },
    hide: () => {
      visibleNow = false;
    },
    tick: () => {
      for (const fn of [...timers]) fn();
    },
    counts: () => ({ visibles: visibles.size, timers: timers.size }),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("askWaitingWorker", () => {
  it("posts the check only to a waiting worker and never throws", () => {
    assert.equal(askWaitingWorker(null), false);
    assert.equal(askWaitingWorker({ waiting: null }), false);
    const w = worker("installed");
    assert.equal(askWaitingWorker({ waiting: w }), true);
    assert.deepEqual(w.posts, [TAKE_OVER_MESSAGE]);
    assert.equal(askWaitingWorker({ waiting: { state: "installed", postMessage: () => { throw new Error("redundant"); } } }), false);
  });
});

describe("watchWaitingWorker", () => {
  it("asks after the page load, when the page becomes visible and on each visible tick, not while hidden", async () => {
    const reg = registration();
    const w = worker("installed");
    reg.waiting = w;
    const h = env(reg);
    const stop = watchWaitingWorker(h.e, 30_000);
    await flush();
    assert.equal(w.posts.length, 1, "after the load");
    h.hide();
    h.tick();
    await flush();
    assert.equal(w.posts.length, 1, "no ask while hidden");
    h.becomeVisible();
    await flush();
    assert.equal(w.posts.length, 2, "visible again");
    h.tick();
    await flush();
    assert.equal(w.posts.length, 3, "a visible tick");
    stop();
    h.tick();
    h.becomeVisible();
    await flush();
    assert.equal(w.posts.length, 3, "nothing after stop");
    assert.deepEqual(h.counts(), { visibles: 0, timers: 0 });
    assert.equal(reg.listeners(), 0);
  });

  it("no waiting worker: nothing is posted; a worker that finishes installing while the page is open is asked", async () => {
    const reg = registration();
    const h = env(reg);
    watchWaitingWorker(h.e);
    await flush();
    const next = worker("installing");
    reg.installing = next;
    reg.fireUpdateFound();
    next.setState("installed");
    reg.installing = null;
    reg.waiting = next;
    await flush();
    assert.deepEqual(next.posts, [TAKE_OVER_MESSAGE]);
  });

  it("a worker that fails to install (redundant) is not asked", async () => {
    const reg = registration();
    const h = env(reg);
    watchWaitingWorker(h.e);
    await flush();
    const next = worker("installing");
    reg.installing = next;
    reg.fireUpdateFound();
    next.setState("redundant");
    reg.installing = null;
    await flush();
    assert.deepEqual(next.posts, []);
  });
});
