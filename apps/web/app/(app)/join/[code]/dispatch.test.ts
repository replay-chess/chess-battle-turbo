// `/join/<segment>` dispatch (phase-09 plan §7.6, interface-check §0.3): codes by format, never by flag.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinTargetOf } from "./dispatch";

describe("joinTargetOf", () => {
  it("an 8-character code (any spelling) is a challenge; the canonical spelling is flagged", () => {
    assert.deepEqual(joinTargetOf("8KQ2XM7P"), { kind: "challenge", code: "8KQ2XM7P", canonical: true });
    assert.deepEqual(joinTargetOf("8kq2-xm7p"), { kind: "challenge", code: "8KQ2XM7P", canonical: false });
    assert.deepEqual(joinTargetOf("8KQ2XM7O"), { kind: "challenge", code: "8KQ2XM70", canonical: false });
    assert.deepEqual(joinTargetOf("8KQ2%20XM7P"), { kind: "challenge", code: "8KQ2XM7P", canonical: false });
  });

  it("a legacy game cuid keeps today's flow; anything else is 404", () => {
    assert.deepEqual(joinTargetOf("cm3p9chl0004slzpfriend7g2"), { kind: "legacy", ref: "cm3p9chl0004slzpfriend7g2" });
    for (const s of ["8KQ2XM7U", "short", "8KQ2XM7PP", "%E0%A4%A", "c123", "<script>"]) assert.deepEqual(joinTargetOf(s), { kind: "none" }, s);
  });
});
