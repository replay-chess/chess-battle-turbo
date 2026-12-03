import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { displayNameCounter, initialsOf, normaliseDisplayName, shownName, validateDisplayName } from "./display-name";

describe("display name (§8.16)", () => {
  it("NFC-normalises, trims and collapses internal whitespace", () => {
    const decomposed = "Ångström"; // Å and ö as base letter + combining mark
    assert.equal(normaliseDisplayName(`  ${decomposed}   Club `), "Ångström Club");
    assert.equal(normaliseDisplayName(decomposed).length, 8);
    assert.deepEqual(validateDisplayName(decomposed), { ok: true, value: "Ångström" });
  });

  it("3-24 characters of letters, digits, spaces, dots and dashes (Unicode letters included)", () => {
    assert.deepEqual(validateDisplayName("Al"), { ok: false, message: "Use at least 3 characters.", reason: "rule" });
    assert.deepEqual(validateDisplayName("x".repeat(25)), { ok: false, message: "Use 24 characters or fewer.", reason: "rule" });
    assert.deepEqual(validateDisplayName("Rohit_P"), { ok: false, message: "Letters, numbers, spaces, dots and dashes only.", reason: "rule" });
    assert.equal(validateDisplayName("J. R. Capablanca").ok, true);
    assert.equal(validateDisplayName("李小龍").ok, true);
    assert.equal(validateDisplayName("Anne-Marie 2").ok, true);
  });

  it("the reserved-word check runs on the lowercased name", () => {
    const reserved = new Set(["admin", "support"]);
    const seen: string[] = [];
    const check = (k: string) => {
      seen.push(k);
      return reserved.has(k);
    };
    assert.deepEqual(validateDisplayName("ADMIN", check), { ok: false, message: "That name is reserved. Pick another.", reason: "reserved" });
    assert.equal(validateDisplayName("Support", check).ok, false);
    assert.equal(validateDisplayName("Supporter", check).ok, true);
    assert.deepEqual(seen, ["admin", "support", "supporter"]);
  });

  it("the counter counts the normalised value", () => {
    assert.deepEqual(displayNameCounter("  Knight   Owl "), { used: 10, max: 24, over: false, short: false, text: "10 / 24" });
    assert.equal(displayNameCounter("ab").short, true);
    assert.equal(displayNameCounter("x".repeat(25)).over, true);
  });

  it("shown name and initials fall back display name → Clerk name → username", () => {
    assert.equal(shownName({ displayName: "Knight Owl", name: "Rohit Pandit", username: "knightowl_88" }), "Knight Owl");
    assert.equal(shownName({ displayName: null, name: "Rohit  Pandit", username: "knightowl_88" }), "Rohit Pandit");
    assert.equal(shownName({ displayName: " ", name: null, username: "knightowl_88" }), "knightowl_88");
    assert.equal(initialsOf("Rohit Pandit"), "RP");
    assert.equal(initialsOf(null, "knightowl_88"), "K8");
  });
});
