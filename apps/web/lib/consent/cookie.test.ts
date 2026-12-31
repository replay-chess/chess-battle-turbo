// lib/consent/cookie.ts (phase-11 plan §8.5, §12.1 row `lib/consent/cookie.test.ts`): round trip, malformed → null,
// version mismatch → null, anonId format, attributes, and the constants equal the contracts' (no drift).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONSENT_COOKIE as CT_COOKIE,
  CONSENT_COOKIE_MAX_AGE_SEC as CT_MAX_AGE,
  CONSENT_VERSION as CT_VERSION,
  ConsentAnonId,
} from "@repo/contracts/http/consent";
import {
  ACCEPT_ALL,
  ANON_ID_RE,
  CONSENT_COOKIE,
  CONSENT_COOKIE_MAX_AGE_SEC,
  CONSENT_VERSION,
  NO_CONSENT,
  choiceOf,
  consentCookieOf,
  consentSetCookie,
  consentValueFrom,
  newAnonId,
  parseConsent,
  readConsent,
  sameChoice,
  serializeConsent,
  type ConsentCookie,
} from "./cookie";

const ANON = "AbCdEfGhIjKlMn_-";
const sample: ConsentCookie = { v: "v1", analytics: true, replay: true, marketing: false, at: 1_763_560_000, anonId: ANON };

describe("rc_consent cookie", () => {
  it("constants equal the contracts", () => {
    assert.equal(CONSENT_COOKIE, CT_COOKIE);
    assert.equal(CONSENT_VERSION, CT_VERSION);
    assert.equal(CONSENT_COOKIE_MAX_AGE_SEC, CT_MAX_AGE);
  });

  it("serialises to v1:a:r:m:sec:anonId and parses back", () => {
    const s = serializeConsent(sample);
    assert.equal(s, `v1:1:1:0:1763560000:${ANON}`);
    assert.deepEqual(parseConsent(s), sample);
    for (const bits of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]] as const) {
      const c = { ...sample, analytics: bits[0] === 1, replay: bits[1] === 1, marketing: bits[2] === 1 };
      assert.deepEqual(parseConsent(serializeConsent(c)), c);
    }
  });

  it("malformed values read as no choice", () => {
    for (const bad of [
      undefined,
      null,
      "",
      "v1",
      "v1:1:1:0:1763560000",
      `v1:1:1:0:1763560000:${ANON}:x`,
      `v1:2:1:0:1763560000:${ANON}`,
      `v1:1:1:0:-5:${ANON}`,
      `v1:1:1:0:abc:${ANON}`,
      "v1:1:1:0:1763560000:short",
      "v1:1:1:0:1763560000:has space in it!",
      "%E0%A4%A",
    ]) {
      assert.equal(parseConsent(bad), null, String(bad));
    }
  });

  it("another policy version reads as no choice (the bar shows again)", () => {
    assert.equal(parseConsent(`v0:1:1:0:1763560000:${ANON}`), null);
    assert.equal(parseConsent(`v2:1:1:0:1763560000:${ANON}`), null);
  });

  it("parses a URL-encoded value (a server that encoded the colons)", () => {
    assert.deepEqual(parseConsent(encodeURIComponent(serializeConsent(sample))), sample);
  });

  it("finds rc_consent in a cookie string", () => {
    const str = `__client_uat=0; rc_consent=${serializeConsent(sample)}; theme=dark`;
    assert.equal(consentValueFrom(str), serializeConsent(sample));
    assert.deepEqual(readConsent(str), sample);
    assert.equal(readConsent("a=1; b=2"), null);
    assert.equal(readConsent(""), null);
    assert.equal(consentValueFrom("rc_consent_old=1"), null);
  });

  it("anonId: 16 URL-safe characters, matching the contract's ConsentAnonId", () => {
    for (let i = 0; i < 200; i++) {
      const id = newAnonId();
      assert.match(id, ANON_ID_RE);
      assert.ok(ConsentAnonId.safeParse(id).success);
    }
    assert.notEqual(newAnonId(), newAnonId());
    assert.throws(() => serializeConsent({ ...sample, anonId: "nope" }));
    assert.throws(() => serializeConsent({ ...sample, at: 1.5 }));
  });

  it("Set-Cookie: one year, Path=/, SameSite=Lax, Secure only on https, never HttpOnly", () => {
    const secure = consentSetCookie(sample, { secure: true });
    assert.equal(secure, `rc_consent=v1:1:1:0:1763560000:${ANON}; Max-Age=31536000; Path=/; SameSite=Lax; Secure`);
    const plain = consentSetCookie(sample, { secure: false });
    assert.ok(!plain.includes("Secure"));
    assert.ok(!/HttpOnly/i.test(secure));
  });

  it("consentCookieOf keeps a valid anonId, else makes one; time in whole seconds", () => {
    const kept = consentCookieOf(ACCEPT_ALL, { nowMs: 1_763_560_000_999, anonId: ANON });
    assert.equal(kept.anonId, ANON);
    assert.equal(kept.at, 1_763_560_000);
    assert.equal(kept.marketing, false);
    const fresh = consentCookieOf(NO_CONSENT, { nowMs: 0, anonId: "bad" });
    assert.match(fresh.anonId, ANON_ID_RE);
    assert.notEqual(fresh.anonId, "bad");
  });

  it("choiceOf / sameChoice", () => {
    assert.deepEqual(choiceOf(null), { analytics: false, replay: false, marketing: false });
    assert.deepEqual(choiceOf(sample), { analytics: true, replay: true, marketing: false });
    assert.ok(sameChoice(choiceOf(sample), ACCEPT_ALL));
    assert.ok(!sameChoice(NO_CONSENT, ACCEPT_ALL));
  });
});
