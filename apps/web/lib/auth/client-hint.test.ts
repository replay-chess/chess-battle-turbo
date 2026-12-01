// lib/auth/client-hint.ts (P8 plan D8-21, §12.1; P11's auth-hint test list): cookie names plain and suffixed, 0 /
// missing / malformed values, the md claim → visitor kind table, an expired JWT still decodes (display only).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeJwtPayload, kindOf, parseCookies, readClientHint, SIGNED_OUT_HINT } from "./client-hint";

const NOW = 1_800_000_000;
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (payload: object) => `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(payload))}.c2ln`;
const md = (over: object = {}) => ({ v: 1, onboarded: true, entitled: false, lapsed: false, trialUsed: false, role: "USER", ...over });

describe("parseCookies", () => {
  it("splits pairs, trims, URI-decodes and keeps the first of a duplicated name", () => {
    const c = parseCookies(" a=1; b=x%20y ;a=2; =bad; c=%E0%A4%A; d");
    assert.equal(c.get("a"), "1");
    assert.equal(c.get("b"), "x y");
    assert.equal(c.get("c"), "%E0%A4%A", "an undecodable value is kept raw");
    assert.equal(c.has("d"), false);
    assert.equal(c.size, 3);
  });
});

describe("decodeJwtPayload", () => {
  it("decodes a base64url payload with non-ASCII text", () => {
    assert.deepEqual(decodeJwtPayload(jwt({ usn: "Polgár", n: 1 })), { usn: "Polgár", n: 1 });
  });
  it("rejects what is not a three-part JWT with an object payload", () => {
    for (const t of ["", "a.b", "a.b.c.d", "x.!!!.y", `x.${b64url("[1,2]")}.y`, `x.${b64url("not json")}.y`]) {
      assert.equal(decodeJwtPayload(t), null, t);
    }
  });
});

describe("readClientHint", () => {
  it("is signed out without a positive __client_uat", () => {
    for (const cookie of ["", "__client_uat=0", "__client_uat=", "__client_uat=abc", "__client_uat=-5", "other=1"]) {
      assert.deepEqual(readClientHint(cookie, NOW), SIGNED_OUT_HINT, cookie);
    }
    // A session cookie alone is not a sign-in (Clerk zeroes __client_uat on sign-out first).
    assert.equal(readClientHint(`__client_uat=0; __session=${jwt({ md: md({ entitled: true }), exp: NOW + 60 })}`, NOW).kind, "out");
  });

  it("maps the md claim to the four visitor kinds", () => {
    const at = (claims: object | null) =>
      readClientHint(`__client_uat=1700000000; ${claims ? `__session=${jwt({ ...claims, exp: NOW + 60 })}` : ""}`, NOW).kind;
    assert.equal(at({ md: md({ entitled: true }) }), "member");
    assert.equal(at({ md: md({ entitled: true, lapsed: true }) }), "member", "entitled wins");
    assert.equal(at({ md: md({ lapsed: true }) }), "lapsed");
    assert.equal(at({ md: md() }), "none");
    assert.equal(at({}), "none", "no md claim → never subscribed");
    assert.equal(at(null), "none", "signed in without a session cookie → none, never the sign-up CTA");
    assert.equal(at({ md: "entitled" }), "none", "a malformed claim is ignored");
  });

  it("reads the suffixed cookie names and picks the newest session token", () => {
    const old = jwt({ md: md(), iat: NOW - 600, exp: NOW - 540 });
    const fresh = jwt({ md: md({ entitled: true }), iat: NOW - 10, exp: NOW + 50, ini: "KO", usn: "knightowl_88" });
    const hint = readClientHint(`__client_uat_AbC123=1700000000; __session=${old}; __session_AbC123=${fresh}`, NOW);
    assert.equal(hint.signedIn, true);
    assert.equal(hint.kind, "member");
    assert.equal(hint.initials, "KO");
    assert.equal(hint.username, "knightowl_88");
    assert.equal(hint.exp, NOW + 50);
    assert.equal(hint.expired, false);
  });

  it("still decodes an expired token (display only) and says it expired", () => {
    const hint = readClientHint(`__client_uat=1; __session=${jwt({ md: md({ lapsed: true }), exp: NOW - 1 })}`, NOW);
    assert.equal(hint.kind, "lapsed");
    assert.equal(hint.expired, true);
    assert.equal(readClientHint(`__client_uat=1; __session=${jwt({ md: md(), exp: NOW })}`, NOW).expired, true, "exp == now is expired");
  });

  it("ignores over-long or blank ini/usn claims", () => {
    const hint = readClientHint(`__client_uat=1; __session=${jwt({ md: md(), ini: "ABCD", usn: " " })}`, NOW);
    assert.equal(hint.initials, null);
    assert.equal(hint.username, null);
    assert.equal(hint.exp, null);
    assert.equal(hint.expired, false);
  });
});

describe("kindOf", () => {
  it("is out whenever signed out, whatever the claim says", () => {
    assert.equal(kindOf(false, { entitled: true }), "out");
  });
});
