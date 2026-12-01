// P7 persona states (phase-07 plan 6.6) without a database: the six states are what the plan names, the fair-use
// meter lands on the member's LOCAL days at the caps COACH_LIMITS gives (checked over a whole year of reset times,
// across both DST changes of every zone used), the memberships are a paid member or a running trial, and coach-member's
// text and thread pass (or, for the fallback drafts, fail) the P7 verifier on the G-01 game exactly as P3's seed
// builders write it. The Postgres side (the rows after a reset) is test/p07-personas.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { engineLineText } from "@repo/chess-analysis/coach/engine-line";
import { ReviewContentV1 } from "../src/json/review";
import { applyReviewTextPatch, REVIEW_CONTENT_MAX_BYTES, validateReviewTextInput } from "../src/review-text";
import type { SeedMember } from "./builders";
import {
  addDays,
  COACH_MEMBER_REVIEW_TEXT,
  COACH_MEMBER_THREAD,
  dayOfMonth,
  getP07PersonaState,
  localDay,
  MONTH_CAP_ROOM_DAY,
  MONTH_CAP_TODAY_QUESTIONS,
  P07_PERSONA_MODEL,
  P07_PERSONA_NAMES,
  P07_PERSONA_STATES,
  P07_QUESTION_USAGE,
  P07_REVIEW_TEXT_COST_MICRO_USD,
  P07_TRIAL_DAYS,
  p07Billing,
  personaTimeZone,
  trialTotalHistory,
  usageRows,
  type P07PersonaState,
  type P07UsageRow,
} from "./p07-persona-states";
import { coachGameInputOf, coachGameRowOfFixture, P07TextError, threadRows, threadUsageRows, verifiedReviewPatch } from "./p07-personas";
import { gameFixture } from "./review";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const DAY = 86_400_000;
const member: SeedMember = { id: 101n, ref: "cmember000000000000000001", name: "pool", rating: 1184 };
const talFan: SeedMember = { id: 102n, ref: "ctalfan000000000000000001", name: "tal_fan_77", rating: 1203 };
const g01 = gameFixture({ member, talFan });
const { input, content } = coachGameInputOf(coachGameRowOfFixture(g01, member.id));

/** Every 5 hours over a year: both DST changes of Los Angeles and Berlin, every month start and end. */
const YEAR = Array.from({ length: Math.ceil((366 * 24) / 5) }, (_, k) => new Date(Date.UTC(2026, 0, 1) + k * 5 * 3_600_000));

const sum = (rows: readonly P07UsageRow[], k: keyof P07UsageRow) => rows.reduce((n, r) => n + (r[k] as number), 0);

describe("P7 persona states", () => {
  it("the plan's six personas, each with a description, a design state and a membership", () => {
    assert.deepEqual([...P07_PERSONA_NAMES], [
      "coach-member", "coach-fresh", "coach-capped", "coach-month-capped", "coach-trial-capped", "coach-lapsing", "coach-trial-spent",
    ]);
    for (const name of P07_PERSONA_NAMES) {
      const s = getP07PersonaState(name);
      assert.equal(s.name, name);
      assert.ok(s.description.length > 20 && s.states.length > 0 && s.timeZones.length > 0);
      for (const tz of s.timeZones) assert.doesNotThrow(() => localDay(NOW, tz), tz);
    }
    assert.throws(() => getP07PersonaState("coach-unknown"), /unknown P7 persona/);
    assert.equal(P07_PERSONA_STATES["coach-member"].text, "llm");
    assert.equal(P07_PERSONA_STATES["coach-member"].thread, true);
    for (const n of P07_PERSONA_NAMES.filter((x) => x !== "coach-member")) {
      assert.equal(P07_PERSONA_STATES[n].text, "template", n);
      assert.equal(P07_PERSONA_STATES[n].thread, false, n);
    }
  });

  it("billing: members are active with 30 days left and the trial long used; trialists are inside a 7-day trial", () => {
    for (const name of P07_PERSONA_NAMES) {
      const s = getP07PersonaState(name);
      const b = p07Billing(s, NOW);
      assert.equal(b.subscriptionStatus, "active");
      assert.equal(b.hasSubscription, true);
      assert.equal(b.cancelAtPeriodEnd, false);
      if (s.membership.kind === "member") {
        assert.equal(b.currentPeriodEnd!.getTime() - NOW.getTime(), 30 * DAY, name);
        assert.ok(b.trialEndsAt!.getTime() < NOW.getTime(), `${name}: trial used`);
      } else {
        assert.equal(NOW.getTime() - b.trialStartedAt!.getTime(), s.membership.startedDaysAgo * DAY, name);
        assert.equal(b.trialEndsAt!.getTime() - b.trialStartedAt!.getTime(), P07_TRIAL_DAYS * DAY, name);
        assert.ok(b.trialStartedAt!.getTime() <= NOW.getTime() && NOW.getTime() < b.trialEndsAt!.getTime(), `${name}: in the trial`);
        assert.equal(b.currentPeriodEnd!.getTime(), b.trialEndsAt!.getTime());
      }
    }
    assert.equal(P07_PERSONA_STATES["coach-trial-capped"].membership.kind, "trial");
    assert.equal(P07_PERSONA_STATES["coach-lapsing"].membership.kind, "trial");
  });

  it("local days follow the zone, not UTC (Kolkata is already on the 13th, Los Angeles still on the 12th)", () => {
    assert.equal(localDay(NOW, "Asia/Kolkata"), "2026-11-13");
    assert.equal(localDay(NOW, "America/Los_Angeles"), "2026-11-12");
    assert.equal(localDay(NOW, "UTC"), "2026-11-12");
    // Around the US spring-forward (2026-03-08 10:00Z) and the EU fall-back (2026-10-25 01:00Z).
    assert.equal(localDay(new Date("2026-03-08T07:59:00Z"), "America/Los_Angeles"), "2026-03-07");
    assert.equal(localDay(new Date("2026-03-08T08:00:00Z"), "America/Los_Angeles"), "2026-03-08");
    assert.equal(localDay(new Date("2026-10-24T22:00:00Z"), "Europe/Berlin"), "2026-10-25");
    assert.equal(addDays("2026-03-01", -1), "2026-02-28");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  });

  it("coach-capped: today (local) at the member's daily cap, the month and the cost far under theirs, every reset time", () => {
    const s = getP07PersonaState("coach-capped");
    for (const now of YEAR) {
      const tz = personaTimeZone(s, now);
      const rows = usageRows(s, now, tz);
      const today = localDay(now, tz);
      assert.equal(rows.find((r) => r.day === today)?.questions, COACH_LIMITS.member.perDay, now.toISOString());
      assert.equal(new Set(rows.map((r) => r.day)).size, rows.length);
      assert.ok(rows.every((r) => r.day <= today && r.questions <= COACH_LIMITS.member.perDay));
      const month = rows.filter((r) => r.day.slice(0, 7) === today.slice(0, 7));
      assert.ok(sum(month, "questions") < COACH_LIMITS.member.perMonth);
      assert.ok(sum(month, "chatCostMicroUsd") < COACH_LIMITS.member.costMicroUsdPerMonth);
    }
  });

  it("coach-month-capped: the local month at the monthly cap, today under the daily cap, never on the 1st", () => {
    const s = getP07PersonaState("coach-month-capped");
    assert.equal(MONTH_CAP_ROOM_DAY, 6);
    let roomy = 0;
    for (const now of YEAR) {
      const tz = personaTimeZone(s, now);
      const today = localDay(now, tz);
      assert.ok(dayOfMonth(today) >= 2, `${now.toISOString()} ${tz}`);
      const rows = usageRows(s, now, tz);
      assert.ok(rows.every((r) => r.day.slice(0, 7) === today.slice(0, 7) && r.day <= today), now.toISOString());
      assert.equal(sum(rows, "questions"), COACH_LIMITS.member.perMonth, now.toISOString());
      assert.equal(rows.find((r) => r.day === today)?.questions, MONTH_CAP_TODAY_QUESTIONS);
      assert.ok(MONTH_CAP_TODAY_QUESTIONS < COACH_LIMITS.member.perDay);
      assert.ok(sum(rows, "chatCostMicroUsd") < COACH_LIMITS.member.costMicroUsdPerMonth, "the month binds before the cost");
      if (dayOfMonth(today) >= MONTH_CAP_ROOM_DAY) {
        roomy++;
        assert.ok(rows.every((r) => r.questions <= COACH_LIMITS.member.perDay), `${now.toISOString()}: a day over the daily cap`);
      }
    }
    assert.ok(roomy > YEAR.length * 0.8, "most reset times use the preferred zone with room");
    assert.equal(personaTimeZone(s, NOW), "Europe/Berlin");
    // On the 1st in Berlin the persona moves to a zone that is not (Kiritimati or Pago Pago).
    assert.notEqual(personaTimeZone(s, new Date("2026-12-01T05:00:00Z")), "Europe/Berlin");
  });

  it("coach-trial-capped: today at the trial's daily cap, inside the trial, the trial total and cost under theirs", () => {
    const s = getP07PersonaState("coach-trial-capped");
    for (const now of YEAR) {
      const tz = personaTimeZone(s, now);
      const rows = usageRows(s, now, tz);
      const today = localDay(now, tz);
      const start = localDay(p07Billing(s, now).trialStartedAt!, tz);
      assert.equal(rows.find((r) => r.day === today)?.questions, COACH_LIMITS.trial.perDay, now.toISOString());
      assert.ok(rows.every((r) => r.day >= start && r.day <= today), `${now.toISOString()}: a row outside the trial`);
      assert.ok(rows.every((r) => r.questions <= COACH_LIMITS.trial.perDay));
      assert.ok(sum(rows, "questions") < COACH_LIMITS.trial.perTrial);
      assert.ok(sum(rows, "chatCostMicroUsd") < COACH_LIMITS.trial.costMicroUsdPerTrial);
    }
    assert.equal(personaTimeZone(s, NOW), "America/Los_Angeles");
  });

  it("coach-trial-spent: the trial total used on earlier trial days, each under the daily cap, nothing today", () => {
    const s = getP07PersonaState("coach-trial-spent");
    assert.equal(s.membership.kind, "trial");
    for (const now of YEAR) {
      const tz = personaTimeZone(s, now);
      const today = localDay(now, tz);
      const start = localDay(new Date(now.getTime() - 6 * 86_400_000), tz);
      const rows = usageRows(s, now, tz);
      assert.equal(sum(rows, "questions"), COACH_LIMITS.trial.perTrial, now.toISOString());
      assert.ok(rows.every((r) => r.day >= start && r.day < today), `${now.toISOString()}: a row outside the trial or today`);
      assert.ok(rows.every((r) => r.questions <= COACH_LIMITS.trial.perDay));
      assert.equal(new Set(rows.map((r) => r.day)).size, rows.length);
    }
    assert.deepEqual(trialTotalHistory(40).map((h) => h.questions), [8, 8, 8, 8, 8]);
    assert.deepEqual(trialTotalHistory(42).map((h) => h.questions), [9, 9, 8, 8, 8]);
  });

  it("the meter rows carry the per-question usage; personas without usage have none", () => {
    const rows = usageRows(getP07PersonaState("coach-capped"), NOW, "Asia/Kolkata");
    for (const r of rows) {
      assert.equal(r.chatCostMicroUsd, r.questions * P07_QUESTION_USAGE.chatCostMicroUsd);
      assert.equal(r.inputTokens, r.questions * P07_QUESTION_USAGE.inputTokens);
      assert.equal(r.bgCostMicroUsd, 0);
    }
    for (const n of ["coach-fresh", "coach-lapsing", "coach-member"] as const) {
      assert.deepEqual(usageRows(P07_PERSONA_STATES[n] as P07PersonaState, NOW, "UTC"), [], n);
    }
  });
});

describe("coach-member's text and thread on the G-01 game (P3's builders)", () => {
  it("the stored-side input is the member's (white, lost, 3 key moments at 32, 36, 40)", () => {
    assert.equal(input.userColor, "w");
    assert.equal(input.result, "loss");
    assert.deepEqual(input.moments.map((m) => m.ply), [32, 36, 40]);
    assert.equal(content.source, "template");
  });

  it("every review sentence passes the verifier; the patch is a READY write of an 8 KB-bounded P3 document", () => {
    const { patch, sentences } = verifiedReviewPatch(input, content, COACH_MEMBER_REVIEW_TEXT);
    assert.equal(sentences, 4 + 1 + 1 + 2 + 3 + 3);
    assert.ok(patch.summary!.every((s) => s.v) && patch.coachLine!.v);
    assert.ok(patch.moments!.every((m) => m.why!.every((s) => s.v)));
    validateReviewTextInput({ gameId: 1n, color: "w", promptVersion: 1, model: P07_PERSONA_MODEL, source: "llm", textStatus: "READY", patch });
    const doc = applyReviewTextPatch(content, patch, "llm");
    assert.ok(doc);
    const parsed = ReviewContentV1.parse(doc);
    assert.equal(parsed.source, "llm");
    assert.equal(parsed.moments[1]!.why[1]!.t, "Rxf5 wins a whole piece.");
    assert.ok(Buffer.byteLength(JSON.stringify(parsed)) <= REVIEW_CONTENT_MAX_BYTES);
  });

  it("a sentence the game does not support stops the write", () => {
    const wrong = { ...COACH_MEMBER_REVIEW_TEXT, coachLine: "The game turned on move 19, when Qd2 was a blunder." };
    assert.throws(() => verifiedReviewPatch(input, content, wrong), (e: unknown) => e instanceof P07TextError && /V7/.test(e.message));
    const unknownMoment = { ...COACH_MEMBER_REVIEW_TEXT, moments: [{ ...COACH_MEMBER_REVIEW_TEXT.moments[0]!, ply: 33 }] };
    assert.throws(() => verifiedReviewPatch(input, content, unknownMoment), /not a key moment/);
  });

  it("the thread: a verified chip answer with its board line, then an unverified fallback with the engine's best line", () => {
    const { rows, sentences } = threadRows(input, COACH_MEMBER_THREAD, NOW, member.ref);
    assert.deepEqual(rows.map((r) => `${r.role}:${r.status}`), ["USER:COMPLETE", "COACH:COMPLETE", "USER:COMPLETE", "COACH:FALLBACK"]);
    assert.equal(sentences, 4);
    const [q1, a1, q2, a2] = rows as [typeof rows[0], typeof rows[0], typeof rows[0], typeof rows[0]];
    assert.equal(q1.text, "Why was 19.Qd2 a miss?");
    assert.equal(q1.chipKey, "why_marked");
    assert.match(q1.clientId!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(q1.fen, "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19");
    assert.ok(a1.verified && a1.sentences!.items.every((s) => s.v));
    assert.deepEqual(a1.annotations!.arrows, [{ from: "f1", to: "f5", tone: "pv-1" }]);
    assert.deepEqual(a1.annotations!.line!.san.slice(0, 3), ["Rxf5", "Bh2+", "Kh1"]);
    assert.equal(a1.model, P07_PERSONA_MODEL);
    assert.equal(q2.kind, "TYPED");
    assert.equal(a2.verified, false);
    assert.equal(a2.sentences, null);
    assert.equal(a2.regenerated, true);
    assert.deepEqual(a2.failedRules, ["V1", "V10", "V3"], "the drafts' rules: an invented move (Qxh2, Qh2+), a mate threat no fact holds (FIX-3 S1) and an eval no fact holds");
    assert.equal(a2.fallback!.reason, "unverified");
    assert.equal(engineLineText(a2.fallback!.engineLine!), "19.Rxf5 Bh2+ 20.Kh1 (+2.9)");
    assert.ok(rows.every((r, i) => i === 0 || r.createdAt.getTime() > rows[i - 1]!.createdAt.getTime()), "in time order");
    // Deterministic ids: a second build gives the same refs and client ids.
    const again = threadRows(input, COACH_MEMBER_THREAD, NOW, member.ref).rows;
    assert.deepEqual(again.map((r) => [r.referenceId, r.clientId]), rows.map((r) => [r.referenceId, r.clientId]));
  });

  it("a fallback draft that passes is refused (a fallback must have failed)", () => {
    const pairs = [{ ...COACH_MEMBER_THREAD[1]!, answer: { status: "FALLBACK" as const, drafts: [["Rxf5 wins a whole piece."]] } }];
    assert.throws(() => threadRows(input, pairs, NOW, member.ref), /passes the verifier/);
  });

  it("the thread's meter row: one counted question, both answers' usage, the review text's background cost", () => {
    const rows = threadUsageRows(COACH_MEMBER_THREAD, NOW, "Asia/Kolkata", P07_REVIEW_TEXT_COST_MICRO_USD);
    assert.equal(rows.length, 1);
    const r = rows[0]!;
    assert.equal(r.day, localDay(new Date(NOW.getTime() - 50 * 3_600_000), "Asia/Kolkata"));
    assert.equal(r.questions, 1);
    assert.equal(r.chatCostMicroUsd, COACH_MEMBER_THREAD.reduce((n, p) => n + p.usage.costMicroUsd, 0));
    assert.equal(r.bgCostMicroUsd, P07_REVIEW_TEXT_COST_MICRO_USD);
  });
});
