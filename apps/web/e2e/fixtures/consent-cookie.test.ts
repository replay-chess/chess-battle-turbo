// The telemetry fixture's default consent cookie (phase-11 plan §12.0 X6): it parses with the app's own reader as
// "analytics and error replay allowed, marketing off", so every P1–P10 telemetry assertion sees its events on a
// NEXT_PUBLIC_CONSENT_BAR build.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseConsent } from "@/lib/consent/cookie";
import { E2E_CONSENT_ANON_ID, defaultConsentValue } from "./telemetry";

describe("default consent cookie", () => {
  it("v1:1:1:0:<sec>:<anonId>, readable by lib/consent/cookie.ts", () => {
    const v = defaultConsentValue(1_763_560_000_500);
    assert.equal(v, `v1:1:1:0:1763560000:${E2E_CONSENT_ANON_ID}`);
    assert.deepEqual(parseConsent(v), { v: "v1", analytics: true, replay: true, marketing: false, at: 1_763_560_000, anonId: E2E_CONSENT_ANON_ID });
  });
});
