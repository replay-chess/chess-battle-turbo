// The Phase 11 switches in the flag registry (phase-11 plan §7.10; interface check R0.1): documented, never on by
// default anywhere, and each names the env variable or Edge Config key that really switches it (not PostHog).
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultFlags, FLAG_REGISTRIES, flagFromMe } from "./index";
import { P11_FLAGS, P11_SWITCH_SOURCES } from "./p11";

test("P11 switches: public-v3, consent, pwa-v3, auth-v3, all false in every env", () => {
  assert.deepEqual(Object.keys(P11_FLAGS).sort(), ["auth-v3", "consent", "public-v3", "pwa-v3"]);
  assert.equal(FLAG_REGISTRIES.p11, P11_FLAGS);
  for (const env of ["dev", "test", "production", "local"] as const) {
    const values = defaultFlags(env);
    for (const key of Object.keys(P11_FLAGS) as (keyof typeof P11_FLAGS)[]) assert.equal(values[key], false, `${key}.${env}`);
  }
  // A viewer payload without the key (or no viewer) reads off.
  assert.equal(flagFromMe(null, "public-v3", "dev"), false);
  assert.equal(flagFromMe({ flags: {} }, "auth-v3", "local"), false);
});

test("P11 switches: each names its real source (three deploy env names, one Edge Config key)", () => {
  assert.deepEqual(Object.keys(P11_SWITCH_SOURCES).sort(), Object.keys(P11_FLAGS).sort());
  assert.deepEqual(P11_SWITCH_SOURCES["public-v3"], { kind: "deploy", env: "NEXT_PUBLIC_PUBLIC_V3" });
  assert.deepEqual(P11_SWITCH_SOURCES.consent, { kind: "deploy", env: "NEXT_PUBLIC_CONSENT_BAR" });
  assert.deepEqual(P11_SWITCH_SOURCES["pwa-v3"], { kind: "deploy", env: "NEXT_PUBLIC_PWA_V3" });
  assert.deepEqual(P11_SWITCH_SOURCES["auth-v3"], { kind: "ops", edgeConfig: "flags.auth_custom_flows" });
});
