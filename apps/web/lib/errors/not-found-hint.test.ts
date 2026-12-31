// lib/errors/not-found-hint.ts (phase-11 plan §4 S16, D3): the 404's chrome from Clerk's cookies, and the inline
// script agrees with the function on every case.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { NOT_FOUND_CHROME_ATTR, NOT_FOUND_HINT_SCRIPT, notFoundChromeFromCookies } from "./not-found-hint";

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = (payload: unknown) => `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(payload)}.c2lnbmF0dXJl`;
const NOW = 1_763_500_000;
const member = jwt({ sub: "user_1", md: { v: 1, entitled: true, onboarded: true }, ini: "KO" });
const nonMember = jwt({ sub: "user_2", md: { v: 1, entitled: false } });

const CASES: [string, string][] = [
  ["", "out"],
  ["theme=dark", "out"],
  ["__client_uat=0", "out"],
  [`__client_uat=0; __session=${member}`, "out"],
  [`__client_uat=${NOW}`, "in"],
  [`__client_uat=${NOW}; __session=${nonMember}`, "in"],
  [`__client_uat=${NOW}; __session=${member}`, "member"],
  [`__client_uat_Kq=${NOW}; __session_Kq=${member}`, "member"],
  [`__client_uat=${NOW}; __session=${member}; __client_uat_Kq=${NOW}; __session_Kq=${nonMember}`, "in"],
  [`__client_uat=${NOW}; __session=${nonMember}; __client_uat_Kq=${NOW}; __session_Kq=${member}`, "member"],
  [`__client_uat_Kq=${NOW}; __session_Kq=not.a.jwt!`, "in"],
  [`__client_uat_Kq=${NOW}; __session_Kq=a.b`, "in"],
  [`__client_uat_Kq=${NOW}; __session_Kq=${jwt([1, 2])}`, "in"],
  [`__client_uat_Kq=${NOW}; __session_Kq=${jwt({ md: { entitled: "true" } })}`, "in"],
  [`__client_uat_Kq=${NOW}; __session_Kq=${jwt({ md: null })}`, "in"],
  [`__client_uat_Kq=${NOW}; __session_Kq=${encodeURIComponent(member)}`, "member"],
  [`__client_uat_Kq=0; __client_uat=${NOW}; __session=${member}`, "out"],
];

function runScript(cookie: string): string | undefined {
  const attrs: Record<string, string> = {};
  const document = { cookie, documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
  vm.runInNewContext(NOT_FOUND_HINT_SCRIPT, { document, atob: (s: string) => Buffer.from(s, "base64").toString("binary") });
  return attrs[NOT_FOUND_CHROME_ATTR];
}

describe("notFoundChromeFromCookies", () => {
  for (const [cookie, want] of CASES) {
    it(`${want} ← ${cookie.slice(0, 60) || "(no cookie)"}`, () => assert.equal(notFoundChromeFromCookies(cookie), want));
  }
});

describe("NOT_FOUND_HINT_SCRIPT", () => {
  it("stays small (it is inlined in the page)", () => assert.ok(NOT_FOUND_HINT_SCRIPT.length <= 1100, String(NOT_FOUND_HINT_SCRIPT.length)));

  it("agrees with the function on every case", () => {
    for (const [cookie, want] of CASES) assert.equal(runScript(cookie), want, cookie);
  });

  it("never throws, even when document.cookie does", () => {
    const document = {
      get cookie(): string {
        throw new Error("blocked");
      },
      documentElement: { setAttribute: () => undefined },
    };
    assert.doesNotThrow(() => vm.runInNewContext(NOT_FOUND_HINT_SCRIPT, { document }));
  });
});
