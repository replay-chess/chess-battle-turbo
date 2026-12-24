/**
 * The auth matrix of every P8 route on a real Postgres (phase-08 plan §11, §12.2; the P5 matrix's pattern,
 * test/api/train/authz.contract.int.test.ts), through the real route() handlers:
 *
 *   member routes (LRN-1, LRN-2, LRN-3)  signed out → 401; a non-member → 402 subscription_required with each
 *                                        `details.reason` (a lapsed member: `expired`, B26 default; R: `trial_*`);
 *                                        `learn-v3` off → 404; malformed JSON → 400 invalid_json; an unknown body
 *                                        field → 400; oversize → 413; the train-write limiter's 429 has Retry-After
 *   admin routes (ADM-5, ADM-6)          signed out → 401; a member who is not an admin → 403
 *   internal (INT-R)                     no token, or a wrong one → 401, also for an admin session
 *   public reads (CAT-1…CAT-6)           signed out → 200 with no Set-Cookie: the handler reads no session at all
 *                                        (the viewer is never asked for)
 * Every P8 registry entry is covered (the first case fails when a route is added without a row here).
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (the P8 catalogue built by the pipelines:
 * seed-content, B11, B3, the openings seed, J7's published Opera lesson). Nothing is written: every request is refused.
 */
import "../../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SUBSCRIPTION_REASONS } from "@repo/contracts/http/codes";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { catalogEndpoints, learnEndpoints } from "@repo/contracts/http/registry";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, jsonOf, noParams, request } from "../../helpers/route-harness";
import { trainWorld, WORLD_NOW, type Member } from "../train/train-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

type Method = "GET" | "POST";
type Case = { id: string; file: string; method: Method; path: string; params: Record<string, string>; body?: unknown; maxBody?: number };

const FLAGS_ON = "learn-v3:on,train:on";

describe("P8 auth matrix (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  const handlers = new Map<string, RouteHandler>();
  const saved: Record<string, string | undefined> = {};
  let owner: Member;

  const member: Case[] = [
    { id: "learn.progress", file: "app/api/learn/progress/route", method: "GET", path: "/api/learn/progress?scope=all", params: {} },
    { id: "learn.lessons.get", file: "app/api/learn/lessons/[slug]/route", method: "GET", path: "/api/learn/lessons/morphy-opera-game", params: { slug: "morphy-opera-game" } },
    {
      id: "learn.lessons.progress",
      file: "app/api/learn/lessons/[slug]/progress/route",
      method: "POST",
      path: "/api/learn/lessons/morphy-opera-game/progress",
      params: { slug: "morphy-opera-game" },
      body: { runId: "4f7d2c1e-8a8b-4c4e-9d55-0d6f8f1b2a3c", events: [{ type: "start", seq: 1, resume: false, contentVersion: 1 }] },
      maxBody: 8_192,
    },
    {
      id: "learn.openings.drill",
      file: "app/api/learn/openings/[slug]/drill/route",
      method: "POST",
      path: "/api/learn/openings/italian-game/drill",
      params: { slug: "italian-game" },
      body: { clientAttemptId: "2a1c9e40-5b7d-4f0e-8c3a-1e2d3f4a5b6c", mistakes: 0, hintsUsed: 0, timeMs: 40_000, reviewedAt: WORLD_NOW.toISOString() },
      maxBody: 4_096,
    },
  ];
  const admin: Case[] = [
    { id: "admin.positions.verify", file: "app/api/admin/positions/[slug]/verify/route", method: "POST", path: "/api/admin/positions/kasparov-topalov-1999/verify", params: { slug: "kasparov-topalov-1999" }, body: { apply: false } },
    { id: "admin.legends.list", file: "app/api/admin/legends/route", method: "GET", path: "/api/admin/legends", params: {} },
  ];
  const internal: Case = { id: "learn.revalidate", file: "app/api/internal/revalidate/route", method: "POST", path: "/api/internal/revalidate", params: {}, body: { v: 1, tags: ["legends"] } };
  const pub: Case[] = [
    { id: "catalog.legends.get", file: "app/api/catalog/legends/[slug]/route", method: "GET", path: "/api/catalog/legends/paul-morphy", params: { slug: "paul-morphy" } },
    { id: "catalog.lessons.list", file: "app/api/catalog/lessons/route", method: "GET", path: "/api/catalog/lessons", params: {} },
    { id: "catalog.legends", file: "app/api/legends/route", method: "GET", path: "/api/legends", params: {} },
    { id: "catalog.openings.list", file: "app/api/openings/route", method: "GET", path: "/api/openings?q=c50", params: {} },
    { id: "catalog.openings.get", file: "app/api/openings/[slug]/route", method: "GET", path: "/api/openings/italian-game", params: { slug: "italian-game" } },
    { id: "catalog.openings.index", file: "app/api/openings/index/route", method: "GET", path: "/api/openings/index?family=c", params: {} },
    { id: "catalog.legacy.pickers", file: "app/api/legacy/pickers/route", method: "GET", path: "/api/legacy/pickers", params: {} },
    { id: "catalog.positions.list", file: "app/api/positions/route", method: "GET", path: "/api/positions?collection=legend-practice", params: {} },
    { id: "catalog.positions.get", file: "app/api/positions/[slug]/route", method: "GET", path: "/api/positions/kasparov-topalov-1999", params: { slug: "kasparov-topalov-1999" } },
  ];
  const all = [...member, ...admin, internal, ...pub];

  before(async () => {
    for (const k of ["NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE", "INTERNAL_API_SECRET"]) saved[k] = process.env[k];
    Object.assign(process.env, { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: FLAGS_ON, INTERNAL_API_SECRET: "p8-authz-matrix-secret-0123456789" });
    await w.setup();
    owner = await w.member("p8authz");
    for (const c of all) {
      const mod = (await import(`@/${c.file}`)) as Partial<Record<Method, RouteHandler>>;
      const h = mod[c.method];
      assert.ok(h, `${c.file} exports ${c.method}`);
      handlers.set(c.id, h);
    }
  });
  after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w.teardown();
  });

  type Init = { viewer?: Viewer | null; signedOut?: boolean; rawBody?: string; body?: unknown; headers?: Record<string, string>; rateLimit?: { allowed: boolean; retryAfterSec: number; bucket?: string } };
  async function send(c: Case, init: Init = {}) {
    const signedOut = init.signedOut === true;
    const t = installTestDeps({
      userId: signedOut ? null : `user_${owner.ref}`,
      viewer: signedOut ? null : init.viewer === undefined ? w.viewerOf(owner) : init.viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: WORLD_NOW.getTime(),
      ...(init.rateLimit ? { rateLimit: init.rateLimit } : {}),
    });
    try {
      const body = c.method === "GET" ? undefined : (init.rawBody ?? JSON.stringify(init.body ?? c.body));
      const res = await handlers.get(c.id)!(
        request(c.path, { method: c.method, headers: { "content-type": "application/json", ...init.headers }, body }),
        noParams(c.params),
      );
      return { res, recorded: t.recorded, json: () => jsonOf(res) };
    } finally {
      t.restore();
    }
  }
  const codeOf = async (r: { json: () => Promise<Record<string, unknown>> }) => ErrorEnvelope.parse(await r.json()).error;

  it("covers every P8 registry entry", () => {
    const ids = [...Object.values(catalogEndpoints), ...Object.values(learnEndpoints)].map((e) => e.id).sort();
    assert.deepEqual(all.map((c) => c.id).sort(), ids);
  });

  it("member routes: signed out → 401", async () => {
    for (const c of member) {
      const r = await send(c, { signedOut: true });
      assert.equal(r.res.status, 401, c.id);
      assert.equal((await codeOf(r)).code, "unauthorized", c.id);
    }
  });

  it("member routes: a non-member → 402 with each reason (lapsed → expired: B26 hard stop, progress kept)", async () => {
    const viewers: Record<Exclude<(typeof SUBSCRIPTION_REASONS)[number], "paused">, Viewer> = {
      trial_available: w.viewerOf(owner, { entitlement: { member: false, state: "none", trial: { used: false, eligible: true } } }),
      trial_used: w.viewerOf(owner, { entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: true } }),
      expired: w.viewerOf(owner, { entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } }),
      payment_failed: w.viewerOf(owner, { entitlement: { member: false, state: "lapsed", paymentIssue: { state: "expired" } } }),
    };
    for (const c of member) {
      // P10 appended `paused` (a pause window, phase-10 §11.4); its 402 case is asserted by P10's membership tests.
      for (const reason of SUBSCRIPTION_REASONS.filter((r): r is keyof typeof viewers => r !== "paused")) {
        const r = await send(c, { viewer: viewers[reason] });
        assert.equal(r.res.status, 402, `${c.id} ${reason}`);
        const err = await codeOf(r);
        assert.equal(err.code, "subscription_required", c.id);
        assert.equal((err.details as { reason?: string }).reason, reason, `${c.id} ${reason}`);
      }
    }
  });

  it("member routes: learn-v3 off → 404 for a member (IC §0.7)", async () => {
    process.env.FLAGS_OVERRIDE = "learn-v3:off,train:on";
    try {
      for (const c of member) {
        const r = await send(c);
        assert.equal(r.res.status, 404, c.id);
        assert.equal((await codeOf(r)).code, "not_found", c.id);
      }
    } finally {
      process.env.FLAGS_OVERRIDE = FLAGS_ON;
    }
  });

  it("member writes: malformed JSON → 400 invalid_json; an unknown field → 400; oversize → 413", async () => {
    for (const c of member.filter((x) => x.method === "POST")) {
      const bad = await send(c, { rawBody: "{nope" });
      assert.equal(bad.res.status, 400, c.id);
      assert.equal((await codeOf(bad)).code, "invalid_json", c.id);
      const extra = await send(c, { body: { ...(c.body as object), userId: "someone-else" } });
      assert.equal(extra.res.status, 400, `${c.id}: strict body (no user id is accepted)`);
      const big = await send(c, { headers: { "content-length": String(c.maxBody! + 1) } });
      assert.equal(big.res.status, 413, c.id);
    }
  });

  it("member writes: the train-write limiter's 429 carries Retry-After", async () => {
    for (const c of member.filter((x) => x.method === "POST")) {
      const r = await send(c, { rateLimit: { allowed: false, retryAfterSec: 23, bucket: "train-write" } });
      assert.equal(r.res.status, 429, c.id);
      assert.equal(r.res.headers.get("retry-after"), "23", c.id);
      assert.equal((await codeOf(r)).code, "rate_limited", c.id);
    }
  });

  it("admin routes: signed out → 401, a member who is not an admin → 403", async () => {
    for (const c of admin) {
      assert.equal((await send(c, { signedOut: true })).res.status, 401, c.id);
      const r = await send(c);
      assert.equal(r.res.status, 403, c.id);
      assert.equal((await codeOf(r)).code, "forbidden", c.id);
    }
  });

  it("INT-R: no token or a wrong token → 401, even with an admin session", async () => {
    const asAdmin = w.viewerOf(owner, { role: "admin" });
    assert.equal((await send(internal, { signedOut: true })).res.status, 401, "no token");
    assert.equal((await send(internal, { viewer: asAdmin })).res.status, 401, "an admin session is not the token");
    assert.equal((await send(internal, { signedOut: true, headers: { "x-internal-token": "not-the-secret" } })).res.status, 401, "a wrong token");
  });

  it("public reads: 200 signed out, no Set-Cookie, the session never read", async () => {
    for (const c of pub) {
      const r = await send(c, { signedOut: true });
      assert.equal(r.res.status, 200, `${c.id}: ${await r.res.clone().text()}`);
      assert.equal(r.res.headers.get("set-cookie"), null, c.id);
      assert.equal(r.recorded.viewerCalls, 0, `${c.id}: no viewer read`);
    }
  });
});
