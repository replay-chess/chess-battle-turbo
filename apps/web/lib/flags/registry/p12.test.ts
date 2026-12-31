// The Phase 12 flags (phase-12 plan §7.10; build plan rule 3): registered, off by default in every environment, and
// what P10's tournament-row adapter keys on (`isFlagKey("tournaments-v3")`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultFlags, FLAG_REGISTRIES, flagFromMe, isFlagKey } from "./index";
import { P12_FLAGS } from "./p12";

test("P12 flags: tournaments-v3 and admin-v3, false in every env", () => {
  assert.deepEqual(Object.keys(P12_FLAGS).sort(), ["admin-v3", "tournaments-v3"]);
  assert.equal(FLAG_REGISTRIES.p12, P12_FLAGS);
  for (const env of ["dev", "test", "production", "local"] as const) {
    const values = defaultFlags(env);
    assert.equal(values["tournaments-v3"], false, `tournaments-v3.${env}`);
    assert.equal(values["admin-v3"], false, `admin-v3.${env}`);
  }
});

test("P12 flags: registered keys, read from the viewer payload, off without one", () => {
  assert.equal(isFlagKey("tournaments-v3"), true);
  assert.equal(isFlagKey("admin-v3"), true);
  assert.equal(flagFromMe(null, "tournaments-v3", "dev"), false);
  assert.equal(flagFromMe({ flags: { "tournaments-v3": true } }, "tournaments-v3", "production"), true);
  assert.equal(flagFromMe({ flags: { "admin-v3": false } }, "admin-v3", "dev"), false);
});
