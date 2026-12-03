import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bioCounter, bioForStorage, bioHasLink, validateBio } from "./bio";

describe("bio links (§8.16)", () => {
  it("refuses http://, https://, www., bare domains with a path and e-mail-like text", () => {
    for (const s of ["see http://x.io", "https://lichess.org/@/me", "www.mysite", "example.com/x", "find me at chesslife.org", "mail me a@b.co"]) {
      assert.equal(bioHasLink(s), true, s);
      assert.deepEqual(validateBio(s), { ok: false, message: "No links in your bio." });
    }
  });

  it("allows e.g., i.e., ratings and times", () => {
    for (const s of ["Openings, e.g. the Sicilian.", "Endgames, i.e. rooks.", "Blitz 3+2 at 1184.", "Dr. Who fan"]) {
      assert.equal(bioHasLink(s), false, s);
      assert.equal(validateBio(s).ok, true, s);
    }
  });
});

describe("bio normalisation and counter", () => {
  it("collapses newlines to spaces and trims; empty → null", () => {
    assert.equal(bioForStorage("  Club player.\n\nLoves endgames.  "), "Club player. Loves endgames.");
    assert.equal(bioForStorage("   "), null);
    assert.equal(bioForStorage(null), null);
    assert.deepEqual(validateBio(undefined), { ok: true, value: null });
  });

  it("160 is fine, 161 is too long; the counter counts what is stored", () => {
    assert.equal(validateBio("a".repeat(160)).ok, true);
    assert.deepEqual(validateBio("a".repeat(161)), { ok: false, message: "Keep it to 160 characters." });
    assert.deepEqual(bioCounter("ab\n\ncd"), { used: 5, max: 160, remaining: 155, over: false, text: "5 / 160" });
    assert.equal(bioCounter("a".repeat(161)).over, true);
    // the counter and the server count UTF-16 code units the same way
    assert.equal(bioCounter("♞".repeat(160)).over, false);
    assert.equal(bioCounter("😀".repeat(81)).over, true);
  });
});
