// The cookie hint (phase-11 plan D3, §12.1 `auth-hint.test.ts`): `__client_uat` plain and suffixed; `0`, missing,
// malformed; the `__session` payload decode for `ini`/`usn`; an expired JWT still decodes (display only); the pre-paint
// script follows the same rule.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import {
  AUTH_HINT_SCRIPT,
  SIGNED_OUT,
  authHintFromCookies,
  clerkCookieValues,
  decodeJwtPayload,
  parseCookies,
} from "./auth-hint";

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(payload)}.c2lnbmF0dXJl`;
const NOW = 1_763_500_000;

describe("authHintFromCookies", () => {
  it("signed out: no cookie, empty string, null", () => {
    for (const c of ["", null, undefined, "theme=dark; foo=bar"]) assert.deepEqual(authHintFromCookies(c), SIGNED_OUT);
  });

  it("plain __client_uat: > 0 is signed in, 0 is signed out", () => {
    assert.equal(authHintFromCookies(`__client_uat=${NOW}`).signedIn, true);
    assert.equal(authHintFromCookies("__client_uat=0").signedIn, false);
  });

  it("suffixed __client_uat_<suffix> counts, and wins over a stale plain cookie", () => {
    assert.equal(authHintFromCookies(`__client_uat_Kq3vZ1aB=${NOW}`).signedIn, true);
    assert.equal(authHintFromCookies(`__client_uat=${NOW}; __client_uat_Kq3vZ1aB=0`).signedIn, false, "suffixed 0 wins");
    assert.equal(authHintFromCookies(`__client_uat=0; __client_uat_Kq3vZ1aB=${NOW}`).signedIn, true);
  });

  it("malformed values are signed out", () => {
    for (const v of ["abc", "-5", "1e9", "", " ", "12x", "0x10"]) {
      assert.equal(authHintFromCookies(`__client_uat=${v}`).signedIn, false, JSON.stringify(v));
    }
    assert.equal(authHintFromCookies("__client_uat_=123").signedIn, false, "an empty suffix is not Clerk's name");
  });

  it("decodes ini and usn from __session (suffixed preferred)", () => {
    const token = jwt({ sub: "user_1", ini: "ko", usn: "knightowl_88", exp: NOW + 60 });
    assert.deepEqual(authHintFromCookies(`__client_uat=${NOW}; __session=${token}`), {
      signedIn: true,
      initials: "KO",
      username: "knightowl_88",
    });
    const other = jwt({ ini: "AB", usn: "other" });
    const hint = authHintFromCookies(`__client_uat_x1=${NOW}; __session=${other}; __session_x1=${token}`);
    assert.equal(hint.initials, "KO");
  });

  it("an expired JWT still decodes (display only, never access)", () => {
    const expired = jwt({ ini: "MK", usn: "martin_k", exp: NOW - 86_400 });
    assert.equal(authHintFromCookies(`__client_uat=${NOW}; __session=${expired}`).initials, "MK");
  });

  it("signed in without claims, or with bad claims: initials and username are null", () => {
    assert.deepEqual(authHintFromCookies(`__client_uat=${NOW}`), { signedIn: true, initials: null, username: null });
    const bad = jwt({ ini: "<script>", usn: "a b c" });
    assert.deepEqual(authHintFromCookies(`__client_uat=${NOW}; __session=${bad}`), { signedIn: true, initials: null, username: null });
    assert.deepEqual(authHintFromCookies(`__client_uat=${NOW}; __session=not-a-jwt`), { signedIn: true, initials: null, username: null });
  });

  it("a session cookie without __client_uat > 0 is signed out (the hint never trusts the JWT alone)", () => {
    assert.deepEqual(authHintFromCookies(`__session=${jwt({ ini: "KO" })}`), SIGNED_OUT);
  });
});

describe("helpers", () => {
  it("parseCookies keeps the first occurrence and decodes values", () => {
    const m = parseCookies("a=1; b=x%20y; a=2; =bad; c");
    assert.equal(m.get("a"), "1");
    assert.equal(m.get("b"), "x y");
    assert.equal(m.has("c"), false);
  });

  it("clerkCookieValues ignores look-alike names", () => {
    const m = parseCookies("__client_uatx=5; __client_uat=7");
    assert.deepEqual(clerkCookieValues(m, "__client_uat"), ["7"]);
  });

  it("decodeJwtPayload rejects non-JWTs", () => {
    for (const t of ["", "a.b", "a.b.c.d", "a.!!!.c", `a.${Buffer.from("[1]").toString("base64url")}.c`, null]) {
      assert.equal(decodeJwtPayload(t), null, String(t));
    }
    assert.deepEqual(decodeJwtPayload(jwt({ x: 1 })), { x: 1 });
  });
});

describe("AUTH_HINT_SCRIPT", () => {
  const run = (cookie: string) => {
    const attrs: Record<string, string> = {};
    const document = { cookie, documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
    vm.runInNewContext(AUTH_HINT_SCRIPT, { document });
    return attrs["data-rc-auth"];
  };

  it("stays small (it is inlined in <head>)", () => assert.ok(AUTH_HINT_SCRIPT.length <= 500, String(AUTH_HINT_SCRIPT.length)));

  it("agrees with authHintFromCookies", () => {
    for (const c of [
      "",
      `__client_uat=${NOW}`,
      "__client_uat=0",
      `__client_uat_Kq=${NOW}`,
      `__client_uat=${NOW}; __client_uat_Kq=0`,
      `__client_uat=0; __client_uat_Kq=${NOW}`,
      "__client_uat=abc",
      `__client_uat=${NOW}; __client_uat=0`,
      `__client_uatx=${NOW}`,
      "__client_uat_=5",
      `theme=dark; __client_uat=${NOW}; x=1`,
    ]) {
      assert.equal(run(c), authHintFromCookies(c).signedIn ? "in" : "out", c);
    }
  });

  it("never throws (a broken document leaves the attribute unset)", () => {
    assert.doesNotThrow(() => vm.runInNewContext(AUTH_HINT_SCRIPT, { document: {} }));
  });
});
