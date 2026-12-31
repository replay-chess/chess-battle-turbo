// fix-r7 (staging run 9: New Challenge → Rematch → New Challenge in the first seconds after the end).
import assert from "node:assert/strict";
import { test } from "node:test";
import { STEADY_PRESENCE_MS, steadyValue } from "./useSteadyFlag";

test("a presence flap shorter than the hold never changes what the card shows", () => {
  const H = STEADY_PRESENCE_MS;
  assert.equal(steadyValue(true, false, 1_000, 1_000 + H - 1, H), true, "offline for less than the hold: still Rematch");
  assert.equal(steadyValue(true, false, 1_000, 1_000 + H, H), false, "offline for the whole hold: New Challenge");
  assert.equal(steadyValue(false, true, 0, 10, H), false, "back online a moment: unchanged");
  assert.equal(steadyValue(true, true, 0, 0, H), true);
});
