/**
 * `scripts/dev/personas.ts --reset <pool user> --persona <coach-*>` end to end on a real Postgres after
 * `prisma migrate deploy` (phase-07 plan 6.6, 1.2 T8/T9/T14): the persona tool's whole reset path (P1's billing UPDATE,
 * P3's game clear, the P4 and P5 clears, the P7 writer) puts a pool user in every P7 state, one after the other on the
 * same user, and a reset to an earlier phase's persona clears the P7 rows. The rows are the product writers' (P3's
 * seed builders for G-01, @repo/db/review-text for coach-member's verified text). The pool slot is 6 (with ≤ 3
 * Playwright workers the lease slots are 1-6; 17-24 are never touched) and its email is this run's own synthetic user
 * (E2E_POOL_06_EMAIL), not the shared Clerk pool user. Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres
 * or the CI service; never Neon).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { P07_PERSONA_NAMES, getP07PersonaState, localDay } from "@repo/db/seed/p07-persona-states";
import { resetPersona } from "./personas";
import { getReviewStatus } from "@/lib/services/analysis/read";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const NOW = new Date("2026-11-12T19:00:00.000Z");

describe("persona tool resets to the P7 personas (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  const email = `p7pool06-${RUN}@test.invalid`;
  let userId = 0n;
  const saved = { pool: process.env.E2E_POOL_06_EMAIL, pepper: process.env.HASH_PEPPER };

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    process.env.E2E_POOL_06_EMAIL = email;
    process.env.HASH_PEPPER ||= randomBytes(16).toString("hex");
    const [u] = await prisma.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, onboarded, "updatedAt")
      VALUES (${`cpp${RUN}`.slice(0, 25).padEnd(21, "0")}, ${`code-pp-${RUN}`}, ${`local_pp_${RUN}`}, ${email}, 'TestPool06 E2E', true, now())
      RETURNING id`);
    userId = u!.id;
  });
  after(async () => {
    if (saved.pool === undefined) delete process.env.E2E_POOL_06_EMAIL;
    else process.env.E2E_POOL_06_EMAIL = saved.pool;
    if (saved.pepper === undefined) delete process.env.HASH_PEPPER;
    await prisma.$disconnect();
  });

  async function facts() {
    const [r] = await prisma.$queryRaw<
      { tz: string; status: string | null; inTrial: boolean; games: number; threads: number; messages: number; today: number; text: string | null }[]
    >(Prisma.sql`
      SELECT u."timeZone" AS tz, u."subscriptionStatus" AS status,
             COALESCE(u."trialEndsAt" > (${NOW.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND u."trialStartedAt" <= (${NOW.toISOString()}::timestamptz AT TIME ZONE 'UTC'), false) AS "inTrial",
             (SELECT count(*)::int FROM game_players gp WHERE gp."userId" = u.id) AS games,
             (SELECT count(*)::int FROM coach_threads t WHERE t."userId" = u.id) AS threads,
             (SELECT count(*)::int FROM coach_messages m WHERE m."userId" = u.id) AS messages,
             COALESCE((SELECT c.questions::int FROM coach_usage_days c
                        WHERE c."userId" = u.id AND c.day = (${NOW.toISOString()}::timestamptz AT TIME ZONE u."timeZone")::date), 0) AS today,
             (SELECT pr."textStatus" FROM player_reviews pr JOIN game_players gp ON gp."gameId" = pr."gameId" AND gp.color = pr.color
               WHERE gp."userId" = u.id LIMIT 1) AS text
        FROM users u WHERE u.id = ${userId}`);
    return r!;
  }

  it("every P7 persona, in turn on the same pool user, reaches its state; a P1 persona clears the coach rows", async () => {
    const log = () => {};
    for (const name of P07_PERSONA_NAMES) {
      const s = getP07PersonaState(name);
      const r = await resetPersona("6", name, { databaseUrl: url, now: NOW, log });
      assert.equal(r.applied, true);
      assert.equal(r.email, email);
      assert.ok(r.refs.GAME, `${name}: the G-01 ref is returned for the spec`);
      const f = await facts();
      assert.equal(f.games, 1, `${name}: exactly the G-01 game`);
      assert.equal(f.status, "active");
      assert.equal(f.inTrial, s.membership.kind === "trial", `${name}: trial`);
      assert.ok(s.timeZones.includes(f.tz));
      assert.equal(f.text, s.text === "llm" ? "READY" : "TEMPLATE", name);
      // A2 (the game-over card's read): the VERIFIED tag follows the stored coach line's `v`.
      const status = await getReviewStatus(prisma, { id: userId, role: "user" }, r.refs.GAME!, NOW.getTime());
      assert.equal(status.dto.review.coachLineVerified, s.text === "llm", `${name}: A2 coachLineVerified`);
      assert.deepEqual([f.threads, f.messages], s.thread ? [1, 4] : [0, 0], name);
      const expectedToday =
        s.usage.kind === "member_day_cap" ? COACH_LIMITS.member.perDay : s.usage.kind === "trial_day_cap" ? COACH_LIMITS.trial.perDay : null;
      if (expectedToday !== null) assert.equal(f.today, expectedToday, `${name}: today in ${f.tz} (${localDay(NOW, f.tz)})`);
    }
    await resetPersona("6", "member", { databaseUrl: url, now: NOW, log });
    const f = await facts();
    assert.deepEqual([f.games, f.threads, f.messages], [1, 0, 0], "the P1 persona keeps no coach thread (the G-01 game is left: P1 does not clear games)");
    const [usage] = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM coach_usage_days WHERE "userId" = ${userId}`);
    assert.equal(usage!.n, 0, "the fair-use meter is cleared by every reset");
  });

  it("refuses pool users outside the pool and the shared letters (the persona tool's guard)", async () => {
    await assert.rejects(() => resetPersona("25", "coach-member", { databaseUrl: url, now: NOW, log: () => {} }), /outside 1..24/);
    await assert.rejects(() => resetPersona("B", "coach-member", { databaseUrl: url, now: NOW, log: () => {} }), /shared E2E user/);
  });
});
