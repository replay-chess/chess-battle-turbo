// milestone:awarded handler (phase-10 plan §5.4): frames parsed strictly, one toast per award, the own milestone
// caches stale, resync stales without a toast, the hold released on stop.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachAppMilestoneEvents, detachAppMilestoneEvents, milestoneAwardOf, milestoneToastId, staleMilestoneKeys, subscribeMilestoneEvents } from "./milestones";

function fakeRealtime() {
  const handlers = new Map<string, (f: unknown) => void>();
  let hello: ((h: unknown, resync: boolean) => void) | null = null;
  const holds: string[] = [];
  return {
    holds,
    emit: (event: string, frame: unknown) => handlers.get(event)?.(frame),
    hello: (resync: boolean) => hello?.({}, resync),
    rt: {
      acquire: (h: string) => {
        holds.push(h);
        return () => holds.splice(holds.indexOf(h), 1);
      },
      on: <F>(event: string, fn: (f: F) => void) => {
        handlers.set(event, fn as (f: unknown) => void);
        return () => handlers.delete(event);
      },
      noteUseq: () => undefined,
      onHello: (fn: (h: unknown, resync: boolean) => void) => {
        hello = fn;
        return () => (hello = null);
      },
    },
  };
}

describe("milestone:awarded", () => {
  it("parses only well-formed v1 frames", () => {
    assert.deepEqual(milestoneAwardOf({ v: 1, kind: "RATING_PEAK", key: "blitz", title: "New blitz high: 1520", detail: "Peak 1520 in blitz" }), {
      kind: "RATING_PEAK",
      key: "blitz",
      title: "New blitz high: 1520",
      detail: "Peak 1520 in blitz",
    });
    assert.equal(milestoneAwardOf({ v: 2, kind: "X", key: "", title: "t" }), null);
    assert.equal(milestoneAwardOf({ v: 1, kind: "X", key: "", title: "" }), null);
    assert.equal(milestoneAwardOf(null), null);
  });

  it("toasts once per frame and stales the own milestone keys; resync stales without a toast; stop releases the hold", () => {
    const f = fakeRealtime();
    const stale: unknown[] = [];
    const toasts: string[] = [];
    const stop = subscribeMilestoneEvents(f.rt as never, { invalidateQueries: async (q: { queryKey: unknown }) => void stale.push(q.queryKey) } as never, "knightowl_88", (a) => toasts.push(milestoneToastId(a)));
    assert.deepEqual(f.holds, ["user"]);
    f.emit("milestone:awarded", { v: 1, kind: "FIRST_REVIEW", key: "", title: "First game reviewed", detail: null });
    assert.deepEqual(toasts, ["milestone:FIRST_REVIEW:"]);
    assert.equal(stale.length, staleMilestoneKeys("knightowl_88").length);
    f.emit("milestone:awarded", { v: 1, kind: "FIRST_REVIEW" });
    assert.equal(toasts.length, 1, "a malformed frame is ignored");
    f.hello(true);
    assert.equal(toasts.length, 1);
    assert.equal(stale.length, 2 * staleMilestoneKeys("knightowl_88").length);
    stop();
    assert.deepEqual(f.holds, []);
  });

  // verify-1 M4: the app-wide mount (<AccountUserEvents/>) is passive: it never opens the socket (a bot game opens
  // none), attaches once per connection, toasts, and without the username stales every cached player milestone list.
  it("the app-wide attach takes no hold, attaches once, toasts and stales by predicate, and detaches", () => {
    const f = fakeRealtime();
    const toasts: string[] = [];
    const calls: unknown[] = [];
    const qc = { invalidateQueries: async (q: unknown) => void calls.push(q) };
    assert.equal(attachAppMilestoneEvents(qc as never, null, f.rt as never, (a) => toasts.push(a.title)), true);
    assert.equal(attachAppMilestoneEvents(qc as never, null, f.rt as never, (a) => toasts.push(`again ${a.title}`)), true);
    assert.deepEqual(f.holds, []);
    f.emit("milestone:awarded", { v: 1, kind: "FIRST_REVIEW", key: "", title: "First game reviewed", detail: null });
    assert.deepEqual(toasts, ["First game reviewed"]);
    const predicate = (calls.find((c) => typeof (c as { predicate?: unknown }).predicate === "function") as { predicate: (q: { queryKey: unknown[] }) => boolean }).predicate;
    assert.equal(predicate({ queryKey: ["players", "knightowl_88", "milestones"] }), true);
    assert.equal(predicate({ queryKey: ["players", "knightowl_88"] }), false);
    detachAppMilestoneEvents(f.rt as never);
    f.emit("milestone:awarded", { v: 1, kind: "STREAK_7", key: "", title: "Seven days", detail: null });
    assert.deepEqual(toasts, ["First game reviewed"]);
    assert.equal(attachAppMilestoneEvents(qc as never, null, null), false);
  });
});
