/**
 * Phase-10 plan §12.3 `email-budget.int.test.ts` (§8.11 D17, §9.6) on a real Postgres after `prisma migrate deploy`:
 * the durable email budget's SQL as the worker runs it (`EMAIL_BUDGET_RESERVE_SQL` / `EMAIL_BUDGET_MONTH_SQL` from
 * `@repo/domain/notify/email-budget`, the statements behind WK `notify/budget.ts`):
 *
 *   concurrency   20 bulk reservations at once on separate connections at total = 68 → exactly 2 admitted (70);
 *                 transactional reservations then succeed up to 90 and no further
 *   durability    `email_budget_days` is a LOGGED table (relpersistence 'p', unlike the UNLOGGED rate_limit_buckets);
 *                 every connection dropped (the backends terminated) and a new client still reads today's counter
 *   parity        a random sequence of bulk/transactional reservations: each SQL outcome equals `reserveDecision`
 *                 (the pure rule the unit tests pin); the month guard reads the month's sum
 *
 * Each run uses its own schema holding a copy of the real table (`LIKE public.email_budget_days INCLUDING ALL`), so the
 * shared day row of a parallel test or the local stack is never touched. Skipped unless TEST_DATABASE_URL is set
 * (a throwaway local Postgres; never Neon).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { EMAIL_BUDGET_BULK, EMAIL_BUDGET_MONTH_BULK, EMAIL_BUDGET_TOTAL } from "@repo/contracts/http/notifications.plain";
import { EMAIL_BUDGET_MONTH_SQL, EMAIL_BUDGET_RESERVE_SQL, reserveDecision } from "@repo/domain/notify/email-budget";
import type { PrismaClient } from "@repo/db";

const TEST_URL = process.env.TEST_DATABASE_URL;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

/** The test URL with its search_path pinned to `schema` (Prisma's `schema` parameter) and a pool of `pool` connections. */
function schemaUrl(schema: string, pool: number): string {
  const u = new URL(TEST_URL!);
  u.searchParams.set("schema", schema);
  u.searchParams.set("connection_limit", String(pool));
  u.searchParams.set("application_name", schema);
  return u.toString();
}

const SCHEMA = `p10eb_${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;

describe("email budget reservations (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner!: PrismaClient;
  let Prisma!: typeof import("@repo/db").PrismaClient;
  const clients: PrismaClient[] = [];

  async function client(pool: number): Promise<PrismaClient> {
    const c = new Prisma({ datasourceUrl: schemaUrl(SCHEMA, pool) });
    await c.$connect();
    clients.push(c);
    return c;
  }
  const reserve = async (c: PrismaClient, bulk: boolean) => (await c.$queryRawUnsafe<{ total: number }[]>(EMAIL_BUDGET_RESERVE_SQL, bulk ? 1 : 0)).length > 0;
  const today = async (c: PrismaClient) =>
    (await c.$queryRawUnsafe<{ total: number; bulk: number }[]>(`SELECT total, bulk FROM email_budget_days WHERE day = (now() AT TIME ZONE 'UTC')::date`))[0] ?? null;
  const setToday = (total: number, bulk: number) =>
    owner.$executeRawUnsafe(
      `INSERT INTO "${SCHEMA}".email_budget_days (day, total, bulk) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2)
       ON CONFLICT (day) DO UPDATE SET total = EXCLUDED.total, bulk = EXCLUDED.bulk`,
      total,
      bulk,
    );

  before(async () => {
    assertLocal(TEST_URL!);
    Prisma = (await import("@repo/db")).PrismaClient;
    owner = new Prisma({ datasourceUrl: TEST_URL });
    await owner.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
    await owner.$executeRawUnsafe(`CREATE TABLE "${SCHEMA}".email_budget_days (LIKE public.email_budget_days INCLUDING ALL)`);
  });
  after(async () => {
    for (const c of clients) await c.$disconnect().catch(() => undefined);
    await owner?.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await owner?.$disconnect();
  });

  it("20 concurrent bulk reservations at total 68 → exactly 2 admitted; transactional ones up to 90", async () => {
    assert.deepEqual([EMAIL_BUDGET_BULK, EMAIL_BUDGET_TOTAL], [70, 90]);
    await setToday(68, 68);
    const c = await client(20);
    // Every connection open first, so the 20 statements really run side by side.
    await Promise.all(Array.from({ length: 20 }, () => c.$queryRawUnsafe(`SELECT pg_sleep(0.05)::text AS slept`)));
    const bulk = await Promise.all(Array.from({ length: 20 }, () => reserve(c, true)));
    assert.equal(bulk.filter(Boolean).length, 2);
    assert.deepEqual(await today(c), { total: 70, bulk: 70 });
    const tx = await Promise.all(Array.from({ length: 25 }, () => reserve(c, false)));
    assert.equal(tx.filter(Boolean).length, 20, "70 → 90");
    assert.equal(await reserve(c, true), false, "bulk stays closed");
    assert.deepEqual(await today(c), { total: 90, bulk: 70 });
  });

  it("the counter is in a logged table and survives every connection being dropped", async () => {
    const [persistence] = await owner.$queryRawUnsafe<{ logged: boolean }[]>(
      `SELECT relpersistence = 'p' AS logged FROM pg_class WHERE oid = 'public.email_budget_days'::regclass`,
    );
    assert.equal(persistence?.logged, true, "LOGGED (an UNLOGGED table is emptied by a crash restart)");
    await setToday(41, 12);
    const a = await client(2);
    assert.equal(await reserve(a, true), true);
    // The connection reset: every backend of this schema's clients is terminated.
    const [killed] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity WHERE application_name = $1`,
      SCHEMA,
    );
    assert.ok(killed!.n >= 1, "a backend was terminated");
    await a.$disconnect().catch(() => undefined);
    const b = await client(1);
    assert.deepEqual(await today(b), { total: 42, bulk: 13 });
    assert.equal(await reserve(b, false), true);
    assert.deepEqual(await today(b), { total: 43, bulk: 13 });
  });

  it("each SQL outcome equals reserveDecision over a random sequence; the month guard reads the month's sum", async () => {
    await owner.$executeRawUnsafe(`DELETE FROM "${SCHEMA}".email_budget_days`);
    const c = await client(1);
    let seed = 0x5eed;
    const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff) / 0x7fffffff);
    let admitted = 0;
    for (let i = 0; i < 200; i++) {
      const isBulk = rand() < 0.6;
      const row = await today(c);
      const want = reserveDecision({ today: row, isBulk, monthTotal: 0 });
      const got = await reserve(c, isBulk);
      assert.equal(got, want.ok, `step ${i}: ${isBulk ? "bulk" : "transactional"} at ${JSON.stringify(row)}`);
      if (got) admitted += 1;
    }
    assert.equal(admitted, EMAIL_BUDGET_TOTAL, "the day closes at 90");

    // Earlier days of this month count towards the month guard; last month's do not.
    await owner.$executeRawUnsafe(
      `INSERT INTO "${SCHEMA}".email_budget_days (day, total, bulk)
       SELECT d, 100, 60 FROM generate_series(date_trunc('month', now() AT TIME ZONE 'UTC')::date - 3, (now() AT TIME ZONE 'UTC')::date - 1, interval '1 day') AS d
       ON CONFLICT (day) DO NOTHING`,
    );
    const [month] = await c.$queryRawUnsafe<{ total: number }[]>(EMAIL_BUDGET_MONTH_SQL);
    const [expected] = await owner.$queryRawUnsafe<{ total: number }[]>(
      `SELECT COALESCE(sum(total), 0)::int AS total FROM "${SCHEMA}".email_budget_days
        WHERE date_trunc('month', day) = date_trunc('month', now() AT TIME ZONE 'UTC')`,
    );
    assert.equal(month!.total, expected!.total);
    const guard = reserveDecision({ today: { total: 0, bulk: 0 }, isBulk: true, monthTotal: EMAIL_BUDGET_MONTH_BULK });
    assert.deepEqual(guard, { ok: false, reason: "month_bulk" });
    assert.equal(reserveDecision({ today: { total: 0, bulk: 0 }, isBulk: false, monthTotal: EMAIL_BUDGET_MONTH_BULK }).ok, true, "transactional ignores the month guard");
  });
});
