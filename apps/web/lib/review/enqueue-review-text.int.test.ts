// The lazy REVIEW_TEXT enqueue against Postgres (phase-07 plan §5.6, §7.8 trigger (b), D24; task E2), on a throwaway
// Docker Postgres after `prisma migrate deploy` (TEST_DATABASE_URL only, never Neon). The member's games are the P3
// review seed's own persona writer (`writePersonaFixtures`: the design game G-01 vs tal_fan_77 graded through
// gradeAnalysis with its template review, and an unanalysed game). Checks:
//   - a player's G-01 side with P3's template → one REVIEW_TEXT row (dedupe key, contract payload, USER_OPENED) and one
//     `review_text` kick; again → still one row (dedupe), the priority stays; a BACKLOG row is raised to USER_OPENED;
//   - the review read (A1's statement) reports `textJobQueued` while the job is QUEUED or RUNNING, and the ETag moves;
//   - nothing for: another member (not a player: not_found), an unanalysed game, text P7 already wrote at this version;
//     a DONE job at this version is never revived (unchanged) unless the text is a gate TEMPLATE;
//   - D24 rule 1: a TEMPLATE the worker's gate wrote at the current version (breaker day, REVIEW_LLM_TEXT off) is
//     re-queued once its retry window passed and the breaker is clear: the DONE row is revived (QUEUED, llm:true);
//   - FIX-3 (verify-3 B1/S3): with the member's review-text budget spent (coach_review_text_days rows at the day, month
//     or cost cap) nothing is due or queued; under it the same open queues.
// Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { JOB_PRIORITY, reviewTextDedupeKey } from "@repo/contracts/internal/jobs";
import { Prisma, PrismaClient } from "@repo/db";
import { writePersonaFixtures } from "@repo/db/seed/review";
import { rawDb } from "@/lib/games/snapshot.server";
import { getReview } from "@/lib/services/analysis/read";
import { enqueueReviewText, REVIEW_TEXT_PROMPT_VERSION, REVIEW_TEXT_TEMPLATE_RETRY_MS, reviewTextDecision } from "./enqueue-review-text";

const URL_ = process.env.TEST_DATABASE_URL;

describe("enqueueReviewText (Postgres, P3 review seed rows)", { skip: URL_ ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  let n = 0;
  const kicks: unknown[] = [];
  const kick = async (body: unknown) => void kicks.push(body);
  let me: { id: bigint; ref: string; email: string };
  let other: { id: bigint; ref: string; email: string };
  let refs: Record<string, string>;
  let gameId: bigint;
  let color: "w" | "b";

  async function member(label: string) {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const email = `p7e-${label}-${run}-${n}@test.invalid`;
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${ref}, ${`p7e${run}${n}`.slice(0, 20)}, ${`google-p7e-${run}-${n}`}, ${email}, ${`${label}_${n}`}, now())
      RETURNING id`);
    await db.$executeRaw(Prisma.sql`INSERT INTO user_stats ("referenceId", "userId", "updatedAt") VALUES (${`s${ref}`.slice(0, 30)}, ${rows[0]!.id}, now())`);
    return { id: rows[0]!.id, ref, email };
  }
  const textJob = async () =>
    (
      await db.$queryRaw<{ status: string; priority: number; payload: unknown; userId: bigint }[]>(Prisma.sql`
        SELECT status::text AS status, priority, payload, "userId" FROM jobs WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`)
    );
  const viewer = (m: { id: bigint; ref: string }) => ({ id: m.id, ref: m.ref, role: "user" as const });

  before(async () => {
    db = new PrismaClient({ datasourceUrl: URL_ });
    me = await member("rt");
    other = await member("rto");
    refs = await writePersonaFixtures(db, me.email, ["GAME", "UNANALYSED"]);
    const rows = await db.$queryRaw<{ id: bigint; color: "w" | "b" }[]>(Prisma.sql`
      SELECT g.id, gp.color FROM games g JOIN game_players gp ON gp."gameId" = g.id
       WHERE g."referenceId" = ${refs.GAME!} AND gp."userId" = ${me.id}`);
    gameId = rows[0]!.id;
    color = rows[0]!.color;
  });
  after(async () => {
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE kind = 'REVIEW_TEXT' AND "gameId" = ${gameId}`);
    await db.$disconnect();
  });

  it("queues the player's side once (dedupe), kicks the I/O lane, and the review read reports textJobQueued", async () => {
    const before = await getReview(rawDb(db), viewer(me), refs.GAME!, Date.now());
    assert.equal(before.dto.review?.textStatus, "template", "P3's template from the seed");
    assert.equal(before.dto.review?.textJobQueued, false);

    const first = await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick });
    assert.equal(first.outcome, "queued");
    const rows = await textJob();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, "QUEUED");
    assert.equal(rows[0]!.priority, JOB_PRIORITY.USER_OPENED);
    assert.equal(rows[0]!.userId, me.id);
    // (Round 10, item 12: an outdated text is rewritten by the server first, no model call: seconds, not minutes.)
    assert.deepEqual(rows[0]!.payload, { v: 1, gameId: String(gameId), color, promptVersion: REVIEW_TEXT_PROMPT_VERSION, llm: false });
    assert.deepEqual(kicks, [{ v: 1, reason: "review_text", kinds: ["REVIEW_TEXT"] }]);

    await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick });
    assert.equal((await textJob()).length, 1, "the dedupe key absorbs the second open");

    const queued = await getReview(rawDb(db), viewer(me), refs.GAME!, Date.now());
    assert.equal(queued.dto.review?.textJobQueued, true, "THE COACH IS WRITING…");
    assert.notEqual(queued.etag, before.etag, "the ETag follows the job state");
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'RUNNING' WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`);
    assert.equal((await getReview(rawDb(db), viewer(me), refs.GAME!, Date.now())).dto.review?.textJobQueued, true);
  });

  it("a BACKLOG row (the dev backfill) is raised to USER_OPENED on open", async () => {
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'QUEUED', priority = ${JOB_PRIORITY.BACKLOG} WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick })).outcome, "queued");
    assert.equal((await textJob())[0]!.priority, JOB_PRIORITY.USER_OPENED);
  });

  it("nothing for another member, an unanalysed game, a DONE job, or text already written at this version", async () => {
    const k0 = kicks.length;
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: other.id, ref: refs.GAME! }, { kick })).outcome, "not_found");
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.UNANALYSED! }, { kick })).outcome, "not_needed");
    // the worker finished the job but could not write (the review was re-analysed under it, or the document was too
    // large): a DONE row is never revived here, and the page's decision is "not due", so no "writing…" with no job
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'DONE' WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`);
    const doneDecision = await reviewTextDecision(rawDb(db), { viewerId: me.id, ref: refs.GAME! });
    assert.equal(doneDecision.target?.jobStatus, "DONE");
    assert.equal(doneDecision.due, false);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick })).outcome, "not_needed");
    assert.equal((await textJob())[0]!.status, "DONE");
    // the same for a job that failed terminally with nothing written
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'FAILED' WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`);
    assert.equal((await reviewTextDecision(rawDb(db), { viewerId: me.id, ref: refs.GAME! })).due, false);
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'DONE' WHERE "dedupeKey" = ${reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION)}`);
    assert.equal((await getReview(rawDb(db), viewer(me), refs.GAME!, Date.now())).dto.review?.textJobQueued, false);
    // P7 wrote verified text (or its terminal fallback) at this version: not due
    await db.$executeRaw(Prisma.sql`UPDATE player_reviews SET "textStatus" = 'READY', "promptVersion" = ${REVIEW_TEXT_PROMPT_VERSION}::smallint WHERE "gameId" = ${gameId} AND color = ${color}`);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick })).outcome, "not_needed");
    await db.$executeRaw(Prisma.sql`UPDATE player_reviews SET "textStatus" = 'FALLBACK' WHERE "gameId" = ${gameId} AND color = ${color}`);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick })).outcome, "not_needed");
    assert.equal(kicks.length, k0, "no kick for any of them");
  });

  it("a gate TEMPLATE at this version is re-queued after the retry window, never while the breaker is tripped", async () => {
    const key = reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION);
    // The worker's gate path (breaker tripped / REVIEW_LLM_TEXT off): templates at the current version, job DONE.
    await db.$executeRaw(Prisma.sql`UPDATE jobs SET status = 'DONE', payload = jsonb_set(payload, '{llm}', 'false') WHERE "dedupeKey" = ${key}`);
    const gate = (agoMs: number) => db.$executeRaw(Prisma.sql`
      UPDATE player_reviews SET "textStatus" = 'TEMPLATE', "promptVersion" = ${REVIEW_TEXT_PROMPT_VERSION}::smallint,
             "updatedAt" = now() - make_interval(secs => ${agoMs / 1000}::double precision)
       WHERE "gameId" = ${gameId} AND color = ${color}`);
    const k0 = kicks.length;
    await gate(60_000);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick, breakerTripped: async () => false })).outcome, "not_needed", "inside the window");
    await gate(REVIEW_TEXT_TEMPLATE_RETRY_MS + 60_000);
    assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick, breakerTripped: async () => true })).outcome, "not_needed", "breaker tripped");
    assert.equal((await textJob())[0]!.status, "DONE");
    assert.equal(kicks.length, k0);

    const queued = await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick, breakerTripped: async () => false });
    assert.equal(queued.outcome, "queued");
    const row = (await textJob())[0]!;
    assert.equal(row.status, "QUEUED", "the DONE row is revived");
    assert.equal((row.payload as { llm: boolean }).llm, true);
    assert.equal(kicks.length, k0 + 1);
    assert.equal((await getReview(rawDb(db), viewer(me), refs.GAME!, Date.now())).dto.review?.textJobQueued, true);
  });
  it("FIX-3 + round 8: a spent review-text budget queues no model text, only the server's own (llm:false); under it an outdated text is the server's first too (round 10)", async () => {
    const key = reviewTextDedupeKey(gameId, color, REVIEW_TEXT_PROMPT_VERSION);
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${key}`);
    await db.$executeRaw(Prisma.sql`UPDATE player_reviews SET "textStatus" = 'TEMPLATE', "promptVersion" = NULL WHERE "gameId" = ${gameId} AND color = ${color}`);
    const limits = { perDay: 2, perMonth: 4, costMicroUsdPerMonth: 9_000 };
    const setToday = (texts: number, cost: number) => db.$executeRaw(Prisma.sql`
      INSERT INTO coach_review_text_days ("userId", day, texts, "costMicroUsd") VALUES (${me.id}, (now() AT TIME ZONE 'UTC')::date, ${texts}::smallint, ${cost}::int)
      ON CONFLICT ("userId", day) DO UPDATE SET texts = EXCLUDED.texts, "costMicroUsd" = EXCLUDED."costMicroUsd"`);
    try {
      for (const [texts, cost, why] of [
        [2, 0, "the day cap"],
        [1, 9_000, "the cost cap"],
      ] as const) {
        await setToday(texts, cost);
        await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${key}`);
        const d = await reviewTextDecision(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { limits });
        assert.equal(d.due, "server", why);
        assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick, limits })).outcome, "queued", why);
        const jobs = await textJob();
        assert.equal(jobs.length, 1);
        assert.equal((jobs[0] as { payload: { llm: boolean } }).payload.llm, false, `${why}: the server's text, no model`);
      }
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${key}`);
      await setToday(1, 100);
      assert.equal((await enqueueReviewText(rawDb(db), { viewerId: me.id, ref: refs.GAME! }, { kick, limits })).outcome, "queued", "under budget");
      // (Round 10: an outdated text is the server's first under the budget too; the model's follows on a later open.)
      assert.equal(((await textJob())[0] as { payload: { llm: boolean } }).payload.llm, false);
    } finally {
      await db.$executeRaw(Prisma.sql`DELETE FROM coach_review_text_days WHERE "userId" = ${me.id}`);
    }
  });
});
