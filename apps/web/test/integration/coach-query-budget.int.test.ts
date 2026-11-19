/**
 * The coach's query budget and plans on a real Postgres (phase-07 plan §9.2; architecture §1.6.7 "one query budget per
 * screen", critique-api-perf §5 "index existence check"):
 *   - CO-3 pre-stream ≤ 6 statements (game and general threads, cold breaker, the real rate limiter), the CTE one
 *     round trip before the stream opens; CO-4 the same; after the stream: one mid-stream update per 3 sentences, one
 *     end transaction and the quota read;
 *   - EXPLAIN (enable_seqscan off) of every statement the pipeline runs: no Seq Scan on coach_messages, game_players or
 *     the other hot tables (the partial uniques, the threadId index, the PKs and unique refs are used).
 *
 * Data: the P3 review seed's G-01 game and answers written by CO-3; P5's bank tables for the general facts.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma } from "@repo/db";
import { inlineStatement, planIssues, type PlanNode } from "../../../../packages/db/scripts/explain-hot";
import { askWorld, frameOf, g01Ask, type Member } from "../api/coach/ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const HOT = ["coach_messages", "coach_threads", "coach_usage_days", "coach_spend_days", "game_players", "games", "game_analyses", "player_reviews", "users", "training_cards"];

describe("coach query budget and plans (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  let member: Member;
  let game: string;
  let mod!: typeof import("@/lib/coach/ask.server");

  before(async () => {
    await w.setup();
    mod = await import("@/lib/coach/ask.server");
    member = await w.member("budget");
    game = (await w.games(member, ["GAME", "CLEAN"])).GAME!;
  });
  after(() => w.teardown());

  /** Statements the pipeline runs through its db / tx, split at the moment the stream body opens. */
  function counting() {
    const base = mod.defaultAskDeps();
    const seen = { stream: false, pre: 0, post: 0, tx: 0 };
    const deps = {
      db: {
        $queryRaw: <T>(sql: Prisma.Sql) => {
          if (seen.stream) seen.post += 1;
          else seen.pre += 1;
          return base.db.$queryRaw<T>(sql);
        },
        $executeRaw: (sql: Prisma.Sql) => base.db.$executeRaw(sql),
      },
      tx: async (statements: readonly Prisma.Sql[]) => {
        seen.tx += 1;
        seen.post += statements.length;
        return base.tx(statements);
      },
    };
    return { deps, seen };
  }

  it("CO-3 pre-stream ≤ 6 statements (game thread, cold breaker, real limiter); after it: one transaction and the quota read", async (t) => {
    (await import("@/lib/coach/breaker.server")).coachBreaker.reset();
    const { deps, seen } = counting();
    const r = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" }), {
      realRateLimit: true,
      deps,
      onFrame: (f) => {
        if (f.event === "meta") seen.stream = true;
      },
    });
    assert.equal(r.status, 200, r.text);
    const routeCount = Number(r.log?.dbStatements);
    assert.ok(routeCount <= 6, `route() counted ${routeCount} pre-stream statements`);
    assert.ok(seen.pre <= 4, `pipeline pre-stream statements ${seen.pre}`);
    assert.equal(seen.tx, 1, "one end transaction");
    const sentences = r.frames.filter((f) => f.event === "sentence").length;
    assert.ok(seen.post <= 4 + 1 + Math.floor(sentences / 3), `after the stream opened: ${seen.post}`);
    t.diagnostic(`CO-3 game: route ${routeCount} pre-stream statements (pipeline ${seen.pre}), ${seen.post} after (1 transaction, ${sentences} sentences)`);
  });

  it("CO-3 general thread ≤ 6 (recent games + bank counts as context) and CO-4 ≤ 6", async (t) => {
    (await import("@/lib/coach/breaker.server")).coachBreaker.reset();
    const general = await w.ask(member, { clientId: randomUUID(), scope: "general", kind: "typed", question: "What should I study?" }, { realRateLimit: true });
    assert.equal(general.status, 200, general.text);
    assert.ok(Number(general.log?.dbStatements) <= 6, `general: ${general.log?.dbStatements}`);
    const fb = await w.ask(member, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why, once more?" }), { fault: "unverified_twice" });
    (await import("@/lib/coach/breaker.server")).coachBreaker.reset();
    const retry = await w.retry(member, frameOf(fb.frames, "meta")!.data.coachMessageRef, { realRateLimit: true });
    assert.equal(retry.status, 200, retry.text);
    assert.ok(Number(retry.log?.dbStatements) <= 6, `retry: ${retry.log?.dbStatements}`);
    t.diagnostic(`CO-3 general: ${general.log?.dbStatements} pre-stream statements; CO-4: ${retry.log?.dbStatements}`);
  });

  it("EXPLAIN: no Seq Scan on the hot tables for any statement of the pipeline", async () => {
    const p = await import("@/lib/coach/persist.server");
    const ctx = await import("@/lib/coach/context.server");
    const { usageSql } = await import("@/lib/coach/quota.server");
    const g = await w.coachGame(member, game);
    const thread = await w.db.coachThread.findFirstOrThrow({ where: { userId: member.id, kind: "GAME" } });
    const msg = await w.db.coachMessage.findFirstOrThrow({ where: { userId: member.id, role: "COACH" } });
    const now = new Date();
    const insert = (clientId: string) =>
      p.askPrestreamSql({
        userId: member.id,
        clientId,
        now,
        thread: { ref: p.newRef(), kind: "GAME", subjectKey: game, gameId: g.gameId },
        userRef: p.newRef(),
        coachRef: p.newRef(),
        kind: "CHIP",
        chipKey: "why_marked",
        ply: 36,
        fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
        whatIfUci: null,
        question: "Why was 19.Qd2 a miss?",
        promptVersion: 1,
      });
    const existing = (await w.db.coachMessage.findFirstOrThrow({ where: { userId: member.id, role: "USER" } })).clientId!;
    const statements: [string, Prisma.Sql][] = [
      ["CO-3 pre-stream CTE (new question)", insert(randomUUID())],
      ["CO-3 pre-stream CTE (a repeated clientId)", insert(existing)],
      ["CO-3 game context", ctx.coachGameSql(member.id, game)],
      ["CO-3 general context", ctx.recentGamesSql(member.id, now, 5)],
      ["CO-3 bank counts", p.bankStatsSql(member.id, now)],
      ["usage", usageSql(member.id, { monthStart: now.toISOString().slice(0, 8) + "01", trial: false, timeZone: "UTC" })],
      ["CO-4 target", p.retryTargetSql(member.id, msg.referenceId)],
      ["CO-4 claim", p.retryClaimSql({ userId: member.id, coachMessageId: msg.id, questionId: msg.questionId, now, promptVersion: 1 })],
      ["mid-stream update", p.midStreamSql(msg.id, [{ t: "Rxf5 wins a whole piece.", v: true }])],
      ["stop probe", p.stopProbeSql(msg.id)],
      ...p
        .finalSql({
          userId: member.id,
          coachMessageId: msg.id,
          threadId: thread.id,
          now,
          status: "COMPLETE",
          sentences: [{ t: "Rxf5 wins a whole piece.", v: true }],
          verified: true,
          fallback: null,
          annotations: null,
          model: "mock",
          tokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
          costMicroUsd: 1,
          latencyMs: 1,
          firstSentenceMs: 1,
          toolRounds: 0,
          regenerated: false,
          failedRules: [],
          promptVersion: 1,
          day: now.toISOString().slice(0, 10),
          counted: true,
        })
        .map((s, i) => [`end transaction #${i + 1}`, s] as [string, Prisma.Sql]),
    ];
    const failures: string[] = [];
    for (const [name, sql] of statements) {
      let plan: PlanNode | null = null;
      await w.db
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
          const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": [{ Plan: PlanNode }] }[]>(`EXPLAIN (FORMAT JSON) ${inlineStatement({ text: sql.text, values: sql.values })}`);
          plan = r[0]!["QUERY PLAN"][0].Plan;
          throw new Error("rollback");
        })
        .catch((e: unknown) => {
          if (!(e instanceof Error) || e.message !== "rollback") throw e;
        });
      const { problems } = planIssues(plan!, { noSeqScan: HOT, noSort: [] });
      if (problems.length) failures.push(`${name}: ${problems.join("; ")}`);
      if (name.startsWith("CO-3 pre-stream")) {
        const text = JSON.stringify(plan);
        assert.match(text, /coach_messages_streaming_key/, `${name}: the one-in-flight index`);
        assert.match(text, /coach_messages_user_client_key/, `${name}: the idempotency index`);
        assert.match(text, /coach_messages_threadId_createdAt_idx/, `${name}: the history index`);
      }
    }
    assert.deepEqual(failures, []);
  });
});
