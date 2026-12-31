// A5 `POST /api/feedback` (phase-11 plan §12.2 row "POST /api/feedback", §7.3 A5): the real handler through route() on a
// real Postgres (the limiter's rate_limit_buckets; no other row is written). 204 signed in and signed out; 400 for a
// bad event id, a missing path and an over-long message; 413 over 8 KB; 429 (feedback-burst) after 3 in 60 s from one
// member on one IP. Sentry has no DSN here: the forward is a no-op, as in CI. Local Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { feedbackEndpoints } from "@repo/contracts/http/registry/feedback";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  Object.assign(process.env, { DATABASE_URL: url, DIRECT_URL: url });
}

const ORIGIN = "http://localhost:3000";
const EVENT = "7f3c2a91e04b4c2d9a1b0123456789ab";

describe("POST /api/feedback (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let POST: RouteHandler;
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const ip = () => `198.51.100.${(randomBytes(1)[0]! % 250) + 1}`;

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    POST(
      request("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip(), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      noParams(),
    );

  before(async () => {
    ({ POST } = (await import("@/app/api/feedback/route")) as unknown as { POST: RouteHandler });
  });
  after(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("NEXT_PUBLIC_PUBLIC_V3 off: 404 not_found, nothing forwarded", async () => {
    process.env.NEXT_PUBLIC_PUBLIC_V3 = "off";
    try {
      const res = await post({ message: "switch off", path: "/x", eventId: EVENT });
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
    } finally {
      process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
    }
  });

  it("the handler is the registry's spec (limit, body cap, 204)", () => {
    const spec = (POST as unknown as { spec: { rateLimit: unknown; maxBodyBytes: number; status: number } }).spec;
    assert.deepEqual(spec.rateLimit, feedbackEndpoints.create.rateLimit);
    assert.equal(spec.maxBodyBytes, 8192);
    assert.equal(spec.status, 204);
  });

  it("204 signed out and signed in; no statement but the limiter's", async () => {
    const { checkRateLimit } = await import("@/lib/rate-limit-db");
    let t = installTestDeps({ overrides: { checkRateLimit } });
    try {
      const res = await post({ eventId: EVENT, message: "I opened my last game review", path: "/review/x" });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(await res.text(), "");
      assert.ok(routeStatements(t.recorded) <= 2, "the limiter's upsert only");
    } finally {
      t.restore();
    }
    const clerkId = `user_feedbackct_${run}`;
    t = installTestDeps({ userId: clerkId, viewer: viewerFixture({ clerkUserId: clerkId }), overrides: { checkRateLimit } });
    try {
      assert.equal((await post({ eventId: EVENT, message: "", path: "/home" })).status, 204);
      assert.equal((await post({ message: "no event id", path: "/home" })).status, 204);
    } finally {
      t.restore();
    }
  });

  it("400 for a bad event id, a missing path, a message over 2,000 characters; 413 over 8 KB", async () => {
    const t = installTestDeps();
    try {
      for (const body of [
        { eventId: "7F3C", message: "x", path: "/home" },
        { eventId: EVENT.toUpperCase(), message: "x", path: "/home" },
        { eventId: EVENT, message: "x" },
        { eventId: EVENT, message: "x", path: "https://evil.example/" },
        { eventId: EVENT, message: "x".repeat(2001), path: "/home" },
      ]) {
        const res = await post(body);
        assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
        assert.equal(((await res.json()) as { error: { code: string } }).error.code, "validation_failed");
      }
      assert.equal((await post({ eventId: EVENT, message: "x".repeat(9000), path: "/home" })).status, 413);
    } finally {
      t.restore();
    }
  });

  it("the real limiter: 429 (feedback-burst) after 3 reports in 60 s from one member on one IP", async () => {
    const { checkRateLimit } = await import("@/lib/rate-limit-db");
    const clerkId = `user_feedbackrl_${run}`;
    const addr = ip();
    const t = installTestDeps({ userId: clerkId, viewer: viewerFixture({ clerkUserId: clerkId }), overrides: { checkRateLimit } });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await post({ eventId: EVENT, message: `try ${i}`, path: "/home" }, { "x-forwarded-for": addr })).status);
      assert.deepEqual(statuses, [204, 204, 204, 429]);
      const res = await post({ eventId: EVENT, message: "again", path: "/home" }, { "x-forwarded-for": addr });
      const err = ((await res.json()) as { error: { code: string; details?: { bucket?: string } } }).error;
      assert.equal(err.code, "rate_limited");
      assert.equal(err.details?.bucket, "feedback-burst");
      assert.ok(Number(res.headers.get("retry-after")) >= 1);
    } finally {
      t.restore();
    }
  });
});
