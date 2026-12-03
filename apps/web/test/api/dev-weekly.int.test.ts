/**
 * The weekly digest's dev "send now" (phase-10 plan §12.9 item 6, `/dev/ui/account/notify?send=weekly`; FIX-1 verify-1
 * m17) on a real Postgres: one NOTIFY_WEEKLY row for the zone's current ISO week, due now, under a dev dedupe key that
 * never replaces the Sunday row; the worker is kicked with `notify` (the kick transport is captured: no worker here).
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("dev weekly send-now (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const kicks: { reason: string }[] = [];
  const restores: (() => void)[] = [];
  let savedRing: string | undefined;
  const savedWorker = process.env.ANALYSIS_WORKER_URL;
  const created: string[] = [];

  before(async () => {
    savedRing = process.env.INTERNAL_API_SECRET;
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")},webwk:${randomBytes(32).toString("base64")}`;
    process.env.ANALYSIS_WORKER_URL = "http://127.0.0.1:9"; // never dialled: the transport is captured
    db = new PrismaClient();
    const { setKickTransport } = await import("@/lib/services/analysis/kick");
    restores.push(
      setKickTransport(async (_url, init) => {
        kicks.push(JSON.parse(String(init.body)) as { reason: string });
        return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
      }),
    );
  });
  before(async () => {
    // A previous run of this file left its idempotent rows: start from none.
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" IN ('wk:Asia/Kolkata:2026-W49:dev', 'wk:UTC:2026-W49:dev')`);
  });
  after(async () => {
    for (const r of restores.reverse()) r();
    if (created.length) await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE id = ANY(${created.map((c) => BigInt(c))}::bigint[])`);
    await db.$disconnect();
    if (savedRing === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedRing;
    if (savedWorker === undefined) delete process.env.ANALYSIS_WORKER_URL;
    else process.env.ANALYSIS_WORKER_URL = savedWorker;
  });

  it("queues the zone's NOTIFY_WEEKLY for this ISO week, due now, beside (not instead of) the Sunday row; kicks notify", async () => {
    const { sendWeeklyDigestNow } = await import("@/lib/notify/dev-weekly.server");
    const now = new Date("2026-12-02T10:00:00Z");
    const out = await sendWeeklyDigestNow("Asia/Kolkata", now);
    assert.deepEqual([out.timeZone, out.isoWeek], ["Asia/Kolkata", "2026-W49"]);
    assert.ok(out.jobId);
    created.push(out.jobId);
    const [row] = await db.$queryRaw<{ kind: string; payload: unknown; dedupeKey: string; status: string; runAt: Date }[]>(
      Prisma.sql`SELECT kind::text AS kind, payload, "dedupeKey", status::text AS status, "runAt" FROM jobs WHERE id = ${BigInt(out.jobId)}`,
    );
    assert.equal(row!.kind, "NOTIFY_WEEKLY");
    assert.deepEqual(row!.payload, { v: 1, timeZone: "Asia/Kolkata", isoWeek: "2026-W49" });
    assert.equal(row!.dedupeKey, "wk:Asia/Kolkata:2026-W49:dev");
    assert.equal(row!.status, "QUEUED");
    assert.equal(kicks.at(-1)?.reason, "notify");
    // verify-2 N2: repeating it in the same week queues nothing more and kicks nothing (idempotent per zone and week).
    const kicksBefore = kicks.length;
    const again = await sendWeeklyDigestNow("Asia/Kolkata", new Date(now.getTime() + 60_000));
    assert.equal(again.jobId, null);
    assert.equal(kicks.length, kicksBefore);
    const [count] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM jobs WHERE "dedupeKey" = 'wk:Asia/Kolkata:2026-W49:dev'`);
    assert.equal(count?.n, 1);
    const unzoned = await sendWeeklyDigestNow(null, now);
    if (unzoned.jobId) created.push(unzoned.jobId);
    assert.equal(unzoned.timeZone, "UTC");
  });
});
