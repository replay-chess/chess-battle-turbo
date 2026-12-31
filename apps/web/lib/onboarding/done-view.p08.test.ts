// Onboarding Done's legend CTA with Phase 8 (plan §4 S13 L9, D4-14): `learn-v3` on → the legend practice game.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_LEGEND_SLUG, legendPositionHref } from "./done-view";

test("learn-v3 on: plays Kasparov–Topalov from onboarding", () => {
  assert.equal(FIRST_LEGEND_SLUG, "kasparov-topalov-1999");
  assert.equal(legendPositionHref("cmwloro4r0009slfvjp7x6t6y", { legendPractice: true }), "/play/legend/kasparov-topalov-1999?entry=onboarding");
});

test("learn-v3 off: the legacy position page, as Phase 4 shipped it", () => {
  assert.equal(legendPositionHref("cmwloro4r0009slfvjp7x6t6y"), "/position/cmwloro4r0009slfvjp7x6t6y");
  assert.equal(legendPositionHref("cmwloro4r0009slfvjp7x6t6y", { legendPractice: false }), "/position/cmwloro4r0009slfvjp7x6t6y");
});

test("no seeded position: the CTA stays hidden either way", () => {
  assert.equal(legendPositionHref(null, { legendPractice: true }), null);
  assert.equal(legendPositionHref(null), null);
});
