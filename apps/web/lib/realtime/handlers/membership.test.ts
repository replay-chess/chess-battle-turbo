// `entitlement:changed` on the Membership page (phase-10 plan §5.2 "Realtime", §5.4): the view always goes stale; the
// billing card only on a payment cause.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { qk } from "@/lib/api/keys";
import { applyMembershipEvent, membershipQueriesToStale } from "./membership";

describe("membershipQueriesToStale", () => {
  it("the view on every change; the billing details on payment_failed / payment_succeeded / a P4 payment failure", () => {
    assert.deepEqual(membershipQueriesToStale({ cause: "snapshot" }), [qk.billing.membership()]);
    assert.deepEqual(membershipQueriesToStale({ cause: "pause_start" }), [qk.billing.membership()]);
    assert.deepEqual(membershipQueriesToStale({ cause: "payment_failed" }), [qk.billing.membership(), qk.billing.details()]);
    assert.deepEqual(membershipQueriesToStale({ cause: "payment_succeeded" }), [qk.billing.membership(), qk.billing.details()]);
    assert.deepEqual(membershipQueriesToStale({ paymentFailed: true }), [qk.billing.membership(), qk.billing.details()]);
  });
  it("invalidates exactly those keys", () => {
    const keys: unknown[] = [];
    applyMembershipEvent({ invalidateQueries: async (f: { queryKey?: unknown }) => void keys.push(f.queryKey) } as never, { cause: "payment_failed" });
    assert.deepEqual(keys, [qk.billing.membership(), qk.billing.details()]);
  });
});
