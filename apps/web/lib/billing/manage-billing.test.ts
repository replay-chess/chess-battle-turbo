// The P11 → P10 swap (interface check §3): Manage Billing is today's portal route with `account-v3` off and the
// Settings › Membership page with it on. Tester F1 (975dac41): a member without a provider customer is never offered
// the portal route (it can only bounce); the route's own no-customer answer is the explained pricing notice.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MANAGE_BILLING, MANAGE_BILLING_V3, PORTAL_UNAVAILABLE_PATH, manageBilling, memberManageBilling } from "./manage-billing";

describe("manageBilling", () => {
  it("flag off → today's value, unchanged; on → /settings/membership (an app page)", () => {
    assert.deepEqual(manageBilling(false), { href: "/api/customer-portal", external: true });
    assert.equal(manageBilling(false), MANAGE_BILLING);
    assert.deepEqual(manageBilling(true), { href: "/settings/membership", external: false });
  });
});

describe("memberManageBilling (tester F1: no silent bounce)", () => {
  it("flag off: the portal route only when the viewer has a provider customer; none → null (the caller shows the support line)", () => {
    assert.equal(memberManageBilling(false, true), MANAGE_BILLING);
    assert.equal(memberManageBilling(false, false), null);
  });

  it("flag on: the membership page either way (it hides its own portal actions without a customer)", () => {
    assert.equal(memberManageBilling(true, true), MANAGE_BILLING_V3);
    assert.equal(memberManageBilling(true, false), MANAGE_BILLING_V3);
  });

  it("the portal route's no-customer target is the pricing page's explained notice", () => {
    assert.equal(PORTAL_UNAVAILABLE_PATH, "/pricing?portal=unavailable");
  });
});
