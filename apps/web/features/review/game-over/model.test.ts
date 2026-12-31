// The game-over review slots as data (phase-03 plan §4.7, §5.8; P3-D29; V3GameOverLegend / V3Game over_* copy):
// every analysis state → primary, accuracy line, coach line and legend block; the seed never regresses the cache.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { compareWithLegend } from "@repo/chess-analysis/legend/compare";
import { legendSummary, summaryLine } from "@repo/chess-analysis/legend/summary";
import { legendSummaryFixture, OPERA, reviewStatusFixture } from "@repo/contracts/http/fixtures/review";
import type { ReviewStatusDTO } from "@repo/contracts/http/review";
import { ANALYSIS_MIN_PLIES } from "@repo/contracts/internal/jobs";
import { qk } from "@/lib/api/keys";
import { analysisEventFixtures } from "@repo/contracts/socket/fixtures/analysis";
import { statusOnEvent } from "@/lib/realtime/handlers/analysis";
import {
  ENDED_REVIEW_COPY,
  GAME_OVER_COPY,
  GAME_OVER_MIN_PLIES,
  accuracyHeadline,
  coachLineVerified,
  coachTextPending,
  endedReviewLink,
  gameOverModel,
  gradedPct,
  legendLine,
  moveNumberOf,
  playedPlies,
  replayLink,
  statusFromSeed,
  primaryLabel,
} from "./model";
import { seedReviewStatus, seedReviewStatusFromComplete } from "./seed";

const status = (patch: { analysis?: Partial<ReviewStatusDTO["analysis"]>; review?: Partial<ReviewStatusDTO["review"]>; comparison?: ReviewStatusDTO["comparison"] }): ReviewStatusDTO => {
  const base = reviewStatusFixture("queued");
  return {
    ...base,
    analysis: { ...base.analysis, ...patch.analysis },
    review: { ...base.review, ...patch.review },
    comparison: patch.comparison === undefined ? base.comparison : patch.comparison,
  };
};

describe("gameOverModel", () => {
  it("queued: disabled Analysing · 0% and the queue line under the bar", () => {
    const m = gameOverModel({ status: status({ analysis: { status: "queued", etaSec: 20, gradedPlies: 0, totalPlies: 40 } }), plies: 40, fresh: true });
    assert.deepEqual(m.primary, { kind: "analysing", pct: 0 });
    assert.deepEqual(m.accuracy, { kind: "analysing", label: "Waiting for the engine · about 20 s", pct: 0 });
    assert.equal(m.coachLine, null);
    assert.equal(GAME_OVER_COPY.analysing(0), "Analysing · 0%");
  });

  // regression: game-over-plies-as-moves (FIX-2, review round 2): the line printed plies ("move 39 of 61"); plan 4.1
  // counts moves, ceil(gradedPlies/2) of ceil(totalPlies/2), as the review screen does.
  it("running: the percentage of graded plies (never 100 before done) and the move line in moves", () => {
    const m = gameOverModel({ status: status({ analysis: { status: "running", gradedPlies: 39, totalPlies: 61 } }), plies: 61, fresh: true });
    assert.deepEqual(m.primary, { kind: "analysing", pct: 63 });
    assert.deepEqual(m.accuracy, { kind: "analysing", label: "Analysing · move 20 of 31", pct: 63 });
    const short = gameOverModel({ status: status({ analysis: { status: "running", gradedPlies: 5, totalPlies: 8 } }), plies: 8, fresh: true });
    assert.deepEqual(short.accuracy, { kind: "analysing", label: "Analysing · move 3 of 4", pct: 62 }, "a 4-move game never shows move 5 of 8");
    assert.equal(GAME_OVER_COPY.analysing(64), "Analysing · 64%");
    assert.equal(gradedPct(61, 61), 99);
    assert.equal(gradedPct(0, 0), 0);
  });

  it("done: See What the Coach Thinks, the final accuracy headline and the coach line (≤ 160 chars)", () => {
    const line = "The game turned on move 19, when Qd2 missed Rxf5.";
    const m = gameOverModel({
      status: status({ analysis: { status: "done" }, review: { ready: true, accuracy: 91, momentsCount: 1, isClean: false, coachLine: line } }),
      plies: 34,
      fresh: false,
    });
    assert.deepEqual(m.primary, { kind: "coach" });
    assert.deepEqual(m.accuracy, { kind: "done", label: "Accuracy 91 · 1 moment to learn from" });
    assert.equal(m.coachLine, line);
    assert.equal(GAME_OVER_COPY.coachCta, "See What the Coach Thinks");
    // N9 (2026-12-03 staging): no coach promise while the AI coach is off.
    assert.equal(primaryLabel("coach", true), "See What the Coach Thinks");
    assert.equal(primaryLabel("coach", false), "See Your Review");
    assert.equal(primaryLabel("open", true), "Open Review");
    const long = gameOverModel({ status: status({ analysis: { status: "done" }, review: { coachLine: "x".repeat(200) } }), plies: 34, fresh: false });
    assert.equal(long.coachLine?.length, 160);
  });

  it("the accuracy headline: plural moments, a clean game, no accuracy", () => {
    assert.equal(accuracyHeadline(85, 3, false), "Accuracy 85 · 3 moments to learn from");
    assert.equal(accuracyHeadline(97, 0, true), "Accuracy 97 · Clean game");
    assert.equal(accuracyHeadline(null, 2, false), "2 moments to learn from");
    assert.equal(accuracyHeadline(null, 0, false), "Clean game");
  });

  it("failed: Review paused · retrying (or terminal) and Open Review", () => {
    const retry = gameOverModel({ status: status({ analysis: { status: "failed", retryable: true } }), plies: 40, fresh: true });
    assert.deepEqual(retry.primary, { kind: "open" });
    assert.deepEqual(retry.accuracy, { kind: "paused", label: "Review paused · retrying" });
    const terminal = gameOverModel({ status: status({ analysis: { status: "failed", retryable: false } }), plies: 40, fresh: true });
    assert.deepEqual(terminal.accuracy, { kind: "paused", label: "Review paused" });
  });

  it("skipped: nothing; a short game with no status yet: nothing", () => {
    const skipped = gameOverModel({ status: status({ analysis: { status: "skipped" } }), plies: 4, fresh: true });
    assert.deepEqual([skipped.primary, skipped.accuracy, skipped.coachLine], [null, null, null]);
    const short = gameOverModel({ status: undefined, plies: GAME_OVER_MIN_PLIES - 1, fresh: true });
    assert.deepEqual([short.primary, short.accuracy], [null, null]);
  });

  it("none: a fresh finish reads as analysing 0 %; an old unanalysed game offers Open Review", () => {
    const fresh = gameOverModel({ status: undefined, plies: 30, fresh: true });
    assert.deepEqual(fresh.primary, { kind: "analysing", pct: 0 });
    assert.equal(fresh.status, "none");
    const old = gameOverModel({ status: status({ analysis: { status: "none" } }), plies: 30, fresh: false });
    assert.deepEqual(old.primary, { kind: "open" });
    assert.equal(old.accuracy, null);
  });

  it("the legend block shows whatever the analysis state", () => {
    const c = legendSummaryFixture("diverged");
    for (const s of ["queued", "running", "done", "failed", "skipped"] as const) {
      assert.equal(gameOverModel({ status: status({ analysis: { status: s }, comparison: c }), plies: 30, fresh: true }).legend, c, s);
    }
  });

  it("GAME_OVER_MIN_PLIES equals the contract's ANALYSIS_MIN_PLIES", () => {
    assert.equal(GAME_OVER_MIN_PLIES, ANALYSIS_MIN_PLIES);
  });
});

describe("the over_legend copy", () => {
  it("user left the path: the board's sentence, gender-neutral, with the Replay link from the split move", () => {
    const c = legendSummaryFixture("diverged");
    const line = legendLine(c);
    assert.equal(line.kind, "diverged");
    if (line.kind !== "diverged") return;
    const text = `${line.lead}${line.matched}${line.middle}${line.yours}${line.between}${line.theirs}${line.end}`;
    const d = c.divergence!;
    assert.equal(
      text,
      `You matched ${c.legendName} for ${c.matched} of ${c.compared} moves, then left ${c.legendName}’s path with ` +
        `${d.moveLabel}${d.userSan} (${c.legendName} played ${d.moveLabel}${d.legendSan}).`,
    );
    const replay = replayLink(c)!;
    assert.equal(replay.href, c.replayHref);
    assert.equal(replay.label, `Replay from Move ${moveNumberOf(d.moveLabel)}`);
    assert.equal(replay.ply, d.ply);
    assert.equal(GAME_OVER_COPY.compareWith("Morphy"), "Compare with Morphy");
  });

  it("followed to the end: one line and no Replay link; the opponent left: the original game's move", () => {
    const followed = legendSummaryFixture("followed");
    assert.deepEqual(legendLine(followed), { kind: "followed", text: "You followed Morphy to the end." });
    assert.equal(replayLink(followed), null);
    const opp = legendLine(legendSummaryFixture("opponent_left"));
    assert.equal(opp.kind, "diverged");
    if (opp.kind === "diverged") {
      assert.equal(opp.middle, " moves before the game left Kasparov’s path on ");
      assert.equal(opp.yours, "25…Kb6");
      assert.equal(opp.theirs, "25…Kxd4");
    }
  });

  it("regression staging-legend-0-of-0: the opponent leaves the legend's line before the member's first move", () => {
    // A game started from the Opera position (White to move at 10.) with the member on Black: the opponent's first
    // move is not the legend's, so no move of the member's was compared. The card said "You matched Isouard for 0 of
    // 0 moves before the game left Isouard's path on 10.Bxb5"; there is nothing to count.
    const facts = compareWithLegend({
      startFen: OPERA.startFen,
      startPly: 18,
      moves: ["c4b5", "c6b5", "c3b5"],
      member: "b",
      legendUci: OPERA.legendUci.split(" "),
      historicalName: "Isouard",
      legendResult: "white_won",
      legendTotalMoves: 17,
    });
    assert.deepEqual([facts.matchedPlies, facts.comparedPlies, facts.divergencePly, facts.divergenceBy], [0, 0, 0, "opponent"]);
    const c = { ...legendSummary({ startFen: OPERA.startFen, facts }, "cref", "draw"), status: "ready" as const, compareHref: "/review/cref/legend" };
    const line = legendLine(c);
    assert.equal(line.kind, "diverged");
    if (line.kind !== "diverged") return;
    assert.equal(line.matched, null, "no count is shown");
    const text = `${line.lead}${line.matched ?? ""}${line.middle}${line.yours}${line.between}${line.theirs}${line.end}`;
    assert.equal(text, "The game left Isouard’s path on 10.Bxb5 before your first move (the original game went 10.Nxb5).");
    assert.doesNotMatch(text, /0 of 0/);
    assert.equal(replayLink(c), null, "the member never left the path, so no Replay link");
    // The compare page's summary line says the same, without the count.
    assert.equal(summaryLine(facts), "The game left Isouard’s path on 10.Bxb5 before your first move.");
  });

  it("moveNumberOf reads 12. and 25…", () => {
    assert.equal(moveNumberOf("12."), 12);
    assert.equal(moveNumberOf("25…"), 25);
    assert.equal(moveNumberOf("?"), 1);
  });
});

describe("seeding qk.review.status", () => {
  it("a seed fills an empty cache or a `none`; it never overwrites a real state", () => {
    const seeded = statusFromSeed(undefined, { status: "queued", etaSec: 19 }, 40)!;
    assert.equal(seeded.analysis.status, "queued");
    assert.equal(seeded.analysis.etaSec, 19);
    assert.equal(seeded.analysis.totalPlies, 40);
    assert.equal(seeded.comparison, null);
    assert.equal(seeded.bank, null);
    const none = status({ analysis: { status: "none", totalPlies: 40 } });
    assert.equal(statusFromSeed(none, { status: "skipped" }, 4)!.analysis.status, "skipped");
    assert.equal(statusFromSeed(none, { status: "queued" }, 0)!.analysis.totalPlies, 40, "the known total is kept");
    const running = status({ analysis: { status: "running", gradedPlies: 10 } });
    assert.equal(statusFromSeed(running, { status: "queued", etaSec: 30 }, 40), null, "an event or A2 answer came first");
  });

  it("a seed's legend block fills a missing one, even when the state is newer", () => {
    const c = legendSummaryFixture("diverged");
    const running = status({ analysis: { status: "running" }, comparison: null });
    assert.equal(statusFromSeed(running, { status: "queued", comparison: c }, 40)!.comparison, c);
    assert.equal(statusFromSeed(status({ analysis: { status: "running" }, comparison: c }), { status: "queued", comparison: null }, 40), null);
  });

  it("seedReviewStatus / seedReviewStatusFromComplete write the query cache", () => {
    const qc = new QueryClient();
    seedReviewStatus(qc, "cref", { status: "queued", etaSec: 12 }, 30);
    assert.equal(qc.getQueryData<ReviewStatusDTO>(qk.review.status("cref"))?.analysis.status, "queued");
    seedReviewStatusFromComplete(qc, "cbot", { analysis: { status: "queued", etaSec: 20 }, comparison: legendSummaryFixture("diverged") }, 34);
    const bot = qc.getQueryData<ReviewStatusDTO>(qk.review.status("cbot"))!;
    assert.equal(bot.analysis.etaSec, 20);
    assert.equal(bot.analysis.totalPlies, 34, "the game's length from the request, so the card's percentage is right at once");
    assert.equal(bot.comparison?.legendName, "Morphy");
    // A pre-P3 replay (`none`, no block) over an existing state changes nothing.
    seedReviewStatusFromComplete(qc, "cref", { analysis: { status: "none", etaSec: null }, comparison: null }, 30);
    assert.equal(qc.getQueryData<ReviewStatusDTO>(qk.review.status("cref"))?.analysis.status, "queued");
  });
});

describe("game-over coach line: the template, then the verified LLM line (phase-07 T11, D25 a)", () => {
  it("analysis:done builds a status without coachLineVerified (template, no tag); the A2 read after review:text_ready carries it", () => {
    const running = reviewStatusFixture("running");
    const done = statusOnEvent(running, "analysis:done", analysisEventFixtures()["analysis:done"]);
    assert.equal(done.analysis.status, "done");
    assert.ok(done.review.coachLine, "the template line shows once the analysis is done");
    assert.equal(coachLineVerified(done), false, "the socket-built status never shows VERIFIED");
    assert.equal(coachTextPending(done), true, "the card keeps listening and runs the +8 s / +20 s A2 reads");
    // The A2 read that review:text_ready (or a fallback read) triggers: the verified LLM line.
    const llm: ReviewStatusDTO = { ...done, review: { ...done.review, coachLine: "Nh4 let Qh4 in.", coachLineVerified: true } };
    assert.equal(coachLineVerified(llm), true);
    assert.equal(coachTextPending(llm), false, "verified: no more fallback reads");
    assert.equal(gameOverModel({ status: llm, plies: 82, fresh: true }).coachLine, "Nh4 let Qh4 in.");
  });

  it("never VERIFIED or pending without a line, before the analysis is done, or for a template the worker fell back to", () => {
    assert.equal(coachLineVerified(undefined), false);
    assert.equal(coachTextPending(undefined), false);
    const running = reviewStatusFixture("running");
    assert.equal(coachTextPending(running), false);
    assert.equal(coachLineVerified({ ...running, review: { ...running.review, coachLine: "x", coachLineVerified: true } }), false, "not ready");
    const done = statusOnEvent(running, "analysis:done", analysisEventFixtures()["analysis:done"]);
    assert.equal(coachLineVerified({ ...done, review: { ...done.review, coachLineVerified: false } }), false, "the worker's fallback (v:false)");
    assert.equal(coachTextPending({ ...done, review: { ...done.review, coachLine: null } }), false);
  });
});

// fix-r3 (staging 2026-12-04 minor 3): a legend game started at move 47 (ply 93) and resigned at once is too short.
describe("playedPlies: the card counts the plies played, not the absolute ply", () => {
  it("a legend game resigned before any move is too short at once (no Analysing 0 %)", () => {
    const plies = playedPlies(93, 93);
    assert.equal(plies, 0);
    const m = gameOverModel({ status: undefined, plies, fresh: true });
    assert.equal(m.primary, null);
    assert.equal(m.accuracy, null);
  });
  it("a game from the start counts every ply; a bad start ply never makes it negative", () => {
    assert.equal(playedPlies(40, 0), 40);
    assert.equal(playedPlies(19, 18), 1);
    assert.equal(playedPlies(3, 9), 0);
  });
});

// fix-r3 (staging 2026-12-04 minor 6): the reopened finished game's link, by the review that exists.
describe("endedReviewLink", () => {
  it("analysed: the review CTA (coach on / off)", () => {
    const done = status({ analysis: { status: "done", gradedPlies: 40, totalPlies: 40 } });
    assert.deepEqual(endedReviewLink(done, 40, true), { kind: "analysed", label: GAME_OVER_COPY.coachCta });
    assert.deepEqual(endedReviewLink(done, 40, false), { kind: "analysed", label: GAME_OVER_COPY.reviewCta });
  });
  it("analysing: Open Review with the progress", () => {
    assert.deepEqual(endedReviewLink(status({ analysis: { status: "queued" } }), 40, true), { kind: "analysing", label: ENDED_REVIEW_COPY.analysing(0), pct: 0 });
    const running = status({ analysis: { status: "running", gradedPlies: 20, totalPlies: 40 } });
    assert.deepEqual(endedReviewLink(running, 40, true), { kind: "analysing", label: "Open Review · analysing 50%", pct: 50 });
  });
  it("too short: from the plies at once, or A2's skipped", () => {
    assert.equal(endedReviewLink(undefined, GAME_OVER_MIN_PLIES - 1, true).kind, "too_short");
    assert.equal(endedReviewLink(status({ analysis: { status: "skipped" } }), 40, true).kind, "too_short");
    assert.equal(endedReviewLink(undefined, 2, true).label, "Too short to review.");
  });
  it("never analysed, failed or not known yet: Open Review", () => {
    assert.deepEqual(endedReviewLink(undefined, 40, true), { kind: "open", label: "Open Review" });
    assert.equal(endedReviewLink(status({ analysis: { status: "none" } }), 40, true).kind, "open");
    assert.equal(endedReviewLink(status({ analysis: { status: "failed" } }), 40, true).kind, "open");
  });
});
