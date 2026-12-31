// Coach copy (phase-07 plan §4.2.8, §4.8, D25 f): every fair-use number comes from the limits passed in, never a
// literal; the footer labels per state; the limit notes per scope and period; the fallback lines per reason; and
// `fairUseHelp(COACH_LIMITS)` with the help page's id.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { engineLineMoves } from "@repo/chess-analysis/coach/engine-line";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { unverifiedFallbackText } from "@repo/db/seed/p07-personas";
import {
  ABOUT_FAIR_USE,
  burstNote,
  ENGINE_CHECKED_LABEL,
  FAIR_USE_PAUSE_LABEL,
  fairUseHelp,
  fairUseNote,
  fallbackText,
  footerLabel,
  FOOTER_RIGHT_LABEL,
  footerRightLabel,
  leftLabel,
  MEMBERSHIP_ENDED_LABEL,
  pauseFooter,
  shortDate,
} from "./copy";
import { effectiveLimits } from "./limits.server";

describe("footer labels", () => {
  it("state → label", () => {
    assert.equal(footerLabel({ state: "ok", remaining: 25, binding: "day", lowAt: 5 }), ENGINE_CHECKED_LABEL);
    assert.equal(footerLabel({ state: "low", remaining: 5, binding: "day", lowAt: 5 }), "5 LEFT TODAY");
    assert.equal(footerLabel({ state: "low", remaining: 2, binding: "month", lowAt: 5 }), "2 LEFT THIS MONTH");
    assert.equal(footerLabel({ state: "low", remaining: 1, binding: "trial", lowAt: 5 }), "1 LEFT IN TRIAL");
    assert.equal(footerLabel({ state: "reached", remaining: 0, binding: "day", lowAt: 5 }), FAIR_USE_PAUSE_LABEL);
    assert.equal(footerLabel({ state: "ended", remaining: 0, binding: "day", lowAt: 5 }), MEMBERSHIP_ENDED_LABEL);
    assert.equal(leftLabel(-2, "day"), "0 LEFT TODAY");
    assert.equal(FOOTER_RIGHT_LABEL, "Included in your membership");
  });

  it("the right label: membership or trial; none beside MEMBERSHIP ENDED or a fair-use pause", () => {
    assert.equal(footerRightLabel({ paywall: false, paused: false, trial: false }), FOOTER_RIGHT_LABEL);
    assert.equal(footerRightLabel({ paywall: false, paused: false, trial: true }), "Included in your trial");
    assert.equal(footerRightLabel({ paywall: true, paused: false, trial: false }), null);
    assert.equal(footerRightLabel({ paywall: false, paused: true, trial: true }), null);
  });

  it("the paused footer counts down to the reset in the member's zone", () => {
    const now = new Date("2026-11-18T13:18:00Z");
    assert.equal(pauseFooter({ resetsAt: "2026-11-18T18:30:00.000Z", now, timeZone: "Asia/Kolkata" }), "FAIR-USE PAUSE · RESETS 00:00 · IN 5H 12M");
    assert.equal(pauseFooter({ resetsAt: "2026-11-18T13:20:00.000Z", now, timeZone: "UTC" }), "FAIR-USE PAUSE · RESETS 13:20 · IN 2M");
  });

  it("a reset a day or more away (month, cost, trial total) is the date, as the note says", () => {
    const now = new Date("2026-11-18T13:18:00Z");
    assert.equal(pauseFooter({ resetsAt: "2026-11-30T18:30:00.000Z", now, timeZone: "Asia/Kolkata" }), "FAIR-USE PAUSE · RESETS 1 DEC");
    assert.equal(pauseFooter({ resetsAt: "2026-11-19T13:18:00.000Z", now, timeZone: "UTC" }), "FAIR-USE PAUSE · RESETS 19 NOV");
    assert.equal(pauseFooter({ resetsAt: "2026-11-19T13:17:00.000Z", now, timeZone: "UTC" }), "FAIR-USE PAUSE · RESETS 13:17 · IN 23H 59M");
    // The trial total does not reset: full fair use starts with the membership (the note's date), never a bare clock time.
    assert.equal(
      pauseFooter({ resetsAt: "2026-11-19T13:17:00.000Z", now, timeZone: "UTC", scope: "trial", period: "trial" }),
      "FAIR-USE PAUSE · MEMBERSHIP STARTS 19 NOV",
    );
    assert.equal(pauseFooter({ resetsAt: "2026-11-19T13:17:00.000Z", now, timeZone: "UTC", scope: "cost", period: "trial" }), "FAIR-USE PAUSE · MEMBERSHIP STARTS 19 NOV");
    assert.equal(pauseFooter({ resetsAt: "2026-11-19T00:00:00.000Z", now, timeZone: "UTC", scope: "day", period: "trial" }), "FAIR-USE PAUSE · RESETS 00:00 · IN 10H 42M");
  });
});

describe("limit notes", () => {
  const L = effectiveLimits({});
  it("member day, month and cost", () => {
    assert.equal(
      fairUseNote({ scope: "day", period: "month", resetsAt: "2026-11-19T00:00:00Z", timeZone: "UTC", limits: L }),
      "You’ve reached today’s fair-use limit for coach questions. It resets at midnight in your time zone.",
    );
    for (const scope of ["month", "cost"] as const) {
      assert.equal(
        fairUseNote({ scope, period: "month", resetsAt: "2026-11-30T18:30:00Z", timeZone: "Asia/Kolkata", limits: L }),
        "You’ve reached this month’s fair-use limit for coach questions. It resets on 1 Dec.",
      );
    }
  });

  it("trial day (the number from the limits), trial total and trial cost", () => {
    assert.equal(
      fairUseNote({ scope: "day", period: "trial", resetsAt: "2026-11-19T00:00:00Z", timeZone: "UTC", limits: L }),
      `You’ve used today’s ${COACH_LIMITS.trial.perDay} trial questions. They reset at midnight in your time zone.`,
    );
    const custom = effectiveLimits({ COACH_LIMIT_TRIAL_DAY: "7" });
    assert.match(fairUseNote({ scope: "day", period: "trial", resetsAt: "2026-11-19T00:00:00Z", timeZone: "UTC", limits: custom }), /today’s 7 trial questions/);
    for (const scope of ["trial", "cost"] as const) {
      assert.equal(
        fairUseNote({ scope, period: "trial", resetsAt: "2026-11-23T10:00:00Z", timeZone: "America/Los_Angeles", limits: L }),
        "You’ve used the coach questions included in your trial. Full fair use starts with your membership on 23 Nov.",
      );
    }
    assert.equal(shortDate("2026-11-23T03:00:00Z", "America/Los_Angeles"), "22 Nov", "dates are local");
  });

  it("burst, and the link", () => {
    assert.equal(burstNote(41.2), "Too many questions at once. Try again in 42 s.");
    assert.deepEqual(ABOUT_FAIR_USE, { label: "About fair use", href: "/help#fair-use" });
  });
});

describe("fallback text", () => {
  const line = { moves: "19.Rxf5 Bh2+ 20.Kh1", evalText: "+2.7" };
  it("the engine line first, then one line per reason (≤ 300)", () => {
    const first = "I’m not certain about this one. Here is the engine’s best line instead: 19.Rxf5 Bh2+ 20.Kh1 (+2.7).";
    assert.equal(fallbackText("upstream", line), `${first} The coach is offline right now, so this answer isn’t verified.`);
    assert.equal(fallbackText("timeout", line), `${first} The coach took too long to answer, so this answer isn’t verified.`);
    // FIX-C: a line that does not answer the question says so plainly.
    assert.match(fallbackText("unverified", line, null, true), /^I’m not certain about this one\. I couldn’t answer that question, so here is the engine’s best line in this position: 19\.Rxf5/);
    assert.equal(fallbackText("unverified", line), `${first} Its explanation didn’t pass our checks, so we’re showing the engine instead.`);
    assert.equal(fallbackText("engine_unavailable", line, "Nd5"), `${first} The engine couldn’t check Nd5 just now. Try again in a minute.`);
    assert.equal(fallbackText("refusal", line), `${first} I can’t help with that one. Here is the engine’s line for this position.`);
    assert.equal(fallbackText("paused", line), `${first} The coach is taking a short break.`);
    for (const r of ["upstream", "timeout", "unverified", "engine_unavailable", "refusal", "paused"] as const) {
      assert.ok(fallbackText(r, { moves: "x".repeat(400), evalText: "+1.0" }).length <= 300);
    }
  });
  it("without an engine line", () => {
    assert.equal(fallbackText("upstream", null), "The coach and the engine are offline. Try again in a minute.");
    // Round 7 E: a failing engine is not an offline coach (nor, necessarily, an offline engine).
    assert.equal(fallbackText("engine_unavailable", null, "Nd5"), "The engine couldn’t check Nd5 just now. Try again in a minute.");
    assert.equal(fallbackText("engine_unavailable", null), "The engine couldn’t check that move just now. Try again in a minute.");
    assert.doesNotMatch(fallbackText("engine_unavailable", { moves: "19.Rxf5", evalText: "+2.7" }, "Nd5"), /offline/);
    assert.equal(fallbackText("paused", null), "I’m not certain about this one. The coach is taking a short break.");
  });
});

describe("fairUseHelp", () => {
  it("renders the plan's Q&A from COACH_LIMITS (no literal numbers)", () => {
    const help = fairUseHelp(COACH_LIMITS);
    assert.equal(help.id, "fair-use");
    assert.equal(help.topic, "Coach & review");
    assert.equal(help.q, "Is there a limit on coach questions?");
    assert.equal(
      help.a,
      "Fair use for the coach. Your membership includes the coach. To keep it fast and affordable for everyone, each member " +
        "can ask up to 30 questions a day and 150 a month. During the free trial the limits are 10 a day and 40 in total. " +
        "Answers to suggested questions you already asked, and explanations of your key moments, don't count. Limits reset " +
        "at midnight in your time zone, and on the 1st of each month.",
    );
    const other = fairUseHelp(effectiveLimits({ COACH_LIMIT_MEMBER_DAY: "12", COACH_LIMIT_TRIAL_TOTAL: "25" }));
    assert.match(other.a, /up to 12 questions a day and 150 a month/);
    assert.match(other.a, /10 a day and 25 in total/);
  });
});

describe("the P7 personas' stored fallback", () => {
  it("is the text CO-3 writes for an unverified answer with an engine line (the line first, then the reason)", () => {
    const line = { moveNo: 19, sideToMove: "w" as const, san: ["Rxf5", "Bh2+", "Kh1"], evalText: "+2.7" };
    assert.equal(unverifiedFallbackText(line), fallbackText("unverified", { moves: engineLineMoves(line), evalText: line.evalText }));
    assert.match(unverifiedFallbackText(line), /19\.Rxf5 Bh2\+ 20\.Kh1 \(\+2\.7\)/);
  });
});
