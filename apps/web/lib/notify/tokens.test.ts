import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { UNSUBSCRIBE_TOKEN_TTL_SEC } from "@repo/contracts/http/notifications.plain";
import { MAX_TOKEN_CHARS, safeEqualSig, signPushClick, signUnsubscribeToken, verifyPushClick, verifyUnsubscribeToken } from "./tokens";

const KEY = "unsubscribe-test-key-0123456789abcdef";
const OTHER = "another-test-key-fedcba9876543210";
const now = new Date("2026-12-02T10:00:00Z");

/** Flips one character of the token's part `i` (0 = payload, 1 = signature) to another base64url character. */
function tamper(token: string, part: 0 | 1, at = 3): string {
  const parts = token.split(".");
  const s = parts[part]!;
  const c = s[at] === "A" ? "B" : "A";
  parts[part] = s.slice(0, at) + c + s.slice(at + 1);
  return parts.join(".");
}

describe("unsubscribe token (ME-17)", () => {
  it("round trip", () => {
    const t = signUnsubscribeToken({ userRef: "u_ref1", kind: "weekly_progress", now }, KEY);
    assert.deepEqual(verifyUnsubscribeToken(t, KEY, now), {
      ok: true,
      userRef: "u_ref1",
      kind: "weekly_progress",
      exp: Math.floor(now.getTime() / 1000) + UNSUBSCRIBE_TOKEN_TTL_SEC,
    });
    assert.ok(t.length <= MAX_TOKEN_CHARS);
    assert.equal(verifyUnsubscribeToken(signUnsubscribeToken({ userRef: "u_ref1", kind: "all", now }, KEY), KEY, now).ok, true);
  });

  it("a tampered payload or signature, or another key, is rejected", () => {
    const t = signUnsubscribeToken({ userRef: "u_ref1", kind: "mistakes_due", now }, KEY);
    assert.deepEqual(verifyUnsubscribeToken(tamper(t, 0), KEY, now), { ok: false, reason: "bad_signature" });
    assert.deepEqual(verifyUnsubscribeToken(tamper(t, 1), KEY, now), { ok: false, reason: "bad_signature" });
    assert.deepEqual(verifyUnsubscribeToken(t, OTHER, now), { ok: false, reason: "bad_signature" });
    // A payload re-encoded for another member with the old signature.
    const forged = `${Buffer.from(`u_ref2.mistakes_due.${Math.floor(now.getTime() / 1000) + 60}`).toString("base64url")}.${t.split(".")[1]}`;
    assert.deepEqual(verifyUnsubscribeToken(forged, KEY, now), { ok: false, reason: "bad_signature" });
  });

  it("malformed and expired tokens", () => {
    for (const bad of [null, undefined, "", "abc", "a.b.c", "a b.c", "x".repeat(MAX_TOKEN_CHARS + 1)]) {
      assert.deepEqual(verifyUnsubscribeToken(bad, KEY, now), { ok: false, reason: "malformed" }, String(bad));
    }
    const t = signUnsubscribeToken({ userRef: "u_ref1", kind: "challenge", now, ttlSec: 60 }, KEY);
    assert.equal(verifyUnsubscribeToken(t, KEY, new Date(now.getTime() + 59_000)).ok, true);
    assert.deepEqual(verifyUnsubscribeToken(t, KEY, new Date(now.getTime() + 60_000)), { ok: false, reason: "expired" });
  });

  it("a validly signed payload with an unknown kind is malformed", () => {
    const payload = Buffer.from(`u_ref1.not_a_channel.${Math.floor(now.getTime() / 1000) + 60}`).toString("base64url");
    const sig = crypto.createHmac("sha256", KEY).update(payload).digest("base64url");
    assert.deepEqual(verifyUnsubscribeToken(`${payload}.${sig}`, KEY, now), { ok: false, reason: "malformed" });
  });

  it("key rotation: the first key signs, every listed key verifies", () => {
    const old = signUnsubscribeToken({ userRef: "u_ref1", kind: "all", now }, OTHER);
    assert.equal(verifyUnsubscribeToken(old, [KEY, OTHER], now).ok, true);
    const fresh = signUnsubscribeToken({ userRef: "u_ref1", kind: "all", now }, [KEY, OTHER]);
    assert.equal(verifyUnsubscribeToken(fresh, KEY, now).ok, true);
  });

  it("refuses to sign without a key or with bad input", () => {
    assert.throws(() => signUnsubscribeToken({ userRef: "u_ref1", kind: "all", now }, ""), /no signing key/);
    assert.throws(() => signUnsubscribeToken({ userRef: "u_ref1", kind: "all", now }, []), /no signing key/);
    assert.throws(() => signUnsubscribeToken({ userRef: "u ref", kind: "all", now }, KEY), RangeError);
  });
});

describe("push-click signature (ME-18)", () => {
  it("round trip, tamper, wrong ref, wrong key", () => {
    const sig = signPushClick("n_abc123", KEY);
    assert.equal(verifyPushClick("n_abc123", sig, KEY), true);
    assert.equal(verifyPushClick("n_abc124", sig, KEY), false);
    assert.equal(verifyPushClick("n_abc123", tamper(`${sig}.x`, 0).split(".")[0], KEY), false);
    assert.equal(verifyPushClick("n_abc123", sig, OTHER), false);
    assert.equal(verifyPushClick("n_abc123", null, KEY), false);
    assert.equal(verifyPushClick(undefined, sig, KEY), false);
    assert.equal(verifyPushClick("n_abc123", sig, [OTHER, KEY]), true);
  });
});

describe("constant-time comparison", () => {
  it("safeEqualSig compares with timingSafeEqual and refuses length or alphabet mismatches", () => {
    assert.equal(safeEqualSig("abcd", "abcd"), true);
    assert.equal(safeEqualSig("abcd", "abce"), false);
    assert.equal(safeEqualSig("abcd", "abcdef"), false);
    assert.equal(safeEqualSig("ab+d", "ab+d"), false);
    assert.equal(safeEqualSig("", ""), false);
  });

  it("the implementation verifies through crypto.timingSafeEqual, never ===", () => {
    const source = readFileSync(new URL("../../../../packages/domain/src/notify/tokens.ts", import.meta.url), "utf8");
    assert.match(source, /timingSafeEqual\(x, y\)/);
    assert.doesNotMatch(source, /sig\s*===|===\s*sig/);
  });
});
