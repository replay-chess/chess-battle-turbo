// fix-r16 item 1: who may see an arena.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canSeeArena, inviteCodeMatches } from "./access";

const base = { visibility: "invite" as const, inviteCode: "7Q2KX9MD", presentedCode: null, participant: false, host: false, admin: false };

test("a public arena is open to everyone", () => {
  assert.equal(canSeeArena({ ...base, visibility: "public", inviteCode: null }), true);
});

test("an invite-only arena: participants, the host, admins and the current code only", () => {
  assert.equal(canSeeArena(base), false, "anyone else: no");
  assert.equal(canSeeArena({ ...base, participant: true }), true);
  assert.equal(canSeeArena({ ...base, host: true }), true);
  assert.equal(canSeeArena({ ...base, admin: true }), true);
  assert.equal(canSeeArena({ ...base, presentedCode: "7q2k-x9md" }), true, "the code as pasted (case, dash)");
  assert.equal(canSeeArena({ ...base, presentedCode: "7Q2KX9ME" }), false, "a wrong or rotated code");
  assert.equal(canSeeArena({ ...base, presentedCode: "" }), false);
  assert.equal(canSeeArena({ ...base, inviteCode: null, presentedCode: "7Q2KX9MD" }), false, "no code on the row: only members of it");
  assert.equal(inviteCodeMatches("7Q2KX9MD", "not a code!"), false);
});
