// The coach draft in sessionStorage (phase-07 plan §4.2.4 "Draft"): keys per game and for the general thread, the
// 500-character cap, removal of a blank draft, and every storage failure swallowed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import { draftKey, readDraft, sessionDraftStorage, writeDraft, type DraftStorage } from "./useCoachDraft";

function memory(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const throwing: DraftStorage = {
  getItem: () => {
    throw new DOMException("blocked", "SecurityError");
  },
  setItem: () => {
    throw new DOMException("full", "QuotaExceededError");
  },
  removeItem: () => {
    throw new DOMException("blocked", "SecurityError");
  },
};

describe("draftKey", () => {
  it("one key per game, one for the general thread", () => {
    assert.equal(draftKey("game", "cm7abc"), "rc:coach-draft:cm7abc");
    assert.equal(draftKey("general", null), "rc:coach-draft:general");
    assert.equal(draftKey("general", "cm7abc"), "rc:coach-draft:general", "the general thread never uses a game key");
    assert.equal(draftKey("game", undefined), "rc:coach-draft:general");
  });
});

describe("readDraft / writeDraft", () => {
  it("round-trips, and a blank draft removes the key (cleared on send)", () => {
    const s = memory();
    const key = draftKey("game", "cm7abc");
    assert.equal(writeDraft(s, key, "What if Nd5?"), true);
    assert.equal(readDraft(s, key), "What if Nd5?");
    assert.equal(writeDraft(s, key, "   "), true);
    assert.equal(s.data.has(key), false);
    assert.equal(readDraft(s, key), "");
  });

  it("caps at 500 characters both ways", () => {
    const s = memory();
    const long = "x".repeat(COACH_QUESTION_MAX_CHARS + 40);
    writeDraft(s, "k", long);
    assert.equal(s.data.get("k")?.length, COACH_QUESTION_MAX_CHARS);
    s.data.set("k", long);
    assert.equal(readDraft(s, "k").length, COACH_QUESTION_MAX_CHARS);
  });

  it("a blocked or full storage loses the draft, never throws", () => {
    assert.equal(readDraft(throwing, "k"), "");
    assert.equal(writeDraft(throwing, "k", "text"), false);
    assert.equal(writeDraft(throwing, "k", ""), false);
    assert.equal(readDraft(null, "k"), "");
    assert.equal(writeDraft(null, "k", "text"), false);
  });

  it("without a window there is no storage", () => {
    assert.equal(sessionDraftStorage(), null);
  });
});
