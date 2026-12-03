/**
 * The username service on a real Postgres (phase-10 plan §8.6, §12.3 `username.int.test.ts`), below the routes:
 *   - five members change to the same free handle at once → exactly one succeeds, four get 409 `username_taken`
 *     (the unique index on "usernameKey" is the arbiter; the facts read happens under each member's own row lock);
 *   - a member who goes A → B and later back to A gets A again (their own history row of A goes, others' stay reserved);
 *   - the Clerk `user.created` generator: a linked handle first, else `slug(name)_xxxx`, and a collision on the free
 *     check retries to another key; idempotent for a member who already has a handle.
 * Skipped unless TEST_DATABASE_URL is set. Never Neon.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { installTestDeps, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, linkChesscom, makePlayer, runId, type Player } from "../api/players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 username service (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  const players: Player[] = [];
  const restores: (() => void)[] = [];

  before(async () => {
    db = new PrismaClient();
    for (let i = 0; i < 6; i++) players.push(await makePlayer(db, `s${i}`, run));
    const profile = await import("@/lib/services/profile");
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(installTestDeps({}).restore);
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" = ANY(${players.map((p) => String(p.id))}::bigint[])`);
    await cleanPlayers(db, players);
    await db.$disconnect();
  });

  const ctx = () => ({ now: new Date(), requestId: "req-int", after: () => undefined });
  const viewerOf = (p: Player) => viewerFixture({ id: p.id, ref: p.ref });

  it("five concurrent claims of one free handle: exactly one wins", async () => {
    const { changeUsername } = await import("@/lib/services/username");
    const wanted = `same_${run}`.slice(0, 20);
    const settled = await Promise.allSettled(players.slice(0, 5).map((p) => changeUsername(viewerOf(p), wanted, ctx())));
    const won = settled.filter((s) => s.status === "fulfilled");
    const lost = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
    assert.equal(won.length, 1, "one winner");
    assert.equal(lost.length, 4);
    for (const l of lost) {
      const e = l.reason as { code?: string; details?: { reason?: string } };
      assert.equal(e.code, "conflict");
      assert.equal(e.details?.reason, "username_taken");
    }
    const owners = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM users WHERE "usernameKey" = ${wanted.toLowerCase()}`);
    assert.equal(Number(owners[0]!.n), 1);
  });

  it("A → B → A: the member gets their old handle back (their own history row goes)", async () => {
    const { changeUsername } = await import("@/lib/services/username");
    const p = players[5]!;
    const a = p.username;
    const b = `back_${run}`.slice(0, 20);
    await changeUsername(viewerOf(p), b, ctx());
    await db.$executeRaw(Prisma.sql`UPDATE users SET "usernameChangedAt" = now() - interval '31 days' WHERE id = ${p.id}`);
    await changeUsername(viewerOf(p), a, ctx());
    const row = (await db.$queryRaw<{ username: string }[]>(Prisma.sql`SELECT username FROM users WHERE id = ${p.id}`))[0]!;
    assert.equal(row.username, a);
    const hist = await db.$queryRaw<{ oldKey: string }[]>(Prisma.sql`SELECT "oldKey" FROM username_history WHERE "userId" = ${p.id} ORDER BY "oldKey"`);
    assert.deepEqual(hist.map((h) => h.oldKey), [b.toLowerCase()], "B is now the reserved old handle, A is current");
  });

  it("the user.created generator: a free linked handle first, else slug(name)_xxxx; idempotent", async () => {
    const { assignGeneratedUsername } = await import("@/lib/services/username");
    const linked = await makePlayer(db, "g1", run);
    const plain = await makePlayer(db, "g2", run);
    players.push(linked, plain);
    await db.$executeRaw(Prisma.sql`UPDATE users SET username = NULL, "usernameKey" = NULL, "displayName" = NULL WHERE id IN (${linked.id}, ${plain.id})`);
    await linkChesscom(db, linked, 1400);
    const handle = (await db.$queryRaw<{ username: string }[]>(Prisma.sql`SELECT username FROM linked_accounts WHERE "userId" = ${linked.id}`))[0]!.username;
    const now = new Date();
    assert.equal(await assignGeneratedUsername(linked.id, { displayName: "Linked Member", now }), handle);
    const gen = await assignGeneratedUsername(plain.id, { displayName: "Ana María Ñúñez", now });
    assert.match(gen!, /^ana_maria_nune_[a-z2-7]{4}$/);
    const display = (await db.$queryRaw<{ displayName: string | null }[]>(Prisma.sql`SELECT "displayName" FROM users WHERE id = ${plain.id}`))[0]!;
    assert.equal(display.displayName, "Ana María Ñúñez");
    assert.equal(await assignGeneratedUsername(plain.id, { displayName: "Someone Else", now }), gen, "idempotent");
  });
});
