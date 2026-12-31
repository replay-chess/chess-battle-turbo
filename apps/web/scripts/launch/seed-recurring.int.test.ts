/**
 * seed-recurring.ts on Postgres (phase-13 plan §8.3 step 12, §12.1 "seed-recurring.ts is idempotent"): the rows land in
 * `jobs` as the worker's own planner writes them (kind, priority, payload, runAt 21:00 UTC, attempts), and a second
 * run (or the worker's boot plan before it) inserts nothing. Runs inside a transaction that is rolled back, with a
 * clock in 2031, so the shared database never keeps a row. Skipped without TEST_DATABASE_URL; loopback only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { seedRecurring } from "./seed-recurring";

const url = process.env.TEST_DATABASE_URL;

class Rollback extends Error {}

describe("seed-recurring (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  before(() => {
    const host = new URL(url!).hostname;
    if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing ${host}: local Postgres only`);
    db = new PrismaClient({ datasourceUrl: url });
  });
  after(async () => {
    await db?.$disconnect();
  });

  it("inserts today's HOUSEKEEPING and BACKUP rows and the manual one; a second run inserts nothing", async () => {
    const now = new Date("2031-03-02T05:06:07.000Z");
    await assert.rejects(
      db.$transaction(async (tx) => {
        const first = await seedRecurring(tx, now, { backupNow: true });
        assert.deepEqual(
          first.rows.map((r) => [r.kind, r.dedupeKey, r.runAt, r.created]),
          [
            ["HOUSEKEEPING", "housekeeping:2031-03-02", "2031-03-02T21:00:00.000Z", true],
            ["BACKUP", "backup:2031-03-02", "2031-03-02T21:00:00.000Z", true],
            ["BACKUP", "backup:manual:20310302T050607Z", "2031-03-02T05:06:07.000Z", true],
          ],
        );
        const again = await seedRecurring(tx, new Date(now.getTime() + 60_000), { backupNow: false });
        assert.deepEqual(again.rows.map((r) => r.created), [false, false], "ON CONFLICT (\"dedupeKey\") DO NOTHING");
        const rows = await tx.$queryRawUnsafe<{ kind: string; status: string; priority: number; payload: unknown; runAt: Date; maxAttempts: number; dedupeKey: string }[]>(
          `SELECT kind::text AS kind, status::text AS status, priority, payload, "runAt", "maxAttempts", "dedupeKey" FROM jobs
            WHERE "dedupeKey" IN ('housekeeping:2031-03-02', 'backup:2031-03-02', 'backup:manual:20310302T050607Z') ORDER BY "dedupeKey"`,
        );
        assert.deepEqual(
          rows.map((r) => ({ ...r, runAt: r.runAt.toISOString() })),
          [
            { kind: "BACKUP", status: "QUEUED", priority: 0, payload: { v: 1, day: "2031-03-02" }, runAt: "2031-03-02T21:00:00.000Z", maxAttempts: 4, dedupeKey: "backup:2031-03-02" },
            { kind: "BACKUP", status: "QUEUED", priority: 0, payload: { v: 1, day: "2031-03-02", manual: true }, runAt: "2031-03-02T05:06:07.000Z", maxAttempts: 4, dedupeKey: "backup:manual:20310302T050607Z" },
            { kind: "HOUSEKEEPING", status: "QUEUED", priority: 0, payload: { v: 1, day: "2031-03-02" }, runAt: "2031-03-02T21:00:00.000Z", maxAttempts: 2, dedupeKey: "housekeeping:2031-03-02" },
          ],
        );
        throw new Rollback();
      }),
      Rollback,
    );
    const left = await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM jobs WHERE "dedupeKey" LIKE '%2031-03-02%' OR "dedupeKey" LIKE 'backup:manual:20310302%'`);
    assert.equal(left[0]!.n, 0, "rolled back");
  });
});
