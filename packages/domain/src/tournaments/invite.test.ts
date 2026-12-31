import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it, mock } from "node:test";
import {
  CROCKFORD,
  INVITE_CODE_RE,
  inviteUrl,
  inviterTag,
  joinPath,
  newInviteCode,
  normalizeInviteCode,
  slugFor,
  slugify,
  verifyInviterTag,
} from "./invite";

// A test key: random per run, never a real secret.
const KEY = crypto.randomBytes(32);
const OTHER_KEY = crypto.randomBytes(32);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // the contract's `Slug`

describe("newInviteCode (plan §8.8)", () => {
  it("8 characters from the Crockford alphabet (no I, L, O, U)", () => {
    assert.equal(CROCKFORD.length, 32);
    assert.equal(new Set(CROCKFORD).size, 32);
    for (const c of "ILOU") assert.ok(!CROCKFORD.includes(c));
    for (let i = 0; i < 2000; i++) {
      const code = newInviteCode();
      assert.equal(code.length, 8);
      assert.match(code, INVITE_CODE_RE);
    }
  });

  it("uses every symbol and does not repeat in 2,000 draws (40 bits)", () => {
    const seen = new Set<string>();
    const symbols = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const code = newInviteCode();
      seen.add(code);
      for (const ch of code) symbols.add(ch);
    }
    assert.equal(seen.size, 2000);
    assert.equal(symbols.size, 32);
  });

  it("draws with crypto.randomInt", () => {
    const spy = mock.method(crypto, "randomInt");
    try {
      newInviteCode();
      assert.equal(spy.mock.callCount(), 8);
      assert.deepEqual(spy.mock.calls[0]!.arguments, [32]);
    } finally {
      spy.mock.restore();
    }
  });

  it("normalizeInviteCode: case, hyphens and read-alikes", () => {
    assert.equal(normalizeInviteCode("7q2kx9md"), "7Q2KX9MD");
    assert.equal(normalizeInviteCode(" 7Q2K-X9MD "), "7Q2KX9MD");
    assert.equal(normalizeInviteCode("7Q2KX9MO"), "7Q2KX9M0");
    assert.equal(normalizeInviteCode("I7Q2KX9L"), "17Q2KX91");
    assert.equal(normalizeInviteCode("7Q2KX9MU"), null);
    assert.equal(normalizeInviteCode("7Q2KX9M"), null);
    assert.equal(normalizeInviteCode("7Q2KX9MD1"), null);
    assert.equal(normalizeInviteCode(""), null);
  });
});

describe("slugify and slugFor", () => {
  it("lowercase ASCII words joined by hyphens", () => {
    assert.equal(slugify("Sunday Fischer Cup"), "sunday-fischer-cup");
    assert.equal(slugify("  Café Réti — Blitz!! 5+3 "), "cafe-reti-blitz-5-3");
    assert.equal(slugify("Endgame Evening: …Bh3!!"), "endgame-evening-bh3");
    assert.equal(slugify("!!!"), "tournament");
    assert.equal(slugify("象棋"), "tournament");
  });

  it("at most 72 characters, cut at a word boundary", () => {
    const s = slugify("word ".repeat(40));
    assert.ok(s.length <= 72, s);
    assert.match(s, SLUG_RE);
    assert.ok(!s.endsWith("-"));
    assert.equal(slugify("x".repeat(100)), "x".repeat(72));
  });

  it("slugFor: base + 3 lower-case Crockford chars, deterministic per seed and attempt", () => {
    const a = slugFor("Sunday Fischer Cup", "cm3xq0d4z0000abc");
    assert.match(a, /^sunday-fischer-cup-[0-9a-hjkmnp-tv-z]{3}$/);
    assert.equal(slugFor("Sunday Fischer Cup", "cm3xq0d4z0000abc"), a);
    const tries = new Set([0, 1, 2, 3, 4, 5].map((n) => slugFor("Sunday Fischer Cup", "cm3xq0d4z0000abc", n)));
    assert.ok(tries.size >= 5, "retries give new suffixes");
    assert.notEqual(slugFor("Sunday Fischer Cup", "other-ref"), a);
    assert.throws(() => slugFor("x", "y", -1), RangeError);
  });

  it("every slugFor result is a valid contract Slug of at most 76 characters", () => {
    for (let i = 0; i < 300; i++) {
      const s = slugFor(`${"Grand ".repeat(i % 20)}Arena #${i} — ${"é".repeat(i % 3)}`, `ref-${i}`);
      assert.match(s, SLUG_RE, s);
      assert.ok(s.length <= 76, s);
    }
  });
});

describe("inviter tag (plan §8.8)", () => {
  it("round trip: the tag verifies to the inviter's id", () => {
    const tag = inviterTag(42n, 1234n, KEY);
    assert.match(tag, /^[a-z0-9]{6,16}\.[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.equal(verifyInviterTag(tag, 42n, KEY), 1234n);
    assert.equal(verifyInviterTag(tag, 42, KEY), 1234n);
    assert.equal(inviterTag(42, 1234, KEY), tag, "number and bigint ids give the same tag");
  });

  it("accepts a lower-cased link (some apps lower-case URLs)", () => {
    const tag = inviterTag(42n, 7n, KEY);
    assert.equal(verifyInviterTag(tag.toLowerCase(), 42n, KEY), 7n);
  });

  it("a flipped tag character → null", () => {
    const tag = inviterTag(42n, 1234n, KEY);
    const [sqid, mac] = tag.split(".") as [string, string];
    for (let i = 0; i < mac.length; i++) {
      const flipped = mac.slice(0, i) + (mac[i] === "A" ? "B" : "A") + mac.slice(i + 1);
      assert.equal(verifyInviterTag(`${sqid}.${flipped}`, 42n, KEY), null, `mac char ${i}`);
    }
    for (let i = 0; i < sqid.length; i++) {
      const flipped = sqid.slice(0, i) + (sqid[i] === "a" ? "b" : "a") + sqid.slice(i + 1);
      assert.equal(verifyInviterTag(`${flipped}.${mac}`, 42n, KEY), null, `sqid char ${i}`);
    }
  });

  it("a tag for another tournament, or made with another key → null", () => {
    const tag = inviterTag(42n, 1234n, KEY);
    assert.equal(verifyInviterTag(tag, 43n, KEY), null);
    assert.equal(verifyInviterTag(tag, 42n, OTHER_KEY), null);
  });

  it("a malformed tag or sqid → null", () => {
    const mac = inviterTag(42n, 1234n, KEY).split(".")[1]!;
    for (const bad of ["", "abc", ".", `.${mac}`, `abcdef.`, `ab.${mac}`, `ABCDEF.${mac}`, `abc!ef.${mac}`, `aaaaaa.${mac}x`, `0O0O0O.${mac}`, `${"a".repeat(17)}.${mac}`]) {
      assert.equal(verifyInviterTag(bad, 42n, KEY), null, JSON.stringify(bad));
    }
    assert.equal(verifyInviterTag(null, 42n, KEY), null);
    assert.equal(verifyInviterTag(undefined, 42n, KEY), null);
  });

  it("compares the HMAC with crypto.timingSafeEqual", () => {
    const tag = inviterTag(42n, 1234n, KEY);
    const spy = mock.method(crypto, "timingSafeEqual");
    try {
      assert.equal(verifyInviterTag(tag, 42n, KEY), 1234n);
      assert.equal(verifyInviterTag(tag, 43n, KEY), null);
      assert.equal(spy.mock.callCount(), 2);
    } finally {
      spy.mock.restore();
    }
  });

  it("the key is passed in and must be at least 32 bytes; ids must be positive safe integers", () => {
    assert.throws(() => inviterTag(1n, 2n, "short"), RangeError);
    assert.throws(() => verifyInviterTag("abcdef.ABCDEF", 1n, ""), RangeError);
    assert.equal(verifyInviterTag(inviterTag(1n, 2n, "k".repeat(32)), 1n, "k".repeat(32)), 2n);
    assert.throws(() => inviterTag(0n, 2n, KEY), RangeError);
    assert.throws(() => inviterTag(1n, 2n ** 60n, KEY), RangeError);
    assert.throws(() => inviterTag(1, 1.5, KEY), RangeError);
  });

  it("small and large ids round-trip", () => {
    for (const u of [1n, 2n, 99n, 1_000_000n, 9_007_199_254_740_991n]) {
      assert.equal(verifyInviterTag(inviterTag(5n, u, KEY), 5n, KEY), u);
    }
  });
});

describe("links", () => {
  it("the short share link and its redirect target (plan §8.8)", () => {
    assert.equal(
      inviteUrl("https://replay.example/", "7Q2KX9MD", "k3m9x2.TQ4HZM"),
      "https://replay.example/join-tournament/7Q2KX9MD?i=k3m9x2.TQ4HZM",
    );
    assert.equal(inviteUrl("https://replay.example", "7Q2KX9MD"), "https://replay.example/join-tournament/7Q2KX9MD");
    assert.equal(
      joinPath("sunday-fischer-cup-7q2", "7Q2KX9MD", "k3m9x2.TQ4HZM"),
      "/t/sunday-fischer-cup-7q2/join?c=7Q2KX9MD&i=k3m9x2.TQ4HZM",
    );
    assert.equal(joinPath("sunday-fischer-cup-7q2"), "/t/sunday-fischer-cup-7q2/join");
  });
});
