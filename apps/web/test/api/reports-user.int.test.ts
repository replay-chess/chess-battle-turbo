/**
 * SYS-6 `POST /api/reports` with P10's `user` and `game` branches (phase-10 plan §7.3 SYS-6, D16, §12.2
 * `reports-user.test.ts`) through P5's handler on a real Postgres, with a game played through the live writers:
 *   - a user report and a game report land in `reports` with `targetType` USER / GAME, `targetRef` and
 *     `reportedUserId`; 201 with the ref;
 *   - the 24-hour duplicate rule is "same reporter, same reported player": a repeat answers 200 `duplicate: true` with
 *     the first ref (also across the two branches);
 *   - docs/native 11 B6: a user without a membership may report a player, a game and a coach answer; a position or a
 *     puzzle answers them the member rule's 402;
 *   - docs/native R16: `coach_answer` takes one of the viewer's own coach answers only, stored as COACH_MESSAGE;
 *   - docs/native/BACKEND-COMPLIANCE.md C14: `shared_position` takes a live share of someone else, stored as POSITION
 *     with the share code and the sharer; the admin list names the sharer and shows the note;
 *   - self → 400 `validation_failed {reason:"self"}`; a game the reporter did not play against that player → 404; an
 *     unknown player → 404; `account-v3` off → 404 (the target is not one the handler can see).
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { ReportResult } from "@repo/contracts/http/reports";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { makeCoachAnswer } from "./coach-answer.fixture";
import { SHARE_CODE_ALPHABET } from "@repo/contracts/http/share";
import { cleanPlayers, makePlayer, playGames, runId, type PlayedGame, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const shareCode = () => Array.from({ length: 8 }, () => SHARE_CODE_ALPHABET[randomInt(SHARE_CODE_ALPHABET.length)]).join("");

describe("P10 player and game reports (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let reporter!: Player;
  let cheat!: Player;
  let stranger!: Player;
  let game!: PlayedGame;
  let strangerGame!: PlayedGame;
  let POST!: RouteHandler;
  const saved = { appEnv: process.env.NEXT_PUBLIC_APP_ENV, hooks: process.env.ALLOW_TEST_HOOKS, flags: process.env.FLAGS_OVERRIDE };

  before(async () => {
    // The route reads the flag the way production does (getFlags → FLAGS_OVERRIDE under the test-hook guard).
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = "account-v3:on";
    db = new PrismaClient();
    reporter = await makePlayer(db, "ra", run);
    cheat = await makePlayer(db, "rc", run);
    stranger = await makePlayer(db, "rs", run);
    game = (await playGames(db, reporter, cheat, { count: 1 }))[0]!;
    strangerGame = (await playGames(db, stranger, cheat, { count: 1, skip: 1 }))[0]!;
    POST = (await import("@/app/api/reports/route")).POST as RouteHandler;
  });

  after(async () => {
    for (const [k, v] of [
      ["NEXT_PUBLIC_APP_ENV", saved.appEnv],
      ["ALLOW_TEST_HOOKS", saved.hooks],
      ["FLAGS_OVERRIDE", saved.flags],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await cleanPlayers(db, [reporter, cheat, stranger]);
    await db.$disconnect();
  });

  const viewerOf = (p: Player): Viewer => viewerFixture({ id: p.id, ref: p.ref, user: { name: p.name } });

  async function report(body: unknown, viewer: Viewer = viewerOf(reporter)) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: `user_${viewer.ref}`, viewer, clock: Date.now() });
    try {
      const res = await POST(
        request("/api/reports", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
        }),
        noParams(),
      );
      return { res, text: await res.text() };
    } finally {
      t.restore();
    }
  }

  const rows = () =>
    db.$queryRaw<{ targetType: string; targetRef: string; reportedUserId: bigint | null; reason: string; note: string | null; referenceId: string }[]>(
      Prisma.sql`SELECT "targetType"::text AS "targetType", "targetRef", "reportedUserId", reason::text AS reason, note, "referenceId"
        FROM reports WHERE "reporterId" = ${reporter.id} ORDER BY "createdAt", id`,
    );

  it("a user report lands with reportedUserId; a repeat within 24 h (either branch) is a duplicate", async () => {
    const first = await report({ targetType: "user", targetRef: cheat.ref, reason: "cheating", note: "Engine-like accuracy." });
    assert.equal(first.res.status, 201, first.text);
    const out = ok(ReportResult).parse(JSON.parse(first.text)).data;
    assert.equal(out.duplicate, false);
    const stored = await rows();
    assert.equal(stored.length, 1);
    assert.deepEqual(
      { ...stored[0]!, reportedUserId: stored[0]!.reportedUserId?.toString() },
      { targetType: "USER", targetRef: cheat.ref, reportedUserId: cheat.id.toString(), reason: "CHEATING", note: "Engine-like accuracy.", referenceId: out.ref },
    );
    const again = await report({ targetType: "game", targetRef: game.ref, reportedUserRef: cheat.ref, reason: "abuse" });
    assert.equal(again.res.status, 200);
    assert.deepEqual(ok(ReportResult).parse(JSON.parse(again.text)).data, { ref: out.ref, duplicate: true });
    assert.equal((await rows()).length, 1, "no second row");
  });

  it("a game report of a game the reporter played against that player lands as GAME", async () => {
    await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ${reporter.id}`);
    const r = await report({ targetType: "game", targetRef: game.ref, reportedUserRef: cheat.ref, reason: "cheating" });
    assert.equal(r.res.status, 201, r.text);
    const stored = await rows();
    assert.equal(stored[0]!.targetType, "GAME");
    assert.equal(stored[0]!.targetRef, game.ref);
    assert.equal(stored[0]!.reportedUserId, cheat.id);
  });

  it("self → 400 reason self; another pair's game → 404; an unknown player → 404", async () => {
    const self = await report({ targetType: "user", targetRef: reporter.ref, reason: "abuse" });
    assert.equal(self.res.status, 400);
    assert.equal(ErrorEnvelope.parse(JSON.parse(self.text)).error.details?.reason, "self");
    const notMine = await report({ targetType: "game", targetRef: strangerGame.ref, reportedUserRef: cheat.ref, reason: "cheating" });
    assert.equal(notMine.res.status, 404);
    const unknown = await report({ targetType: "user", targetRef: "cunknownplayer0000000000000", reason: "other" });
    assert.equal(unknown.res.status, 404);
  });

  it("a free user may report a player and a coach answer; a position needs a membership (402)", async () => {
    const free = viewerFixture({
      id: stranger.id,
      ref: stranger.ref,
      user: { name: stranger.name },
      entitlement: { state: "lapsed", member: false, entitled: false, neverPaid: true, trial: { active: false, used: true, eligible: false } },
    });
    const player = await report({ targetType: "user", targetRef: cheat.ref, reason: "inappropriate_name" }, free);
    assert.equal(player.res.status, 201, player.text);
    const { answerRef } = await makeCoachAnswer(db, stranger.id, `free_${run}`, ["An answer from the trial."]);
    const answer = await report({ targetType: "coach_answer", targetRef: answerRef, reason: "other" }, free);
    assert.equal(answer.res.status, 201, answer.text);
    for (const targetType of ["mistake", "puzzle"]) {
      const r = await report({ targetType, targetRef: "00abc", reason: "other", fen: "8/8/8/4k3/8/8/4K3/8 w - - 0 1" }, free);
      assert.equal(r.res.status, 402, r.text);
      const err = ErrorEnvelope.parse(JSON.parse(r.text)).error;
      assert.equal(err.code, "subscription_required");
      assert.equal(err.details?.reason, "trial_used");
    }
    // A member passes the rule and meets the target check.
    const member = await report({ targetType: "mistake", targetRef: "cnosuchmistake0000000000", reason: "other", fen: "8/8/8/4k3/8/8/4K3/8 w - - 0 1" });
    assert.equal(member.res.status, 404, member.text);
  });

  it("a coach answer: only the viewer's own answer, never the question; stored as COACH_MESSAGE; a repeat is a duplicate", async () => {
    await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ${reporter.id}`);
    const mine = await makeCoachAnswer(db, reporter.id, `mine_${run}`, ["Your knight was loose.", "Defend it first."]);
    const theirs = await makeCoachAnswer(db, cheat.id, `theirs_${run}`, ["Not yours to see."]);
    for (const targetRef of [theirs.answerRef, mine.questionRef, "cnosuchanswer00000000000"]) {
      const r = await report({ targetType: "coach_answer", targetRef, reason: "offensive" });
      assert.equal(r.res.status, 404, targetRef);
    }
    const first = await report({ targetType: "coach_answer", targetRef: mine.answerRef, reason: "offensive", note: "Rude." });
    assert.equal(first.res.status, 201, first.text);
    const out = ok(ReportResult).parse(JSON.parse(first.text)).data;
    assert.deepEqual(await rows(), [
      { targetType: "COACH_MESSAGE", targetRef: mine.answerRef, reportedUserId: null, reason: "ABUSE", note: "Rude.", referenceId: out.ref },
    ]);
    const again = await report({ targetType: "coach_answer", targetRef: mine.answerRef, reason: "wrong" });
    assert.equal(again.res.status, 200);
    assert.deepEqual(ok(ReportResult).parse(JSON.parse(again.text)).data, { ref: out.ref, duplicate: true });
    // The reporter's daily limit is one for every kind of report.
    await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", reason, status)
      SELECT 'cfill' || lpad(i::text, 6, '0') || ${run}, ${reporter.id}, 'PUZZLE'::"ReportTarget", 'p' || i, 'OTHER'::"ReportReason", 'OPEN' FROM generate_series(1, 19) i`);
    const second = await makeCoachAnswer(db, reporter.id, `second_${run}`, ["Another answer."]);
    const limited = await report({ targetType: "coach_answer", targetRef: second.answerRef, reason: "wrong" });
    assert.equal(limited.res.status, 429, limited.text);
    assert.equal(ErrorEnvelope.parse(JSON.parse(limited.text)).error.details?.reason, "report_limit");
    assert.ok(Number(limited.res.headers.get("retry-after")) > 80_000);
    await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ${reporter.id}`);
  });

  it("a shared position: a live share of someone else, with its sharer; a repeat is a duplicate; a revoked one is gone", async () => {
    await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ${reporter.id}`);
    const [code, other, mine] = [shareCode(), shareCode(), shareCode()];
    const fen = "8/8/8/4k3/8/8/4K3/8 w - - 0 1";
    const shares: [string, bigint, string | null][] = [[code, cheat.id, "A rude note"], [other, cheat.id, null], [mine, reporter.id, "My own"]];
    for (const [c, ownerId, note] of shares) {
      await db.$executeRaw(Prisma.sql`INSERT INTO shares (code, kind, "ownerId", fen, note, "showUsername") VALUES (${c}, 'POSITION', ${ownerId}, ${fen}, ${note}, false)`);
    }
    try {
      const first = await report({ targetType: "shared_position", targetRef: code, reason: "abuse", note: "Look at the note." });
      assert.equal(first.res.status, 201, first.text);
      const out = ok(ReportResult).parse(JSON.parse(first.text)).data;
      // The page hides the sharer's name; the report still knows them.
      assert.deepEqual(await rows(), [
        { targetType: "POSITION", targetRef: code, reportedUserId: cheat.id, reason: "ABUSE", note: "Look at the note.", referenceId: out.ref },
      ]);
      const { getReportRow, toReportRow } = await import("@/lib/data/admin/reports");
      const row = toReportRow((await getReportRow(db, out.ref))!);
      assert.deepEqual([row.targetType, row.targetRef], ["position", code]);
      assert.match(row.targetLabel, /“A rude note”$/);
      const again = await report({ targetType: "shared_position", targetRef: code, reason: "other" });
      assert.equal(again.res.status, 200);
      assert.deepEqual(ok(ReportResult).parse(JSON.parse(again.text)).data, { ref: out.ref, duplicate: true });
      // Another share of the same player is another report.
      assert.equal((await report({ targetType: "shared_position", targetRef: other, reason: "inappropriate_name" })).res.status, 201);
      const own = await report({ targetType: "shared_position", targetRef: mine, reason: "other" });
      assert.equal(own.res.status, 400);
      assert.equal(ErrorEnvelope.parse(JSON.parse(own.text)).error.details?.reason, "self");
      await db.$executeRaw(Prisma.sql`UPDATE shares SET "revokedAt" = now() WHERE code = ${other}`);
      for (const targetRef of [other, "zzzzzzzz"]) {
        assert.equal((await report({ targetType: "shared_position", targetRef, reason: "abuse" }, viewerOf(stranger))).res.status, 404, targetRef);
      }
    } finally {
      await db.$executeRaw(Prisma.sql`DELETE FROM shares WHERE code IN (${Prisma.join([code, other, mine])})`);
      await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ${reporter.id}`);
    }
  });

  it("account-v3 off → 404 (the branch does not exist for the viewer)", async () => {
    process.env.FLAGS_OVERRIDE = "account-v3:off";
    try {
      const r = await report({ targetType: "user", targetRef: stranger.ref, reason: "abuse" }, viewerOf(cheat));
      assert.equal(r.res.status, 404);
    } finally {
      process.env.FLAGS_OVERRIDE = "account-v3:on";
    }
  });
});
