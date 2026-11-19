import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { BURST_MAX_WINDOW_SEC, endpointProblems, PRIVATE_CACHE_TIERS, rateLimitsOf } from "../endpoint";
import { getEndpoint, HTTP_ENDPOINTS, REGISTRY_AREAS } from "./index";

const dir = fileURLToPath(new URL(".", import.meta.url));

describe("endpoint registry", () => {
  it("has unique ids", () => {
    const ids = HTTP_ENDPOINTS.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate id in ${ids.join(", ")}`);
  });

  it("has unique method + path", () => {
    const keys = HTTP_ENDPOINTS.map((e) => `${e.method} ${e.path}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("gives every public-* entry auth public, and every non-public entry a private tier", () => {
    for (const e of HTTP_ENDPOINTS) {
      const tier = e.cache ?? "no-store";
      if (tier.startsWith("public-")) assert.equal(e.auth, "public", e.id);
      else assert.ok((PRIVATE_CACHE_TIERS as readonly string[]).includes(tier), e.id);
    }
  });

  it("gives public-static entries publicStatic", () => {
    for (const e of HTTP_ENDPOINTS) {
      if (e.cache === "public-static") assert.ok("publicStatic" in e && e.publicStatic, e.id);
    }
  });

  it("allows sideEffects only on GETs", () => {
    for (const e of HTTP_ENDPOINTS) {
      if ("sideEffects" in e && e.sideEffects?.length) assert.equal(e.method, "GET", e.id);
    }
  });

  it("keeps burst limits at or under 300 s", () => {
    for (const e of HTTP_ENDPOINTS) {
      for (const rl of rateLimitsOf(e)) {
        if ((rl.store ?? "burst") === "burst") assert.ok(rl.windowSec <= BURST_MAX_WINDOW_SEC, `${e.id} ${rl.bucket}`);
      }
    }
  });

  it("has no invariant problems", () => {
    for (const e of HTTP_ENDPOINTS) assert.deepEqual(endpointProblems(e), [], e.id);
  });

  it("uses each rate-limit bucket name with one limit only", () => {
    const seen = new Map<string, string>();
    for (const e of HTTP_ENDPOINTS) {
      for (const rl of rateLimitsOf(e)) {
        const sig = `${rl.limit}/${rl.windowSec}/${rl.by}/${rl.store ?? "burst"}`;
        const prev = seen.get(rl.bucket);
        assert.ok(prev === undefined || prev === sig, `bucket ${rl.bucket} declared as ${prev} and ${sig}`);
        seen.set(rl.bucket, sig);
      }
    }
  });

  it("imports every area file in this directory into index.ts", () => {
    const areaFiles = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && f !== "index.ts" && !f.endsWith(".test.ts"))
      .map((f) => f.replace(/\.ts$/, ""))
      .sort();
    assert.deepEqual(Object.keys(REGISTRY_AREAS).sort(), areaFiles);
    const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    for (const f of areaFiles) assert.match(index, new RegExp(`from "\\./${f}"`), f);
  });

  it("declares the P1 endpoints of plan §7.3/§7.4, the P2 games endpoints (phase-02 §7.1), the P3 review, share, archive and practice endpoints (phase-03 §7.2), the P4 accounts, import, onboarding and activation endpoints (phase-04 §7.0), the P5 train, home and reports endpoints (phase-05 §7.2) and the P6 weakness endpoints (phase-06 §7.1)", () => {
    assert.deepEqual(HTTP_ENDPOINTS.map((e) => e.id).sort(), [
      "accounts.chesscom.link", "accounts.chesscom.lookup", "accounts.lichess.callback", "accounts.lichess.start",
      "accounts.list", "accounts.sync", "accounts.unlink", "accounts.update",
      "billing.activation", "billing.checkout",
      "billing.refresh", "catalog.openings.index",
      "coach.context", "coach.hint", "coach.messages.create", "coach.messages.feedback", "coach.messages.get",
      "coach.messages.retry", "coach.messages.stop", "coach.suggestions", "coach.threads.messages",
      "cron.daily",
      "games.checkpoint", "games.complete", "games.create", "games.detail", "games.pgn",
      "health.get", "healthcheck.get", "home.get",
      "import.retry", "import.status",
      "me.badges", "me.games", "me.get", "me.onboarding",
      "practice.context", "reports.create",
      "review.analyse", "review.complete", "review.get", "review.legend", "review.legend.compute", "review.moment",
      "review.pgn", "review.progress", "review.retry", "review.status",
      "session.clear", "share.create", "share.revoke", "share.update", "socket-token.get", "subscription.get",
      "train.attempts", "train.bank", "train.cards.remove", "train.cards.skip", "train.prefs", "train.sessions.create",
      "train.sessions.end", "train.sessions.extend", "train.sessions.get", "train.themes", "train.today",
      "train.weakness.get", "train.weakness.recompute", "train.weakness.seen",
      "webhook.clerk", "webhook.dodo",
    ]);
    const me = getEndpoint("me.get");
    assert.equal(me.path, "/api/me");
    assert.equal(me.cache, "private-etag");
    assert.deepEqual(me.sideEffects, ["provision_user"]);
    const openings = getEndpoint("catalog.openings.index");
    assert.equal(openings.auth, "public");
    assert.deepEqual(openings.publicStatic, { sMaxAge: 86_400, swr: 604_800, tags: ["openings"] });
    assert.deepEqual(getEndpoint("billing.refresh").rateLimit, { bucket: "billing-refresh", limit: 10, windowSec: 60, by: "user" });
    assert.deepEqual(getEndpoint("health.get").rateLimit, { bucket: "health-deep", limit: 6, windowSec: 60, by: "ip" });
    assert.equal(getEndpoint("session.clear").status, 204);
    assert.throws(() => getEndpoint("nope" as never), /Unknown endpoint/);
  });

  it("declares the P2 games endpoints as phase-02 §7.1 says", () => {
    const create = getEndpoint("games.create");
    assert.equal(create.auth, "member");
    assert.equal(create.status, 201);
    assert.equal(create.maxBodyBytes, 4_096);
    assert.deepEqual(create.rateLimit, { bucket: "create-game", limit: 20, windowSec: 600, by: "user", store: "durable" });
    const detail = getEndpoint("games.detail");
    assert.equal(detail.path, "/api/games/{ref}");
    assert.equal(detail.cache, "private-etag");
    const checkpoint = getEndpoint("games.checkpoint");
    assert.equal(checkpoint.auth, "user");
    assert.equal(checkpoint.status, 204);
    assert.equal(checkpoint.maxBodyBytes, 8_192);
    assert.deepEqual(checkpoint.rateLimit, { bucket: "bot-checkpoint", limit: 60, windowSec: 60, by: "user" });
    assert.equal(getEndpoint("games.complete").maxBodyBytes, 16_384);
    const pgn = getEndpoint("games.pgn");
    assert.equal(pgn.cache, "no-store");
    assert.equal(pgn.responseFormat, "text");
    for (const e of [create, detail, checkpoint, getEndpoint("games.complete"), pgn]) {
      assert.ok(!(e.cache ?? "no-store").startsWith("public-"), e.id);
    }
  });

  it("declares the P7 coach endpoints as phase-07 §7.2 says (auth, tiers, limits, body caps)", () => {
    const ask = getEndpoint("coach.messages.create");
    assert.equal(ask.path, "/api/coach/messages");
    assert.equal(ask.auth, "member");
    assert.equal(ask.class, "S");
    assert.equal(ask.cache, "sse");
    assert.equal(ask.maxBodyBytes, 32_768);
    assert.deepEqual(ask.rateLimit, { bucket: "coach-burst", limit: 5, windowSec: 60, by: "user" });
    const retry = getEndpoint("coach.messages.retry");
    assert.equal(retry.path, "/api/coach/messages/{ref}/retry");
    assert.equal(retry.cache, "sse");
    assert.deepEqual(retry.rateLimit, ask.rateLimit, "CO-3 and CO-4 share coach-burst");
    assert.equal(getEndpoint("coach.suggestions").cache, "private-etag");
    for (const id of ["coach.context", "coach.threads.messages", "coach.messages.get", "coach.hint", "coach.messages.feedback", "coach.messages.stop"] as const) {
      assert.equal(getEndpoint(id).cache, "no-store", id);
    }
    for (const id of ["coach.context", "coach.threads.messages", "coach.messages.create", "coach.messages.retry", "coach.messages.get", "coach.hint", "coach.messages.feedback", "coach.suggestions"] as const) {
      assert.equal(getEndpoint(id).auth, "member", id);
    }
    // Stopping your own stream is always allowed (§11.1: lapsed → 204, not 402); a foreign message is a 404.
    assert.equal(getEndpoint("coach.messages.stop").auth, "owner");
    assert.equal(getEndpoint("coach.messages.stop").status, 204);
    assert.equal(getEndpoint("coach.messages.feedback").status, 204);
    assert.deepEqual(getEndpoint("coach.hint").rateLimit, { bucket: "coach-hint", limit: 30, windowSec: 60, by: "user" });
    assert.deepEqual(getEndpoint("coach.messages.feedback").rateLimit, { bucket: "coach-feedback", limit: 10, windowSec: 60, by: "user" });
    assert.deepEqual(getEndpoint("coach.messages.stop").rateLimit, { bucket: "coach-stop", limit: 20, windowSec: 60, by: "user" });
    assert.ok((ask.errors as readonly string[]).includes("fair_use_limit"));
    assert.ok((ask.errors as readonly string[]).includes("in_flight"));
    // No coach bucket outlives a minute (AP-11) and no coach entry is a public tier.
    for (const e of Object.values(REGISTRY_AREAS.coach)) {
      for (const rl of rateLimitsOf(e)) assert.ok(rl.windowSec <= 60, `${e.id} ${rl.bucket}`);
      assert.ok(!(e.cache ?? "no-store").startsWith("public-"), e.id);
      assert.ok(e.path.startsWith("/api/coach/"), e.id);
    }
  });

  it("every response, query, params and body is a zod schema", () => {
    for (const e of HTTP_ENDPOINTS) {
      for (const key of ["params", "query", "body", "response"] as const) {
        const s = (e as Record<string, unknown>)[key];
        if (s !== undefined) assert.ok(s instanceof z.ZodType, `${e.id}.${key}`);
      }
    }
  });
});
