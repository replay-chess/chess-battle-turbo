// fix-r28: `identify` passes the person property `member_state` (free | trial | member), by the reference id only.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { PostHog } from "posthog-js";
import { identifyViewer, personMemberState } from "./identify";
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

  it("the person's member state: none → free, unknown → nothing", () => {
    assert.deepEqual(["trial", "member", "none", "unknown"].map((s) => personMemberState(s as never)), ["trial", "member", "free", null]);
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
    identifyViewer("cref1", "none");
    assert.deepEqual(calls, [
      ["setPersonProperties", { member_state: "free" }],
      ["register", { signed_in: true, member_state: "none" }],
    ]);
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
