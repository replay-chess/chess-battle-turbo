// Authorisation probes and system answers of the production target (phase-13 plan §12.3 `authz-probes.spec.ts`,
// §11.6, §5.5, §7.1; the three P13 middleware rules of §12.2 forwarded by INTEGRATE-1; interface check N11, R10).
// Request context only, run once (prod-desktop-1440).
//
// Web: anonymous member APIs answer 401; legacy tombstones 410 `gone` (/api/user/email stays P1's plain 404 and is never
// probed for 410); internal and cron routes refuse forged credentials; the deployment is production, the expected
// build and the expected schema head; HSTS and a CSP are on every document; non-canonical hosts are noindex; on the
// pre-launch host anonymous viewers get the not-found answers. Socket box (PROD_WS_ORIGIN, Caddy in front of the
// socket and the worker VM): /internal/emit refuses unsigned and wrongly signed calls, /internal/metrics is the
// ops-only 404, there is no /worker/metrics alias, /ready and /worker/ready answer 200.
//
// Signed in (only with PROD_SMOKE_STORAGE_STATE, the read-only smoke account saved by scripts/launch/save-session.ts):
// /api/me answers and a member API's answer agrees with the membership it reports (200 member, 402 with a reason
// otherwise). The owner-as-admin row of §11.6 is a manual step of the runbook (no owner session is ever automated).
import { randomBytes } from "node:crypto";
import { request as pwRequest, type APIResponse } from "@playwright/test";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { baseUrl, CANONICAL_HOST, expect, expectedSha, isLoopbackUrl, PRELAUNCH_HOST, targetHost, test, wsOrigin } from "./lib/target";

const BASE = baseUrl();
const ORIGIN_HEADERS = { origin: BASE, "content-type": "application/json" };

async function envelopeCode(res: APIResponse): Promise<string | undefined> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
  return body?.error?.code;
}

test.describe("web: system answers", { tag: ["@prod-smoke", "@smoke-system"] }, () => {
  test("/api/health: production, the expected build", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const { data } = (await res.json()) as { data: { env: string; buildId: string; ok: boolean } };
    expect(data.ok).toBe(true);
    expect(data.env).toBe("production");
    const sha = expectedSha();
    if (sha) expect(data.buildId, "the deployment serves the expected commit").toBe(sha);
    else expect(data.buildId, "a commit SHA, not the dev fallback").toMatch(/^[0-9a-f]{7,40}$/);
  });

  test("/api/health?deep=1: the database answers and the schema head is the newest migration", async ({ request }) => {
    const res = await request.get("/api/health?deep=1");
    expect(res.status()).toBe(200);
    const { data } = (await res.json()) as { data: { db?: { ok: boolean }; schema?: { head: string; applied: number } } };
    expect(data.db?.ok).toBe(true);
    expect(data.schema, "schema_head() is granted to replay_app (window step 8)").toBeDefined();
    const head = process.env.PROD_SMOKE_SCHEMA_HEAD;
    if (head) expect(data.schema!.head).toBe(head);
    else expect(data.schema!.head).toMatch(/^\d{14}_[a-z0-9_]+$/);
  });

  test("documents carry HSTS", async ({ request }) => {
    const res = await request.get("/");
    expect(res.headers()["strict-transport-security"]).toMatch(/max-age=\d{8,}/);
  });

  test("documents carry a Content-Security-Policy (report-only until csp-enforce)", async ({ request }) => {
    const h = (await request.get("/")).headers();
    const csp = h["content-security-policy-report-only"] ?? h["content-security-policy"];
    expect(csp, "Content-Security-Policy(-Report-Only) header on /").toBeTruthy();
  });

  test("/api/openapi.json is 404 in production", async ({ request }) => {
    expect((await request.get("/api/openapi.json")).status()).toBe(404);
  });

  test(targetHost() === CANONICAL_HOST ? "the canonical host is indexable" : "a non-canonical host is noindex", async ({ request }) => {
    const robots = (await request.get("/")).headers()["x-robots-tag"] ?? "";
    if (targetHost() === CANONICAL_HOST) expect(robots).not.toMatch(/noindex/);
    else expect(robots).toMatch(/noindex/);
  });
});

test.describe("web: anonymous authorisation", { tag: ["@prod-smoke", "@smoke-system"] }, () => {
  test("GET /api/me → 401 envelope", async ({ request }) => {
    const res = await request.get("/api/me");
    expect(res.status()).toBe(401);
    expect(await envelopeCode(res)).toBeTruthy();
  });

  test("GET /api/review/x → 401", async ({ request }) => {
    expect((await request.get("/api/review/x")).status()).toBe(401);
  });

  for (const path of ["/api/user/sync", "/api/chess/create-ai-game"]) {
    test(`POST ${path} → 410 gone (legacy tombstone)`, async ({ request }) => {
      const res = await request.post(path, { headers: ORIGIN_HEADERS, data: {} });
      expect(res.status()).toBe(410);
      expect(await envelopeCode(res)).toBe("gone");
      expect(res.headers()["cache-control"]).toContain("no-store");
      expect(res.headers()["x-rc-reload"]).toBe("1");
    });
  }

  // The deploy switches are build-time values the env checks only see by name (verify-1 plan-completeness F1): the
  // custom service worker (NEXT_PUBLIC_PWA_V3=on) must be served and carry the legacy eviction (NEXT_PUBLIC_LAUNCH_EDGE
  // =on). The tombstone rows above prove the launch switch in middleware; the landing's v3 hero (public-smoke) proves
  // NEXT_PUBLIC_PUBLIC_V3.
  test("the service worker is the v3 custom worker with the legacy eviction (PWA_V3 and LAUNCH_EDGE on)", async ({ request }) => {
    const sw = await request.get("/sw.js");
    expect(sw.status()).toBe(200);
    const workers = [...(await sw.text()).matchAll(/["'](\/worker-[0-9a-f]+\.js)["']/g)].map((m) => m[1]!);
    expect(workers.length, "sw.js imports the custom worker").toBeGreaterThan(0);
    const worker = await request.get(workers[0]!);
    expect(worker.status()).toBe(200);
    expect(await worker.text()).toContain("rc-legacy-evicted");
  });

  test("GET /api/user/email/x stays a plain 404 (P1's PII rule, never a tombstone)", async ({ request }) => {
    expect((await request.get("/api/user/email/x")).status()).toBe(404);
  });

  test("POST /api/internal/revalidate with a forged signature → 401", async ({ request }) => {
    const body = JSON.stringify({ tags: ["legends"] });
    const forged = signInternal({
      keys: parseKeyRing(`web:${randomBytes(32).toString("base64")}`),
      method: "POST",
      path: "/api/internal/revalidate",
      body,
      nowMs: Date.now(),
    });
    const res = await request.post("/api/internal/revalidate", {
      headers: { ...ORIGIN_HEADERS, ...forged, "x-internal-token": randomBytes(24).toString("hex") },
      data: body,
    });
    expect(res.status()).toBe(401);
  });

  test("GET /api/cron/daily without the bearer → 401", async ({ request }) => {
    expect((await request.get("/api/cron/daily")).status()).toBe(401);
    expect((await request.get("/api/cron/daily", { headers: { authorization: `Bearer ${randomBytes(24).toString("hex")}` } })).status()).toBe(401);
  });
});

// The pre-launch lane (§7.1 R3, §11.3): on next.playchess.tech only. A loopback target plays that host through
// X-Forwarded-Host (the middleware reads it first); the canonical host never runs these rows.
const PRELAUNCH = targetHost() === PRELAUNCH_HOST || isLoopbackUrl(BASE);
if (PRELAUNCH) {
  test.describe("web: the pre-launch host", { tag: ["@prod-smoke", "@smoke-system"] }, () => {
    const asNext: Record<string, string> = targetHost() === PRELAUNCH_HOST ? {} : { "x-forwarded-host": PRELAUNCH_HOST };
    test("an anonymous visitor gets the not-found answers and robots.txt disallows everything", async ({ request }) => {
      const doc = await request.get("/home", { headers: asNext, maxRedirects: 0 });
      expect(doc.status()).toBe(404);
      expect(doc.headers()["x-robots-tag"]).toMatch(/noindex/);
      const api = await request.get("/api/me", { headers: asNext });
      expect(api.status()).toBe(404);
      expect(await envelopeCode(api)).toBe("not_found");
      const robots = await request.get("/robots.txt", { headers: asNext });
      expect(await robots.text()).toMatch(/Disallow:\s*\/\s*$/m);
    });
  });
}

test.describe("socket box", { tag: ["@prod-smoke", "@smoke-system"] }, () => {
  const WS = wsOrigin();
  const ws = () => pwRequest.newContext({ baseURL: WS });

  test("/ready and /worker/ready → 200", async () => {
    const r = await ws();
    expect((await r.get("/ready")).status()).toBe(200);
    expect((await r.get("/worker/ready")).status()).toBe(200);
    await r.dispose();
  });

  test("POST /internal/emit unsigned → 401; signed with a wrong key → 401", async () => {
    const r = await ws();
    const body = JSON.stringify({ v: 1, targets: [], event: "noop", data: {} });
    expect((await r.post("/internal/emit", { headers: { "content-type": "application/json" }, data: body })).status()).toBe(401);
    const wrong = signInternal({ keys: parseKeyRing(`web:${randomBytes(32).toString("base64")}`), method: "POST", path: "/internal/emit", body, nowMs: Date.now() });
    expect((await r.post("/internal/emit", { headers: { "content-type": "application/json", ...wrong }, data: body })).status()).toBe(401);
    await r.dispose();
  });

  // Interface check N11 (the code wins over the plan's "/internal/metrics → 404"): Caddy sends /internal/metrics to the
  // worker, which wants a signature (401 unsigned); the socket's ops endpoints are Caddy's own 404; there is no
  // /worker/metrics alias (it falls through to the socket's 404).
  test("/internal/metrics unsigned → 401; the ops-only endpoints and /worker/metrics → 404", async () => {
    const r = await ws();
    expect((await r.get("/internal/metrics")).status()).toBe(401);
    for (const p of ["/internal/broadcast", "/internal/drain", "/internal/load"]) {
      expect((await r.post(p, { data: "{}" })).status(), `POST ${p}`).toBe(404);
    }
    expect((await r.get("/worker/metrics")).status()).toBe(404);
    await r.dispose();
  });
});

const STATE = process.env.PROD_SMOKE_STORAGE_STATE;
if (STATE) {
  test.describe("web: the smoke account", { tag: ["@prod-smoke", "@smoke-member"] }, () => {
    test.use({ storageState: STATE });
    test("/api/me answers; a member API agrees with the membership it reports", async ({ request }) => {
      const me = await request.get("/api/me");
      expect(me.status()).toBe(200);
      const { data } = (await me.json()) as { data: { entitlement: { member: boolean } } };
      const member = await request.get("/api/train/today");
      if (data.entitlement.member) expect(member.status()).toBe(200);
      else {
        expect(member.status()).toBe(402);
        expect(await envelopeCode(member)).toBeTruthy();
      }
    });
  });
}
