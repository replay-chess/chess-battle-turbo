import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mapCheckout } from "./map";

// Tester ff067f6b: Finish Checkout uses the page the provider returns for an open checkout, until it expires.
describe("polar mapCheckout", () => {
  it("keeps the hosted page and the expiry; status open/confirmed/succeeded/expired map to the neutral states", () => {
    const c = mapCheckout({ id: "8f4dd869-0000-4000-8000-000000000001", status: "open", url: "https://sandbox.polar.sh/checkout/polar_c_X", expires_at: "2026-12-25T10:00:00Z", created_at: "2026-12-24T10:00:00Z" });
    assert.equal(c?.state, "open");
    assert.equal(c?.url, "https://sandbox.polar.sh/checkout/polar_c_X");
    assert.equal(c?.expiresAt?.toISOString(), "2026-12-25T10:00:00.000Z");
    assert.deepEqual(["confirmed", "succeeded", "expired", "failed"].map((status) => mapCheckout({ id: "x", status })?.state), ["processing", "paid", "expired", "failed"]);
    assert.deepEqual([mapCheckout({ id: "x", status: "open" })?.url, mapCheckout({ id: "x", status: "open" })?.expiresAt], [null, null]);
  });
});
