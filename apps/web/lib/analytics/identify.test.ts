// fix-r28: `identify` passes the person property `member_state` (free | trial | member), by the reference id only.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { PostHog } from "posthog-js";
import { PERSON_STATE_KEY, identifyViewer, memberStateOf, personMemberState } from "./identify";
import { loadPosthog, resetPosthogClientForTests } from "./posthog-client";

const g = globalThis as { window?: unknown };

async function fakeClient(distinctId: string) {
  const calls: unknown[][] = [];
  const fake = {
    get_distinct_id: () => distinctId,
    identify: (...a: unknown[]) => void calls.push(["identify", ...a]),
    setPersonProperties: (...a: unknown[]) => void calls.push(["setPersonProperties", ...a]),
    register: (...a: unknown[]) => void calls.push(["register", ...a]),
    _isIdentified: () => true,
    reset: () => void calls.push(["reset"]),
  } as unknown as PostHog;
  loadPosthog(() => undefined, async () => ({ default: fake }));
  await new Promise((r) => setTimeout(r, 10));
  return calls;
}

describe("identifyViewer (fix-r28)", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    g.window = {};
    resetPosthogClientForTests();
  });
  afterEach(() => {
    resetPosthogClientForTests();
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    delete g.window;
  });

  it("the person's member state is the event's word (fix-r29: free, not none); unknown → nothing", () => {
    assert.deepEqual(["trial", "member", "free", "unknown"].map((s) => personMemberState(s as never)), ["trial", "member", "free", null]);
    assert.equal(memberStateOf({ member: false, trial: { active: false } }), "free");
    assert.equal(memberStateOf({ member: true, trial: { active: true } }), "trial");
    assert.equal(memberStateOf(null), "unknown");
  });

  it("a new identity: identify(ref, { member_state }) and the super properties", async () => {
    const calls = await fakeClient("anon-1");
    identifyViewer("cref1", "trial");
    assert.deepEqual(calls, [
      ["identify", "cref1", { member_state: "trial" }],
      ["register", { signed_in: true, member_state: "trial" }],
    ]);
  });

  it("already identified: the person property follows a change, without a second identify", async () => {
    const calls = await fakeClient("cref1");
    identifyViewer("cref1", "free");
    assert.deepEqual(calls, [
      ["setPersonProperties", { member_state: "free" }],
      ["register", { signed_in: true, member_state: "free" }],
    ]);
  });

  it("regression: person-set-on-every-load (fix-r29): the person property is sent only when its value changed", async () => {
    const store = new Map<string, string>();
    g.window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } };
    const calls = await fakeClient("cref1");
    identifyViewer("cref1", "member");
    identifyViewer("cref1", "member");
    assert.deepEqual(calls.filter((c) => c[0] === "setPersonProperties"), [["setPersonProperties", { member_state: "member" }]]);
    assert.equal(store.get(PERSON_STATE_KEY), "cref1:member");
    // The next page load (a new client, the same storage): nothing is sent again.
    resetPosthogClientForTests();
    const next = await fakeClient("cref1");
    identifyViewer("cref1", "member");
    assert.deepEqual(next, [["register", { signed_in: true, member_state: "member" }]]);
    // A change is sent once.
    identifyViewer("cref1", "free");
    identifyViewer("cref1", "free");
    assert.deepEqual(next.filter((c) => c[0] === "setPersonProperties"), [["setPersonProperties", { member_state: "free" }]]);
  });

  it("an entitlement that has not loaded sets no person property; signed out resets", async () => {
    const calls = await fakeClient("anon-1");
    identifyViewer("cref1", "unknown");
    assert.deepEqual(calls[0], ["identify", "cref1", undefined]);
    calls.length = 0;
    identifyViewer(null);
    assert.deepEqual(calls, [["reset"], ["register", { signed_in: false, member_state: "unknown" }]]);
  });
});
