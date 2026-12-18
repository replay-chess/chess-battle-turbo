/**
 * The Phase 7 persona writer on a real Postgres after `prisma migrate deploy` (phase-07 plan 6.6, 1.2 T8/T9/T14, 12.5;
 * testing X4). Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres or the CI service; never Neon).
 *
 *   - every persona lands in its state on real rows: P3's G-01 game written by the P3 seed writers and analysed, the
 *     membership columns the persona tool writes, the fair-use meter on the member's LOCAL days (checked with
 *     Postgres' own time-zone arithmetic, not the writer's), and for coach-member the review text read back from
 *     player_reviews and verified again here (every Sentence `v:true` passes the verifier on the stored analysis) and
 *     the thread (a verified answer, an unverified fallback with the engine line);
 *   - a second reset gives the same rows (everything but serial ids is compared);
 *   - a reset is exact: coach-member → coach-fresh leaves no thread, no meter row and P3's template text; a queued
 *     REVIEW_TEXT job of the user goes too; clearP07State removes every P7 row;
 *   - shared e2e letters are refused before any write.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, type PrismaClient } from "#generated";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { buildGameScope } from "@repo/chess-analysis/coach/facts";
import { entitledSql } from "../src/billing/entitled-sql";
import { createPrismaClient } from "../src/client";
import { parseAnnotations, parseFallback, parseSentences } from "../src/json/coach";
import { parseReviewContent } from "../src/json/review";
import {
  getP07PersonaState,
  MONTH_CAP_TODAY_QUESTIONS,
  P07_PERSONA_MODEL,
  P07_PERSONA_NAMES,
  p07Billing,
  type P07PersonaName,
} from "../seed/p07-persona-states";
import { clearP07State, coachGameInputOf, loadCoachGameRow, momentScope, writeP07Persona } from "../seed/p07-personas";
import { TEST_URL, assertLocalTestUrl, makeUser } from "./helpers";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const OPTS = { now: NOW };

async function q<T>(db: PrismaClient, sql: Prisma.Sql): Promise<T[]> {
  return db.$queryRaw<T[]>(sql);
}

async function emailOf(db: PrismaClient, id: bigint): Promise<string> {
  return (await q<{ e: string }>(db, Prisma.sql`SELECT email AS e FROM users WHERE id = ${id}`))[0]!.e;
}

/** What scripts/dev/personas.ts writes before the phase writers (personaRow → the billing UPDATE). */
async function applyBilling(db: PrismaClient, userId: bigint, email: string, name: P07PersonaName): Promise<void> {
  const b = p07Billing(getP07PersonaState(name), NOW);
  const ts = (d: Date | null) => (d ? d.toISOString().replace("Z", "") : null);
  await db.$executeRaw(Prisma.sql`
    UPDATE users SET plan = ${b.plan}, "planInterval" = ${b.planInterval}, "subscriptionId" = ${b.hasSubscription ? `e2e_persona_${email}` : null},
           "subscriptionStatus" = ${b.subscriptionStatus}, "subscriptionProductId" = ${b.subscriptionProductId},
           "currentPeriodEnd" = ${ts(b.currentPeriodEnd)}::timestamp, "cancelAtPeriodEnd" = ${b.cancelAtPeriodEnd},
           "subscriptionUpdatedAt" = ${ts(b.subscriptionUpdatedAt)}::timestamp, "trialStartedAt" = ${ts(b.trialStartedAt)}::timestamp,
           "trialEndsAt" = ${ts(b.trialEndsAt)}::timestamp, "updatedAt" = now()
     WHERE id = ${userId}`);
}

/** Every P7 row of a user plus the G-01 review text, without serial ids. */
async function snapshot(db: PrismaClient, userId: bigint): Promise<string> {
  const rows = await q<{ s: unknown }>(db, Prisma.sql`
    SELECT json_build_object(
      'timeZone', (SELECT "timeZone" FROM users WHERE id = ${userId}),
      'threads', (SELECT coalesce(json_agg(x ORDER BY x."referenceId"), '[]') FROM (
         SELECT t."referenceId", t.kind, t."subjectKey", g."referenceId" AS game, t."lastMessageAt", t."createdAt"
           FROM coach_threads t LEFT JOIN games g ON g.id = t."gameId" WHERE t."userId" = ${userId}) x),
      'messages', (SELECT coalesce(json_agg(x ORDER BY x."createdAt", x.role), '[]') FROM (
         SELECT m."referenceId", m.role, m.kind, m."chipKey", m.ply, m.fen, m.text, m.sentences, m.verified, m.status, m.fallback,
                m.annotations, m."clientId", qm."referenceId" AS question, m."promptVersion", m."toolRounds", m.regenerated,
                m."failedRules", m.model, m."inputTokens", m."outputTokens", m."cacheRead", m."cacheWrite", m."costMicroUsd",
                m."latencyMs", m."firstSentenceMs", m."createdAt"
           FROM coach_messages m LEFT JOIN coach_messages qm ON qm.id = m."questionId" WHERE m."userId" = ${userId}) x),
      'usage', (SELECT coalesce(json_agg(u ORDER BY u.day), '[]') FROM (
         SELECT day, questions, "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "chatCostMicroUsd", "bgCostMicroUsd"
           FROM coach_usage_days WHERE "userId" = ${userId}) u),
      'reviews', (SELECT coalesce(json_agg(x ORDER BY x.game, x.color), '[]') FROM (
         SELECT g."referenceId" AS game, pr.color, pr.content, pr."textStatus", pr.model, pr."promptVersion"
           FROM player_reviews pr JOIN games g ON g.id = pr."gameId" JOIN game_players gp ON gp."gameId" = pr."gameId" AND gp.color = pr.color
          WHERE gp."userId" = ${userId}) x)
    ) AS s`);
  return JSON.stringify(rows[0]!.s);
}

/** The meter as Postgres sees it: today, this month and since a date, on the user's local calendar. */
async function meter(db: PrismaClient, userId: bigint, since: Date | null = null) {
  const at = NOW.toISOString();
  const rows = await q<{ today: number; month: number; since: number; monthCost: number; maxDay: number; days: number }>(db, Prisma.sql`
    WITH u AS (SELECT "timeZone" AS tz FROM users WHERE id = ${userId}),
         d AS (SELECT (${at}::timestamptz AT TIME ZONE u.tz)::date AS today,
                      (${since ? since.toISOString() : at}::timestamptz AT TIME ZONE u.tz)::date AS since FROM u)
    SELECT COALESCE((SELECT c.questions FROM coach_usage_days c, d WHERE c."userId" = ${userId} AND c.day = d.today), 0)::int AS today,
           COALESCE((SELECT sum(c.questions) FROM coach_usage_days c, d
                      WHERE c."userId" = ${userId} AND c.day >= date_trunc('month', d.today)::date AND c.day <= d.today), 0)::int AS month,
           COALESCE((SELECT sum(c."chatCostMicroUsd" + c."bgCostMicroUsd") FROM coach_usage_days c, d
                      WHERE c."userId" = ${userId} AND c.day >= date_trunc('month', d.today)::date), 0)::int AS "monthCost",
           COALESCE((SELECT sum(c.questions) FROM coach_usage_days c, d WHERE c."userId" = ${userId} AND c.day >= d.since), 0)::int AS since,
           COALESCE((SELECT max(c.questions) FROM coach_usage_days c WHERE c."userId" = ${userId}), 0)::int AS "maxDay",
           (SELECT count(*)::int FROM coach_usage_days c, d WHERE c."userId" = ${userId} AND (c.day > d.today)) AS days`);
  return rows[0]!;
}

async function membership(db: PrismaClient, userId: bigint) {
  const rows = await q<{ entitled: boolean; inTrial: boolean }>(db, Prisma.sql`
    SELECT ${entitledSql("u", NOW)} AS entitled,
           COALESCE(u."trialStartedAt" <= (${NOW.toISOString()}::timestamptz AT TIME ZONE 'UTC')
                AND (${NOW.toISOString()}::timestamptz AT TIME ZONE 'UTC') < u."trialEndsAt", false) AS "inTrial"
      FROM users u WHERE u.id = ${userId}`);
  return rows[0]!;
}

describe("P7 persona writer (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;

  before(() => {
    assertLocalTestUrl(TEST_URL!);
    db = createPrismaClient({ datasourceUrl: TEST_URL });
  });
  after(async () => db.$disconnect());

  for (const name of P07_PERSONA_NAMES) {
    it(`${name}: lands in its state on real rows, and a second reset gives the same rows`, async () => {
      const s = getP07PersonaState(name);
      const u = await makeUser(db, `p7${name.replace(/[^a-z]/g, "")}`.slice(0, 20));
      const email = await emailOf(db, u.id);
      await applyBilling(db, u.id, email, name);
      const first = await writeP07Persona(db, email, name, OPTS);
      const snap1 = await snapshot(db, u.id);
      const second = await writeP07Persona(db, email, name, OPTS);
      assert.equal(await snapshot(db, u.id), snap1, `${name}: the second reset changed rows`);
      assert.deepEqual({ ...second, cleared: undefined }, { ...first, cleared: undefined });

      // The G-01 game, analysed, the member's side white.
      const ref = first.refs.GAME!;
      const row = await loadCoachGameRow(db, ref, u.id);
      assert.ok(row, "the G-01 game and its analysed side");
      assert.equal(row.color, "w");
      const tz = (await q<{ tz: string }>(db, Prisma.sql`SELECT "timeZone" AS tz FROM users WHERE id = ${u.id}`))[0]!.tz;
      assert.equal(tz, first.timeZone);
      assert.ok(s.timeZones.includes(tz));
      const m = await membership(db, u.id);
      assert.equal(m.entitled, true, `${name}: entitled at the reset`);
      assert.equal(m.inTrial, s.membership.kind === "trial", `${name}: trial`);

      // Review text.
      const review = (await q<{ content: unknown; status: string; model: string | null; pv: number | null }>(db, Prisma.sql`
        SELECT pr.content, pr."textStatus" AS status, pr.model, pr."promptVersion" AS pv
          FROM player_reviews pr WHERE pr."gameId" = ${row.gameId} AND pr.color = 'w'`))[0]!;
      const content = parseReviewContent(review.content);
      assert.ok(content, "a valid ReviewContentV1");
      if (s.text === "llm") {
        assert.deepEqual([review.status, content.source, review.model, review.pv], ["READY", "llm", P07_PERSONA_MODEL, 1]);
        // Earned: every stored Sentence passes the verifier on the stored analysis, read back here.
        const { input } = coachGameInputOf(row);
        const game = buildGameScope(input);
        const stored = [...content.summary, content.coachLine!];
        assert.ok(stored.every((x) => x.v));
        for (const x of stored) assert.ok(verifySentence(x.t, game).ok, x.t);
        for (const mo of content.moments) {
          assert.ok(mo.why.length > 0 && mo.why.every((x) => x.v), `moment ${mo.ply}`);
          for (const x of mo.why) assert.ok(verifySentence(x.t, momentScope(input, mo.ply)).ok, x.t);
        }
      } else {
        assert.deepEqual([review.status, content.source, review.model, review.pv], ["TEMPLATE", "template", null, null]);
        assert.ok(content.summary.every((x) => !x.v), "template text is never marked verified");
      }

      // Thread.
      const msgs = await q<{ role: string; status: string; verified: boolean; sentences: unknown; fallback: unknown; annotations: unknown; q: boolean; kind: string }>(db, Prisma.sql`
        SELECT m.role::text AS role, m.status::text AS status, m.verified, m.sentences, m.fallback, m.annotations, m.kind::text AS kind,
               (m.role = 'COACH' AND EXISTS (SELECT 1 FROM coach_messages x WHERE x.id = m."questionId" AND x.role = 'USER')) AS q
          FROM coach_messages m WHERE m."userId" = ${u.id} ORDER BY m."createdAt"`);
      const threads = await q<{ kind: string; subject: string }>(db, Prisma.sql`
        SELECT kind::text AS kind, "subjectKey" AS subject FROM coach_threads WHERE "userId" = ${u.id}`);
      if (s.thread) {
        assert.deepEqual(threads, [{ kind: "GAME", subject: ref }]);
        assert.deepEqual(msgs.map((x) => `${x.role}:${x.status}`), ["USER:COMPLETE", "COACH:COMPLETE", "USER:COMPLETE", "COACH:FALLBACK"]);
        const [, a1, , a2] = msgs;
        assert.ok(a1!.q && a2!.q, "each answer points at its question");
        assert.equal(a1!.verified, true);
        assert.ok(parseSentences(a1!.sentences)?.items.every((x) => x.v));
        assert.ok(parseAnnotations(a1!.annotations)?.line);
        assert.equal(a2!.verified, false);
        assert.equal(parseFallback(a2!.fallback)?.reason, "unverified");
        assert.equal(parseFallback(a2!.fallback)?.engineLine?.san[0], "Rxf5");
        assert.equal(first.messages, 4);
      } else {
        assert.equal(threads.length, 0);
        assert.equal(msgs.length, 0);
      }

      // The fair-use meter on the member's local calendar (Postgres' AT TIME ZONE, not the writer's Intl).
      const L = COACH_LIMITS;
      const mt = await meter(db, u.id, s.membership.kind === "trial" ? p07Billing(s, NOW).trialStartedAt : null);
      assert.equal(mt.days, 0, `${name}: no row after the local today`);
      switch (s.usage.kind) {
        case "none":
          assert.deepEqual([mt.today, mt.month, mt.maxDay], [0, 0, 0]);
          break;
        case "thread":
          assert.equal(mt.month, 1, "one counted answer this month");
          assert.equal(mt.today, 0);
          break;
        case "member_day_cap":
          assert.equal(mt.today, L.member.perDay, "today at the daily cap");
          assert.ok(mt.month < L.member.perMonth && mt.monthCost < L.member.costMicroUsdPerMonth);
          break;
        case "member_month_cap":
          assert.equal(mt.month, L.member.perMonth, "the month at the monthly cap");
          assert.equal(mt.today, MONTH_CAP_TODAY_QUESTIONS);
          assert.ok(mt.today < L.member.perDay && mt.maxDay <= L.member.perDay);
          assert.ok(mt.monthCost < L.member.costMicroUsdPerMonth);
          break;
        case "trial_day_cap":
          assert.equal(mt.today, L.trial.perDay, "today at the trial's daily cap");
          assert.ok(mt.since < L.trial.perTrial, "the trial total under its cap");
          assert.equal(mt.since, first.usage.reduce((n, r) => n + r.questions, 0), "every row inside the trial");
          break;
      }

      // No REVIEW_TEXT job is queued by a reset.
      const jobs = await q<{ n: number }>(db, Prisma.sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = ${row.gameId}`);
      assert.equal(jobs[0]!.n, 0);
    });
  }

  it("coach-capped in Kolkata: the reset's local day is already tomorrow in UTC terms (2026-11-13)", async () => {
    const u = await makeUser(db, "p7kolkata");
    const email = await emailOf(db, u.id);
    await applyBilling(db, u.id, email, "coach-capped");
    await writeP07Persona(db, email, "coach-capped", OPTS);
    const days = await q<{ day: string; n: number }>(db, Prisma.sql`
      SELECT to_char(day, 'YYYY-MM-DD') AS day, questions::int AS n FROM coach_usage_days WHERE "userId" = ${u.id} ORDER BY day`);
    assert.deepEqual(days, [{ day: "2026-11-11", n: 7 }, { day: "2026-11-12", n: 12 }, { day: "2026-11-13", n: COACH_LIMITS.member.perDay }]);
  });

  it("a reset is exact: coach-member → coach-fresh, a queued REVIEW_TEXT job and the thread go; clearP07State removes everything", async () => {
    const u = await makeUser(db, "p7move");
    const email = await emailOf(db, u.id);
    await applyBilling(db, u.id, email, "coach-member");
    const member = await writeP07Persona(db, email, "coach-member", OPTS);
    const gameId = (await q<{ id: bigint }>(db, Prisma.sql`SELECT id FROM games WHERE "referenceId" = ${member.refs.GAME!}`))[0]!.id;
    await db.$executeRaw(Prisma.sql`
      INSERT INTO jobs (kind, "dedupeKey", priority, payload, "userId", "gameId")
      VALUES ('REVIEW_TEXT', ${`review_text:${gameId}:w:v1`}, 100, ${JSON.stringify({ v: 1, gameId: String(gameId), color: "w", promptVersion: 1, llm: true })}::jsonb, ${u.id}, ${gameId})`);
    // A spent day of the background review-text budget (P12 FIX-2): the reset puts it back to zero.
    await db.$executeRaw(Prisma.sql`
      INSERT INTO coach_review_text_days ("userId", day, texts, "costMicroUsd") VALUES (${u.id}, (now() AT TIME ZONE 'UTC')::date, 15, 8000)
      ON CONFLICT ("userId", day) DO UPDATE SET texts = 15`);

    await applyBilling(db, u.id, email, "coach-fresh");
    const fresh = await writeP07Persona(db, email, "coach-fresh", OPTS);
    assert.equal(fresh.cleared.threads, 1);
    assert.equal(fresh.cleared.messages, 4);
    assert.equal(fresh.cleared.reviewTextJobs, 1);
    assert.equal(fresh.cleared.reviewTextDays, 1);
    assert.equal((await q<{ n: number }>(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_review_text_days WHERE "userId" = ${u.id}`))[0]!.n, 0);
    const left = await q<{ t: number; m: number; d: number; j: number; status: string }>(db, Prisma.sql`
      SELECT (SELECT count(*)::int FROM coach_threads WHERE "userId" = ${u.id}) AS t,
             (SELECT count(*)::int FROM coach_messages WHERE "userId" = ${u.id}) AS m,
             (SELECT count(*)::int FROM coach_usage_days WHERE "userId" = ${u.id}) AS d,
             (SELECT count(*)::int FROM jobs WHERE kind = 'REVIEW_TEXT' AND "userId" = ${u.id}) AS j,
             (SELECT pr."textStatus" FROM player_reviews pr JOIN games g ON g.id = pr."gameId"
               WHERE g."referenceId" = ${fresh.refs.GAME!} AND pr.color = 'w') AS status`);
    assert.deepEqual(left[0], { t: 0, m: 0, d: 0, j: 0, status: "TEMPLATE" });

    await writeP07Persona(db, email, "coach-capped", OPTS);
    const cleared = await clearP07State(db, email);
    assert.equal(cleared.usageDays, 3);
    const after = await q<{ n: number }>(db, Prisma.sql`
      SELECT ((SELECT count(*) FROM coach_threads WHERE "userId" = ${u.id}) + (SELECT count(*) FROM coach_usage_days WHERE "userId" = ${u.id}))::int AS n`);
    assert.equal(after[0]!.n, 0);
  });

  it("refuses the shared e2e letters before any write", async () => {
    await assert.rejects(() => writeP07Persona(db, "e2e-playera+clerk_test@chessbattle.dev", "coach-member", OPTS), /shared e2e user/);
    await assert.rejects(() => clearP07State(db, "e2e-playerb+clerk_test@chessbattle.dev"), /shared e2e user/);
  });
});
