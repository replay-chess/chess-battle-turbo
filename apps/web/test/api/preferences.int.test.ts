/**
 * ME-3a/b `GET`/`PATCH /api/me/preferences` on a real Postgres (phase-09 plan §12.2 "preferences.test.ts", §7.1, §5.4):
 * no row → the zod defaults and version 0; PATCH deep merge per leaf; the version increments; unknown keys stripped;
 * an invalid `botStrength` → 400 (nothing written); ETag `"<viewer ref>-<version>"` and 304 (the probe only); never 412; the real
 * fixed-window limiter (`rate_limit_buckets`) answers 429 at the 121st PATCH in 60 s; the `prefs:updated` emit after
 * the response, signed with kid `web`, checked through internalFetch's transport seam and
 * delivered by a real socket server to a real socket.io client in the member's user room (when the socket server's
 * NEXT_PUBLIC_WEBSOCKET_URL, SOCKET_TOKEN_SECRET and INTERNAL_API_SECRET are set, e.g. the P9 stack's on :3902).
 *
 * Members are real `users` rows (the perf-archive member with its 400 graded games, and fresh rows); the routes run
 * through route() with the injected auth seam (lib/api/context.ts), as TEST_APP_DATABASE_URL (`replay_app`) when set.
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (loopback hosts).
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

// lib/data/prefs.ts starts with `import "server-only"`, which only Next.js resolves. Stub it first.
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
/** A local socket server to deliver to (NEXT_PUBLIC_WEBSOCKET_URL + SOCKET_TOKEN_SECRET + INTERNAL_API_SECRET of it). */
const REAL_SOCKET = Boolean(process.env.NEXT_PUBLIC_WEBSOCKET_URL && process.env.SOCKET_TOKEN_SECRET && process.env.INTERNAL_API_SECRET);

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Handlers = { GET: import("@/lib/api/route").RouteHandler; PATCH: import("@/lib/api/route").RouteHandler };
type Member = { id: bigint; ref: string; name: string };

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("ME-3a/b preferences (Postgres)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  let H!: Handlers;
  let owner!: import("@repo/db").PrismaClient;
  let Prisma!: typeof import("@repo/db").Prisma;
  let harness!: typeof import("../helpers/route-harness");
  let counter!: typeof import("../helpers/query-counter");
  let emit!: typeof import("@/lib/prefs/emit.server");
  let contracts!: {
    PrefsData: typeof import("@repo/contracts/http/preferences").PrefsData;
    ok: typeof import("@repo/contracts/http/envelope").ok;
    ErrorEnvelope: typeof import("@repo/contracts/http/envelope").ErrorEnvelope;
    EmitBody: typeof import("@repo/contracts/socket/internal").EmitBody;
    PrefsUpdatedEvent: typeof import("@repo/contracts/socket/user").PrefsUpdatedEvent;
    verifyInternal: typeof import("@repo/contracts/internal/auth").verifyInternal;
    parseKeyRing: typeof import("@repo/contracts/internal/auth").parseKeyRing;
  };
  const savedSecret = process.env.INTERNAL_API_SECRET;
  const TEST_RING = `web:${randomBytes(32).toString("base64")}`;

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    process.env.DATABASE_URL = APP_URL;
    if (!REAL_SOCKET) process.env.INTERNAL_API_SECRET = TEST_RING;
    const db = await import("@repo/db");
    Prisma = db.Prisma;
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    harness = await import("../helpers/route-harness");
    counter = await import("../helpers/query-counter");
    emit = await import("@/lib/prefs/emit.server");
    H = (await import("@/app/api/me/preferences/route")) as unknown as Handlers;
    const [prefs, envelope, internal, user, auth] = await Promise.all([
      import("@repo/contracts/http/preferences"),
      import("@repo/contracts/http/envelope"),
      import("@repo/contracts/socket/internal"),
      import("@repo/contracts/socket/user"),
      import("@repo/contracts/internal/auth"),
    ]);
    contracts = {
      PrefsData: prefs.PrefsData,
      ok: envelope.ok,
      ErrorEnvelope: envelope.ErrorEnvelope,
      EmitBody: internal.EmitBody,
      PrefsUpdatedEvent: user.PrefsUpdatedEvent,
      verifyInternal: auth.verifyInternal,
      parseKeyRing: auth.parseKeyRing,
    };
  });

  after(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedSecret;
    await owner?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  async function member(label: string): Promise<Member> {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`.slice(0, 40);
    const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${ref}, ${`p9h${run}${n}`.slice(0, 20)}, ${`google-p9h-${run}-${n}`}, ${`p9h-${label}-${run}-${n}@test.invalid`}, ${name},
              (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    return { id: rows[0]!.id, ref, name };
  }

  async function perfMember(): Promise<Member> {
    const { PERF_USER } = await import("@repo/db/seed/perf-archive");
    const rows = await owner.$queryRaw<{ id: bigint; ref: string; name: string; games: bigint }[]>(Prisma.sql`
      SELECT u.id, u."referenceId" AS ref, u.name, (SELECT count(*) FROM game_players gp WHERE gp."userId" = u.id) AS games
        FROM users u WHERE u.email = ${PERF_USER.email}`);
    assert.ok(rows[0], "db-setup.sh loads the perf-archive member");
    assert.ok(Number(rows[0]!.games) >= 400, "with its graded games");
    return { id: rows[0]!.id, ref: rows[0]!.ref, name: rows[0]!.name };
  }

  type CallInit = {
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
    signedOut?: boolean;
    nonMember?: boolean;
    realRateLimit?: boolean;
  };

  async function call(method: "GET" | "PATCH", m: Member, init: CallInit = {}) {
    const realLimiter = init.realRateLimit ? (await import("@/lib/rate-limit-db")).checkRateLimit : undefined;
    const viewer = harness.viewerFixture({
      id: m.id,
      ref: m.ref,
      user: { ref: m.ref, name: m.name },
      ...(init.nonMember ? { entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } } : {}),
    });
    const t = harness.installTestDeps({
      userId: init.signedOut ? null : `user_${m.ref}`,
      viewer: init.signedOut ? null : viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: Date.now(),
      ...(realLimiter ? { overrides: { checkRateLimit: realLimiter } } : {}),
    });
    try {
      const body = init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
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
    return contracts.ok(contracts.PrefsData).parse(await res.json()).data;
  }

  async function storedRow(userId: bigint) {
    const rows = await owner.$queryRaw<{ prefs: Record<string, unknown>; version: number }[]>(Prisma.sql`
      SELECT prefs, "prefsVersion" AS version FROM user_settings WHERE "userId" = ${userId}`);
    return rows[0] ?? null;
  }

  /** Runs the request's after() tasks the way Next does (after the response, with the route deps installed). */
  async function runAfter(recorded: import("../helpers/route-harness").Recorded) {
    const tasks = recorded.afterTasks.splice(0);
    const t = harness.installTestDeps({ env: { NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test" } });
    try {
      for (const task of tasks) await task();
    } finally {
      t.restore();
    }
    return tasks.length;
  }

  it("GET with no row: the zod defaults, version 0, ETag \"<ref>-0\", private no-cache; the DAL reads the same", async () => {
    const m = await perfMember();
    await owner.$executeRaw(Prisma.sql`DELETE FROM user_settings WHERE "userId" = ${m.id}`);
    const { res, recorded } = await call("GET", m);
    assert.equal(res.headers.get("etag"), `"${m.ref}-0"`);
    assert.equal(res.headers.get("cache-control"), "private, no-cache");
    const d = await data(res);
    assert.deepEqual(d.prefs.play, {});
    assert.equal(d.prefs.v, 1);
    assert.equal(d.version, 0);
    assert.equal(d.updatedAt, null);
    assert.equal(counter.routeStatements(recorded), 1, "one statement on user_settings_pkey");
    const { getPlayPrefs } = await import("@/lib/data/prefs");
    assert.deepEqual(await getPlayPrefs({ id: m.id }), { play: {}, version: 0, updatedAt: null });
    assert.equal(await storedRow(m.id), null, "a GET never writes");
  });

  it("PATCH: upsert on the first write, deep merge per leaf, the version increments, null resets a leaf", async () => {
    const m = await member("merge");
    const first = await data((await call("PATCH", m, { body: { patch: { play: { botStrength: 1600, tc: "5+3" } }, baseVersion: 0 } })).res);
    assert.equal(first.version, 1);
    assert.deepEqual(first.prefs.play, { botStrength: 1600, tc: "5+3" });
    const second = await data((await call("PATCH", m, { body: { patch: { play: { lastTab: "bot", colorBot: "black" } }, baseVersion: 1 } })).res);
    assert.equal(second.version, 2);
    assert.deepEqual(second.prefs.play, { botStrength: 1600, tc: "5+3", lastTab: "bot", colorBot: "black" });
    const third = await data((await call("PATCH", m, { body: { patch: { play: { tc: null, botStrength: 800 } }, baseVersion: 2 } })).res);
    assert.equal(third.version, 3);
    assert.deepEqual(third.prefs.play, { botStrength: 800, lastTab: "bot", colorBot: "black" });
    const got = await data((await call("GET", m)).res);
    assert.deepEqual(got, third);
    const { getPlayPrefs } = await import("@/lib/data/prefs");
    assert.deepEqual(await getPlayPrefs({ id: m.id }), { play: third.prefs.play, version: 3, updatedAt: third.updatedAt });
  });

  it("never 412: a stale baseVersion still writes (last write wins per leaf)", async () => {
    const m = await member("stale");
    await call("PATCH", m, { body: { patch: { play: { botStrength: 400 } }, baseVersion: 0 } });
    await call("PATCH", m, { body: { patch: { play: { botStrength: 800 } }, baseVersion: 1 } });
    const late = await data((await call("PATCH", m, { body: { patch: { play: { botStrength: 2000 } }, baseVersion: 0 } })).res);
    assert.equal(late.version, 3);
    assert.equal(late.prefs.play.botStrength, 2000);
  });

  it("unknown keys are stripped, not refused; the board section is stored (P10)", async () => {
    const m = await member("strip");
    const d = await data(
      (
        await call("PATCH", m, {
          body: { patch: { play: { botStrength: 1200, theme: "dark" }, board: { theme: "walnut" }, junk: 1 }, baseVersion: 0, extra: true },
        })
      ).res,
    );
    assert.deepEqual(d.prefs.play, { botStrength: 1200 });
    // P10 (phase-10 §7.2, §5.3) typed the board section and extended the writer: the contract KEEPS `board.theme` and
    // the writer stores it (every other board leaf reads its default); unknown keys are still dropped.
    const { PreferencesV1 } = await import("@repo/contracts/http/preferences");
    assert.deepEqual(d.prefs.board, { ...PreferencesV1.parse({}).board, theme: "walnut" });
    assert.deepEqual((await storedRow(m.id))!.prefs, { v: 1, play: { botStrength: 1200 }, board: { theme: "walnut" } });
  });

  it("the native apps' leaves (docs/native 11 B12, R16): haptics, and the AI answer dated by the server", async () => {
    const m = await member("native");
    const before = await data((await call("GET", m)).res);
    assert.equal(before.prefs.sound.haptics, true);
    assert.deepEqual(before.prefs.ai, { permission: "unset", version: 0, at: null });
    const started = Date.now();
    const d = await data(
      (await call("PATCH", m, { body: { patch: { sound: { haptics: false }, ai: { permission: "allowed", version: 1 } }, baseVersion: 0 } })).res,
    );
    assert.equal(d.prefs.sound.haptics, false);
    assert.equal(d.prefs.sound.volume, before.prefs.sound.volume, "the section's other leaves stay");
    assert.deepEqual([d.prefs.ai.permission, d.prefs.ai.version], ["allowed", 1]);
    assert.ok(Math.abs(Date.parse(d.prefs.ai.at!) - started) < 60_000);
    const forged = await data(
      (await call("PATCH", m, { body: { patch: { ai: { permission: "declined", version: 1, at: "2001-01-01T00:00:00.000Z" } }, baseVersion: 1 } })).res,
    );
    assert.equal(forged.prefs.ai.permission, "declined");
    assert.notEqual(forged.prefs.ai.at, "2001-01-01T00:00:00.000Z", "a client cannot date its answer");
    for (const ai of [{ permission: "unset", version: 1 }, { permission: "allowed" }, { permission: "allowed", version: 99 }]) {
      assert.equal((await call("PATCH", m, { body: { patch: { ai }, baseVersion: 2 } })).res.status, 400, JSON.stringify(ai));
    }
  });

  it("an invalid botStrength (or tc) → 400 validation_failed and nothing is written", async () => {
    const m = await member("bad");
    await call("PATCH", m, { body: { patch: { play: { botStrength: 800 } }, baseVersion: 0 } });
    for (const play of [{ botStrength: 1500 }, { botStrength: "1600" }, { tc: "4+2" }, { lastTab: "queue" }]) {
      const { res, recorded } = await call("PATCH", m, { body: { patch: { play }, baseVersion: 1 } });
      assert.equal(res.status, 400);
      const err = contracts.ErrorEnvelope.parse(await res.json()).error;
      assert.equal(err.code, "validation_failed");
      assert.equal(recorded.afterTasks.length, 0, "no emit for a refused PATCH");
    }
    const row = (await storedRow(m.id))!;
    assert.equal(row.version, 1);
    assert.deepEqual(row.prefs, { v: 1, play: { botStrength: 800 } });
  });

  it("ETag: a matching If-None-Match is a 304 from the version probe alone; after a PATCH the old tag is a 200 with the new one", async () => {
    const m = await member("etag");
    await call("PATCH", m, { body: { patch: { play: { tc: "10+0" } }, baseVersion: 0 } });
    const first = await call("GET", m);
    const v1 = `"${m.ref}-1"`;
    assert.equal(first.res.headers.get("etag"), v1);
    const hit = await call("GET", m, { headers: { "if-none-match": v1 } });
    assert.equal(hit.res.status, 304);
    assert.equal(hit.res.headers.get("etag"), v1);
    assert.equal(await hit.res.text(), "");
    assert.equal(counter.routeStatements(hit.recorded), 1, "the version probe only");
    await call("PATCH", m, { body: { patch: { play: { colorOnline: "white" } }, baseVersion: 1 } });
    const miss = await call("GET", m, { headers: { "if-none-match": v1 } });
    assert.equal(miss.res.status, 200);
    assert.equal(miss.res.headers.get("etag"), `"${m.ref}-2"`);
    assert.equal((await data(miss.res)).prefs.play.colorOnline, "white");
    const weak = await call("GET", m, { headers: { "if-none-match": `W/"${m.ref}-2"` } });
    assert.equal(weak.res.status, 304, "weak comparison (RFC 9110)");
    // Native 01 B10: two members at the same version. On a shared browser or phone the second one's request carries the
    // first one's tag; it must never be a 304 for the first one's document.
    const other = await member("etagother");
    await call("PATCH", other, { body: { patch: { play: { tc: "3+2" } }, baseVersion: 0 } });
    const theirs = await call("GET", other, { headers: { "if-none-match": v1 } });
    assert.equal(theirs.res.status, 200);
    assert.equal((await data(theirs.res)).prefs.play.tc, "3+2");
  });

  it("auth user: signed out → 401; a signed-in non-member keeps their preferences (200)", async () => {
    const m = await member("auth");
    assert.equal((await call("GET", m, { signedOut: true })).res.status, 401);
    assert.equal((await call("PATCH", m, { signedOut: true, body: { patch: {}, baseVersion: 0 } })).res.status, 401);
    const d = await data((await call("PATCH", m, { nonMember: true, body: { patch: { play: { lastTab: "friend" } }, baseVersion: 0 } })).res);
    assert.equal(d.prefs.play.lastTab, "friend");
  });

  it("the emit: prefs:updated {v:1, version} to the member's room, signed with kid web, after the response; none for an empty patch", async () => {
    const m = await member("emit");
    const sent: { url: string; init: RequestInit }[] = [];
    const restore = emit.setPrefsEmitTransport(async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ delivered: 1 }), { status: 202 });
    });
    try {
      const { res, recorded } = await call("PATCH", m, { body: { patch: { play: { botStrength: 1600 } }, baseVersion: 0 } });
      const d = await data(res);
      assert.equal(sent.length, 0, "nothing is sent before the response");
      assert.equal(await runAfter(recorded), 1);
      assert.equal(sent.length, 1);
      const { url, init } = sent[0]!;
      assert.match(url, /\/internal\/emit$/);
      const body = String(init.body);
      const verified = contracts.verifyInternal({
        headers: new Headers(init.headers as Record<string, string>),
        method: "POST",
        path: "/internal/emit",
        body,
        keys: contracts.parseKeyRing(process.env.INTERNAL_API_SECRET),
        nowMs: Date.now(),
      });
      assert.deepEqual(verified, { ok: true, kid: "web" });
      const parsed = contracts.EmitBody.parse(JSON.parse(body));
      assert.deepEqual(parsed.targets, [{ userRef: m.ref }]);
      assert.equal(parsed.event, "prefs:updated");
      assert.deepEqual(contracts.PrefsUpdatedEvent.parse(parsed.data), { v: 1, version: d.version });
      assert.equal(parsed.dedupeKey, `prefs:${m.ref}:${d.version}`);
      assert.ok(Buffer.byteLength(JSON.stringify(parsed.data)) <= 32, "prefs:updated budget");

      const empty = await call("PATCH", m, { body: { patch: { play: {} }, baseVersion: 1 } });
      assert.equal((await data(empty.res)).version, 1, "an empty patch bumps nothing");
      assert.equal(empty.recorded.afterTasks.length, 0, "and emits nothing");

      // A refused emit is logged and never throws (a lost emit costs a live update only).
      restore();
      const restore2 = emit.setPrefsEmitTransport(async () => new Response("{}", { status: 401 }));
      try {
        const again = await call("PATCH", m, { body: { patch: { play: { tc: "3+2" } }, baseVersion: 1 } });
        await data(again.res);
        assert.equal(await runAfter(again.recorded), 1);
      } finally {
        restore2();
      }
    } finally {
      restore();
    }
  });

  it("the prefs bucket: 120 PATCHes in 60 s pass, the 121st → 429 rate_limited with Retry-After (real limiter)", async () => {
    const m = await member("limit");
    const restore = emit.setPrefsEmitTransport(async () => new Response(JSON.stringify({ delivered: 0 }), { status: 202 }));
    try {
      const strengths = [400, 800, 1200, 1600, 2000] as const;
      for (let i = 0; i < 120; i++) {
        const { res } = await call("PATCH", m, { realRateLimit: true, body: { patch: { play: { botStrength: strengths[i % 5] } }, baseVersion: i } });
        assert.equal(res.status, 200, `PATCH ${i + 1}: ${res.status}`);
      }
      const { res } = await call("PATCH", m, { realRateLimit: true, body: { patch: { play: { botStrength: 400 } }, baseVersion: 120 } });
      assert.equal(res.status, 429);
      const err = contracts.ErrorEnvelope.parse(await res.json()).error;
      assert.equal(err.code, "rate_limited");
      assert.ok(err.retryAfterSec !== undefined && err.retryAfterSec > 0 && err.retryAfterSec <= 60);
      assert.equal(res.headers.get("retry-after"), String(err.retryAfterSec));
      assert.equal((await storedRow(m.id))!.version, 120, "the 121st wrote nothing");
      // GETs are not in the write bucket.
      assert.equal((await call("GET", m, { realRateLimit: true })).res.status, 200);
    } finally {
      restore();
    }
  });

  it("real socket: the PATCH's emit reaches a socket.io client in the member's user room", { skip: REAL_SOCKET ? false : "no socket server configured (NEXT_PUBLIC_WEBSOCKET_URL, SOCKET_TOKEN_SECRET, INTERNAL_API_SECRET)" }, async () => {
    const m = await member("socket");
    const { mintSocketTokenForViewer } = await import("@/lib/socket-token");
    const viewer = harness.viewerFixture({ id: m.id, ref: m.ref, user: { ref: m.ref, name: m.name } });
    const { token } = mintSocketTokenForViewer(viewer, { nowMs: Date.now() });
    const { io } = await import("socket.io-client");
    const url = (process.env.NEXT_PUBLIC_WEBSOCKET_URL ?? "").replace(/^http/, "ws");
    assert.match(url, /^wss?:\/\/(127\.0\.0\.1|localhost):\d+$/, "a local socket server");
    const socket = io(url, { transports: ["websocket"], auth: { token, proto: 2 }, reconnection: false, timeout: 10_000 });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("connect_error", (e: Error) => reject(e));
      });
      // The handshake joins the user room on connection; give the server a tick to finish it.
      await new Promise((r) => setTimeout(r, 200));
      const frames: unknown[] = [];
      socket.on("prefs:updated", (frame: unknown) => frames.push(frame));
      const { res, recorded } = await call("PATCH", m, { body: { patch: { play: { botStrength: 1600 } }, baseVersion: 0 } });
      const d = await data(res);
      assert.equal(await runAfter(recorded), 1);
      const deadline = Date.now() + 5_000;
      while (frames.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      assert.equal(frames.length, 1, "one prefs:updated frame");
      const frame = frames[0] as { v: number; version: number; useq?: number };
      assert.deepEqual(contracts.PrefsUpdatedEvent.parse(frame), { v: 1, version: d.version });
      assert.equal(typeof frame.useq, "number", "stamped with the user sequence (P2 user rooms)");
    } finally {
      socket.disconnect();
    }
  });
});
