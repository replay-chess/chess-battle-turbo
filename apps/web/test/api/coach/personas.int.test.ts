/**
 * CO-1 on P7-B2's leased personas (phase-07 plan §6.6, §1.2 T8/T9/T14, §12.3): each persona written by its own writer
 * (`@repo/db/seed/p07-personas` writeP07Persona: the G-01 game through P3's builders, review text and thread answers that
 * passed the verifier at write time, usage rows in the persona's zone) reads back through the real route as the state it
 * promises: coach-member (history of a verified answer and an unverified fallback, the explain card answered from the
 * stored LLM review, its counted question in the meter), coach-fresh (no thread, nothing used), coach-capped (today's cap in
 * Asia/Kolkata), coach-month-capped (the month's cap), coach-trial-capped (today's 10 trial questions, metered over the
 * trial), coach-lapsing (a fresh trial).
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CoachContext } from "@repo/contracts/http/coach";
import { ok } from "@repo/contracts/http/envelope";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { Prisma } from "@repo/db";
import { getP07PersonaState, p07Billing } from "@repo/db/seed/p07-persona-states";
import { writeP07Persona, type P07PersonaReport } from "@repo/db/seed/p07-personas";
import type { Viewer } from "@/lib/auth/viewer";
import { coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const Ok = ok(CoachContext);

describe("CO-1 on the P7 personas (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  const NOW = new Date();

  before(() => w.setup());
  after(() => w.teardown());

  async function persona(name: string): Promise<{ m: Member; report: P07PersonaReport; viewer: Viewer }> {
    const m = await w.member(name);
    const report = await writeP07Persona(w.db, m.email, name, { now: NOW });
    m.timeZone = report.timeZone;
    // The persona's billing columns, as scripts/dev/personas.ts applies them after the writer (no Clerk sync here).
    const b = p07Billing(getP07PersonaState(name), NOW);
    await w.db.$executeRaw(Prisma.sql`
      UPDATE users SET plan = ${b.plan}, "planInterval" = ${b.planInterval}, "subscriptionStatus" = ${b.subscriptionStatus},
             "subscriptionProductId" = ${b.subscriptionProductId}, "currentPeriodEnd" = ${b.currentPeriodEnd},
             "cancelAtPeriodEnd" = ${b.cancelAtPeriodEnd}, "trialStartedAt" = ${b.trialStartedAt}, "trialEndsAt" = ${b.trialEndsAt}
       WHERE id = ${m.id}`);
    const inTrial = b.trialEndsAt !== null && b.trialEndsAt.getTime() > NOW.getTime();
    return { m, report, viewer: inTrial ? w.trialViewerOf(m, b.trialEndsAt!) : w.viewerOf(m) };
  }
  const context = async (p: Awaited<ReturnType<typeof persona>>, query: Record<string, string> = {}) => {
    const r = await w.call("context", "GET", "/api/coach/context", p.m, { query: { scope: "game", gameRef: p.report.refs.GAME!, ...query }, viewer: p.viewer, now: NOW });
    assert.equal(r.res.status, 200, await r.res.clone().text());
    return Ok.parse(await r.json()).data;
  };

  it("coach-member: the thread's two pairs, the explain card from the stored review, its counted question metered", async () => {
    const p = await persona("coach-member");
    const ctx = await context(p, { ply: "36", explain: "1" });
    assert.equal(ctx.thread?.ref, p.report.threadRef);
    assert.equal(ctx.messages.length, p.report.messages);
    const coach = ctx.messages.filter((x) => x.role === "coach");
    assert.deepEqual(coach.map((x) => x.status), ["complete", "fallback"]);
    assert.ok(coach[0]!.verified && coach[0]!.sentences.length > 0 && coach[0]!.sentences.every((s) => s.v));
    assert.equal(coach[1]!.fallback?.reason, "unverified");
    assert.equal(ctx.plyView?.explain?.cached, true, "the LLM review's verified `why` answers the explain card");
    // The persona's counted answer lies a few hours or days back in Asia/Kolkata: today and this month from its rows.
    const { localDay, monthStartOf } = await import("@/lib/coach/quota.server");
    const today = localDay(NOW, "Asia/Kolkata");
    const sum = (from: string) => p.report.usage.filter((u) => u.day >= from && u.day <= today).reduce((n, u) => n + u.questions, 0);
    assert.ok(p.report.usage.reduce((n, u) => n + u.questions, 0) >= 1, "one counted question was written");
    assert.equal(ctx.quota.state, "ok");
    assert.equal(ctx.quota.remainingToday, COACH_LIMITS.member.perDay - sum(today));
    assert.equal(ctx.quota.remainingPeriod, COACH_LIMITS.member.perMonth - sum(monthStartOf(today)));
  });

  it("coach-fresh: no thread, nothing used", async () => {
    const ctx = await context(await persona("coach-fresh"));
    assert.deepEqual([ctx.thread, ctx.messages.length, ctx.quota.state, ctx.quota.remainingToday], [null, 0, "ok", COACH_LIMITS.member.perDay]);
  });

  it("coach-capped: today's cap in Asia/Kolkata, until the next local midnight", async () => {
    const p = await persona("coach-capped");
    const ctx = await context(p);
    assert.deepEqual([ctx.quota.state, ctx.quota.scope, ctx.quota.period, ctx.quota.label], ["reached", "day", "month", "FAIR-USE PAUSE"]);
    const { nextLocalMidnight } = await import("@/lib/coach/quota.server");
    assert.equal(ctx.quota.resetsAt, nextLocalMidnight(NOW, "Asia/Kolkata").toISOString());
  });

  it("coach-month-capped: the month's cap, until the 1st", async () => {
    const ctx = await context(await persona("coach-month-capped"));
    assert.deepEqual([ctx.quota.state, ctx.quota.scope, ctx.quota.remainingPeriod], ["reached", "month", 0]);
  });

  it("coach-trial-capped: today's trial questions, metered over the trial", async () => {
    const ctx = await context(await persona("coach-trial-capped"));
    assert.deepEqual([ctx.quota.state, ctx.quota.scope, ctx.quota.period], ["reached", "day", "trial"]);
    assert.ok(ctx.quota.remainingPeriod > 0 && ctx.quota.remainingPeriod < COACH_LIMITS.trial.perTrial);
  });

  it("coach-lapsing: a fresh trial with nothing used", async () => {
    const ctx = await context(await persona("coach-lapsing"));
    assert.deepEqual([ctx.quota.state, ctx.quota.period, ctx.quota.remainingToday], ["ok", "trial", COACH_LIMITS.trial.perDay]);
  });
});
