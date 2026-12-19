// fix-r13 item 4e (staging 6707e9a3: the legacy tournament page's tab read the generic site title).
import assert from "node:assert/strict";
import { test } from "node:test";
import { legacyTournamentTitle } from "./title";

test("the legacy room is titled by its tournament", () => {
  assert.equal(legacyTournamentTitle("Morphy Blitz Arena"), "Morphy Blitz Arena · Tournament");
  assert.equal(legacyTournamentTitle("  "), "Tournament");
  assert.equal(legacyTournamentTitle(null), "Tournament");
});
