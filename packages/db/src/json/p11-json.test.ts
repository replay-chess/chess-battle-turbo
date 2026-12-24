// The P11 JSON column shapes (phase-11 plan 6.1): ConsentV1 (one definition, shared with the wire contract) validates
// on write and reads leniently, a consent_records row maps to the same document, and ContactContextV1 keeps to its
// closed, PII-free key set and its 300 B cap.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConsentV1 as WireConsentV1 } from "@repo/contracts/http/consent";
import {
  buildConsent,
  buildConsentFromRecord,
  buildContactContext,
  CONSENT_METHODS_DB,
  CONSENT_SOURCES_DB,
  CONTACT_CONTEXT_MAX_BYTES,
  ConsentV1,
  parseConsent,
  parseContactContext,
} from "./index";

const choice = { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-19T10:00:00.000Z", source: "banner" } as const;

describe("ConsentV1 (user_settings.consent)", () => {
  it("is the wire contract's schema, not a copy", () => {
    assert.equal(ConsentV1, WireConsentV1);
  });

  it("validates on write and reads leniently", () => {
    assert.deepEqual(buildConsent(choice), choice);
    assert.throws(() => buildConsent({ ...choice, v: 2 }));
    assert.throws(() => buildConsent({ ...choice, analytics: "yes" }));
    assert.equal(parseConsent(null), null);
    assert.equal(parseConsent({ ...choice, source: "footer" }), null);
    assert.deepEqual(parseConsent(choice), choice);
    assert.ok(Buffer.byteLength(JSON.stringify(choice)) <= 120);
  });

  it("maps a consent_records row to the stored choice; another version or source reads as none", () => {
    const row = { version: "v1", analytics: true, replay: true, marketing: false, source: "settings", createdAt: new Date("2026-11-19T10:00:00Z") };
    assert.deepEqual(buildConsentFromRecord(row), { v: 1, analytics: true, replay: true, marketing: false, at: "2026-11-19T10:00:00.000Z", source: "settings" });
    assert.equal(buildConsentFromRecord({ ...row, version: "v0" }), null);
    assert.equal(buildConsentFromRecord({ ...row, source: "menu" }), null);
    assert.deepEqual([...CONSENT_METHODS_DB], ["accept_all", "reject", "save"]);
    assert.deepEqual([...CONSENT_SOURCES_DB], ["banner", "settings", "app"]);
  });
});

describe("ContactContextV1 (support_requests.context)", () => {
  it("accepts the plan's fields and drops a query or hash from the path", () => {
    const ctx = buildContactContext({ v: 1, path: "/review/cm1a7rt0q0002ls8d9x0k4vze?tab=moves#m12", ref: "RC-20418", appEnv: "dev", deviceClass: "phone" });
    assert.deepEqual(ctx, { v: 1, path: "/review/cm1a7rt0q0002ls8d9x0k4vze", ref: "RC-20418", appEnv: "dev", deviceClass: "phone" });
    assert.deepEqual(buildContactContext({ v: 1, appEnv: "production" }), { v: 1, appEnv: "production" });
  });

  it("is closed: no email, message, name or other key; bad values throw", () => {
    assert.throws(() => buildContactContext({ v: 1, appEnv: "dev", email: "a@b.co" }));
    assert.throws(() => buildContactContext({ v: 1, appEnv: "dev", message: "hello" }));
    assert.throws(() => buildContactContext({ v: 1, appEnv: "staging" }));
    assert.throws(() => buildContactContext({ v: 1, appEnv: "dev", path: "https://evil.example" }));
    assert.throws(() => buildContactContext({ v: 1, appEnv: "dev", ref: "a b" }));
    assert.throws(() => buildContactContext({ v: 2, appEnv: "dev" }));
  });

  it(`stays within ${CONTACT_CONTEXT_MAX_BYTES} B at every field's maximum`, () => {
    const worst = { v: 1, path: `/${"p".repeat(199)}`, ref: "r".repeat(64), appEnv: "production", deviceClass: "ipad_l" } as const;
    const ctx = buildContactContext(worst);
    assert.ok(Buffer.byteLength(JSON.stringify(ctx)) <= CONTACT_CONTEXT_MAX_BYTES);
    assert.deepEqual(parseContactContext(ctx), ctx);
    assert.equal(parseContactContext({ v: 1 }), null);
  });
});
