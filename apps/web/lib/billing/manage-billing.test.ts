// The P11 → P10 swap (interface check §3): Manage Billing is today's portal route with `account-v3` off and the
// Settings › Membership page with it on.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MANAGE_BILLING, manageBilling } from "./manage-billing";

describe("manageBilling", () => {
  it("flag off → today's value, unchanged; on → /settings/membership (an app page)", () => {
    assert.deepEqual(manageBilling(false), { href: "/api/customer-portal", external: true });
    assert.equal(manageBilling(false), MANAGE_BILLING);
    assert.deepEqual(manageBilling(true), { href: "/settings/membership", external: false });
  });
});
