// The P8 outbox kinds (phase-08 plan §5.3 S7 "Writes", IC §0.21) on a real IndexedDB (fake-indexeddb): the
// `lessonEvents` queue (durable enqueue, coalesced positions, grouping per lesson and run in batches of ≤ 20 in seq
// order), its flusher under the member's lock (applied batches leave, 409/404/400 drop the run, 402/401/network keep
// everything, a beacon keeps everything), the per-kind flusher registry, the scheduler, and the sign-out clears that
// cover every kind's key and hint. The attempts kind is outbox.test.ts (P5).
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { LessonEvent, LessonProgressBody, LessonProgressOut } from "@repo/contracts/http/learn";
import { createStore } from "idb-keyval";
import {
  clearAllOutboxes,
  clearOutbox,
  createKindScheduler,
  enqueueAttempt,
  enqueueKind,
  enqueueLessonEvents,
  flushLessonEvents,
  flushRegisteredOutboxes,
  idbStorage,
  kindHinted,
  kindHintKey,
  LESSON_BATCH_MAX,
  lessonBatches,
  outboxKey,
  OUTBOX_KINDS,
  pendingAttempts,
  pendingKind,
  registerOutboxFlusher,
  registeredOutboxKinds,
  setOutboxStorage,
  subscribeOutbox,
  type LessonEventsSender,
  type LessonOutboxItem,
  type LockRunner,
  type OutboxEvent,
  type OutboxStorage,
  type Timers,
} from "./outbox";
import { attemptsFixture } from "@repo/contracts/http/fixtures/p05";

const USER = "cm0us3r000001slzlesson001";
const SLUG = "morphy-opera-game";
const RUN_A = "3d6f0c8e-6a51-4c3b-9a7e-0a1b2c3d4e5f";
const RUN_B = "8b1e2f3a-4c5d-4e6f-8a9b-0c1d2e3f4a5b";
let dbN = 0;
let storage: OutboxStorage;

class MemoryLocalStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
(globalThis as { localStorage?: unknown }).localStorage = new MemoryLocalStorage();

beforeEach(() => {
  storage = idbStorage(createStore(`rc-outbox-kinds-test-${++dbN}`, "items"));
  setOutboxStorage(storage);
  (globalThis as unknown as { localStorage: MemoryLocalStorage }).localStorage.clear();
});

const noLock: LockRunner = async (_name, fn) => ({ ran: true, value: await fn() });
const busyLock: LockRunner = async () => ({ ran: false });

const item = (event: LessonEvent, runId = RUN_A, slug = SLUG): LessonOutboxItem => ({ slug, runId, event });
const start = (seq: number): LessonEvent => ({ type: "start", seq, resume: false, contentVersion: 1 });
const pos = (seq: number, ply: number): LessonEvent => ({ type: "position", seq, ply });
const cp = (seq: number, ply: number): LessonEvent => ({ type: "checkpoint", seq, ply, result: "first_try" });
const done = (seq: number): LessonEvent => ({ type: "complete", seq, hints: 0, shown: 0, firstTry: 3, durationMs: 1000 });

const OUT: LessonProgressOut = { status: "in_progress", lastPly: 20, stars: null, bestStars: 0, attempts: 1, milestone: null, next: null, planDone: 0 };

function recorder(answer: (slug: string, body: LessonProgressBody) => LessonProgressOut | null | Error = () => OUT) {
  const calls: { slug: string; body: LessonProgressBody; keepalive: boolean }[] = [];
  const send: LessonEventsSender = async (slug, body, { keepalive }) => {
    calls.push({ slug, body, keepalive });
    const r = answer(slug, body);
    if (r instanceof Error) throw r;
    return r;
  };
  return { calls, send };
}

const apiError = (status: number, code: string) => Object.assign(new Error(code), { status, code });

test("OutboxKind lists the three kinds, each with its own key", () => {
  assert.deepEqual([...OUTBOX_KINDS], ["attempts", "lessonEvents", "openingDrills"]);
  assert.equal(outboxKey(USER, "lessonEvents"), `u:${USER}:lessonEvents`);
  assert.equal(outboxKey(USER, "openingDrills"), `u:${USER}:openingDrills`);
  assert.equal(outboxKey(USER), `u:${USER}:attempts`);
});

test("enqueueLessonEvents is durable, keyed runId:seq, and keeps only the newest queued position of a run", async () => {
  assert.equal(await enqueueLessonEvents(USER, [item(start(1)), item(pos(2, 19))]), 2);
  assert.equal(await enqueueLessonEvents(USER, [item(pos(3, 20))]), 2, "the older position of the run is superseded");
  assert.equal(await enqueueLessonEvents(USER, [item(cp(4, 25)), item(pos(5, 25))]), 3, "position 5 supersedes position 3");
  const queued = await pendingKind<LessonOutboxItem>(USER, "lessonEvents");
  assert.deepEqual(queued.map((e) => e.id), [`${RUN_A}:1`, `${RUN_A}:4`, `${RUN_A}:5`]);
  assert.equal(kindHinted(USER, "lessonEvents"), true);
  // Another run's position is not superseded.
  await enqueueLessonEvents(USER, [item(pos(1, 22), RUN_B)]);
  assert.equal((await pendingKind(USER, "lessonEvents")).length, 4);
});

test("lessonBatches: one body per lesson run, ≤ 20 events in seq order, runs in the order they were queued", () => {
  const at = (n: number) => n;
  const entries = [
    ...Array.from({ length: 25 }, (_, i) => ({ id: `${RUN_A}:${i + 1}`, at: at(10), item: item(i === 0 ? start(1) : cp(i + 1, 25)) })).reverse(),
    { id: `${RUN_B}:1`, at: at(20), item: item(start(1), RUN_B) },
    { id: `x:1`, at: at(5), item: item(start(1), RUN_B, "other-lesson") },
  ];
  const batches = lessonBatches(entries);
  assert.deepEqual(batches.map((b) => [b.slug, b.body.runId, b.body.events.length]), [
    ["other-lesson", RUN_B, 1],
    [SLUG, RUN_A, LESSON_BATCH_MAX],
    [SLUG, RUN_A, 5],
    [SLUG, RUN_B, 1],
  ]);
  assert.deepEqual(batches[1]!.body.events.map((e) => e.seq), Array.from({ length: 20 }, (_, i) => i + 1));
});

test("flushLessonEvents: every applied batch leaves the queue and is announced; the queue ends empty", async () => {
  await enqueueLessonEvents(USER, [item(start(1)), item(pos(2, 20)), item(cp(3, 25)), item(start(1), RUN_B)]);
  const events: OutboxEvent[] = [];
  const off = subscribeOutbox(USER, (e) => events.push(e));
  const r = recorder();
  const outcome = await flushLessonEvents(USER, { send: r.send, locks: noLock });
  off();
  assert.deepEqual(outcome, { status: "sent", sent: 4, pending: 0 });
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls[0]!.body, { runId: RUN_A, events: [start(1), pos(2, 20), cp(3, 25)] });
  assert.equal(r.calls[0]!.keepalive, false);
  assert.equal(events.filter((e) => e.type === "lessonResult").length, 2);
  assert.ok(events.some((e) => e.type === "kindFlushed" && e.outcome.status === "sent"));
  assert.equal((await pendingKind(USER, "lessonEvents")).length, 0);
  assert.equal(kindHinted(USER, "lessonEvents"), false);
});

test("flushLessonEvents: 409 content_version_mismatch and 404 drop that run's batch only; the next run still goes", async () => {
  await enqueueLessonEvents(USER, [item(start(1)), item(pos(2, 20))]);
  await enqueueLessonEvents(USER, [item(start(1), RUN_B)]);
  const dropped: OutboxEvent[] = [];
  const off = subscribeOutbox(USER, (e) => e.type === "lessonDropped" && dropped.push(e));
  const r = recorder((_slug, body) => (body.runId === RUN_A ? apiError(409, "conflict") : OUT));
  const outcome = await flushLessonEvents(USER, { send: r.send, locks: noLock });
  off();
  assert.equal(outcome.status, "sent");
  assert.equal(outcome.pending, 0);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(
    dropped.map((e) => (e.type === "lessonDropped" ? [e.runId, e.reason] : null)),
    [[RUN_A, "conflict"]],
  );
  await enqueueLessonEvents(USER, [item(start(1))]);
  const gone = await flushLessonEvents(USER, { send: recorder(() => apiError(404, "not_found")).send, locks: noLock });
  assert.equal(gone.pending, 0);
});

test("flushLessonEvents: 402 and 401 stop and keep everything (paywall / unauthorized announced); a network error asks for a retry", async () => {
  await enqueueLessonEvents(USER, [item(start(1)), item(done(2))]);
  const seen: string[] = [];
  const off = subscribeOutbox(USER, (e) => seen.push(e.type === "kindDenied" ? `${e.kind}:${e.reason}` : e.type));
  assert.equal((await flushLessonEvents(USER, { send: recorder(() => apiError(402, "subscription_required")).send, locks: noLock })).status, "paywall");
  assert.equal((await flushLessonEvents(USER, { send: recorder(() => apiError(401, "unauthorized")).send, locks: noLock })).status, "unauthorized");
  const net = await flushLessonEvents(USER, { send: recorder(() => apiError(0, "network")).send, locks: noLock });
  off();
  assert.equal(net.status, "retry");
  assert.equal(net.pending, 2);
  assert.ok(seen.includes("lessonEvents:paywall"));
  assert.ok(seen.includes("lessonEvents:unauthorized"));
  assert.ok(!seen.includes("paywall") && !seen.includes("unauthorized"), "never the attempts kind's events (P5's listener reacts to those)");
  assert.equal((await pendingKind(USER, "lessonEvents")).length, 2, "nothing lost");
});

test("flushLessonEvents: a beacon (keepalive) hands the body over and keeps the items; another tab holding the lock → busy", async () => {
  await enqueueLessonEvents(USER, [item(start(1)), item(done(2))]);
  const r = recorder(() => null);
  const beacon = await flushLessonEvents(USER, { send: r.send, locks: noLock }, { keepalive: true });
  assert.equal(beacon.status, "beacon");
  assert.equal(r.calls[0]!.keepalive, true);
  assert.equal((await pendingKind(USER, "lessonEvents")).length, 2);
  const busy = await flushLessonEvents(USER, { send: recorder().send, locks: busyLock });
  assert.deepEqual(busy, { status: "busy", sent: 0, pending: 2 });
});

test("registerOutboxFlusher: flushRegisteredOutboxes runs every registered kind; unregister removes it", async () => {
  const ran: string[] = [];
  const offA = registerOutboxFlusher("lessonEvents", async (u) => {
    ran.push(`lessonEvents:${u}`);
    return { status: "empty", sent: 0, pending: 0 };
  });
  const offB = registerOutboxFlusher("openingDrills", async () => {
    throw new Error("boom");
  });
  assert.deepEqual(registeredOutboxKinds().sort(), ["lessonEvents", "openingDrills"]);
  const out = await flushRegisteredOutboxes(USER);
  assert.deepEqual(ran, [`lessonEvents:${USER}`]);
  assert.equal(out.lessonEvents?.status, "empty");
  assert.equal(out.openingDrills?.status, "retry", "a throwing flusher never stops the others");
  offA();
  offB();
  assert.deepEqual(registeredOutboxKinds(), []);
});

test("createKindScheduler: urgent flushes now, otherwise after the idle delay; retry backs off 1 s → 4 s → 15 s", async () => {
  const timers: { fn: () => void; ms: number }[] = [];
  const fake: Timers = { setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimeout: () => undefined };
  const outcomes = ["retry", "retry", "sent"] as const;
  let n = 0;
  const s = createKindScheduler(async () => ({ status: outcomes[Math.min(n++, 2)]!, sent: 0, pending: 0 }), { idleMs: 30_000, timers: fake });
  s.noteEnqueued(false);
  assert.equal(timers.at(-1)?.ms, 30_000);
  assert.equal(n, 0);
  s.noteEnqueued(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(n, 1);
  assert.equal(timers.at(-1)?.ms, 1_000);
  timers.at(-1)!.fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(n, 2);
  assert.equal(timers.at(-1)?.ms, 4_000);
  s.dispose();
  s.noteEnqueued(true);
  assert.equal(n, 2, "a disposed scheduler sends nothing");
  // A 401 (expired session token) is retried like a network failure; a 402 waits for an explicit flush.
  const t2: { ms: number }[] = [];
  const fake2: Timers = { setTimeout: (_fn, ms) => (t2.push({ ms }), t2.length), clearTimeout: () => undefined };
  const denied = createKindScheduler(async () => ({ status: "unauthorized", sent: 0, pending: 1 }), { idleMs: 30_000, timers: fake2 });
  await denied.flush();
  assert.equal(t2.at(-1)?.ms, 1_000);
  const pay = createKindScheduler(async () => ({ status: "paywall", sent: 0, pending: 1 }), { idleMs: 30_000, timers: fake2 });
  const before = t2.length;
  await pay.flush();
  assert.equal(t2.length, before);
});

test("sign-out: clearOutbox removes the member's every kind (keys and hints); clearAllOutboxes every member's", async () => {
  await enqueueAttempt(USER, attemptsFixture(1)[0]!);
  await enqueueLessonEvents(USER, [item(start(1))]);
  await enqueueKind(USER, "openingDrills", [{ id: "d1", at: 1, item: { slug: "italian-game" } }]);
  assert.equal(localStorage.getItem(kindHintKey(USER, "openingDrills")), "1");
  await clearOutbox(USER);
  assert.equal((await pendingAttempts(USER)).length, 0);
  assert.equal((await pendingKind(USER, "lessonEvents")).length, 0);
  assert.equal((await pendingKind(USER, "openingDrills")).length, 0);
  assert.equal(kindHinted(USER, "lessonEvents"), false);
  assert.equal(kindHinted(USER, "openingDrills"), false);

  const OTHER = "cm0us3r000001slzlesson002";
  await enqueueLessonEvents(OTHER, [item(start(1))]);
  await clearAllOutboxes();
  assert.equal((await pendingKind(OTHER, "lessonEvents")).length, 0);
  assert.equal(localStorage.getItem(kindHintKey(OTHER, "lessonEvents")), null);
});
