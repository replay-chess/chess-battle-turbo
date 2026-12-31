/**
 * W8 `PATCH /api/train/prefs` with Phase 10's extension on a real Postgres (phase-10 plan §12.2 "train-prefs.test.ts",
 * §4.18, §7.3 W8): the six fields round-trip into `training_profiles` / `users."timeZone"`; `newPerDay` above the
 * stored cap → 400 `validation_failed` and nothing written; a time-zone change recomputes `reminderUtcMinute` (and the
 * quiet minutes) in the same transaction for a member who saved notification preferences (written first through the
 * real ME-3b route), and after the commit emits `profile:updated {fields:["timeZone"]}` to the member's room (checked
 * at internalFetch's transport seam) when `account-v3` is on.
 *
 * Skipped unless TEST_DATABASE_URL is set. Loopback hosts only.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
} else {
  nodeModule.register(
    "data:text/javascript," +
      encodeURIComponent(`export async function resolve(s, c, n) { return s === "server-only" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : n(s, c); }`),
  );
}

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Handler = import("@/lib/api/route").RouteHandler;
type Member = { id: bigint; ref: string; name: string; timeZone: string };

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

describe("W8 train prefs, P10 extension (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let TRAIN!: { PATCH: Handler };
  let PREFS!: { PATCH: Handler };
  let owner!: import("@repo/db").PrismaClient;
  let Prisma!: typeof import("@repo/db").Prisma;
  let harness!: typeof import("../helpers/route-harness");
  const emitted: { event: string; data: unknown; targets: unknown }[] = [];
  const saved = {
    secret: process.env.INTERNAL_API_SECRET,
    override: process.env.FLAGS_OVERRIDE,
    appEnv: process.env.NEXT_PUBLIC_APP_ENV,
    hooks: process.env.ALLOW_TEST_HOOKS,
  };

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    process.env.DATABASE_URL = APP_URL;
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")}`;
    const db = await import("@repo/db");
    Prisma = db.Prisma;
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    harness = await import("../helpers/route-harness");
    TRAIN = (await import("@/app/api/train/prefs/route")) as unknown as { PATCH: Handler };
    PREFS = (await import("@/app/api/me/preferences/route")) as unknown as { PATCH: Handler };
    (await import("@/lib/prefs/emit.server")).setPrefsEmitTransport(async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit).body)) as { event: string; data: unknown; targets: unknown };
      emitted.push({ event: body.event, data: body.data, targets: body.targets });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
  });

  after(async () => {
    for (const [k, v] of [
      ["INTERNAL_API_SECRET", saved.secret],
      ["FLAGS_OVERRIDE", saved.override],
      ["NEXT_PUBLIC_APP_ENV", saved.appEnv],
      ["ALLOW_TEST_HOOKS", saved.hooks],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await owner?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  async function member(label: string, timeZone: string): Promise<Member> {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`.slice(0, 40);
    const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "updatedAt")
      VALUES (${ref}, ${`p10tp${run}${n}`.slice(0, 20)}, ${`google-p10tp-${run}-${n}`}, ${`p10tp-${label}-${run}-${n}@test.invalid`}, ${name},
              ${timeZone}, (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, ref, name, timeZone };
  }

  async function call(handler: Handler, path: string, m: Member, body: unknown) {
    const viewer = harness.viewerFixture({ id: m.id, ref: m.ref, user: { ref: m.ref, name: m.name, timeZone: m.timeZone } });
    const t = harness.installTestDeps({ userId: `user_${m.ref}`, viewer, env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: Date.parse("2026-12-02T10:00:00.000Z") });
    try {
      const res = await handler(
        harness.request(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        harness.noParams(),
      );
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function runAfter(recorded: import("../helpers/route-harness").Recorded) {
    process.env.FLAGS_OVERRIDE = "account-v3:on";
    // getFlags() honours FLAGS_OVERRIDE only with test hooks on (lib/env-server.ts), read from process.env.
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    const t = harness.installTestDeps({ env: { NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "account-v3:on" } });
    try {
      for (const task of recorded.afterTasks.splice(0)) await task();
    } finally {
      t.restore();
    }
  }

  it("the six fields round-trip; newPerDay above the stored cap → 400 and nothing written", async () => {
    const m = await member("fields", "UTC");
    const { res } = await call(TRAIN.PATCH, "/api/train/prefs", m, { bankDailyCap: 15, newPerDay: 10, releaseHour: 7, dayStartHour: 3, autoGrade: true });
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as { data: Record<string, unknown> };
    assert.deepEqual(body.data, { timeZone: "UTC", bankDailyCap: 15, newPerDay: 10, releaseHour: 7, dayStartHour: 3, autoGrade: true });
    const rows = await owner.$queryRaw<{ cap: number; np: number; rh: number; ds: number; ag: boolean }[]>(Prisma.sql`
      SELECT "bankDailyCap" AS cap, "newPerDay" AS np, "releaseHour" AS rh, "dayStartHour" AS ds, "autoGrade" AS ag FROM training_profiles WHERE "userId" = ${m.id}`);
    assert.deepEqual(rows[0], { cap: 15, np: 10, rh: 7, ds: 3, ag: true });

    const lower = await call(TRAIN.PATCH, "/api/train/prefs", m, { bankDailyCap: 5 });
    assert.equal(lower.res.status, 400, "the stored newPerDay 10 is above the new cap 5");
    const stale = await call(TRAIN.PATCH, "/api/train/prefs", m, { newPerDay: 20 });
    assert.equal(stale.res.status, 400);
    const err = (await stale.res.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(err.error.code, "validation_failed");
    assert.equal(err.error.details?.reason, "new_per_day_above_cap");
    const after2 = await owner.$queryRaw<{ cap: number; np: number }[]>(Prisma.sql`SELECT "bankDailyCap" AS cap, "newPerDay" AS np FROM training_profiles WHERE "userId" = ${m.id}`);
    assert.deepEqual(after2[0], { cap: 15, np: 10 }, "nothing written");
  });

  it("a time-zone change recomputes the derived reminder columns in the same transaction and emits profile:updated", async () => {
    const m = await member("zone", "Asia/Kolkata");
    const saved1 = await call(PREFS.PATCH, "/api/me/preferences", m, {
      patch: { notifications: { reminderTime: "19:00", channels: { mistakes_due: { push: true } } } },
      baseVersion: 0,
    });
    assert.equal(saved1.res.status, 200, await saved1.res.clone().text());
    const before1 = await owner.$queryRaw<{ rem: number }[]>(Prisma.sql`SELECT "reminderUtcMinute" AS rem FROM user_settings WHERE "userId" = ${m.id}`);
    assert.equal(before1[0]!.rem, 810);

    emitted.length = 0;
    const { res, recorded } = await call(TRAIN.PATCH, "/api/train/prefs", m, { timeZone: "America/New_York" });
    assert.equal(res.status, 200, await res.clone().text());
    const row = await owner.$queryRaw<{ rem: number; qs: number; qe: number; tz: string }[]>(Prisma.sql`
      SELECT s."reminderUtcMinute" AS rem, s."quietStartUtcMinute" AS qs, s."quietEndUtcMinute" AS qe, u."timeZone" AS tz
        FROM user_settings s JOIN users u ON u.id = s."userId" WHERE s."userId" = ${m.id}`);
    assert.equal(row[0]!.tz, "America/New_York");
    assert.equal(row[0]!.rem, 0, "19:00 EST (−05:00 in December) = 00:00 UTC");
    assert.equal(row[0]!.qs, 180);
    assert.equal(row[0]!.qe, 780);

    await runAfter(recorded);
    const profile = emitted.find((e) => e.event === "profile:updated");
    assert.ok(profile, "profile:updated emitted after the commit");
    assert.deepEqual(profile.data, { v: 1, fields: ["timeZone"] });
    assert.deepEqual(profile.targets, [{ userRef: m.ref }]);
  });

  it("a zone change for a member without saved notification preferences writes no settings row", async () => {
    const m = await member("nozone", "UTC");
    const { res } = await call(TRAIN.PATCH, "/api/train/prefs", m, { timeZone: "Europe/Paris" });
    assert.equal(res.status, 200);
    const rows = await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM user_settings WHERE "userId" = ${m.id}`);
    assert.equal(Number(rows[0]!.n), 0);
  });
});
