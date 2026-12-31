/**
 * SYS-6 `POST /api/reports` with P10's `user` and `game` branches (phase-10 plan §7.3 SYS-6, D16, §12.2
 * `reports-user.test.ts`) through P5's handler on a real Postgres, with a game played through the live writers:
 *   - a user report and a game report land in `reports` with `targetType` USER / GAME, `targetRef` and
 *     `reportedUserId`; 201 with the ref;
 *   - the 24-hour duplicate rule is "same reporter, same reported player": a repeat answers 200 `duplicate: true` with
 *     the first ref (also across the two branches);
 *   - self → 400 `validation_failed {reason:"self"}`; a game the reporter did not play against that player → 404; an
 *     unknown player → 404; `account-v3` off → 404 (the target is not one the handler can see).
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { ReportResult } from "@repo/contracts/http/reports";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, playGames, runId, type PlayedGame, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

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
