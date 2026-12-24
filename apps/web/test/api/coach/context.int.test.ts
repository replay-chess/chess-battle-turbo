/**
 * CO-1 GET /api/coach/context on a real Postgres (phase-07 plan §5.1-§5.2, §5.4, §7.2, §9.2, §12.3): the game context
 * of the P3 review seed's G-01 game for its member (no thread → thread with history oldest → newest, the earned
 * `v:true` sentences, a fallback in history; `ply` adds the PlyView; an LLM-verified review makes the explain card
 * `cached`), the quota from `coach_usage_days` in the member's zone and for a trialist, the analysis states (an
 * unanalysed game: `none`, no PlyView), the general scope (newest analysed game, general chips), ≤ 4 statements and
 * p95 ≤ 40 ms locally, `private, no-store` (never max-age), and 404 for a non-player, an admin who did not play, an
 * unknown ref and the flag off. Plans: every P7-D1 statement (CO-1's three, CO-2, CO-5, CO-7, CO-9, CO-8, the breaker
 * read) keeps an index path with `enable_seqscan` off, as packages/db/scripts/explain-hot.ts checks P3's. Data: members written here, games from the review seed's persona writer, coach rows
 * whose sentences pass the verifier on the stored game.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CoachContext } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { Prisma } from "@repo/db";
import { writeReviewText } from "@repo/db/review-text";
import { inlineStatement, planIssues, type PlanNode } from "../../../../../packages/db/scripts/explain-hot";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const Ok = ok(CoachContext);

describe("CO-1 coach context (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let refs: Record<string, string>;

  before(async () => {
    await w.setup();
    owner = await w.member("ctx-owner", { timeZone: "Asia/Kolkata" });
    stranger = await w.member("ctx-stranger");
    refs = await w.games(owner);
    await w.games(stranger, ["CLEAN"]);
  });
  after(() => w.teardown());

  const get = (m: Member, query: Record<string, string>, init: Parameters<typeof w.call>[4] = {}) =>
    w.call("context", "GET", "/api/coach/context", m, { query, ...init });

  it("a game with no thread yet: game, analysis done, quota ok, no messages; private, no-store", async () => {
    const r = await get(owner, { scope: "game", gameRef: refs.GAME! });
    assert.equal(r.res.status, 200, await r.res.clone().text());
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    assertNoMaxAge(r.res, "CO-1");
    const ctx = Ok.parse(await r.json()).data;
    assert.equal(ctx.scope, "game");
    assert.equal(ctx.thread, null);
    assert.deepEqual(ctx.messages, []);
    const [gp] = await w.db.$queryRaw<{ me: number | null; opp: number | null }[]>`
      SELECT gp."ratingBefore"::int AS me, gp."opponentRating"::int AS opp FROM game_players gp JOIN games g ON g.id = gp."gameId"
       WHERE g."referenceId" = ${refs.GAME!} AND gp."userId" = ${owner.id}`;
    assert.deepEqual(ctx.game, {
      ref: refs.GAME,
      opponentName: "tal_fan_77",
      userRating: gp!.me,
      opponentRating: gp!.opp,
      // The bars' labels by the review's rule (a member opponent: no "≈"; this persona's pool is not provisional).
      ...(gp!.me !== null ? { userRatingLabel: ctx.game!.userRatingLabel } : {}),
      ...(gp!.opp !== null ? { opponentRatingLabel: String(gp!.opp) } : {}),
      userColor: "w",
      result: "loss",
      openingName: ctx.game!.openingName,
    });
    if (gp!.me !== null) assert.match(ctx.game!.userRatingLabel ?? "", new RegExp(`^${gp!.me}\\??$`));
    assert.equal(ctx.analysis.status, "done");
    assert.equal(ctx.analysis.totalPlies, G01.game.moves.length);
    assert.equal(ctx.quota.state, "ok");
    assert.equal(ctx.quota.label, "ENGINE-CHECKED ANSWERS");
    assert.equal(ctx.plyView, undefined, "ply-free without ?ply (D20)");
    assert.deepEqual(ctx.limits, { questionMaxChars: 500 });
  });

  it("history oldest → newest, the earned sentences and a fallback; ?ply adds the PlyView", async () => {
    const t = await w.thread(owner, { gameRef: refs.GAME! });
    const sentences = await w.verifiedG01(owner, refs.GAME!);
    const a = await w.qa(owner, t.id, { question: "Why was 19.Qd2 a miss?", sentences });
    const view = (await w.ctx.getCoachPage(w.viewerOf(owner), { scope: "game", gameRef: refs.GAME!, ply: 36 }, { now: new Date(), db: w.rawDb, flags: { coach: true } as never }))!.plyView!;
    const b = await w.qa(owner, t.id, { question: "What’s the plan here?", sentences: [], status: "FALLBACK", fallbackText: "I’m not certain about this one.", engineLine: view.engineLine });
    const r = await get(owner, { scope: "game", gameRef: refs.GAME!, ply: "36", explain: "1" });
    const ctx = Ok.parse(await r.json()).data;
    assert.equal(ctx.thread?.ref, t.referenceId);
    assert.equal(ctx.thread?.title, "Your game vs tal_fan_77");
    assert.deepEqual(ctx.messages.map((m) => m.ref), [a.user.ref, a.coach.ref, b.user.ref, b.coach.ref]);
    assert.deepEqual(ctx.messages[1]!.sentences, sentences);
    assert.equal(ctx.messages[1]!.verified, true);
    assert.equal(ctx.messages[3]!.status, "fallback");
    assert.deepEqual(ctx.messages[3]!.fallback?.engineLine, view.engineLine);
    assert.equal(ctx.nextCursor, null);
    assert.equal(ctx.plyView?.ply, 36);
    // Round 7 D3 (CAT-11): with the explain card the board's label names the move it explains.
    assert.equal(ctx.plyView?.position.label, "Before 19.Qd2 · White to move");
    assert.equal(ctx.plyView?.explain?.question, "Why was 19.Qd2 a miss?");
    assert.equal(ctx.plyView?.explain?.cached, false, "the review text is still the template");
  });

  it("native 08 B3: view=1 answers the per-ply view of the ply the page opens at; without it the context stays ply-free", async () => {
    const page = (await w.ctx.getCoachPage(w.viewerOf(owner), { scope: "game", gameRef: refs.GAME! }, { now: new Date(), db: w.rawDb, flags: { coach: true } as never }))!;
    const ctx = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.GAME!, view: "1" })).json()).data;
    assert.ok(ctx.plyView, "a view without naming a ply");
    assert.equal(ctx.plyView.ply, page.plyView!.ply);
    assert.deepEqual(ctx.plyView.position, page.plyView!.position);
    assert.equal(Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.GAME!, view: "0" })).json()).data.plyView, undefined);
    assert.equal((await get(owner, { scope: "game", gameRef: refs.GAME!, view: "yes" })).res.status, 400);
  });

  it("an LLM-verified review (written through @repo/db/review-text) makes the explain card answer from storage", async () => {
    const game = await w.coachGame(owner, refs.GAME!);
    const sentences = await w.verifiedG01(owner, refs.GAME!);
    const out = await writeReviewText(w.db, {
      gameId: game.gameId,
      color: "w",
      promptVersion: 1,
      model: "mock",
      source: "llm",
      textStatus: "READY",
      patch: { moments: [{ ply: G01.askedPly, why: sentences.slice(0, 3) }] },
    });
    assert.equal(out.written, true, JSON.stringify(out));
    const ctx = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.GAME!, ply: "36", explain: "1" })).json()).data;
    assert.equal(ctx.plyView?.explain?.cached, true);
  });

  it("the quota counts the member's local day (Asia/Kolkata) from coach_usage_days", async () => {
    const now = new Date("2026-11-18T19:00:00Z"); // 00:30 on the 19th in Kolkata
    await w.usage(owner, [{ day: "2026-11-18", questions: 30 }, { day: "2026-11-19", questions: 27, chat: 1000 }]);
    const ctx = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.GAME! }, { now })).json()).data;
    assert.equal(ctx.quota.state, "low");
    assert.equal(ctx.quota.remainingToday, 3);
    assert.equal(ctx.quota.remainingPeriod, 150 - 57);
    assert.equal(ctx.quota.label, "3 LEFT TODAY");
    assert.equal(ctx.quota.resetsAt, "2026-11-19T18:30:00.000Z");
    await w.usage(owner, [{ day: "2026-11-19", questions: 30, chat: 1000 }]);
    const capped = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.GAME! }, { now })).json()).data;
    assert.deepEqual([capped.quota.state, capped.quota.scope, capped.quota.label], ["reached", "day", "FAIR-USE PAUSE"]);
  });

  it("a trialist is metered over the trial from users.trialStartedAt (a trial across a month boundary)", async () => {
    const start = new Date("2026-10-29T17:00:00Z");
    const end = new Date("2026-11-05T17:00:00Z");
    const t = await w.member("ctx-trial", { timeZone: "America/Los_Angeles", trialStartedAt: start, trialEndsAt: end });
    const tRefs = await w.games(t, ["GAME"]);
    await w.usage(t, [{ day: "2026-10-29", questions: 10 }, { day: "2026-10-30", questions: 10 }, { day: "2026-10-31", questions: 10 }, { day: "2026-11-01", questions: 10 }]);
    const r = await get(t, { scope: "game", gameRef: tRefs.GAME! }, { now: new Date("2026-11-02T18:00:00Z"), viewer: w.trialViewerOf(t, end) });
    const ctx = Ok.parse(await r.json()).data;
    assert.deepEqual([ctx.quota.period, ctx.quota.state, ctx.quota.scope, ctx.quota.resetsAt], ["trial", "reached", "trial", end.toISOString()]);
  });

  it("an unanalysed game: analysis none and no PlyView even with ?ply", async () => {
    const ctx = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.UNANALYSED!, ply: "4" })).json()).data;
    assert.equal(ctx.analysis.status, "none");
    assert.equal(ctx.plyView, undefined);
  });

  it("the general scope: the newest analysed game's board with the general chips", async () => {
    const r = await get(owner, { scope: "general", ply: "0" });
    const ctx = Ok.parse(await r.json()).data;
    assert.equal(ctx.scope, "general");
    assert.equal(ctx.game, null);
    // The bars show the board's game (verify-1 UI 14): the newest analysed game's real opponent, not a placeholder.
    assert.ok(ctx.latestGame, "latestGame");
    assert.notEqual(ctx.latestGame!.opponentName, "");
    assert.match(ctx.latestGame!.userColor, /^[wb]$/);
    assert.equal(ctx.analysis.status, "done");
    assert.equal(ctx.plyView?.explain, null);
    assert.ok((ctx.plyView?.suggestions.length ?? 0) > 0);
    assert.ok(ctx.plyView!.suggestions.every((s) => ["lost_last", "study_week", "explain_opening", "best_move_week"].includes(s.key)));
    const none = await w.member("ctx-nogames");
    const empty = Ok.parse(await (await get(none, { scope: "general" })).json()).data;
    assert.deepEqual([empty.analysis.status, empty.plyView, empty.thread, empty.latestGame], ["none", undefined, null, null]);
  });

  it("≤ 4 statements per request and p95 ≤ 40 ms locally (game and general)", async () => {
    for (const query of [{ scope: "game", gameRef: refs.GAME! }, { scope: "general" }] as Record<string, string>[]) {
      const times: number[] = [];
      for (let i = 0; i < 30; i++) {
        const t0 = performance.now();
        const r = await get(owner, query);
        const ms = performance.now() - t0;
        assert.equal(r.res.status, 200);
        const log = r.recorded.logs.find((l) => l.message === "api")!.context;
        assert.ok(Number(log.dbStatements) >= 3 && Number(log.dbStatements) <= 4, `${query.scope}: ${log.dbStatements} statements`);
        if (i >= 5) times.push(ms); // the first requests warm the pool and the module caches
      }
      times.sort((x, y) => x - y);
      const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
      console.log(`CO-1 ${query.scope}: p95 ${p95.toFixed(1)} ms over ${times.length} requests`);
      assert.ok(p95 <= 40, `${query.scope}: p95 ${p95.toFixed(1)} ms`);
    }
  });

  it("every D1 statement keeps an index path (no Seq Scan on a coach or game table)", async () => {
    const { coachGameSql, recentGamesSql, threadTailSql } = w.ctx;
    const threads = await import("@/lib/coach/threads.server");
    const { usageSql } = await import("@/lib/coach/quota.server");
    const { spendSql } = await import("@/lib/coach/breaker.server");
    const { suggestionFactsSql } = await import("@/lib/coach/suggestions.server");
    const HOT = ["games", "game_players", "game_analyses", "player_reviews", "coach_threads", "coach_messages", "coach_usage_days", "coach_spend_days", "users"];
    const ref = "cexplain00000000000000000";
    const now = new Date("2026-11-18T12:00:00Z");
    const statements: [string, Prisma.Sql][] = [
      ["CO-1 game read", coachGameSql(owner.id, refs.GAME!)],
      ["CO-1 general read", recentGamesSql(owner.id, now, 1)],
      ["CO-1 thread + tail", threadTailSql(owner.id, "GAME", refs.GAME!, 20)],
      ["CO-1 usage (trial)", usageSql(owner.id, { monthStart: "2026-11-01", trial: true, timeZone: "Asia/Kolkata" })],
      ["CO-2 page with a cursor", Prisma.sql`SELECT t."referenceId", m.* FROM coach_threads t ${threads.tailSql(20, { at: now, ref })} WHERE t."referenceId" = ${ref} AND t."userId" = ${owner.id}`],
      ["CO-8 suggestion facts", suggestionFactsSql(owner.id, now)],
      ["breaker read", spendSql("2026-11-18")],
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
    }
    assert.deepEqual(failures, []);
    // The writes by ref (CO-5 read, CO-7, CO-9) are unique-index lookups on coach_messages_referenceId_key.
    for (const write of [
      Prisma.sql`SELECT 1 FROM coach_messages m WHERE m."referenceId" = ${ref} AND m."userId" = ${owner.id}`,
      Prisma.sql`UPDATE coach_messages SET rating = 1 WHERE "referenceId" = ${ref} AND "userId" = ${owner.id} AND role = 'COACH'`,
    ]) {
      let plan: PlanNode | null = null;
      await w.db
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
          const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": [{ Plan: PlanNode }] }[]>(`EXPLAIN (FORMAT JSON) ${inlineStatement({ text: write.text, values: write.values })}`);
          plan = r[0]!["QUERY PLAN"][0].Plan;
          throw new Error("rollback");
        })
        .catch((e: unknown) => {
          if (!(e instanceof Error) || e.message !== "rollback") throw e;
        });
      assert.match(JSON.stringify(plan), /coach_messages_referenceId_key/);
    }
  });

  it("a live game (the member's row has no endedAt yet): analysis none, no PlyView, whatever its analysis rows (D12)", async () => {
    const ended = await w.db.$queryRaw<{ endedAt: Date }[]>`
      SELECT gp."endedAt" FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE g."referenceId" = ${refs.CLEAN!} AND gp."userId" = ${owner.id}`;
    await w.db.$executeRaw`
      UPDATE game_players gp SET "endedAt" = NULL FROM games g WHERE g.id = gp."gameId" AND g."referenceId" = ${refs.CLEAN!} AND gp."userId" = ${owner.id}`;
    try {
      const ctx = Ok.parse(await (await get(owner, { scope: "game", gameRef: refs.CLEAN!, ply: "4" })).json()).data;
      assert.equal(ctx.analysis.status, "none");
      assert.equal(ctx.plyView, undefined);
    } finally {
      await w.db.$executeRaw`
        UPDATE game_players gp SET "endedAt" = ${ended[0]!.endedAt} FROM games g WHERE g.id = gp."gameId" AND g."referenceId" = ${refs.CLEAN!} AND gp."userId" = ${owner.id}`;
    }
  });

  it("404: another member's game, an admin who did not play it, an unknown or malformed ref, the flag off", async () => {
    const notFound = async (m: Member, query: Record<string, string>, init: Parameters<typeof w.call>[4] = {}) => {
      const r = await get(m, query, init);
      assert.equal(r.res.status, 404, JSON.stringify(query));
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "not_found");
    };
    await notFound(stranger, { scope: "game", gameRef: refs.GAME! });
    await notFound(stranger, { scope: "game", gameRef: refs.GAME! }, { viewer: w.viewerOf(stranger, { role: "admin" }) });
    await notFound(owner, { scope: "game", gameRef: "cunknown00000000000000000" });
    await notFound(owner, { scope: "game", gameRef: refs.GAME! }, { flags: "" });
    const bad = await get(owner, { scope: "game" });
    assert.equal(bad.res.status, 400);
  });
});
