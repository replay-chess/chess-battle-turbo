/**
 * J8 popularity `--apply` on a real Postgres after `prisma migrate deploy` and the product's catalogue seeds
 * (opening-seed.ts: 3,641 Lichess CC0 openings; P3's opening-epd backfill; B3's slugs and mainlines): the committed
 * `content/openings/popularity.2026-10.json` is applied from zero, then applied again and the second run changes 0 rows;
 * every active mainline ends `> 0` or is in the report; the stored values equal the file's counts; one audit row per
 * run that changed rows. Everything runs inside a transaction that is rolled back, so the shared catalogue is unchanged.
 * Skipped unless TEST_DATABASE_URL is a local Postgres (never Neon).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createPrismaClient, Prisma, type PrismaClient } from "@repo/db";
import { AUDIT_ACTION, newestPopularityFile, readPopularityFile, runPopularity } from "./popularity";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const ROLLBACK = "rollback (test isolation)";

describe("J8 popularity --apply (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  before(() => {
    prisma = createPrismaClient({ datasourceUrl: url! });
  });
  after(async () => {
    await prisma?.$disconnect();
  });

  it("from zero: the first apply writes, the second changes 0 rows; mainlines > 0 or reported; values = the file", async () => {
    const fileName = newestPopularityFile();
    const file = readPopularityFile(fileName);
    await assert.rejects(
      prisma.$transaction(
        async (txc) => {
          const tx = txc as unknown as PrismaClient;
          // CI runs every int suite against one database: other suites insert openings and B3 marks mainlines while this
          // test measures. Hold the table still until the rollback (their writes wait; nothing here is committed).
          await tx.$executeRaw`LOCK TABLE openings IN SHARE ROW EXCLUSIVE MODE`;
          const seeded = await tx.$queryRaw<{ n: bigint; epd: bigint; mainlines: bigint }[]>(Prisma.sql`
            SELECT count(*) AS n, count(epd) AS epd, count(*) FILTER (WHERE "isMainline" AND "isActive") AS mainlines FROM openings`);
          assert.ok(Number(seeded[0]!.n) >= 3641, "the seeded catalogue (opening-seed.ts)");
          assert.ok(Number(seeded[0]!.epd) >= 3641, "P3's opening-epd backfill ran");
          await tx.$executeRaw`UPDATE openings SET popularity = 0`;
          const auditsBefore = await auditCount(tx);

          const first = await runPopularity(tx, file, { apply: true, fileName: "popularity.2026-10.json" });
          assert.ok(first.counts.written > 1000, `first apply wrote ${first.counts.written}`);
          assert.equal(first.counts.written, first.counts.update);
          assert.deepEqual(first.tags, ["openings", "openings:a", "openings:b", "openings:c", "openings:d", "openings:e", "catalog-version"]);
          assert.equal(await auditCount(tx), auditsBefore + 1);

          const second = await runPopularity(tx, file, { apply: true, fileName: "popularity.2026-10.json" });
          assert.equal(second.counts.update, 0);
          assert.equal(second.counts.written, 0);
          assert.deepEqual(second.tags, []);
          assert.equal(await auditCount(tx), auditsBefore + 1, "no audit row for a run that changed nothing");

          // Every active mainline is > 0 or listed in the report, with a reason.
          const zeros = await tx.$queryRaw<{ slug: string }[]>(Prisma.sql`
            SELECT slug FROM openings WHERE "isMainline" AND "isActive" AND epd IS NOT NULL AND popularity = 0`);
          const reported = new Set(second.plan.zeroMainlines.map((z) => z.slug));
          assert.equal(zeros.length, second.plan.zeroMainlines.length);
          for (const z of zeros) assert.ok(reported.has(z.slug), `${z.slug} is at 0 but not reported`);
          // Active mainlines without an epd (rows other suites leave on CI's shared database, which B3 marks mainline)
          // are neither > 0 nor at 0: they are listed under noEpd instead.
          const noEpdMainlines = await tx.$queryRaw<{ slug: string | null }[]>(Prisma.sql`
            SELECT slug FROM openings WHERE "isMainline" AND "isActive" AND epd IS NULL`);
          const noEpd = new Set(second.plan.noEpd.map((x) => x.slug));
          for (const m of noEpdMainlines) assert.ok(noEpd.has(m.slug), `${m.slug} has no epd but is not reported`);
          assert.equal(second.counts.mainlinesPositive + second.counts.zeroMainlines + noEpdMainlines.length, second.counts.mainlines);
          assert.ok(second.counts.mainlinesPositive > 1000);

          // The stored values are the file's counts, row by row.
          const rows = await tx.$queryRaw<{ epd: string; popularity: number }[]>(Prisma.sql`SELECT epd, popularity FROM openings WHERE epd IS NOT NULL`);
          for (const r of rows) assert.equal(r.popularity, file.counts[r.epd] ?? 0, r.epd);
          const kpg = await tx.opening.findFirst({ where: { slug: "king-s-pawn-game" }, select: { popularity: true, epd: true } });
          assert.ok(kpg && kpg.popularity === file.counts[kpg.epd!] && kpg.popularity > 10_000, "King's Pawn Game (1. e4)");
          throw new Error(ROLLBACK);
        },
        { timeout: 120_000 },
      ),
      new RegExp(ROLLBACK.replace(/[()]/g, "\\$&")),
    );
  });
});

async function auditCount(db: PrismaClient): Promise<number> {
  const r = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM audit_logs WHERE action = ${AUDIT_ACTION}`);
  return Number(r[0]!.n);
}
