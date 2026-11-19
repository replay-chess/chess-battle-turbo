// Coach entry-point URLs (phase-07 plan D11, §4.4-§4.7): one shape for every lights-up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import {
  COACH_Q_MAX,
  coachGamePath,
  coachGeneralPath,
  coachTarget,
  explainWorthy,
  paletteAskPath,
  plyParam,
  reviewRefOf,
  setCoachTarget,
} from "./links";

const REF = "cm3k9x2p10007slzpqa8hd4fe";

test("game links: ply, explain, q and from, in that order; no params → the bare route", () => {
  assert.equal(coachGamePath(REF), `/review/${REF}/coach`);
  assert.equal(coachGamePath(REF, { ply: 34, explain: true, from: "moment" }), `/review/${REF}/coach?ply=34&explain=1&from=moment`);
  assert.equal(coachGamePath(REF, { ply: -1, from: "shortcut" }), `/review/${REF}/coach?ply=0&from=shortcut`, "the start position asks about move 1");
  assert.equal(coachGamePath(REF, { ply: null, from: "complete" }), `/review/${REF}/coach?from=complete`, "no ply → the first key moment");
  assert.equal(coachGamePath(REF, { q: "  Why Bg3?  ", from: "palette" }), `/review/${REF}/coach?q=Why+Bg3%3F&from=palette`);
  assert.equal(coachGamePath("a/b"), "/review/a%2Fb/coach");
});

test("general links and the question cap (the contract's limit)", () => {
  assert.equal(coachGeneralPath(), "/coach");
  assert.equal(coachGeneralPath({ q: "Why did I lose my last game?", from: "palette" }), "/coach?q=Why+did+I+lose+my+last+game%3F&from=palette");
  assert.equal(coachGeneralPath({ q: "   " }), "/coach", "a blank question is no question");
  assert.equal(COACH_Q_MAX, COACH_QUESTION_MAX_CHARS);
  const long = coachGeneralPath({ q: "x".repeat(800) });
  assert.equal(new URL(long, "http://x").searchParams.get("q")?.length, COACH_Q_MAX);
});

test("explain opens for inaccuracy or worse only", () => {
  for (const j of ["inaccuracy", "mistake", "miss", "blunder"]) assert.equal(explainWorthy(j), true, j);
  for (const j of ["brilliant", "great", "best", "excellent", "good", "book", "forced", "interesting", null, undefined]) {
    assert.equal(explainWorthy(j), false, String(j));
  }
});

test("reviewRefOf reads /review/<ref> and its sub-pages only", () => {
  assert.equal(reviewRefOf(`/review/${REF}`), REF);
  assert.equal(reviewRefOf(`/review/${REF}/legend`), REF);
  assert.equal(reviewRefOf(`/review/${REF}/coach`), REF);
  assert.equal(reviewRefOf("/reviews"), null);
  assert.equal(reviewRefOf("/review"), null);
  assert.equal(reviewRefOf("/coach"), null);
  assert.equal(reviewRefOf(null), null);
  assert.equal(reviewRefOf("/review/%E0%A4%A"), null, "a malformed escape is no game");
});

test("plyParam accepts small non-negative integers only", () => {
  assert.equal(plyParam("?ply=12&tab=moves"), 12);
  assert.equal(plyParam("ply=0"), 0);
  assert.equal(plyParam("?ply=-1"), null);
  assert.equal(plyParam("?ply=1e3"), null);
  assert.equal(plyParam("?m=2"), null);
  assert.equal(plyParam(""), null);
});

test("palette Ask: the review's published ply wins, then ?ply=, then the general thread", () => {
  const clear = setCoachTarget({ gameRef: REF, ply: 37, explain: true });
  assert.deepEqual(coachTarget(), { gameRef: REF, ply: 37, explain: true });
  assert.equal(paletteAskPath({ pathname: `/review/${REF}`, search: "?m=2", q: "Why?" }), `/review/${REF}/coach?ply=37&explain=1&q=Why%3F&from=palette`);
  assert.equal(
    paletteAskPath({ pathname: "/review/other", search: "?ply=4", q: "Why?" }),
    "/review/other/coach?ply=4&q=Why%3F&from=palette",
    "a target of another game is ignored",
  );
  clear();
  assert.equal(coachTarget(), null);
  assert.equal(paletteAskPath({ pathname: `/review/${REF}/legend`, search: "", q: "Plan?" }), `/review/${REF}/coach?q=Plan%3F&from=palette`);
  assert.equal(paletteAskPath({ pathname: "/home", search: "?ply=3", q: "Plan?" }), "/coach?q=Plan%3F&from=palette");
});

test("a stale clear never removes a newer target", () => {
  const clearA = setCoachTarget({ gameRef: "a", ply: 1, explain: false });
  setCoachTarget({ gameRef: "b", ply: 2, explain: false });
  clearA();
  assert.equal(coachTarget()?.gameRef, "b");
  setCoachTarget(null);
  assert.equal(coachTarget(), null);
});
