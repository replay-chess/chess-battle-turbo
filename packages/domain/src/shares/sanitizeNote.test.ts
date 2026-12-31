import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SHARE_NOTE_MAX } from "@repo/contracts/http/play-paths";
import { NOTE_BLOCKLIST } from "@repo/contracts/moderation/blocklist";
import { sanitizeNote } from "./sanitizeNote";

describe("sanitizeNote (phase-09 plan §8.10)", () => {
  it("keeps an ordinary note as it is", () => {
    assert.equal(sanitizeNote("Find what Kasparov played here. I couldn't."), "Find what Kasparov played here. I couldn't.");
    // NFKC writes the ellipsis as three dots.
    assert.equal(sanitizeNote("Why not 23…Qd6? Black's king is on a7."), "Why not 23...Qd6? Black's king is on a7.");
  });

  it("removes URLs with a scheme or www., and bare domains on common TLDs (with their paths)", () => {
    assert.equal(sanitizeNote("see https://evil.example/x?y=1 now"), "see now");
    assert.equal(sanitizeNote("go to www.chess-help.net/answers please"), "go to please");
    assert.equal(sanitizeNote("my stream twitch.tv/someone tonight"), "my stream tonight");
    assert.equal(sanitizeNote("join discord.gg/abc123"), "join");
    assert.equal(sanitizeNote("bit.ly/3xyz is where"), "is where");
  });

  it("removes e-mail addresses", () => {
    assert.equal(sanitizeNote("mail me at martin.k+chess@example.co.uk ok"), "mail me at ok");
  });

  it("removes phone-number-like runs of 8 digits or more, keeps short numbers and move numbers", () => {
    assert.equal(sanitizeNote("call +1 (415) 555-0132 now"), "call now");
    assert.equal(sanitizeNote("whatsapp 98765 43210"), "whatsapp");
    assert.equal(sanitizeNote("move 23 after 1. e4 e5 2. Nf3"), "move 23 after 1. e4 e5 2. Nf3");
    assert.equal(sanitizeNote("rated 1184 in 2026"), "rated 1184 in 2026");
  });

  it("strips control and zero-width characters and collapses whitespace (line breaks become spaces)", () => {
    assert.equal(sanitizeNote("Find\u200Bwhat\u200D I \u2060missed"), "Findwhat I missed");
    assert.equal(sanitizeNote("line one\nline two\t\tend"), "line one line two end");
    assert.equal(sanitizeNote("\u202Ereversed\u202C text\u0007"), "reversed text");
    assert.equal(sanitizeNote("  spaced   out  "), "spaced out");
  });

  it("NFKC-normalises (full-width letters, ligatures) before every other rule", () => {
    assert.equal(sanitizeNote("ｆｉｎｄ ﬁle"), "find file");
    // A full-width domain is caught once normalised.
    assert.equal(sanitizeNote("ｅｖｉｌ．ｃｏｍ here"), "here");
  });

  it("replaces blocklisted words (whole words, any case) with …", () => {
    assert.equal(sanitizeNote("what a SHIT move"), "what a … move");
    assert.equal(sanitizeNote("Fucking brilliant"), "… brilliant");
    // Not inside other words.
    assert.equal(sanitizeNote("Shitake mushrooms and a cockpit"), "Shitake mushrooms and a cockpit");
    for (const word of NOTE_BLOCKLIST) assert.equal(sanitizeNote(`x ${word} y`), "x … y", word);
  });

  it("trims to 140 characters without splitting an emoji", () => {
    const long = `${"a".repeat(139)}♞♞`;
    const out = sanitizeNote(long)!;
    assert.equal(Array.from(out).length, SHARE_NOTE_MAX);
    const emoji = `${"b".repeat(139)}😀😀`;
    const cut = sanitizeNote(emoji)!;
    assert.equal(Array.from(cut).length, SHARE_NOTE_MAX);
    assert.ok(cut.endsWith("😀"));
  });

  it("empty, whitespace-only and fully removed notes become null", () => {
    assert.equal(sanitizeNote(""), null);
    assert.equal(sanitizeNote("   \n\t"), null);
    assert.equal(sanitizeNote("https://a.example www.b.com"), null);
    assert.equal(sanitizeNote(undefined), null);
    assert.equal(sanitizeNote(null), null);
  });

  it("is plain text: markup survives as characters (React escapes it), nothing is interpreted", () => {
    assert.equal(sanitizeNote("<script>alert(1)</script> **bold**"), "<script>alert(1)</script> **bold**");
  });
});
