/**
 * ME-14 `GET /api/me/deletion-preview`, ME-15 `DELETE /api/me` and INT-P1 `POST /api/internal/account-purge/{id}/{step}`
 * through route() on a real Postgres (phase-10 plan §7.1, §7.3, §8.12, §12.2 `me-delete.test.ts`):
 *   - the preview's counts, membership facts and blockers (`in_game` from a live game written by P2's createMatchedGame);
 *   - DELETE without a recent Clerk verification → 403 `reverification_required` (Clerk's `has({ reverification })`
 *     faked at its seam: no live Clerk account change), a wrong-case confirmation → 400 `confirm_mismatch`, a live game
 *     → 409 `in_game`, success → 200 `{ deleted, emailMasked }` with the user row gone, the `account_deletions` row
 *     present and the ACCOUNT_PURGE job queued; flag off → 404 (the deletion never runs);
 *   - INT-P1: unsigned → 401; signed with the worker's `wk` key → the step runs through the seam (the Clerk fake, never
 *     a real Clerk delete) and its state is written; a provider failure → 502 and nothing written.
 * Skipped unless TEST_DATABASE_URL is set. Never Neon.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { DeleteAccountData, DeletionPreview } from "@repo/contracts/http/account";
import { ok } from "@repo/contracts/http/envelope";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, playGames, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const WK = randomBytes(32).toString("base64");
const ENV = {
  HASH_PEPPER: randomBytes(32).toString("hex"),
  ACCOUNT_DATA_KEYS: `t1:${randomBytes(32).toString("base64")}`,
  INTERNAL_API_SECRET: `wk:${WK}`,
} as const;

describe("P10 account deletion routes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let other!: Player;
  let fresh = false;
  let flag = true;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const clerk: string[] = [];
  let clerkFails = false;
  const H: Record<string, RouteHandler> = {};
  let deletionId = "";

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    db = new PrismaClient();
    me = await makePlayer(db, "dm", run);
    other = await makePlayer(db, "do", run);
    await playGames(db, me, other, { count: 2 });
    const [profile, deletion, kick] = await Promise.all([
      import("@/lib/services/profile"),
      import("@/lib/services/account-deletion"),
      import("@/lib/services/analysis/kick"),
    ]);
    restores.push(profile.setAccountV3Flag(async () => flag));
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(deletion.setReverificationCheck(async () => fresh));
    restores.push(
      deletion.setClerkUserDeleter(async (id) => {
        if (clerkFails) throw Object.assign(new Error("clerk down"), { status: 503 });
        clerk.push(id);
      }),
    );
    restores.push(kick.setKickTransport(async () => new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 })));
    H.preview = (await import("@/app/api/me/deletion-preview/route")).GET as RouteHandler;
    H.del = (await import("@/app/api/me/route")).DELETE as RouteHandler;
    H.purge = (await import("@/app/api/internal/account-purge/[deletionId]/[step]/route")).POST as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    if (deletionId) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${`purge:${deletionId}`}`);
      await db.$executeRaw(Prisma.sql`DELETE FROM account_deletions WHERE id = ${deletionId}`);
    }
    await cleanPlayers(db, [me, other]);
    await db.$disconnect();
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const viewer = (): Viewer =>
    viewerFixture({ id: me.id, ref: me.ref, user: { name: me.name }, entitlement: { trial: { active: false } } });

  async function call(handler: RouteHandler, method: string, path: string, body?: string, params: Record<string, string> = {}, headers: Record<string, string> = {}) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1", ...ENV }, userId: "user_dm", viewer: viewer(), clock: Date.now() });
    try {
      const res = await handler(request(path, { method, ...(body !== undefined ? { body, headers: { "content-type": "application/json", ...headers } } : { headers }) }), noParams(params));
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      return { res, json: text ? JSON.parse(text) : null };
    } finally {
      t.restore();
    }
  }
  const tick = () => new Promise((r) => setTimeout(r, 1_100));
  const del = (confirm: string) => call(H.del!, "DELETE", "/api/me", JSON.stringify({ confirm }));

  it("ME-14: counts and blockers; a live game shows in_game", async () => {
    const r = await call(H.preview!, "GET", "/api/me/deletion-preview");
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    const p = ok(DeletionPreview).parse(r.json).data;
    assert.equal(p.username, me.username);
    assert.equal(p.counts.games, 2);
    assert.equal(p.counts.mistakes, 0);
    assert.deepEqual(p.blockers, []);
    assert.match(p.emailMasked, /^d••••@example\.test$/);
  });

  it("ME-15: step-up first, then the exact confirmation, then the blockers", async () => {
    // §10.1 `account_delete_failed {code}` (verify-1 M5): one per refused deletion, none for the step-up answer.
    const { setAccountEventSink } = await import("@/lib/account/telemetry.server");
    const events: { event: string; props: Record<string, unknown>; id: string }[] = [];
    const restoreSink = setAccountEventSink((event, props, id) => void events.push({ event, props, id }));
    fresh = false;
    const noStepUp = await del(me.username);
    assert.equal(noStepUp.res.status, 403);
    assert.equal(noStepUp.json.error.code, "reverification_required");
    assert.equal(noStepUp.json.error.message, "Confirm it's you to delete your account.");
    assert.deepEqual(noStepUp.json.error.details, { reverification: "strict" });

    fresh = true;
    const wrong = await del(me.username.toUpperCase());
    assert.equal(wrong.res.status, 400);
    assert.equal(wrong.json.error.details.reason, "confirm_mismatch");

    const live = await import("@repo/db/live");
    const g = await live.createMatchedGame(db as never, {
      white: { userId: me.id, name: "me", rating: 1500 },
      black: { userId: other.id, name: "other", rating: 1500 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      ratedEligible: false,
      startsAt: new Date(Date.now() - 1_000),
      joinDeadline: new Date(Date.now() + 14_000),
    });
    try {
      const preview = ok(DeletionPreview).parse((await call(H.preview!, "GET", "/api/me/deletion-preview")).json).data;
      assert.deepEqual(preview.blockers, ["in_game"]);
      const blocked = await del(me.username);
      assert.equal(blocked.res.status, 409);
      assert.equal(blocked.json.error.details.reason, "in_game");
    } finally {
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ${g.id}`);
    }
    assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM users WHERE id = ${me.id}`))[0]!.n), 1, "nothing deleted yet");
    restoreSink();
    assert.deepEqual(
      events.map((e) => [e.event, e.props.code, e.id]),
      [
        ["account_delete_failed", "validation_failed", me.ref],
        ["account_delete_failed", "conflict", me.ref],
      ],
    );
  });

  it("ME-15: flag off → 404 and nothing deleted", async () => {
    flag = false;
    try {
      assert.equal((await del(me.username)).res.status, 404);
    } finally {
      flag = true;
    }
    assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM users WHERE id = ${me.id}`))[0]!.n), 1);
  });

  it("ME-15: success → the row is gone, the outbox row and the purge job exist; the Clerk step ran through the fake", async () => {
    fresh = true;
    clerkFails = true; // the inline attempt fails: INT-P1 below runs it
    const r = await del(me.username);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const data = ok(DeleteAccountData).parse(r.json).data;
    assert.equal(data.deleted, true);
    assert.match(data.emailMasked, /^d••••@example\.test$/);
    assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM users WHERE id = ${me.id}`))[0]!.n), 0);
    const row = (
      await db.$queryRaw<{ id: string; steps: Record<string, { status: string; attempts: number }> }[]>(
        Prisma.sql`SELECT id, steps FROM account_deletions WHERE "posthogDistinctId" = ${me.ref}`,
      )
    )[0]!;
    deletionId = row.id;
    assert.equal(row.steps.clerk_delete!.status, "pending", "the failed inline attempt wrote nothing");
    assert.equal(row.steps.billing_cancel!.status, "skipped", "no subscription");
    assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM jobs WHERE kind = 'ACCOUNT_PURGE' AND "dedupeKey" = ${`purge:${row.id}`}`))[0]!.n), 1);
  });

  it("INT-P1: unsigned 401; a provider failure 502 writes nothing; signed `wk` runs the step and writes its state", async () => {
    const path = `/api/internal/account-purge/${deletionId}/clerk_delete`;
    const params = { deletionId, step: "clerk_delete" };
    const body = JSON.stringify({ v: 1 });
    const signed = () => signInternal({ keys: parseKeyRing(ENV.INTERNAL_API_SECRET), kid: "wk", method: "POST", path, body, nowMs: Date.now() });

    assert.equal((await call(H.purge!, "POST", path, body, params)).res.status, 401);

    clerkFails = true;
    const failed = await call(H.purge!, "POST", path, body, params, signed());
    assert.equal(failed.res.status, 502, JSON.stringify(failed.json));
    const still = (await db.$queryRaw<{ steps: Record<string, { status: string; attempts: number }> }[]>(Prisma.sql`SELECT steps FROM account_deletions WHERE id = ${deletionId}`))[0]!;
    assert.deepEqual(still.steps.clerk_delete, { status: "pending", attempts: 0, lastError: null, doneAt: null });

    clerkFails = false;
    await tick(); // a fresh signature timestamp (the replay guard refuses a repeated signature)
    const done = await call(H.purge!, "POST", path, body, params, signed());
    assert.equal(done.res.status, 200, JSON.stringify(done.json));
    assert.deepEqual(done.json.data, { status: "done" });
    assert.equal(clerk.length, 1, "the Clerk delete went through the seam once");
    const row = (
      await db.$queryRaw<{ clerkUserId: string | null; steps: Record<string, { status: string; attempts: number }> }[]>(
        Prisma.sql`SELECT "clerkUserId", steps FROM account_deletions WHERE id = ${deletionId}`,
      )
    )[0]!;
    assert.equal(row.clerkUserId, null);
    assert.equal(row.steps.clerk_delete!.status, "done");
    assert.equal(row.steps.clerk_delete!.attempts, 1);

    // Idempotent: a repeat answers the stored state without calling Clerk again.
    await tick();
    const again = await call(H.purge!, "POST", path, body, params, signed());
    assert.deepEqual(again.json.data, { status: "done" });
    assert.equal(clerk.length, 1);
  });
});
