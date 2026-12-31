// Launch events (phase-13 plan §10.1): the shape, strictness, bounds and PII rules of `system_legacy_migrated`, and its
// place in the registry (a client event, so consent-gated).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EVENTS, isConsentExempt, parseEvent } from "../index";
import { FORBIDDEN_PROPERTY_NAMES, findPii } from "../pii";
import { LEGACY_CACHE_COUNT_MAX, LEGACY_KEY_COUNT_MAX, launchClientEvents, launchEvents } from "./launch";

const SAMPLE = { had_legacy_sw: true, legacy_caches_deleted_count: 18, legacy_keys_deleted_count: 2 };

describe("launch events", () => {
  const schema = launchClientEvents.system_legacy_migrated;

  it("system_legacy_migrated accepts its documented shapes", () => {
    for (const s of [SAMPLE, { had_legacy_sw: false, legacy_caches_deleted_count: 0, legacy_keys_deleted_count: 1 }]) {
      assert.equal(schema.safeParse(s).success, true, JSON.stringify(s));
    }
  });

  it("rejects extra keys, missing keys and out-of-range counts", () => {
    assert.equal(schema.safeParse({ ...SAMPLE, extra: 1 }).success, false);
    assert.equal(schema.safeParse({ had_legacy_sw: true, legacy_caches_deleted_count: 3 }).success, false);
    assert.equal(schema.safeParse({ ...SAMPLE, legacy_caches_deleted_count: LEGACY_CACHE_COUNT_MAX + 1 }).success, false);
    assert.equal(schema.safeParse({ ...SAMPLE, legacy_keys_deleted_count: LEGACY_KEY_COUNT_MAX + 1 }).success, false);
    assert.equal(schema.safeParse({ ...SAMPLE, legacy_keys_deleted_count: 1.5 }).success, false);
    assert.equal(schema.safeParse({ ...SAMPLE, had_legacy_sw: "yes" }).success, false);
  });

  it("is registered, parses through the registry, carries no PII and no forbidden property names", () => {
    assert.ok(Object.hasOwn(EVENTS, "system_legacy_migrated"));
    assert.deepEqual(parseEvent("system_legacy_migrated", { ...SAMPLE, app_env: "production" }), { ok: true });
    assert.deepEqual(findPii(SAMPLE), []);
    for (const key of Object.keys(schema.shape)) assert.ok(!(FORBIDDEN_PROPERTY_NAMES as readonly string[]).includes(key), key);
  });

  it("is a client event: consent-gated, never exempt", () => {
    for (const name of Object.keys(launchEvents)) assert.equal(isConsentExempt(name), false, name);
  });
});
