// FIX-C round 6 (run 4: the review of a game won by the opponent's abandonment never said how it ended): a summary
// that does not say how the game ended gets the member's ending sentence, when it verifies and there is room.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { endingSentence } from "@repo/chess-analysis/text/ending";
import { coachInputOf, scopesOf, templatePatch, templateText, toLoaded, withEnding } from "./review-text";

const row = JSON.parse(readFileSync(new URL("../testing/live-review-game.json", import.meta.url), "utf8"));
const loaded = toLoaded(row);
const input = coachInputOf(loaded, "w");
const scopes = scopesOf(input);

describe("withEnding (FIX-C round 6)", () => {
  it("adds the member's ending to a summary that does not say how the game ended", () => {
    const plan = templatePatch(templateText(loaded, "w"), "FALLBACK");
    const summary = (plan.patch as { summary: { t: string; v: boolean }[] }).summary;
    summary.splice(2);
    const ending = endingSentence(input.endMethod, input.result)!;
    assert.equal(ending, "You resigned.");
    withEnding(plan, ending, scopes);
    assert.deepEqual(summary.at(-1), { t: "You resigned.", v: true });
  });
  it("leaves a summary that already says how it ended", () => {
    const plan = templatePatch(templateText(loaded, "w"), "FALLBACK");
    const summary = (plan.patch as { summary: { t: string; v: boolean }[] }).summary;
    summary.splice(0, summary.length, { t: "The game ended when you resigned.", v: true });
    withEnding(plan, "You resigned.", scopes);
    assert.equal(summary.length, 1);
  });
});
