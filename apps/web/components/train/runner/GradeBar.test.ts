// fix-r13 item 4c: a grade button's interval is never shown without its number.
import assert from "node:assert/strict";
import { test } from "node:test";
import { intervalLabel } from "@repo/chess-training/labels";
import { hasInterval } from "./GradeBar";

test("an interval is shown only with its number", () => {
  for (const d of [0.001, 0.02, 0.5, 1, 5, 20, 90]) assert.ok(hasInterval(intervalLabel(d)), intervalLabel(d));
  assert.equal(hasInterval("days"), false);
  assert.equal(hasInterval(""), false);
  assert.equal(hasInterval(undefined), false);
});
