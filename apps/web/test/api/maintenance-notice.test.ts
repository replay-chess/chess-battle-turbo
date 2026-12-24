// The P11 maintenance notice in the API (phase-11 plan §7.3 "Maintenance gate in the route wrapper", §12.2 "GET
// /api/system/notice" and "Route-wrapper maintenance gate"; WP-F). The notice comes from the real getOps() (the env path,
// OPS_OVERRIDE with test hooks on: the e2e switch); no database is touched (the prisma stub only answers the viewer
// lookups the wrapper never reaches here).
//   A6: null without a notice, the parsed notice, an invalid override → null, the public-static cache header;
//   affects [all]: member APIs 503 {code: maintenance, details: {retryAt, notice}} + Retry-After = max(60, s left); an
//   admin passes; webhooks (signature failure 400/401, never 503), health and the notice itself pass;
//   affects [import]: only the import area is down; affects [online]: the legacy pairing routes answer 503 before auth;
//   P4's MAINTENANCE_AFFECTS keeps working next to it.
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { readFileSync } from "node:fs";
import { isMaintenanceExempt, legacyMaintenanceResponse, maintenanceAreaOf, maintenanceError, noticeMaintenanceError } from "@/lib/api/maintenance";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import { envNotice } from "@/lib/system/ops";
import { installTestDeps, jsonOf, noParams, request, viewerFixture } from "../helpers/route-harness";

(globalThis as { prismaRc?: unknown }).prismaRc = { user: { findUnique: async () => null } };

const { GET: getNotice } = await import("@/app/api/system/notice/route");
const { GET: getMe } = await import("@/app/api/me/route");
const { GET: getHealth } = await import("@/app/api/health/route");
const { GET: accountsList } = await import("@/app/api/accounts/route");
const { POST: billingWebhook } = await import("@/app/api/webhook/billing/route");
// The billing webhook verifies with the configured provider: the in-memory adapter (its own signing secret).
const { setBillingProviderForTests } = await import("@/lib/billing/providers");

/** The legacy pairing handlers (not route(): they import server-only modules, so they are read, not loaded, here). */
const LEGACY_PAIRING: Record<string, string> = {
  "app/api/matchmaking/create-match-request/route.ts": "/api/matchmaking/create-match-request",
  "app/api/tournament/find-match/route.ts": "/api/tournament/find-match",
  "app/api/tournament/join/route.ts": "/api/tournament/join",
  "app/api/chess/create-game/route.ts": "/api/chess/create-game",
  "app/api/chess/join/route.ts": "/api/chess/join",
};

const NOW = Date.now();
/** docs/native R10: the native app versions; nothing configured here. */
const NO_VERSIONS = { min: null, latest: null, storeUrl: null };
const CLIENTS = { ios: NO_VERSIONS, android: NO_VERSIONS };
const notice = (patch: Partial<SystemNoticeV1> = {}): SystemNoticeV1 => ({
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: new Date(NOW - 10 * 60_000).toISOString(),
  endsAt: new Date(NOW + 20 * 60_000).toISOString(),
  message: "We’re moving games to faster servers.",
  affects: ["all"],
  ...patch,
});

const SAVED = ["OPS_OVERRIDE", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "MAINTENANCE_MODE", "EDGE_CONFIG", "MAINTENANCE_AFFECTS"] as const;
const saved: Record<string, string | undefined> = {};
let restore: (() => void)[] = [];
let restoreProvider: () => void = () => {};

function setOverride(value: SystemNoticeV1 | null | string) {
  process.env.OPS_OVERRIDE = typeof value === "string" ? value : JSON.stringify({ notice: value });
}

before(() => {
  for (const k of SAVED) saved[k] = process.env[k];
  process.env.NEXT_PUBLIC_APP_ENV = "test";
  process.env.ALLOW_TEST_HOOKS = "1";
  delete process.env.EDGE_CONFIG;
  delete process.env.MAINTENANCE_MODE;
  restoreProvider = setBillingProviderForTests(createMemoryProvider());
});
afterEach(() => {
  for (const r of restore.reverse()) r();
  restore = [];
  delete process.env.OPS_OVERRIDE;
});
after(() => {
  restoreProvider();
  for (const k of SAVED) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

// The wrapper's clock (Retry-After maths) is the same instant the notices are built around.
const member = () => installTestDeps({ userId: "user_1", viewer: viewerFixture(), clock: NOW });

describe("GET /api/system/notice (A6)", () => {
  it("null without a notice; the notice when set; an invalid override reads as none; CDN-cacheable", async () => {
    const t = installTestDeps();
    restore.push(t.restore);
    let res = await getNotice(request("/api/system/notice"), noParams());
    assert.equal(res.status, 200);
    assert.deepEqual((await jsonOf(res)).data, { notice: null, clients: CLIENTS });
    assert.match(res.headers.get("vercel-cdn-cache-control") ?? "", /s-maxage=30, stale-while-revalidate=60/);
    assert.equal(res.headers.get("vercel-cache-tag"), "system-notice");

    const n = notice({ statusUrl: "https://status.example.com" });
    setOverride(n);
    res = await getNotice(request("/api/system/notice"), noParams());
    assert.deepEqual((await jsonOf(res)).data, { notice: n, clients: CLIENTS });

    setOverride('{"notice": {"v": 1, "id": "x"}}');
    res = await getNotice(request("/api/system/notice"), noParams());
    assert.deepEqual((await jsonOf(res)).data, { notice: null, clients: CLIENTS }, "an override that is not a notice is ignored");
    assert.equal(t.recorded.viewerCalls, 0);
  });
});

describe("the native apps' minimum version (docs/native R10, A1)", () => {
  const VERSIONS = { NATIVE_IOS_MIN_VERSION: "1.4.0", NATIVE_IOS_LATEST_VERSION: "1.6.0", IOS_APP_STORE_ID: "6480000001" } as const;
  before(() => void Object.assign(process.env, VERSIONS));
  after(() => {
    for (const k of Object.keys(VERSIONS)) delete process.env[k];
  });

  it("an outdated app gets 426 before auth; a current one and the web are served; the notice names the versions", async () => {
    const t = member();
    restore.push(t.restore);
    const old = await getMe(request("/api/me", { headers: { "x-rc-client": "ios/1.3.0 (12)" } }), noParams());
    assert.equal(old.status, 426);
    const error = (await jsonOf(old)).error as { code: string; message: string; details: unknown };
    assert.equal(error.code, "client_upgrade_required");
    assert.deepEqual(error.details, { minVersion: "1.4.0", storeUrl: "https://apps.apple.com/app/id6480000001" });
    assert.equal(old.headers.get("cache-control"), "private, no-store");
    assert.equal(t.recorded.viewerCalls, 0, "nothing was read for it");
    for (const headers of [{ "x-rc-client": "ios/1.4.0 (13)" }, { "x-rc-client": "android/0.1.0 (1)" }, {}] as Record<string, string>[]) {
      assert.equal((await getMe(request("/api/me", { headers }), noParams())).status, 200, JSON.stringify(headers));
    }
    const res = await getNotice(request("/api/system/notice", { headers: { "x-rc-client": "ios/1.3.0 (12)" } }), noParams());
    assert.equal(res.status, 200, "an outdated app can read why");
    const clients = ((await jsonOf(res)).data as { clients: { ios: unknown } }).clients;
    assert.deepEqual(clients.ios, { min: "1.4.0", latest: "1.6.0", storeUrl: "https://apps.apple.com/app/id6480000001" });
  });
});

describe("route-wrapper gate · affects [all]", () => {
  it("a member API answers 503 maintenance with Retry-After and details {retryAt, notice}", async () => {
    const n = notice();
    setOverride(n);
    const t = member();
    restore.push(t.restore);
    const res = await getMe(request("/api/me"), noParams());
    assert.equal(res.status, 503);
    const retryAfter = Number(res.headers.get("retry-after"));
    assert.ok(retryAfter >= 1190 && retryAfter <= 1200, `Retry-After ${retryAfter}`);
    const err = (await jsonOf(res)).error as { code: string; message: string; details: { retryAt: string; notice: SystemNoticeV1 }; retryAfterSec: number };
    assert.equal(err.code, "maintenance");
    assert.equal(err.message, "ReplayChess is getting an upgrade.");
    assert.equal(err.details.retryAt, new Date(Date.parse(n.endsAt)).toISOString());
    assert.deepEqual(err.details.notice, n);
  });

  it("an admin passes; health, the notice and webhooks are never blocked (signature failure, not 503)", async () => {
    setOverride(notice());
    const admin = installTestDeps({ userId: "user_admin", viewer: viewerFixture({ role: "admin" }), clock: NOW });
    restore.push(admin.restore);
    assert.equal((await getMe(request("/api/me"), noParams())).status, 200, "admin");
    assert.equal((await getHealth(request("/api/health"), noParams())).status, 200, "health");
    assert.equal((await getNotice(request("/api/system/notice"), noParams())).status, 200, "the notice");
    const hook = await billingWebhook(
      request("/api/webhook/billing", {
        method: "POST",
        body: JSON.stringify({ type: "order.paid" }),
        headers: { "content-type": "application/json", "webhook-id": "msg_1", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" },
      }),
      noParams(),
    );
    assert.ok(hook.status === 400 || hook.status === 401, `webhook ${hook.status}`);
  });

  it("a past endsAt still answers with Retry-After 60 (never negative)", async () => {
    setOverride(notice({ startsAt: new Date(NOW - 3_600_000).toISOString(), endsAt: new Date(NOW - 60_000).toISOString() }));
    const t = member();
    restore.push(t.restore);
    const res = await getMe(request("/api/me"), noParams());
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "60");
  });

  it("scheduled and resolved notices block nothing", async () => {
    for (const mode of ["scheduled", "resolved"] as const) {
      setOverride(notice({ mode }));
      const t = member();
      restore.push(t.restore);
      assert.equal((await getMe(request("/api/me"), noParams())).status, 200, mode);
    }
  });
});

describe("route-wrapper gate · areas", () => {
  it("affects [import]: /api/accounts answers 503 with the notice; /api/me stays up", async () => {
    setOverride(notice({ affects: ["import"] }));
    const t = member();
    restore.push(t.restore);
    const res = await accountsList(request("/api/accounts"), noParams());
    assert.equal(res.status, 503);
    assert.equal(((await jsonOf(res)).error as { details: { notice: SystemNoticeV1 } }).details.notice.affects[0], "import");
    assert.equal((await getMe(request("/api/me"), noParams())).status, 200);
  });

  it("affects [online]: every legacy pairing handler calls the gate first; it answers 503 maintenance; P4's env switch too", async () => {
    for (const [file, path] of Object.entries(LEGACY_PAIRING)) {
      const src = readFileSync(file, "utf8");
      const body = src.slice(src.indexOf("export async function POST"));
      assert.match(body.split("\n").slice(1, 4).join("\n"), new RegExp(`legacyMaintenanceResponse\\(request, "${path}"\\)`), file);
      assert.equal(maintenanceAreaOf({ path, auth: "user" }), "online", path);
    }
    setOverride(notice({ affects: ["online"] }));
    for (const path of Object.values(LEGACY_PAIRING)) {
      const res = await legacyMaintenanceResponse(request(path, { method: "POST", body: "{}" }), path);
      assert.ok(res, path);
      assert.equal(res.status, 503, path);
      assert.ok(Number(res.headers.get("retry-after")) >= 60);
      assert.ok(res.headers.get("x-request-id"));
      const err = (await jsonOf(res)).error as { code: string; details: { notice: SystemNoticeV1 } };
      assert.equal(err.code, "maintenance");
      assert.deepEqual(err.details.notice.affects, ["online"]);
    }
    assert.equal(await legacyMaintenanceResponse(request("/api/tournament", { method: "POST" }), "/api/tournament"), null, "not a pairing");
    setOverride(notice({ affects: ["coach"] }));
    assert.equal(await legacyMaintenanceResponse(request("/api/chess/join", { method: "POST" }), "/api/chess/join"), null);
    delete process.env.OPS_OVERRIDE;
    const env = { MAINTENANCE_AFFECTS: "online" };
    const res = await legacyMaintenanceResponse(request("/api/chess/join", { method: "POST" }), "/api/chess/join", { env });
    assert.equal(res?.status, 503);
    assert.deepEqual(((await jsonOf(res!)).error as { details: { affects: string[] } }).details.affects, ["online"]);
    assert.equal(await legacyMaintenanceResponse(request("/api/chess/join", { method: "POST" }), "/api/chess/join", { env: {} }), null);
  });

  it("env fallback (MAINTENANCE_MODE + MAINTENANCE_AFFECTS): a scheduled window takes nothing down; an active one answers through the notice", async () => {
    const path = "/api/chess/join";
    const spec = { path, auth: "user" as const };
    const scheduled = {
      MAINTENANCE_MODE: "scheduled",
      MAINTENANCE_STARTS_AT: new Date(NOW + 28 * 3_600_000).toISOString(),
      MAINTENANCE_ENDS_AT: new Date(NOW + 29 * 3_600_000).toISOString(),
      MAINTENANCE_AFFECTS: "online",
    };
    assert.equal(maintenanceError(spec, scheduled, NOW), null, "P4's env gate stands aside while MAINTENANCE_MODE is set");
    assert.deepEqual(envNotice(scheduled, NOW)?.affects, ["online"], "the banner still names the area");
    const noActive = { activeNotice: async () => null };
    assert.equal(await legacyMaintenanceResponse(request(path, { method: "POST" }), path, { env: scheduled, nowMs: NOW, deps: noActive }), null);

    const active = { MAINTENANCE_MODE: "active", MAINTENANCE_ENDS_AT: new Date(NOW + 2 * 3_600_000).toISOString(), MAINTENANCE_AFFECTS: "online" };
    assert.equal(maintenanceError(spec, active, NOW), null);
    const res = await legacyMaintenanceResponse(request(path, { method: "POST" }), path, {
      env: active,
      nowMs: NOW,
      deps: { activeNotice: async () => envNotice(active, NOW) },
    });
    assert.equal(res?.status, 503);
    const err = (await jsonOf(res!)).error as { code: string; details: { retryAt: string; notice: SystemNoticeV1 } };
    assert.equal(err.code, "maintenance");
    assert.deepEqual(err.details.notice.affects, ["online"]);
    assert.equal(err.details.retryAt, active.MAINTENANCE_ENDS_AT);
    assert.ok(Number(res!.headers.get("retry-after")) > 300, "Retry-After follows endsAt, not P4's five minutes");

    // P4's switch alone (no MAINTENANCE_MODE, or MAINTENANCE_MODE off) is unchanged.
    assert.equal(maintenanceError(spec, { MAINTENANCE_AFFECTS: "online" }, NOW)?.code, "maintenance");
    assert.equal(maintenanceError(spec, { MAINTENANCE_MODE: "off", MAINTENANCE_AFFECTS: "online" }, NOW)?.code, "maintenance");
  });

  it("exempt ids and areas over the whole registry", () => {
    const exempt: string[] = HTTP_ENDPOINTS.filter((e) => isMaintenanceExempt(e)).map((e) => e.id);
    for (const id of ["health.get", "system.notice", "returnTarget.get", "search.public", "search.me", "consent.put", "consent.get", "contact.create", "feedback.create"]) {
      assert.ok(exempt.includes(id), id);
    }
    const selfVerifying: ReadonlySet<string> = new Set(["webhook", "cron", "internal"]);
    for (const e of HTTP_ENDPOINTS.filter((x) => selfVerifying.has(x.auth))) assert.ok(isMaintenanceExempt(e), e.id);
    assert.equal(isMaintenanceExempt({ id: "me.get", auth: "user" }), false);
    assert.equal(maintenanceAreaOf({ path: "/api/coach/threads", auth: "member" }), "coach");
    assert.equal(maintenanceAreaOf({ path: "/api/tournament/join", auth: "user" }), "online");
    assert.equal(maintenanceAreaOf({ path: "/api/tournament", auth: "user" }), null, "listing tournaments is not a pairing");
    const coach = notice({ affects: ["coach"] });
    assert.ok(noticeMaintenanceError({ id: "coach.send", path: "/api/coach/messages", auth: "member" }, coach, NOW));
    assert.equal(noticeMaintenanceError({ id: "me.get", path: "/api/me", auth: "user" }, coach, NOW), null);
    assert.equal(noticeMaintenanceError({ id: "coach.send", path: "/api/coach/messages", auth: "member" }, coach, NOW, "admin"), null);
  });
});
