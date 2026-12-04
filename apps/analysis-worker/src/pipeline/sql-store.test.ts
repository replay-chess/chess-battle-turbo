// The ANALYZE_GAME load reads games."endMethod" (2026-12-03 staging, old m10): a clean game the member lost names how it
// ended (resignation, flag, abandonment) instead of "the result came from elsewhere".
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStatement, toLoadedGame } from "./sql-store";

test("the load statement selects the end method, and toLoadedGame keeps it", () => {
  const st = loadStatement("1", "2");
  assert.ok(st.text.includes('g."endMethod"::text AS "endMethod"'));
  const row = { id: "1", ref: "cgame", status: "COMPLETED", mode: "BOT", startingFen: "x", startPly: 0, moves: "e2e4", plyCount: 1, members: [], endMethod: "RESIGNATION" };
  assert.equal(toLoadedGame(row).endMethod, "RESIGNATION");
  assert.equal(toLoadedGame({ ...row, endMethod: null }).endMethod, null);
});
