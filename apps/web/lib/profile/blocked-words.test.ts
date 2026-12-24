// Blocked words in display names and bios (docs/native, 11-profile-settings-onboarding.md B13): a word rule, so
// ordinary words and other languages pass. The username rule (a substring rule) is covered by username.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BLOCKED_WORDS, containsBlockedText, containsBlockedWord } from "./blocked-words";

describe("containsBlockedText", () => {
  it("refuses a blocked word in any case, accent, ending or inside a compound", () => {
    for (const t of ["Fuck", "you FUCKING donkey", "motherfucker", "what a shitty opening", "Wanker", "f\u00fcck this", "bitch.", "xx-cunt-xx", "KKK", "pornstar"]) {
      assert.equal(containsBlockedText(t), true, t);
    }
  });

  it("leaves ordinary text alone", () => {
    for (const t of [
      "", "Scunthorpe chess club", "Penistone", "I play the Cockburn", "Je suis en retard", "kkkk muito bom", "Dick Van Dyke", "peacock",
      "Shitake is spelled shiitake", "Assess the position", "Grandmaster of analysis", "Матч", "将棋", "Essex", "Document 7",
    ]) {
      assert.equal(containsBlockedText(t), false, t);
    }
  });

  it("the username list is unchanged by the text rule", () => {
    assert.ok(BLOCKED_WORDS.includes("retard"));
    assert.equal(containsBlockedWord("scunthorpe"), true, "a handle is refused by substring");
  });
});
