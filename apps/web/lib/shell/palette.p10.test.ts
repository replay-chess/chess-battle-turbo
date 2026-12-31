// ⌘K with `account-v3` (phase-10 plan §3.1, INTEGRATE-1 applied WP0-CONTRACTS' shell patch): Profile goes to
// `/@{username}` (or `/profile` while the shell has no username) and Membership to `/settings/membership`; with the flag
// off both rows keep their Phase 1 targets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPaletteRows } from "./palette";

const hrefs = (rows: ReturnType<typeof buildPaletteRows>) => Object.fromEntries(rows.map((r) => [r.id, r.href]));
const ME = { referenceId: "ck1profileref0000000000000" };

test("flag off: Profile and Membership keep the /profile/{ref} targets", () => {
  const h = hrefs(buildPaletteRows({ me: ME, isAdmin: false, theme: "light", flags: {} }));
  assert.equal(h.profile, `/profile/${ME.referenceId}`);
  assert.equal(h.membership, `/profile/${ME.referenceId}#membership`);
});

test("account-v3 on: Membership is /settings/membership, Profile /@{username}", () => {
  const flags = { "account-v3": true };
  const h = hrefs(buildPaletteRows({ me: { ...ME, username: "martin_k" }, isAdmin: false, theme: "light", flags }));
  assert.equal(h.membership, "/settings/membership");
  assert.equal(h.profile, "/@martin_k");
});

test("account-v3 on without a username: Profile falls back to /profile (its page redirects to /@{me})", () => {
  const h = hrefs(buildPaletteRows({ me: ME, isAdmin: false, theme: "light", flags: { "account-v3": true } }));
  assert.equal(h.profile, "/profile");
});

test("demo rows stay anchors whatever the flag", () => {
  const h = hrefs(buildPaletteRows({ me: ME, isAdmin: false, theme: "light", demo: true, flags: { "account-v3": true } }));
  assert.equal(h.membership, "#membership");
});
