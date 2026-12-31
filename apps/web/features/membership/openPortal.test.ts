// "Manage billing" (phase-10 plan §5.2): the blank tab is opened inside the click, its opener cut, then pointed at the
// session URL; a failure closes it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openPortal, type PortalWindow } from "./openPortal";

function fakeWindow(): PortalWindow & { closed: boolean } {
  return { location: { href: "about:blank" }, opener: {}, closed: false, close() { this.closed = true; } };
}

describe("openPortal", () => {
  it("opens first, then navigates the tab to the portal URL", async () => {
    const w = fakeWindow();
    const out = await openPortal(() => w, async () => ({ url: "https://portal.example/s/1" }));
    assert.equal(out, "opened");
    assert.equal(w.location.href, "https://portal.example/s/1");
    assert.equal(w.opener, null);
  });
  it("closes the tab when the session cannot be created", async () => {
    const w = fakeWindow();
    const out = await openPortal(() => w, async () => {
      throw new Error("502");
    });
    assert.equal(out, "failed");
    assert.equal(w.closed, true);
  });
});
