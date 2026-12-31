/**
 * M7 landed as written (phase-07 plan 6.1-6.5, 7.8, 8.9, 9.2), on a real Postgres after `prisma migrate deploy` and
 * the role scripts (replay_app.p7.sql, replay_worker.p7.sql). Skipped unless TEST_DATABASE_URL is set (a local Docker
 * Postgres or the CI service; never Neon). The role checks need TEST_APP_DATABASE_URL / TEST_WORKER_DATABASE_URL.
 *
 *   - the four enums carry the plan's values; coach_messages has stopRequestedAt and a VarChar(100) model;
 *   - the partial uniques: one STREAMING answer per member (23505 → 409 in_flight), the idempotent ask
 *     (ON CONFLICT ("userId","clientId") WHERE "clientId" IS NOT NULL), one thread per (user, kind, subject);
 *   - CO-9 and the stream loop's stopRequestedAt round trip;
 *   - cascades: game → its threads and their messages (general threads stay), user → every coach row; the spend row
 *     has no owner and stays;
 *   - raw SQL: BRIN serves the retention batch, the partial streaming key serves the sweep, the partial game index
 *     serves the cascade; fillfactor 80/70; lz4 on sentences; the precondition guard refuses a database without
 *     what P7 reads;
 *   - grants per role: the web writes the conversation and charges both meters; the worker sweeps and prunes,
 *     upserts the background cost and tomorrow's budget, writes review text and bank texts, and never sees coach text;
 *   - review-text.ts on the G-01 design game written by the P3 review seed (real grading code): the SQL merge equals
 *     the TypeScript twin, the prompt-version check, unknown moments, the 8 KB cap, a missing row, a row without text;
 *   - entitled-sql.ts agrees with the web's isEntitled on the same rows (54 status × flag × period-end combinations).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { Prisma, type PrismaClient } from "#generated";
import { isEntitled } from "../../../apps/web/lib/billing/entitlement-rules";
import { countEntitledMembers, entitledSql, entitledSqlText } from "../src/billing/entitled-sql";
import { createPrismaClient } from "../src/client";
import { buildAnnotations, buildFallback, buildSentences } from "../src/json/coach";
import { ReviewContentV1, parseReviewContent } from "../src/json/review";
import { MistakeTextV1 } from "../src/json/training";
import { applyReviewTextPatch, writeReviewText, type ReviewTextPatch } from "../src/review-text";
import { seededRef } from "../seed/builders";
import { writePersonaFixtures } from "../seed/review";
import { TEST_URL, assertLocalTestUrl, makeUser, run } from "./helpers";

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = process.env.TEST_APP_DATABASE_URL;
const WORKER_URL = process.env.TEST_WORKER_DATABASE_URL;
const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
let seq = 0;

/** The SQLSTATE of a failed statement (Prisma puts it in meta.code for raw queries). */
async function errorCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    const e = error as { code?: string; meta?: { code?: string } };
    return e.meta?.code ?? e.code;
  }
}

async function plainGame(db: PrismaClient, userId: bigint): Promise<{ id: bigint; ref: string }> {
  seq++;
  const ref = `cg7${run}${String(seq).padStart(5, "0")}`.slice(0, 25);
  const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    INSERT INTO games ("referenceId", "creatorId", status, "startingFen", "initialTimeSeconds", "incrementSeconds",
                       "creatorTimeRemaining", "opponentTimeRemaining", "expiresAt", "updatedAt", "whitePlayerId", "plyCount", "completedAt")
    VALUES (${ref}, ${userId}, 'COMPLETED', ${INITIAL_FEN}, 600, 0, 0, 0, now(), now(), ${userId}, 40, now())
    RETURNING id`);
  const id = rows[0]!.id;
  await db.$executeRaw(Prisma.sql`
    INSERT INTO game_players ("gameId", "userId", color, mode, "updatedAt", result, "endedAt")
    VALUES (${id}, ${userId}, 'w', 'BOT', now(), 'LOSS', now())`);
  return { id, ref };
}

/** CO-1/CO-3's thread upsert (plan 6.3 row 1). */
async function thread(db: PrismaClient, userId: bigint, kind: "GAME" | "GENERAL", subjectKey: string, gameId: bigint | null) {
  const rows = await db.$queryRaw<{ id: bigint; referenceId: string }[]>(Prisma.sql`
    INSERT INTO coach_threads ("referenceId", "userId", kind, "subjectKey", "gameId")
    VALUES (${seededRef(`m7-thread-${++seq}`, run)}, ${userId}, ${kind}::"CoachContextKind", ${subjectKey}, ${gameId})
    ON CONFLICT ("userId", kind, "subjectKey") DO UPDATE SET "lastMessageAt" = now()
    RETURNING id, "referenceId"`);
  return rows[0]!;
}

interface MessageOpts {
  role?: "USER" | "COACH";
  status?: "STREAMING" | "COMPLETE" | "FALLBACK" | "FAILED" | "ABORTED";
  clientId?: string | null;
  text?: string | null;
  createdAt?: string;
}
/** The CO-3 placeholder insert: the idempotent USER row (ON CONFLICT on the partial unique), or a COACH row. */
async function message(db: PrismaClient, threadId: bigint, userId: bigint, o: MessageOpts = {}): Promise<bigint | null> {
  const ref = seededRef(`m7-msg-${++seq}`, run);
  const role = o.role ?? "USER";
  const createdAt = o.createdAt ?? null;
  const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind, ply, text, status, "clientId", "createdAt")
    VALUES (${ref}, ${threadId}, ${userId}, ${role}::"CoachRole", 'TYPED', 36, ${o.text ?? (role === "USER" ? "Why was 19.Qd2 a mistake?" : null)},
            ${o.status ?? "COMPLETE"}::"CoachMessageStatus", ${o.clientId ?? null}::uuid,
            COALESCE(${createdAt}::timestamptz AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("userId", "clientId") WHERE "clientId" IS NOT NULL DO NOTHING
    RETURNING id`);
  return rows[0]?.id ?? null;
}

async function count(db: PrismaClient, sql: Prisma.Sql): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>(sql);
  return Number(rows[0]!.n);
}

async function explain(db: PrismaClient, sql: Prisma.Sql): Promise<string> {
  const plan = await db.$transaction(async (tx) => {
    // As the hot-query gates do: a tiny CI table would otherwise make any plan cheapest.
    await tx.$executeRaw(Prisma.sql`SET LOCAL enable_seqscan = off`);
    return tx.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN ${sql}`);
  });
  return plan.map((r) => r["QUERY PLAN"]).join("\n");
}

describe("M7 schema (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;

  before(() => {
    assertLocalTestUrl(TEST_URL!);
    db = createPrismaClient({ datasourceUrl: TEST_URL });
  });
  after(async () => db.$disconnect());

  it("the four enums carry the plan's values; stopRequestedAt and a VarChar(100) model exist", async () => {
    const rows = await db.$queryRaw<{ t: string; v: string[] }[]>(Prisma.sql`
      SELECT t.typname AS t, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS v FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
       WHERE t.typname IN ('CoachContextKind', 'CoachRole', 'CoachMessageKind', 'CoachMessageStatus') GROUP BY t.typname`);
    const by = Object.fromEntries(rows.map((r) => [r.t, r.v]));
    assert.deepEqual(by.CoachContextKind, ["GAME", "MISTAKE", "POSITION", "LESSON", "GENERAL"]);
    assert.deepEqual(by.CoachRole, ["USER", "COACH"]);
    assert.deepEqual(by.CoachMessageKind, ["CHIP", "TYPED", "WHATIF", "EXPLAIN"]);
    assert.deepEqual(by.CoachMessageStatus, ["STREAMING", "COMPLETE", "FALLBACK", "FAILED", "ABORTED"]);
    const cols = await db.$queryRaw<{ c: string; t: string; len: number | null }[]>(Prisma.sql`
      SELECT column_name AS c, data_type AS t, character_maximum_length AS len FROM information_schema.columns
       WHERE table_name = 'coach_messages' AND column_name IN ('stopRequestedAt', 'model', 'clientId', 'failedRules') ORDER BY 1`);
    assert.deepEqual(
      cols.map((r) => [r.c, r.t, r.len]),
      [
        ["clientId", "uuid", null],
        ["failedRules", "ARRAY", null],
        ["model", "character varying", 100],
        ["stopRequestedAt", "timestamp without time zone", null],
      ],
    );
  });

  it("both partial uniques are defined with their predicates", async () => {
    const defs = await db.$queryRaw<{ n: string; d: string }[]>(Prisma.sql`
      SELECT indexname AS n, indexdef AS d FROM pg_indexes
       WHERE indexname IN ('coach_messages_streaming_key', 'coach_messages_user_client_key', 'coach_threads_game_idx', 'coach_messages_created_brin')
       ORDER BY 1`);
    const by = Object.fromEntries(defs.map((r) => [r.n, r.d]));
    assert.match(by.coach_messages_streaming_key!, /CREATE UNIQUE INDEX .* \("userId"\) WHERE \(status = 'STREAMING'/);
    assert.match(by.coach_messages_user_client_key!, /CREATE UNIQUE INDEX .* \("userId", "clientId"\) WHERE \("clientId" IS NOT NULL\)/);
    assert.match(by.coach_threads_game_idx!, /\("gameId"\) WHERE \("gameId" IS NOT NULL\)/);
    assert.match(by.coach_messages_created_brin!, /USING brin \("createdAt"\)/);
  });

  it("one answer streaming per member: a second STREAMING row is 23505, other members and finished rows are free", async () => {
    const u = await makeUser(db, "m7str");
    const other = await makeUser(db, "m7str2");
    const t = await thread(db, u.id, "GENERAL", "general", null);
    const t2 = await thread(db, other.id, "GENERAL", "general", null);
    const first = await message(db, t.id, u.id, { role: "COACH", status: "STREAMING" });
    assert.ok(first);
    assert.equal(await errorCode(message(db, t.id, u.id, { role: "COACH", status: "STREAMING" })), "23505");
    assert.ok(await message(db, t2.id, other.id, { role: "COACH", status: "STREAMING" }), "another member streams freely");
    assert.ok(await message(db, t.id, u.id, { role: "COACH", status: "COMPLETE" }));
    await db.$executeRaw(Prisma.sql`UPDATE coach_messages SET status = 'COMPLETE' WHERE id = ${first}`);
    assert.ok(await message(db, t.id, u.id, { role: "COACH", status: "STREAMING" }), "the next answer may stream once the first ended");
  });

  it("the idempotent ask: (userId, clientId) absorbs a repeat, NULL clientIds never collide, ids are per member", async () => {
    const u = await makeUser(db, "m7cid");
    const other = await makeUser(db, "m7cid2");
    const t = await thread(db, u.id, "GENERAL", "general", null);
    const t2 = await thread(db, other.id, "GENERAL", "general", null);
    const clientId = randomUUID();
    assert.ok(await message(db, t.id, u.id, { clientId }));
    assert.equal(await message(db, t.id, u.id, { clientId }), null, "the repeat inserts nothing (DO NOTHING, no row returned)");
    assert.ok(await message(db, t2.id, other.id, { clientId }), "the same uuid from another member is a different ask");
    assert.ok(await message(db, t.id, u.id, { role: "COACH" }));
    assert.ok(await message(db, t.id, u.id, { role: "COACH" }), "COACH rows carry no clientId");
    assert.equal(await errorCode(message(db, t.id, u.id, { clientId: "not-a-uuid" })), "22P02");
  });

  it("one thread per (user, kind, subject): the upsert returns the same id and bumps lastMessageAt", async () => {
    const u = await makeUser(db, "m7thr");
    const a = await thread(db, u.id, "GENERAL", "general", null);
    await db.$executeRaw(Prisma.sql`UPDATE coach_threads SET "lastMessageAt" = '2026-01-01' WHERE id = ${a.id}`);
    const b = await thread(db, u.id, "GENERAL", "general", null);
    assert.equal(b.id, a.id);
    const last = await db.$queryRaw<{ moved: boolean }[]>(Prisma.sql`
      SELECT "lastMessageAt" > '2026-01-02' AS moved FROM coach_threads WHERE id = ${a.id}`);
    assert.equal(last[0]!.moved, true, "lastMessageAt moved to now()");
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_threads WHERE "userId" = ${u.id}`), 1);
  });

  it("stopRequestedAt: CO-9 sets it on a STREAMING answer only; the stream loop reads it back by PK", async () => {
    const u = await makeUser(db, "m7stop");
    const t = await thread(db, u.id, "GENERAL", "general", null);
    const id = (await message(db, t.id, u.id, { role: "COACH", status: "STREAMING" }))!;
    const ref = (await db.$queryRaw<{ r: string }[]>(Prisma.sql`SELECT "referenceId" AS r FROM coach_messages WHERE id = ${id}`))[0]!.r;
    const before = await db.$queryRaw<{ s: Date | null }[]>(Prisma.sql`
      UPDATE coach_messages SET sentences = ${JSON.stringify(buildSentences([{ t: "19.Qd2 let the knight survive.", v: true }]))}::jsonb
       WHERE id = ${id} RETURNING "stopRequestedAt" AS s`);
    assert.equal(before[0]!.s, null);
    const stopped = await db.$executeRaw(Prisma.sql`
      UPDATE coach_messages SET "stopRequestedAt" = now() WHERE "referenceId" = ${ref} AND "userId" = ${u.id} AND status = 'STREAMING'`);
    assert.equal(stopped, 1);
    const after = await db.$queryRaw<{ s: Date | null }[]>(Prisma.sql`SELECT "stopRequestedAt" AS s FROM coach_messages WHERE id = ${id}`);
    assert.ok(after[0]!.s instanceof Date);
    await db.$executeRaw(Prisma.sql`UPDATE coach_messages SET status = 'ABORTED' WHERE id = ${id}`);
    const ended = await db.$executeRaw(Prisma.sql`
      UPDATE coach_messages SET "stopRequestedAt" = now() WHERE "referenceId" = ${ref} AND "userId" = ${u.id} AND status = 'STREAMING'`);
    assert.equal(ended, 0, "a stop after the answer ended is a no-op");
    const intruder = await makeUser(db, "m7stop2");
    await db.$executeRaw(Prisma.sql`UPDATE coach_messages SET status = 'STREAMING', "stopRequestedAt" = NULL WHERE id = ${id}`);
    const foreign = await db.$executeRaw(Prisma.sql`
      UPDATE coach_messages SET "stopRequestedAt" = now() WHERE "referenceId" = ${ref} AND "userId" = ${intruder.id} AND status = 'STREAMING'`);
    assert.equal(foreign, 0, "another member's stop is a no-op");
    await db.$executeRaw(Prisma.sql`UPDATE coach_messages SET status = 'ABORTED' WHERE id = ${id}`);
  });

  it("cascades: a game takes its threads and messages; a user takes every coach row; the spend row stays", async () => {
    const u = await makeUser(db, "m7cas");
    const g = await plainGame(db, u.id);
    const gt = await thread(db, u.id, "GAME", g.ref, g.id);
    const general = await thread(db, u.id, "GENERAL", "general", null);
    await message(db, gt.id, u.id, { clientId: randomUUID() });
    await message(db, gt.id, u.id, { role: "COACH" });
    await message(db, general.id, u.id, { clientId: randomUUID() });
    await db.$executeRaw(Prisma.sql`INSERT INTO coach_usage_days ("userId", day, questions) VALUES (${u.id}, '2026-11-18', 2)`);
    const day = `2099-01-${String((seq % 27) + 1).padStart(2, "0")}`;
    await db.$executeRaw(Prisma.sql`
      INSERT INTO coach_spend_days (day, "chatCostMicroUsd", answers) VALUES (${day}::date, 4200, 1)
      ON CONFLICT (day) DO UPDATE SET answers = coach_spend_days.answers + 1`);

    await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ${g.id}`);
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_threads WHERE id = ${gt.id}`), 0);
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_messages WHERE "threadId" = ${gt.id}`), 0);
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_messages WHERE "threadId" = ${general.id}`), 1, "the general thread stays");

    await db.$executeRaw(Prisma.sql`DELETE FROM user_stats WHERE "userId" = ${u.id}`);
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${u.id}`);
    assert.equal(
      await count(db, Prisma.sql`
        SELECT ((SELECT count(*) FROM coach_threads WHERE "userId" = ${u.id}) + (SELECT count(*) FROM coach_messages WHERE "userId" = ${u.id})
              + (SELECT count(*) FROM coach_usage_days WHERE "userId" = ${u.id}))::int AS n`),
      0,
    );
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM coach_spend_days WHERE day = ${day}::date`), 1);
  });

  it("raw SQL: BRIN serves retention, the streaming key serves the sweep, the game index serves the cascade", async () => {
    // On a tiny table the planner prefers the (threadId, createdAt) btree's full scan to the BRIN; on a real, append-only
    // coach_messages the BRIN is the cheap path. Prove the BRIN serves the batch on its own: set the btree aside in a
    // transaction that is always rolled back.
    const retentionSql = Prisma.sql`
      DELETE FROM coach_messages WHERE id IN (SELECT id FROM coach_messages WHERE "createdAt" < (now() AT TIME ZONE 'UTC') - interval '180 days' LIMIT 5000)`;
    let retention = "";
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SET LOCAL enable_seqscan = off`);
        await tx.$executeRaw(Prisma.sql`DROP INDEX "coach_messages_threadId_createdAt_idx"`);
        const plan = await tx.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN ${retentionSql}`);
        retention = plan.map((r) => r["QUERY PLAN"]).join("\n");
        throw new Error("rollback");
      }),
      /rollback/,
    );
    assert.match(retention, /Bitmap Index Scan on coach_messages_created_brin/);
    assert.equal(await count(db, Prisma.sql`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'coach_messages_threadId_createdAt_idx'`), 1, "rolled back");
    const sweep = await explain(db, Prisma.sql`
      UPDATE coach_messages SET status = 'FAILED' WHERE "userId" = ${1n} AND status = 'STREAMING' AND "createdAt" < (now() AT TIME ZONE 'UTC') - interval '90 seconds'`);
    assert.match(sweep, /coach_messages_streaming_key/);
    const cascade = await explain(db, Prisma.sql`SELECT 1 FROM coach_threads WHERE "gameId" = ${1n}`);
    assert.match(cascade, /coach_threads_game_idx/);
    const tail = await explain(db, Prisma.sql`
      SELECT id FROM coach_messages WHERE "threadId" = ${1n} AND status IN ('COMPLETE', 'FALLBACK') ORDER BY "createdAt" DESC, id DESC LIMIT 21`);
    assert.match(tail, /coach_messages_threadId_createdAt_idx/);
    assert.doesNotMatch(`${retention}\n${sweep}\n${cascade}\n${tail}`, /Seq Scan/);
  });

  it("raw SQL: fillfactor 80 on usage, 70 on spend; lz4 on sentences; usage defaults are zero", async () => {
    const opts = await db.$queryRaw<{ t: string; o: string[] | null }[]>(Prisma.sql`
      SELECT relname AS t, reloptions AS o FROM pg_class WHERE relname IN ('coach_usage_days', 'coach_spend_days') ORDER BY 1`);
    assert.deepEqual(
      opts.map((r) => [r.t, r.o]),
      [
        ["coach_spend_days", ["fillfactor=70"]],
        ["coach_usage_days", ["fillfactor=80"]],
      ],
    );
    const comp = await db.$queryRaw<{ c: string }[]>(Prisma.sql`
      SELECT attcompression::text AS c FROM pg_attribute WHERE attrelid = 'coach_messages'::regclass AND attname = 'sentences'`);
    assert.equal(comp[0]!.c, "l");
    const u = await makeUser(db, "m7def");
    await db.$executeRaw(Prisma.sql`INSERT INTO coach_usage_days ("userId", day) VALUES (${u.id}, '2026-11-18')`);
    const row = await db.$queryRaw<Record<string, number>[]>(Prisma.sql`
      SELECT questions, "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "chatCostMicroUsd", "bgCostMicroUsd"
        FROM coach_usage_days WHERE "userId" = ${u.id}`);
    assert.ok(Object.values(row[0]!).every((v) => Number(v) === 0));
  });

  it("the precondition guard refuses a database without what P7 reads (proved inside a rolled-back transaction)", async () => {
    const sql = readFileSync(path.join(here, "../prisma/migrations/20261118070000_m7_coach/migration.sql"), "utf8");
    const guard = /DO \$\$\nDECLARE[\s\S]*?END \$\$;/.exec(sql)?.[0];
    assert.ok(guard, "the migration opens with its guard");
    await db.$executeRawUnsafe(guard!);
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE mistakes RENAME COLUMN texts TO texts_p7guard`);
        await tx.$executeRawUnsafe(guard!);
      }),
      /M7 preconditions missing .*mistakes\.texts/,
    );
    const still = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'mistakes' AND column_name = 'texts') AS ok`);
    assert.equal(still[0]!.ok, true, "rolled back");
  });

  // ── review-text.ts on the G-01 design game (P3 review seed, real grading) ──────────────────────────────────────

  describe("review-text on the G-01 game", () => {
    let gameId: bigint;
    let color: "w" | "b";
    let stored: ReviewContentV1;

    async function reviewRow() {
      const rows = await db.$queryRaw<{ content: unknown; status: string; model: string | null; pv: number | null }[]>(Prisma.sql`
        SELECT content, "textStatus" AS status, model, "promptVersion" AS pv FROM player_reviews WHERE "gameId" = ${gameId} AND color = ${color}`);
      return rows[0]!;
    }

    before(async () => {
      const email = `m7rt-${run}@test.invalid`;
      await db.$executeRaw(Prisma.sql`
        INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
        VALUES (${seededRef("m7-rt-user", run)}, ${`m7rt-${run}`}, ${`g-m7rt-${run}`}, ${email}, 'm7 review text', now())`);
      const refs = await writePersonaFixtures(db, email, ["GAME"]);
      const rows = await db.$queryRaw<{ id: bigint; color: "w" | "b" }[]>(Prisma.sql`
        SELECT g.id, gp.color FROM games g JOIN game_players gp ON gp."gameId" = g.id JOIN users u ON u.id = gp."userId"
         WHERE g."referenceId" = ${refs.GAME!} AND u.email = ${email}`);
      gameId = rows[0]!.id;
      color = rows[0]!.color;
      const row = await reviewRow();
      assert.equal(row.status, "TEMPLATE", "P3 wrote the template");
      stored = parseReviewContent(row.content)!;
      assert.ok(stored, "a valid ReviewContentV1");
      assert.equal(stored.source, "template");
      assert.ok(stored.moments.length >= 2, "the design game has key moments");
    });

    function llmPatch(c: ReviewContentV1): ReviewTextPatch {
      const [m0, m1] = c.moments;
      return {
        summary: [
          { t: "You were better out of the opening and kept the pressure through the middlegame.", v: true },
          { t: `Move ${Math.floor(m0!.ply / 2) + 1} turned the game.`, v: true },
        ],
        coachLine: { t: `The turning point came on move ${Math.floor(m0!.ply / 2) + 1}.`, v: true },
        moments: [
          { ply: m0!.ply, ask: "What is the most forcing idea here?", why: [{ t: "The engine's line wins material by force.", v: true }] },
          {
            ply: m1!.ply,
            plan: { attack: "Right instinct: attack.", defend: "Defending was too slow here.", trade: "Trading let the pressure go.", improve: "Improving a piece was too slow.", unsure: "Look for the most forcing move first." },
          },
        ],
      };
    }

    it("the SQL merge equals the TypeScript twin; READY, the model (left 40) and the prompt version are written", async () => {
      const patch = llmPatch(stored);
      const model = "provider-with-a-long-name/model-family-2026-preview:extended";
      const out = await writeReviewText(db, { gameId, color, promptVersion: 1, model, source: "llm", textStatus: "READY", patch });
      assert.equal(out.written, true);
      const row = await reviewRow();
      assert.deepEqual(row.content, applyReviewTextPatch(stored, patch, "llm"));
      ReviewContentV1.parse(row.content);
      assert.equal(row.status, "READY");
      assert.equal(row.model, model.slice(0, 40));
      assert.equal(row.pv, 1);
      const c = parseReviewContent(row.content)!;
      assert.equal(c.moments[0]!.judgement, stored.moments[0]!.judgement, "grading fields untouched");
      assert.equal(c.headline, stored.headline);
      assert.equal(c.moments[0]!.mistakeRef, stored.moments[0]!.mistakeRef);
      stored = c;
    });

    it("prompt version: an older version is refused, the same and a newer one write", async () => {
      await writeReviewText(db, { gameId, color, promptVersion: 3, model: "vendor/m", source: "llm", textStatus: "READY", patch: {} });
      const older = await writeReviewText(db, {
        gameId, color, promptVersion: 2, model: null, source: "template", textStatus: "TEMPLATE", patch: { summary: [{ t: "old", v: false }] },
      });
      assert.deepEqual(older, { written: false, reason: "newer_prompt", storedPromptVersion: 3 });
      assert.equal((await reviewRow()).pv, 3);
      // c784a075 (Round 9 clean-up item 1): a write that is not READY never replaces READY text of the same version.
      const kept = await writeReviewText(db, {
        gameId, color, promptVersion: 3, model: "vendor/m", source: "llm", textStatus: "FALLBACK",
        patch: { summary: [{ t: "Verified opening line.", v: true }, { t: "Template line.", v: false }] },
      });
      assert.deepEqual(kept, { written: false, reason: "ready_kept" });
      assert.equal((await reviewRow()).status, "READY");
      // The same version READY again rewrites (a retry or a regenerate).
      const same = await writeReviewText(db, {
        gameId, color, promptVersion: 3, model: "vendor/m", source: "llm", textStatus: "READY",
        patch: { summary: [{ t: "Verified opening line.", v: true }] },
      });
      assert.equal(same.written, true);
      assert.equal(parseReviewContent((await reviewRow()).content)!.summary[0]!.t, "Verified opening line.");
      // A newer version writes whatever its status (FALLBACK over READY of an older prompt).
      const newer = await writeReviewText(db, {
        gameId, color, promptVersion: 4, model: "vendor/m", source: "llm", textStatus: "FALLBACK",
        patch: { summary: [{ t: "Verified opening line.", v: true }, { t: "Template line.", v: false }] },
      });
      assert.equal(newer.written, true);
      const row = await reviewRow();
      assert.equal(row.status, "FALLBACK");
      assert.equal(row.pv, 4);
      assert.equal(parseReviewContent(row.content)!.summary[1]!.v, false);
    });

    it("refuses an unknown moment ply and an oversized document, leaving the row unchanged", async () => {
      const beforeRow = await reviewRow();
      const unknown = await writeReviewText(db, {
        gameId, color, promptVersion: 4, model: "vendor/m", source: "llm", textStatus: "FALLBACK", patch: { moments: [{ ply: 999, ask: "?" }] },
      });
      assert.deepEqual(unknown, { written: false, reason: "unknown_moment" });
      const wide = (n: number) => "…".repeat(n);
      const huge = await writeReviewText(db, {
        gameId, color, promptVersion: 4, model: "vendor/m", source: "llm", textStatus: "FALLBACK",
        patch: {
          summary: Array.from({ length: 4 }, () => ({ t: wide(400), v: true })),
          bestDecision: wide(200),
          moments: stored.moments.slice(0, 2).map((m) => ({ ply: m.ply, why: Array.from({ length: 3 }, () => ({ t: wide(400), v: true })) })),
        },
      });
      assert.equal(huge.written, false);
      assert.equal(huge.written === false && huge.reason, "too_large");
      assert.deepEqual(await reviewRow(), beforeRow);
    });

    it("a missing row and a row without a document are reported, not written", async () => {
      const missing = await writeReviewText(db, { gameId: 9_000_000_000n, color: "w", promptVersion: 1, model: null, source: "template", textStatus: "TEMPLATE", patch: {} });
      assert.deepEqual(missing, { written: false, reason: "missing" });
      const u = await makeUser(db, "m7nc");
      const g = await plainGame(db, u.id);
      await db.$executeRaw(Prisma.sql`INSERT INTO player_reviews ("gameId", color, "updatedAt") VALUES (${g.id}, 'w', now())`);
      const none = await writeReviewText(db, { gameId: g.id, color: "w", promptVersion: 1, model: null, source: "template", textStatus: "TEMPLATE", patch: {} });
      assert.deepEqual(none, { written: false, reason: "no_content" });
      const row = await db.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT "textStatus" AS s FROM player_reviews WHERE "gameId" = ${g.id}`);
      assert.equal(row[0]!.s, "PENDING");
    });

    it("replay_worker writes review text and the bank text of a G-01 moment (P5's MistakeTextV1)", { skip: WORKER_URL ? false : "TEST_WORKER_DATABASE_URL not set" }, async () => {
      assertLocalTestUrl(WORKER_URL!);
      const wk = createPrismaClient({ datasourceUrl: WORKER_URL });
      try {
        const out = await writeReviewText(wk, {
          gameId, color, promptVersion: 4, model: "vendor/m", source: "llm", textStatus: "READY",
          patch: { summary: [{ t: "Written by the worker role.", v: true }] },
        });
        assert.equal(out.written, true);
        // The moment's position, replayed from the stored moves with chess.js.
        const g = await db.$queryRaw<{ fen: string; moves: string; uid: bigint }[]>(Prisma.sql`
          SELECT g."startingFen" AS fen, g.moves, gp."userId" AS uid FROM games g JOIN game_players gp ON gp."gameId" = g.id AND gp.color = ${color}
           WHERE g.id = ${gameId}`);
        const m = stored.moments[0]!;
        const board = new Chess(g[0]!.fen);
        for (const uci of g[0]!.moves.split(" ").slice(0, m.ply)) board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        const ref = seededRef(`m7-mk-${++seq}`, run);
        await db.$executeRaw(Prisma.sql`
          INSERT INTO mistakes ("referenceId", "userId", "epdHash", color, fen, solution, "playedUci", judgement, source, "isPuzzle",
                                "primaryTheme", phase, "winBefore", "winAfterPlayed", "moveNumber", "lastGameId", "lastPly", "lastPlayedAt",
                                "lastOpponentName", "updatedAt")
          VALUES (${ref}, ${g[0]!.uid}, ${BigInt(seq) * 7919n}, ${color}, ${board.fen()}, ${m.bestUci}, ${m.playedUci}, 'BLUNDER', 'OWN_ERROR', false,
                  'hangingPiece', 'MIDDLEGAME', ${Math.round(m.winBefore)}, ${Math.round(m.winAfter)}, ${Math.floor(m.ply / 2) + 1}, ${gameId}, ${m.ply},
                  now(), 'tal_fan_77', now())`);
        const text = MistakeTextV1.parse({
          v: 1, hint: "Look for the most forcing move.", correct: "The engine's move wins material.", wrong: "This lets the attack go.",
          cost: "It cost the advantage.", model: "vendor/m", verifiedAt: new Date().toISOString(),
        });
        const updated = await wk.$executeRaw(Prisma.sql`
          UPDATE mistakes SET texts = ${JSON.stringify(text)}::jsonb, "textVerifiedAt" = now() WHERE "lastGameId" = ${gameId} AND "lastPly" = ${m.ply}`);
        assert.equal(updated, 1);
      } finally {
        await wk.$disconnect();
      }
    });
  });

  // ── Grants per role ─────────────────────────────────────────────────────────────────────────────────────────────

  it("replay_app (replay_app.p7.sql) runs the coach routes' writes: thread, ask, answer, stop, rating, both charges", { skip: APP_URL ? false : "TEST_APP_DATABASE_URL not set" }, async () => {
    assertLocalTestUrl(APP_URL!);
    const app = createPrismaClient({ datasourceUrl: APP_URL });
    try {
      const u = await makeUser(db, "m7app");
      const g = await plainGame(db, u.id);
      const t = await thread(app, u.id, "GAME", g.ref, g.id);
      const q = await message(app, t.id, u.id, { clientId: randomUUID() });
      const a = (await message(app, t.id, u.id, { role: "COACH", status: "STREAMING" }))!;
      await app.$executeRaw(Prisma.sql`
        UPDATE coach_messages SET status = 'COMPLETE', verified = true, "questionId" = ${q},
               sentences = ${JSON.stringify(buildSentences([{ t: "19.Qd2 let the knight on f5 survive.", v: true }]))}::jsonb,
               annotations = ${JSON.stringify(buildAnnotations({ arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: null }))}::jsonb,
               model = ${"vendor/model-name:variant"}, "promptVersion" = 1, "inputTokens" = 4100, "outputTokens" = 210, "costMicroUsd" = 6400,
               rating = 1, "stopRequestedAt" = now()
         WHERE id = ${a}`);
      const f = (await message(app, t.id, u.id, { role: "COACH", status: "FALLBACK" }))!;
      await app.$executeRaw(Prisma.sql`
        UPDATE coach_messages SET fallback = ${JSON.stringify(buildFallback({ reason: "unverified", text: "I'm not certain about this one.", engineLine: null }))}::jsonb,
               "failedRules" = ${["V2", "V7"]}::text[] WHERE id = ${f}`);
      // The end-of-stream charge (plan 8.9), twice: the counters add up.
      for (let i = 0; i < 2; i++) {
        await app.$transaction([
          app.$executeRaw(Prisma.sql`
            INSERT INTO coach_usage_days ("userId", day, questions, "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "chatCostMicroUsd")
            VALUES (${u.id}, '2026-11-18', 1, 4100, 210, 2300, 0, 6400)
            ON CONFLICT ("userId", day) DO UPDATE SET
              questions = coach_usage_days.questions + EXCLUDED.questions,
              "inputTokens" = coach_usage_days."inputTokens" + EXCLUDED."inputTokens",
              "outputTokens" = coach_usage_days."outputTokens" + EXCLUDED."outputTokens",
              "cacheReadTokens" = coach_usage_days."cacheReadTokens" + EXCLUDED."cacheReadTokens",
              "cacheWriteTokens" = coach_usage_days."cacheWriteTokens" + EXCLUDED."cacheWriteTokens",
              "chatCostMicroUsd" = coach_usage_days."chatCostMicroUsd" + EXCLUDED."chatCostMicroUsd"`),
          app.$executeRaw(Prisma.sql`
            INSERT INTO coach_spend_days (day, "chatCostMicroUsd", answers) VALUES ('2098-12-31', 6400, 1)
            ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = coach_spend_days."chatCostMicroUsd" + EXCLUDED."chatCostMicroUsd",
              answers = coach_spend_days.answers + 1`),
        ]);
      }
      const usage = await app.$queryRaw<{ q: number; c: number }[]>(Prisma.sql`
        SELECT questions AS q, "chatCostMicroUsd" AS c FROM coach_usage_days WHERE "userId" = ${u.id} AND day = '2026-11-18'`);
      assert.deepEqual(usage[0], { q: 2, c: 12800 });
      const read = await app.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT count(*)::int AS n FROM coach_messages WHERE "threadId" = ${t.id} AND status IN ('COMPLETE', 'FALLBACK')`);
      assert.equal(read[0]!.n, 3);
      assert.equal(await app.$executeRaw(Prisma.sql`DELETE FROM coach_threads WHERE id = ${t.id}`), 1);
    } finally {
      await app.$disconnect();
    }
  });

  it("replay_worker (replay_worker.p7.sql): sweeps, prunes, charges bg cost and tomorrow's budget; never reads coach text", { skip: WORKER_URL ? false : "TEST_WORKER_DATABASE_URL not set" }, async () => {
    assertLocalTestUrl(WORKER_URL!);
    const wk = createPrismaClient({ datasourceUrl: WORKER_URL });
    try {
      const u = await makeUser(db, "m7wk");
      const t = await thread(db, u.id, "GENERAL", "general", null);
      const stale = (await message(db, t.id, u.id, { role: "COACH", status: "STREAMING", createdAt: "2026-11-18T06:00:00Z" }))!;
      const old = (await message(db, t.id, u.id, { createdAt: "2025-01-01T00:00:00Z", clientId: randomUUID() }))!;
      const fresh = (await message(db, t.id, u.id, { clientId: randomUUID() }))!;
      // (3) the STREAMING > 90 s sweep and (1) the 180-day retention, the plan's statement shapes.
      const swept = await wk.$executeRaw(Prisma.sql`
        UPDATE coach_messages SET status = 'FAILED'
         WHERE status = 'STREAMING' AND "createdAt" < (now() AT TIME ZONE 'UTC') - interval '90 seconds' AND "userId" = ${u.id}`);
      assert.equal(swept, 1);
      const pruned = await wk.$executeRaw(Prisma.sql`
        DELETE FROM coach_messages WHERE id IN (
          SELECT id FROM coach_messages WHERE "createdAt" < (now() AT TIME ZONE 'UTC') - interval '180 days' AND "userId" = ${u.id} LIMIT 5000)`);
      assert.equal(pruned, 1);
      const left = await db.$queryRaw<{ id: bigint; status: string }[]>(Prisma.sql`
        SELECT id, status::text AS status FROM coach_messages WHERE "threadId" = ${t.id} ORDER BY id`);
      assert.deepEqual(left.map((r) => [r.id, r.status]), [[stale, "FAILED"], [fresh, "COMPLETE"]]);
      assert.ok(!left.some((r) => r.id === old));

      // REVIEW_TEXT's model cost on the member's review-text budget (M7b, FIX-3) and the org day; tomorrow's budget row.
      await wk.$executeRaw(Prisma.sql`
        INSERT INTO coach_review_text_days AS d ("userId", day, texts, "costMicroUsd") VALUES (${u.id}, '2026-11-18', 1, 550)
        ON CONFLICT ("userId", day) DO UPDATE SET texts = d.texts + 1, "costMicroUsd" = d."costMicroUsd" + EXCLUDED."costMicroUsd"`);
      await wk.$executeRaw(Prisma.sql`
        INSERT INTO coach_spend_days (day, "bgCostMicroUsd") VALUES ('2098-12-30', 550)
        ON CONFLICT (day) DO UPDATE SET "bgCostMicroUsd" = coach_spend_days."bgCostMicroUsd" + EXCLUDED."bgCostMicroUsd"`);
      const entitled = await countEntitledMembers(wk);
      assert.equal(entitled, await countEntitledMembers(db), "the worker counts what the owner counts");
      const floor = 5_000_000n;
      const perMember = 80_000n;
      const max = 50_000_000n;
      await wk.$executeRaw(Prisma.sql`
        INSERT INTO coach_spend_days (day, "budgetMicroUsd")
        VALUES ('2098-12-29', LEAST(${max}::bigint, GREATEST(${floor}::bigint, ${perMember}::bigint * ${entitled}::bigint)))
        ON CONFLICT (day) DO UPDATE SET "budgetMicroUsd" = EXCLUDED."budgetMicroUsd"`);
      const budget = await db.$queryRaw<{ b: bigint }[]>(Prisma.sql`SELECT "budgetMicroUsd" AS b FROM coach_spend_days WHERE day = '2098-12-29'`);
      const expected = [floor, perMember * BigInt(entitled)].reduce((a, b) => (a > b ? a : b));
      assert.equal(budget[0]!.b, expected < max ? expected : max);
      // (2) the 400-day prune of both meters.
      await db.$executeRaw(Prisma.sql`INSERT INTO coach_usage_days ("userId", day) VALUES (${u.id}, '2024-01-01')`);
      assert.equal(await wk.$executeRaw(Prisma.sql`
        DELETE FROM coach_usage_days WHERE day < ((now() AT TIME ZONE 'UTC')::date - 400) AND "userId" = ${u.id}`), 1);
      await wk.$executeRaw(Prisma.sql`DELETE FROM coach_spend_days WHERE day < ((now() AT TIME ZONE 'UTC')::date - 400)`);

      // What the worker can never do.
      assert.equal(await errorCode(wk.$queryRaw(Prisma.sql`SELECT text FROM coach_messages LIMIT 1`)), "42501");
      assert.equal(await errorCode(wk.$queryRaw(Prisma.sql`SELECT sentences FROM coach_messages LIMIT 1`)), "42501");
      // FIX-3 M8: the retention may read a thread's id and lastMessageAt and delete it, never its subject.
      assert.equal(await errorCode(wk.$queryRaw(Prisma.sql`SELECT "subjectKey" FROM coach_threads LIMIT 1`)), "42501");
      assert.equal(await errorCode(wk.$queryRaw(Prisma.sql`SELECT "referenceId" FROM coach_threads LIMIT 1`)), "42501");
      assert.equal(await errorCode(wk.$executeRaw(Prisma.sql`UPDATE coach_threads SET "lastMessageAt" = now() WHERE id = ${t.id}`)), "42501");
      // M7b: the worker no longer writes the member's chat meter at all (review text has its own budget).
      assert.equal(await errorCode(wk.$executeRaw(Prisma.sql`
        UPDATE coach_usage_days SET "bgCostMicroUsd" = 0 WHERE "userId" = ${u.id}`)), "42501");
      assert.equal(await errorCode(message(wk, t.id, u.id, { role: "COACH" })), "42501");
      assert.equal(await errorCode(wk.$executeRaw(Prisma.sql`
        UPDATE coach_usage_days SET "chatCostMicroUsd" = 0, questions = 0 WHERE "userId" = ${u.id}`)), "42501");
      assert.equal(await errorCode(wk.$executeRaw(Prisma.sql`UPDATE coach_spend_days SET answers = 0 WHERE day = '2098-12-30'`)), "42501");
    } finally {
      await wk.$disconnect();
    }
  });

  // ── entitled-sql.ts vs the web's isEntitled ─────────────────────────────────────────────────────────────────────

  it("entitled-sql agrees with isEntitled on the same rows (both forms, the business clock and the database clock)", async () => {
    const statuses = [null, "active", "pending", "paused", "cancelled", "failed", "expired", "on_hold", "past_due"];
    const now = new Date();
    const ends = [null, new Date(now.getTime() - 86_400_000), new Date(now.getTime() + 86_400_000)];
    const rows: { status: string | null; cancel: boolean; end: Date | null }[] = [];
    for (const status of statuses) for (const cancel of [false, true]) for (const end of ends) rows.push({ status, cancel, end });
    assert.equal(rows.length, 54);
    const ids: bigint[] = [];
    for (const r of rows) {
      const u = await makeUser(db, "m7ent", { stats: false });
      await db.$executeRaw(Prisma.sql`
        UPDATE users SET "subscriptionStatus" = ${r.status}, "cancelAtPeriodEnd" = ${r.cancel},
               "currentPeriodEnd" = (${r.end?.toISOString() ?? null}::timestamptz AT TIME ZONE 'UTC') WHERE id = ${u.id}`);
      ids.push(u.id);
    }
    const viaPrisma = await db.$queryRaw<{ id: bigint; e: boolean }[]>(Prisma.sql`
      SELECT u.id, ${entitledSql("u", now)} AS e FROM users u WHERE u.id = ANY(${ids}::bigint[]) ORDER BY u.id`);
    const viaText = await db.$queryRawUnsafe<{ id: bigint; e: boolean }[]>(
      `SELECT usr.id, ${entitledSqlText("usr", "$2::timestamp")} AS e FROM users usr WHERE usr.id = ANY($1::bigint[]) ORDER BY usr.id`,
      ids,
      now.toISOString().replace("T", " ").replace("Z", ""),
    );
    const viaDbClock = await db.$queryRaw<{ id: bigint; e: boolean }[]>(Prisma.sql`
      SELECT u.id, ${entitledSql("u")} AS e FROM users u WHERE u.id = ANY(${ids}::bigint[]) ORDER BY u.id`);
    const js = rows.map((r) => isEntitled({ subscriptionStatus: r.status, cancelAtPeriodEnd: r.cancel, currentPeriodEnd: r.end }, now));
    assert.deepEqual(viaPrisma.map((r) => r.e), js);
    assert.deepEqual(viaText.map((r) => r.e), js);
    assert.deepEqual(viaDbClock.map((r) => r.e), js);
    // active ×6 (any flag, any period end), a scheduled cancel with a future end ×1, on_hold and past_due with a future end ×2 each
    assert.equal(js.filter(Boolean).length, 6 + 1 + 2 + 2);
  });

  it("P10 (D6): a pause window removes access in both forms, exactly like the web's isInPauseWindow", async () => {
    const now = new Date();
    const day = 86_400_000;
    const future = new Date(now.getTime() + 30 * day);
    // [pausedFrom, pausedUntil): before, inside (from = now counts), at the end (until = now: access back), after, unset.
    const windows: { from: Date | null; until: Date | null }[] = [
      { from: new Date(now.getTime() + day), until: new Date(now.getTime() + 31 * day) },
      { from: new Date(now.getTime() - 2 * day), until: new Date(now.getTime() + 28 * day) },
      { from: now, until: new Date(now.getTime() + 30 * day) },
      { from: new Date(now.getTime() - 30 * day), until: now },
      { from: new Date(now.getTime() - 40 * day), until: new Date(now.getTime() - 10 * day) },
      { from: null, until: null },
    ];
    const ids: bigint[] = [];
    const rows: { status: string; cancel: boolean; end: Date; from: Date | null; until: Date | null }[] = [];
    for (const status of ["active", "past_due", "cancelled"]) {
      for (const w of windows) {
        const u = await makeUser(db, "m7pause", { stats: false });
        const r = { status, cancel: status === "cancelled", end: future, from: w.from, until: w.until };
        await db.$executeRaw(Prisma.sql`
          UPDATE users SET "subscriptionStatus" = ${r.status}, "cancelAtPeriodEnd" = ${r.cancel},
                 "currentPeriodEnd" = (${r.end.toISOString()}::timestamptz AT TIME ZONE 'UTC'),
                 "pausedFrom" = (${r.from?.toISOString() ?? null}::timestamptz AT TIME ZONE 'UTC'),
                 "pausedUntil" = (${r.until?.toISOString() ?? null}::timestamptz AT TIME ZONE 'UTC') WHERE id = ${u.id}`);
        ids.push(u.id);
        rows.push(r);
      }
    }
    const viaPrisma = await db.$queryRaw<{ id: bigint; e: boolean }[]>(Prisma.sql`
      SELECT u.id, ${entitledSql("u", now)} AS e FROM users u WHERE u.id = ANY(${ids}::bigint[]) ORDER BY u.id`);
    const viaText = await db.$queryRawUnsafe<{ id: bigint; e: boolean }[]>(
      `SELECT usr.id, ${entitledSqlText("usr", "$2::timestamp")} AS e FROM users usr WHERE usr.id = ANY($1::bigint[]) ORDER BY usr.id`,
      ids,
      now.toISOString().replace("T", " ").replace("Z", ""),
    );
    const js = rows.map((r) =>
      isEntitled({ subscriptionStatus: r.status, cancelAtPeriodEnd: r.cancel, currentPeriodEnd: r.end, pausedFrom: r.from, pausedUntil: r.until }, now),
    );
    assert.deepEqual(viaPrisma.map((r) => r.e), js);
    assert.deepEqual(viaText.map((r) => r.e), js);
    // Per status: the two windows that contain `now` deny; the other four keep access.
    assert.deepEqual(js, [true, false, false, true, true, true, true, false, false, true, true, true, true, false, false, true, true, true]);
  });
});
