import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hiddenPauseTracker } from "./hidden-pause";

describe("hiddenPauseTracker (§8.5 'Paused while this tab was hidden')", () => {
  it("hidden while playing, then visible: the notice once", () => {
    let n = 0;
    const t = hiddenPauseTracker(() => (n += 1));
    t.visibility("hidden", true);
    t.visibility("visible", true);
    t.visibility("visible", true);
    assert.equal(n, 1);
  });
  it("nothing when the tab was hidden during the study or after the end", () => {
    let n = 0;
    const t = hiddenPauseTracker(() => (n += 1));
    t.visibility("hidden", false);
    t.visibility("visible", false);
    t.visibility("hidden", true);
    t.visibility("visible", false); // the game ended while hidden (flag, resign elsewhere): no paused clock to explain
    assert.equal(n, 0);
  });
  it("every hide-and-return while playing tells the member again", () => {
    let n = 0;
    const t = hiddenPauseTracker(() => (n += 1));
    for (let i = 0; i < 3; i++) {
      t.visibility("hidden", true);
      t.visibility("visible", true);
    }
    assert.equal(n, 3);
  });
});
