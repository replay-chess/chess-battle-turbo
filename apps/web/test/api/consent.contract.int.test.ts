/**
 * A4 `PUT /api/consent` and A4g `GET /api/consent` contract (phase-11 plan §7.3 A4, §12.2 row "PUT /api/consent, GET
 * /api/consent", D6–D8): the real handlers through route() on a real Postgres after `prisma migrate deploy` (M11), the
 * real rate limiter (rate_limit_buckets) and the product's own writer. Responses parse with the CT schema.
 *   - signed-out reject → 200, cookie v1:0:0:0, NO row (D7);
 *   - signed-out accept → a row with the anonId (body, else the existing cookie), userId null, the edge country;
 *   - signed in → a row with the user id (no anonId), and GET on a "new device" (no cookie) reads it back through
 *     the P9 stored-choice adapter in one statement; the newest choice wins;
 *   - GET signed out → { consent: null } with 0 statements;
 *   - cookie attributes; 400 on a bad body, 413 over 1 KB; 429 after 10 PUTs in 60 s from one IP;
 *   - the daily cron's consent-prune deletes rows older than 24 months and keeps newer ones.
 * Local Postgres only.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { ConsentResponse } from "@repo/contracts/http/consent";
import { consentEndpoints } from "@repo/contracts/http/registry/consent";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_CONSENT_BAR = "on";

const url = process.env.TEST_DATABASE_URL;

function localOnly(u: string): void {
  const host = new URL(u).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
}

const ORIGIN = "http://localhost:3000";

describe("PUT/GET /api/consent (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let PUT: RouteHandler;
  let GET: RouteHandler;
  const run = Date.now().toString(36);
  const email = `consent-ct-${run}@example.test`;
  const clerkId = `user_consentct_${run}`;
  let userId: bigint;
  const anon = (n: number) => `ct${run}`.padEnd(14, "x").slice(0, 14) + String(n).padStart(2, "0");
  const anonIds = [anon(1), anon(2), anon(3), anon(4), anon(5)];

  const put = (body: unknown, headers: Record<string, string> = {}, path = "/api/consent") =>
    PUT(
      request(path, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `198.51.100.${(Number.parseInt(run.slice(-2), 36) % 200) + 1}`, ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      noParams(),
    );
  const get = (headers: Record<string, string> = {}) => GET(request("/api/consent", { headers }), noParams());

  const body = (over: Record<string, unknown> = {}) => ({
    v: 1,
    analytics: false,
    replay: false,
    marketing: false,
    method: "reject",
    source: "banner",
    ...over,
  });

  before(async () => {
    localOnly(url!);
    Object.assign(process.env, { DATABASE_URL: url, DIRECT_URL: url });
    db = new PrismaClient({ datasourceUrl: url });
    const u = await db.user.create({
      data: { googleId: clerkId, email, name: "Consent Contract", code: `${run.slice(-5).toUpperCase()}C`.padStart(6, "C") },
      select: { id: true },
    });
    userId = u.id;
    ({ PUT, GET } = (await import("@/app/api/consent/route")) as unknown as { PUT: RouteHandler; GET: RouteHandler });
  });

  after(async () => {
    await db.consentRecord.deleteMany({ where: { OR: [{ userId }, { anonId: { in: anonIds } }] } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  });

  it("NEXT_PUBLIC_CONSENT_BAR off: PUT and GET answer 404 not_found, no cookie, no row", async () => {
    const t = installTestDeps();
    process.env.NEXT_PUBLIC_CONSENT_BAR = "off";
    try {
      const res = await put(body({ analytics: true, anonId: anonIds[3] }));
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
      assert.equal((await get()).status, 404);
      assert.equal(t.recorded.logs.filter((l) => l.message === "api").length, 0, "route() never ran: no statement, no limiter");
      assert.equal(t.recorded.rateLimitCalls.length, 0);
      assert.equal(await db.consentRecord.count({ where: { anonId: anonIds[3] } }), 0);
    } finally {
      process.env.NEXT_PUBLIC_CONSENT_BAR = "on";
      t.restore();
    }
  });

  it("the handlers use the registry specs (rate limit, body cap)", () => {
    const spec = (PUT as unknown as { spec: { rateLimit: unknown; maxBodyBytes: number } }).spec;
    assert.deepEqual(spec.rateLimit, consentEndpoints.put.rateLimit);
    assert.equal(spec.maxBodyBytes, 1024);
  });

  it("signed out, reject: 200, cookie v1:0:0:0 with the body's anonId, and no row", async () => {
    const t = installTestDeps();
    try {
      const res = await put(body({ anonId: anonIds[0] }));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const cookie = res.headers.get("set-cookie") ?? "";
      assert.match(cookie, new RegExp(`^rc_consent=v1:0:0:0:\\d+:${anonIds[0]}; Max-Age=31536000; Path=/; SameSite=Lax$`));
      assert.ok(!/HttpOnly/i.test(cookie));
      const data = ConsentResponse.parse(((await res.json()) as { data: unknown }).data);
      assert.deepEqual({ ...data.consent, at: "x" }, { v: 1, analytics: false, replay: false, marketing: false, at: "x", source: "banner" });
      assert.equal(routeStatements(t.recorded), 0);
      assert.equal(await db.consentRecord.count({ where: { anonId: anonIds[0] } }), 0);
    } finally {
      t.restore();
    }
  });

  it("signed out, accept all: one row with the anonId, no user, the edge country", async () => {
    const t = installTestDeps();
    try {
      const res = await put(body({ analytics: true, replay: true, method: "accept_all", anonId: anonIds[1] }), { "x-vercel-ip-country": "in" });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`^rc_consent=v1:1:1:0:\\d+:${anonIds[1]};`));
      const rows = await db.consentRecord.findMany({ where: { anonId: anonIds[1] } });
      assert.equal(rows.length, 1);
      const r = rows[0]!;
      assert.equal(r.userId, null);
      assert.equal(r.version, "v1");
      assert.deepEqual([r.analytics, r.replay, r.marketing, r.method, r.source, r.country], [true, true, false, "accept_all", "banner", "IN"]);
    } finally {
      t.restore();
    }
  });

  it("the native apps' settings (docs/native): source `app` is stored like the others", async () => {
    const t = installTestDeps();
    try {
      const res = await put(body({ analytics: true, method: "save", source: "app", anonId: anonIds[4] }), { "x-rc-client": "ios/1.0.0 (1)" });
      assert.equal(res.status, 200, await res.clone().text());
      const rows = await db.consentRecord.findMany({ where: { anonId: anonIds[4] } });
      assert.deepEqual(rows.map((r) => [r.analytics, r.replay, r.marketing, r.method, r.source]), [[true, false, false, "save", "app"]]);
    } finally {
      t.restore();
    }
  });

  it("signed out without an anonId in the body keeps the device's cookie anonId", async () => {
    const t = installTestDeps();
    try {
      const res = await put(body({ analytics: true, method: "save" }), { cookie: `rc_consent=v1:0:0:0:1763560000:${anonIds[2]}` });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`:${anonIds[2]};`));
      assert.equal(await db.consentRecord.count({ where: { anonId: anonIds[2] } }), 1);
    } finally {
      t.restore();
    }
  });

  it("signed in: a row with the user id; GET on a new device returns it in one statement; the newest choice wins", async () => {
    const viewer = viewerFixture({ id: userId, clerkUserId: clerkId });
    let t = installTestDeps({ userId: clerkId, viewer });
    try {
      assert.equal((await put(body({ method: "reject", anonId: anonIds[3] }))).status, 200);
    } finally {
      t.restore();
    }
    const later = Date.parse("2026-11-05T12:05:00.000Z");
    t = installTestDeps({ userId: clerkId, viewer, clock: later });
    try {
      const res = await put(body({ analytics: true, replay: false, method: "save", source: "settings", anonId: anonIds[3] }));
      assert.equal(res.status, 200);
      // The cookie keeps the device's anonId even signed in; the row carries the user id instead.
      assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`^rc_consent=v1:1:0:0:\\d+:${anonIds[3]};`));
    } finally {
      t.restore();
    }
    const rows = await db.consentRecord.findMany({ where: { userId }, orderBy: { id: "asc" } });
    assert.equal(rows.length, 2, "signed-in rejections are stored too (proof for an account)");
    assert.ok(rows.every((r) => r.anonId === null));
    // P10 swap: the stored choice is user_settings.consent (the newest choice, ISO `at` of that choice).
    const stored = await db.userSettings.findUnique({ where: { userId }, select: { consent: true } });
    assert.deepEqual(stored?.consent, { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-05T12:05:00.000Z", source: "settings" });

    t = installTestDeps({ userId: clerkId, viewer });
    try {
      const res = await get();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const data = ConsentResponse.parse(((await res.json()) as { data: unknown }).data);
      assert.ok(data.consent);
      assert.deepEqual(
        { a: data.consent.analytics, r: data.consent.replay, m: data.consent.marketing, s: data.consent.source, at: data.consent.at },
        { a: true, r: false, m: false, s: "settings", at: "2026-11-05T12:05:00.000Z" },
      );
      assert.equal(routeStatements(t.recorded), 1);
    } finally {
      t.restore();
    }
  });

  it("GET signed out: { consent: null } and no database work", async () => {
    const t = installTestDeps();
    try {
      const res = await get();
      assert.equal(res.status, 200);
      assert.deepEqual(((await res.json()) as { data: unknown }).data, { consent: null });
      assert.equal(routeStatements(t.recorded), 0);
      assert.equal(t.recorded.viewerCalls, 0);
    } finally {
      t.restore();
    }
  });

  it("https: the cookie is Secure", async () => {
    const t = installTestDeps();
    try {
      const res = await PUT(
        request("https://replay.example/api/consent", {
          method: "PUT",
          headers: { "content-type": "application/json", origin: "https://replay.example" },
          body: JSON.stringify(body({ anonId: anonIds[0] })),
        }),
        noParams(),
      );
      assert.equal(res.status, 200);
      assert.match(res.headers.get("set-cookie") ?? "", /; Secure$/);
    } finally {
      t.restore();
    }
  });

  it("400 on a bad body, 413 over 1 KB", async () => {
    const t = installTestDeps();
    try {
      assert.equal((await put(body({ v: 2 }))).status, 400);
      assert.equal((await put(body({ method: "maybe" }))).status, 400);
      assert.equal((await put(body({ anonId: "short" }))).status, 400);
      assert.equal((await put("{not json")).status, 400);
      assert.equal((await put(JSON.stringify({ ...body(), pad: "x".repeat(1100) }))).status, 413);
    } finally {
      t.restore();
    }
  });

  it("the real limiter: 429 (consent-burst) after 10 PUTs in 60 s from one IP", async () => {
    const { checkRateLimit } = await import("@/lib/rate-limit-db");
    const ip = `203.0.113.${(randomBytes(1)[0]! % 250) + 1}`;
    const t = installTestDeps({ overrides: { checkRateLimit } });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await put(body({ anonId: anonIds[0] }), { "x-forwarded-for": ip })).status);
      assert.deepEqual(statuses.slice(0, 10), Array(10).fill(200));
      assert.equal(statuses[10], 429);
      const res = await put(body({ anonId: anonIds[0] }), { "x-forwarded-for": ip });
      const err = ((await res.json()) as { error: { code: string; details?: { bucket?: string } } }).error;
      assert.equal(err.code, "rate_limited");
      assert.equal(err.details?.bucket, "consent-burst");
      assert.ok(Number(res.headers.get("retry-after")) >= 1);
    } finally {
      t.restore();
    }
  });

  it("cron consent-prune: rows older than 24 months go, newer stay; a second run deletes nothing", async () => {
    const { recordConsent } = await import("@/lib/data/consent.server");
    const { createConsentPrune } = await import("@/lib/cron/tasks/consent");
    const now = new Date("2026-11-19T03:00:00.000Z");
    const old = new Date("2024-10-01T00:00:00.000Z");
    const recent = new Date("2025-01-01T00:00:00.000Z");
    const choice = { analytics: true, replay: false, marketing: false };
    await recordConsent(db, { userId, choice, method: "save", source: "settings", anonId: null, country: null, now: old });
    await recordConsent(db, { userId, choice, method: "save", source: "settings", anonId: null, country: null, now: recent });
    const before = await db.consentRecord.count({ where: { userId } });
    const task = createConsentPrune(async () => db);
    const ctx = { now, clock: () => now.getTime(), sleep: async () => undefined, after: () => undefined, deadlineMs: now.getTime() + 60_000 };
    const first = await task.run(ctx);
    assert.ok(first.count >= 1);
    assert.equal(await db.consentRecord.count({ where: { userId, createdAt: old } }), 0);
    assert.equal(await db.consentRecord.count({ where: { userId, createdAt: recent } }), 1);
    assert.equal(await db.consentRecord.count({ where: { userId } }), before - 1);
    assert.equal((await task.run(ctx)).count, 0);
  });
});
