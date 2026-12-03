// The seed writer's `ensureSeedUser` under concurrency (P10 FIX-1, verify-1 tests-quality 5): two persona writers that
// create the same seed user at once (the worker's int files write p10-profile, whose P6 opponent is one shared seed
// user, in parallel) both get the one row; neither fails on whichever unique index (email, referenceId, googleId,
// code) sees the duplicate first. Skipped unless TEST_DATABASE_URL is set.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, type PrismaClient } from "#generated";
import { createPrismaClient } from "../src/client";
import { ensureSeedUser } from "../seed/writer";
import { TEST_URL, assertLocalTestUrl } from "./helpers";

describe("ensureSeedUser race (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  const CLIENTS = 6;
  const ROUNDS = 25;
  const CALLERS = 18;
  let clients: PrismaClient[] = [];
  const tag = randomBytes(4).toString("hex");
  const emails: string[] = [];

  before(async () => {
    assertLocalTestUrl(TEST_URL!);
    clients = Array.from({ length: CLIENTS }, () => createPrismaClient({ datasourceUrl: TEST_URL }));
    // Warm every pool, so the callers of a round reach Postgres together (the race needs two inserts in flight at once).
    await Promise.all(clients.map((c) => c.$queryRaw`SELECT 1`));
  });
  after(async () => {
    if (emails.length) await clients[0]!.$executeRaw(Prisma.sql`DELETE FROM users WHERE email = ANY(${emails}::text[])`);
    await Promise.all(clients.map((c) => c.$disconnect()));
  });

  // verify-2 TQ8: eight callers rarely got two inserts past the pre-check at once, so the old `ON CONFLICT (email)` form
  // passed too. Many rounds of many callers on warm connections, each round a new seed user, make the overlap (and the
  // 23505 on referenceId the old form raised) a near certainty; the fixed form never fails.
  it(`${ROUNDS} rounds of ${CALLERS} concurrent creators of one seed user: all succeed with the same row`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const email = `seed-race-${tag}-${round}@replaychess.local`;
      emails.push(email);
      const spec = { email, name: "Seed Race", code: `S${tag}${round}`.slice(0, 12), googleId: `seed-race-${tag}-${round}`, rating: 1500 };
      const results = await Promise.all(Array.from({ length: CALLERS }, (_, i) => ensureSeedUser(clients[i % CLIENTS]!, spec, true)));
      const ids = new Set(results.map((r) => String(r.member?.id)));
      assert.equal(ids.size, 1, `round ${round}: every caller sees the one row`);
      const n = await clients[0]!.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM users WHERE email = ${email}`);
      assert.equal(n[0]!.n, 1);
    }
  });
});
