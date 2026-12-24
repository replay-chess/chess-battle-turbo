/**
 * ME-3a/b with Phase 10's sections on a real Postgres (phase-10 plan §12.2 "me-preferences.test.ts", §5.3, §7.3 ME-3b,
 * §8.10, §9.1): board/pieces/sound/appearance leaves are stored by the ONE upsert statement; concurrent PATCHes on
 * different leaves (and a notifications PATCH racing a board PATCH) both survive; a stale `baseVersion` still merges
 * and returns `version + 1`; ETag/304 after section writes; a notifications PATCH recomputes the derived columns with
 * `users."timeZone"` (Asia/Kolkata 19:00 → 810, quiet 22:00/08:00 → 990/150, opt-in arrays) in the same write; after
 * the response, with `account-v3` on, the moved reminder minute gets its NOTIFY_REMINDERS row (`rem:<date>:<minute>`),
 * and with the flag off none.
 *
 * Members are real `users` rows inserted here; the route runs through route() with the injected auth seam. Skipped
 * unless TEST_DATABASE_URL is set. Loopback hosts only.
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

type Handlers = { GET: import("@/lib/api/route").RouteHandler; PATCH: import("@/lib/api/route").RouteHandler };
type Member = { id: bigint; ref: string; name: string };

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

describe("ME-3 with Phase 10's sections (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let H!: Handlers;
  let owner!: import("@repo/db").PrismaClient;
  let Prisma!: typeof import("@repo/db").Prisma;
  let harness!: typeof import("../helpers/route-harness");
  let counter!: typeof import("../helpers/query-counter");
  let PrefsData!: typeof import("@repo/contracts/http/preferences").PrefsData;
  let ok!: typeof import("@repo/contracts/http/envelope").ok;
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
    counter = await import("../helpers/query-counter");
    H = (await import("@/app/api/me/preferences/route")) as unknown as Handlers;
    PrefsData = (await import("@repo/contracts/http/preferences")).PrefsData;
    ok = (await import("@repo/contracts/http/envelope")).ok;
    // The emit and the kick go nowhere: a refusing transport (both never throw; the tests read the rows).
    (await import("@/lib/prefs/emit.server")).setPrefsEmitTransport(async () => new Response(null, { status: 503 }));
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

  async function member(label: string, timeZone = "UTC"): Promise<Member> {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`.slice(0, 40);
    const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "updatedAt")
      VALUES (${ref}, ${`p10w2${run}${n}`.slice(0, 20)}, ${`google-p10w2-${run}-${n}`}, ${`p10w2-${label}-${run}-${n}@test.invalid`}, ${name},
              ${timeZone}, (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, ref, name };
  }

  async function call(method: "GET" | "PATCH", m: Member, init: { body?: unknown; headers?: Record<string, string>; clock?: number } = {}) {
    const viewer = harness.viewerFixture({ id: m.id, ref: m.ref, user: { ref: m.ref, name: m.name } });
    const t = harness.installTestDeps({ userId: `user_${m.ref}`, viewer, env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: init.clock ?? Date.now() });
    try {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      const res = await H[method](
        harness.request("/api/me/preferences", { method, headers: { "content-type": "application/json", ...init.headers }, body }),
        harness.noParams(),
      );
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function data(res: Response) {
    assert.equal(res.status, 200, await res.clone().text());
    return ok(PrefsData).parse(await res.json()).data;
  }

  async function runAfter(recorded: import("../helpers/route-harness").Recorded, flags: "on" | "off") {
    process.env.FLAGS_OVERRIDE = `account-v3:${flags}`;
    // getFlags() honours FLAGS_OVERRIDE only with test hooks on (lib/env-server.ts), read from process.env.
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    const t = harness.installTestDeps({ env: { NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: `account-v3:${flags}` } });
    try {
      for (const task of recorded.afterTasks.splice(0)) await task();
    } finally {
      t.restore();
    }
  }

  async function settings(userId: bigint) {
    const rows = await owner.$queryRaw<
      { prefs: Record<string, unknown>; version: number; rem: number | null; qs: number | null; qe: number | null; email: string[]; push: string[] }[]
    >(Prisma.sql`
      SELECT prefs, "prefsVersion" AS version, "reminderUtcMinute" AS rem, "quietStartUtcMinute" AS qs, "quietEndUtcMinute" AS qe,
             "emailOptIns" AS email, "pushOptIns" AS push
        FROM user_settings WHERE "userId" = ${userId}`);
    return rows[0] ?? null;
  }

  it("board, pieces, sound and appearance leaves are stored by ONE statement; the derived columns stay untouched", async () => {
    const m = await member("flat");
    const { res, recorded } = await call("PATCH", m, {
      body: { patch: { board: { theme: "walnut", coords: "outside" }, pieces: { shadow: "flat" }, sound: { volume: 0 }, appearance: { theme: "dark" } }, baseVersion: 0 },
    });
    const d = await data(res);
    assert.equal(d.version, 1);
    assert.equal(d.prefs.board.theme, "walnut");
    assert.equal(d.prefs.board.coords, "outside");
    assert.equal(d.prefs.board.lastMove, true, "untouched leaves read their defaults");
    assert.equal(d.prefs.pieces.shadow, "flat");
    assert.equal(d.prefs.sound.volume, 0);
    assert.equal(d.prefs.appearance.theme, "dark");
    assert.equal(counter.routeStatements(recorded), 1, "one upsert");
    const row = (await settings(m.id))!;
    assert.deepEqual(row.prefs, { v: 1, board: { theme: "walnut", coords: "outside" }, pieces: { shadow: "flat" }, sound: { volume: 0 }, appearance: { theme: "dark" } });
    assert.equal(row.rem, null);
    assert.deepEqual(row.push, []);
  });

  it("concurrent PATCHes on different leaves both survive; the version counts every write", async () => {
    const m = await member("concurrent");
    await call("PATCH", m, { body: { patch: { board: { theme: "sage" } }, baseVersion: 0 } });
    const results = await Promise.all([
      call("PATCH", m, { body: { patch: { board: { coords: "off" } }, baseVersion: 1 } }),
      call("PATCH", m, { body: { patch: { sound: { volume: 30 } }, baseVersion: 1 } }),
      call("PATCH", m, { body: { patch: { notifications: { reminderTime: "08:00" } }, baseVersion: 1 } }),
      call("PATCH", m, { body: { patch: { pieces: { animation: "fast" } }, baseVersion: 1 } }),
    ]);
    for (const r of results) assert.equal(r.res.status, 200, await r.res.clone().text());
    const final = await data((await call("GET", m)).res);
    assert.equal(final.version, 5);
    assert.equal(final.prefs.board.theme, "sage");
    assert.equal(final.prefs.board.coords, "off");
    assert.equal(final.prefs.sound.volume, 30);
    assert.equal(final.prefs.notifications.reminderTime, "08:00");
    assert.equal(final.prefs.pieces.animation, "fast");
  });

  it("a stale baseVersion still merges and answers version + 1 (never 412)", async () => {
    const m = await member("stale");
    await call("PATCH", m, { body: { patch: { board: { theme: "walnut" } }, baseVersion: 0 } });
    await call("PATCH", m, { body: { patch: { board: { legalMoves: false } }, baseVersion: 1 } });
    // §10.2 `prefs.patch.conflicts` (verify-1 M10): counted for the stale write only.
    const { setServerMetricRecorder } = await import("@/lib/p10/metrics.server");
    const metrics: string[] = [];
    const restore = setServerMetricRecorder((_kind, name) => void metrics.push(name));
    try {
      const late = await data((await call("PATCH", m, { body: { patch: { board: { theme: "contrast" } }, baseVersion: 0 } })).res);
      assert.equal(late.version, 3);
      assert.equal(late.prefs.board.theme, "contrast");
      assert.equal(late.prefs.board.legalMoves, false);
      assert.deepEqual(metrics, ["prefs.patch.conflicts"]);
      await call("PATCH", m, { body: { patch: { board: { theme: "walnut" } }, baseVersion: 3 } });
      assert.deepEqual(metrics, ["prefs.patch.conflicts"], "an up-to-date base is no conflict");
    } finally {
      restore();
    }
  });

  it("ETag: 304 for the current version after section writes; the old tag gets the new document", async () => {
    const m = await member("etag");
    await call("PATCH", m, { body: { patch: { appearance: { motion: "reduce" } }, baseVersion: 0 } });
    const v1 = `"${m.ref}-1"`;
    const hit = await call("GET", m, { headers: { "if-none-match": v1 } });
    assert.equal(hit.res.status, 304);
    assert.equal(counter.routeStatements(hit.recorded), 1);
    await call("PATCH", m, { body: { patch: { appearance: { dimBoardInDark: false } }, baseVersion: 1 } });
    const miss = await call("GET", m, { headers: { "if-none-match": v1 } });
    assert.equal(miss.res.status, 200);
    assert.equal(miss.res.headers.get("etag"), `"${m.ref}-2"`);
    assert.equal((await data(miss.res)).prefs.appearance.dimBoardInDark, false);
  });

  it("a notifications PATCH derives the reminder and quiet minutes from users.timeZone and the opt-ins, in the same write", async () => {
    const m = await member("derived", "Asia/Kolkata");
    const { res, recorded } = await call("PATCH", m, {
      body: {
        patch: { notifications: { reminderTime: "19:00", channels: { mistakes_due: { push: true }, weekly_progress: { email: true }, challenge: { push: false } } } },
        baseVersion: 0,
      },
    });
    const d = await data(res);
    assert.equal(d.version, 1);
    assert.equal(counter.routeStatements(recorded), 2, "the read (prefs + zone) and the conditional upsert");
    const row = (await settings(m.id))!;
    assert.equal(row.rem, 810, "19:00 at +05:30");
    assert.equal(row.qs, 990, "22:00 at +05:30");
    assert.equal(row.qe, 150, "08:00 at +05:30");
    assert.ok(row.push.includes("MISTAKES_DUE"));
    assert.ok(!row.push.includes("CHALLENGE"));
    assert.ok(row.email.includes("WEEKLY_PROGRESS"));
    const off = await data(
      (await call("PATCH", m, { body: { patch: { notifications: { channels: { mistakes_due: { push: false, email: false } }, quietHours: { enabled: false } } }, baseVersion: 1 } })).res,
    );
    assert.equal(off.version, 2);
    const row2 = (await settings(m.id))!;
    assert.equal(row2.rem, null, "reminders off → null");
    assert.equal(row2.qs, null);
    assert.equal(row2.qe, null);
  });

  it("after(): with account-v3 on, a moved reminder minute inside 26 h gets its NOTIFY_REMINDERS row; off → none", async () => {
    const clock = Date.parse("2026-12-02T10:00:00.000Z");
    const on = await member("rem-on", "Asia/Kolkata");
    const first = await call("PATCH", on, { body: { patch: { notifications: { reminderTime: "21:30", channels: { mistakes_due: { push: true } } } }, baseVersion: 0 }, clock });
    await data(first.res);
    await runAfter(first.recorded, "on");
    const minute = 21 * 60 + 30 - 330;
    const jobs = await owner.$queryRaw<{ dedupeKey: string; runAt: Date; kind: string }[]>(Prisma.sql`
      SELECT "dedupeKey", "runAt", kind::text AS kind FROM jobs WHERE kind = 'NOTIFY_REMINDERS' AND "dedupeKey" = ${`rem:2026-12-02:${minute}`}`);
    assert.equal(jobs.length, 1, "one row for 16:00 UTC today");
    assert.equal(new Date(jobs[0]!.runAt).toISOString().slice(11, 16), "16:00");

    const off = await member("rem-off", "Europe/Paris");
    const second = await call("PATCH", off, { body: { patch: { notifications: { reminderTime: "08:00" } }, baseVersion: 0 }, clock });
    await data(second.res);
    await runAfter(second.recorded, "off");
    const none = await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM jobs WHERE kind = 'NOTIFY_REMINDERS' AND "dedupeKey" = ${"rem:2026-12-03:420"}`);
    assert.equal(Number(none[0]!.n), 0);
  });

  it("debug-reminder: a free HH:MM reminder time is stored outside production only; production answers 400", async () => {
    const m = await member("debug-rem", "Asia/Kolkata");
    process.env.NEXT_PUBLIC_APP_ENV = "production";
    const refused = await call("PATCH", m, { body: { patch: { notifications: { reminderTime: "10:20" } }, baseVersion: 0 } });
    assert.equal(refused.res.status, 400, await refused.res.clone().text());
    assert.equal(counter.routeStatements(refused.recorded), 0, "refused before any statement");
    assert.equal(await settings(m.id), null, "nothing stored");
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    const stored = await call("PATCH", m, { body: { patch: { notifications: { reminderTime: "10:20" } }, baseVersion: 0 } });
    assert.equal((await data(stored.res)).prefs.notifications.reminderTime, "10:20");
    const row = (await settings(m.id))!;
    assert.equal(row.rem, ((10 * 60 + 20 - 330) % 1440 + 1440) % 1440, "the reminder minute follows the free time");
  });
});
