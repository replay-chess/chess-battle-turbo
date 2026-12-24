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

  it("declares the endpoints of P1 (plan §7.3/§7.4), P2 games (phase-02 §7.1), P3 review, share, archive and practice (phase-03 §7.2), P4 accounts, import, onboarding and activation (phase-04 §7.0), P5 train, home and reports (phase-05 §7.2), P6 weakness (phase-06 §7.1), P7 coach, P8 catalogue, admin, internal and learn (phase-08 §7.0) and P9 challenges, ratings and shared positions (phase-09 §7)", () => {
    assert.deepEqual(HTTP_ENDPOINTS.map((e) => e.id).sort(), [
      "accounts.chesscom.link", "accounts.chesscom.lookup", "accounts.lichess.callback", "accounts.lichess.start",
      "accounts.list", "accounts.sync", "accounts.unlink", "accounts.update",
      "admin.legends.list", "admin.positions.verify",
      "billing.activation", "billing.checkout",
      "billing.refresh",
      "catalog.legacy.pickers", "catalog.legends", "catalog.openings.get", "catalog.openings.index", "catalog.openings.list",
      "catalog.positions.get", "catalog.positions.list",
      "challenges.accept", "challenges.cancel", "challenges.create", "challenges.decline", "challenges.get",
      "coach.context", "coach.hint", "coach.messages.create", "coach.messages.feedback", "coach.messages.get",
      "coach.messages.retry", "coach.messages.stop", "coach.suggestions", "coach.threads.messages",
      "cron.daily",
      "games.checkpoint", "games.complete", "games.create", "games.detail", "games.pgn",
      "health.get", "healthcheck.get", "home.get",
      "import.retry", "import.status",
      "learn.lessons.progress", "learn.openings.drill", "learn.progress", "learn.revalidate",
      "me.badges", "me.games", "me.get", "me.onboarding",
      "me.preferences.get", "me.preferences.update",
      "practice.context", "reports.create",
      "review.analyse", "review.complete", "review.get", "review.legend", "review.legend.compute", "review.moment",
      "review.pgn", "review.progress", "review.retry", "review.status",
      "session.clear", "share.create", "share.revoke", "share.update",
      "shared-positions.create", "shared-positions.get", "shared-positions.revoke",
      "socket-token.get", "subscription.get",
      "train.attempts", "train.bank", "train.cards.remove", "train.cards.skip", "train.prefs", "train.sessions.create",
      "train.sessions.end", "train.sessions.extend", "train.sessions.get", "train.themes", "train.today",
      "train.weakness.get", "train.weakness.recompute", "train.weakness.seen",
      "webhook.clerk", "webhook.billing",
      // Native store purchases (App Store, Google Play)
      "billing.iap.apple", "billing.iap.google", "webhook.appStore", "webhook.googlePlay",
      // P11 (phase-11 §7.1); appended, so the list above stays as each phase wrote it.
      "consent.get", "consent.put", "contact.create", "feedback.create", "returnTarget.get", "search.me", "search.public",
      "system.notice",
      // P10 (phase-10 §7.1); appended.
      "billing.details", "billing.invoice", "billing.membership", "billing.portal", "customerPortal.get",
      "email.unsubscribe", "internal.accountPurge", "internal.billing.customerSync", "internal.billing.pauseEdge",
      "me.avatar.uploadUrl", "me.blocks.create", "me.blocks.delete", "me.delete", "me.deletionPreview",
      "me.export.create", "me.export.download", "me.export.get", "me.games.exportPgn", "me.games.reviewBatch",
      "me.milestones", "me.players.search", "me.profile.get", "me.profile.update", "me.push.create", "me.push.delete",
      "me.push.list", "me.push.test", "me.ratingHistory", "me.stats", "me.username.update",
      "players.games", "players.get", "players.milestones", "players.ratingHistory", "players.search", "players.stats",
      "players.viewer", "profile.alias", "push.clicked",
      "subscription.cancel", "subscription.changePlan", "subscription.changePlan.cancel", "subscription.changePlan.preview",
      "subscription.pause", "subscription.paymentMethod", "subscription.resume",
      "usernames.availability",
      // P12 (phase-12 §7.2-§7.4); appended.
      "admin.activity", "admin.health", "admin.legends.create", "admin.legends.update", "admin.metrics",
      "admin.positions.archive", "admin.positions.create", "admin.positions.list", "admin.positions.update",
      "admin.reports.list", "admin.reports.resolve", "admin.tournaments.cancel", "admin.tournaments.create",
      "admin.tournaments.duplicate", "admin.tournaments.get", "admin.tournaments.list", "admin.tournaments.update",
      "admin.uploads.create", "admin.users.rename", "admin.users.suspend",
      "internal.tournaments.finalize", "internal.tournaments.pairings", "internal.tournaments.schedule",
      "internal.tournaments.start",
      "me.tournaments",
      "tournaments.end", "tournaments.get", "tournaments.invite", "tournaments.join", "tournaments.leave",
      "tournaments.list", "tournaments.me", "tournaments.participants", "tournaments.results", "tournaments.results.me",
      "tournaments.standings", "tournaments.start",
      // Native apps' read endpoints (docs/native/analysis: 01, 08, 09, 10, 11); appended.
      "accounts.preview", "catalog.legends.get", "catalog.lessons.list", "help.content", "learn.lessons.get", "legal.content",
      "accounts.lichess.exchange", "admin.shares.takeDown", "admin.users.clearProfile", "me.blocks.list", "me.pushDevices.create", "me.pushDevices.delete",
      "me.profile.overview", "play.hub", "play.legend.resume", "review.completeView", "share.get", "train.prefs.get",
    ].sort());
    const me = getEndpoint("me.get");
    assert.equal(me.path, "/api/me");
    assert.equal(me.cache, "private-etag");
    assert.deepEqual(me.sideEffects, ["provision_user"]);
    // P8 (phase-08 §7.5): P1's A4 `GET /api/openings` is CAT-3; CAT-6 is the per-family index at /api/openings/index.
    const openings = getEndpoint("catalog.openings.list");
    assert.equal(openings.path, "/api/openings");
    assert.equal(openings.auth, "public");
    assert.deepEqual(openings.publicStatic, { sMaxAge: 3_600, swr: 86_400, tags: ["openings"] });
    assert.equal(getEndpoint("catalog.openings.index").path, "/api/openings/index");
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

  it("declares the legacy /play pickers read (FIX-1): public, unversioned, purged with legends and openings", () => {
    const e = getEndpoint("catalog.legacy.pickers");
    assert.deepEqual([e.path, e.method, e.auth, e.cache], ["/api/legacy/pickers", "GET", "public", "public-static"]);
    assert.ok(!("versionParam" in e), "no version param");
    assert.deepEqual(e.publicStatic?.tags, ["legends", "openings"]);
  });

  it("declares the P8 endpoints as phase-08 §7.2–§7.4 say", () => {
    for (const id of [
      "catalog.legends", "catalog.openings.get", "catalog.openings.list", "catalog.openings.index",
      "catalog.positions.get", "catalog.positions.list",
    ] as const) {
      const e = getEndpoint(id);
      assert.equal(e.auth, "public", id);
      assert.equal(e.method, "GET", id);
      assert.equal(e.cache, "public-static", id);
      assert.equal(e.versionParam, "v", id);
      assert.equal(e.immutableWhenCurrent, true, id);
      assert.deepEqual(rateLimitsOf(e), [], `${id}: edge limits only`);
    }
    assert.deepEqual(getEndpoint("catalog.legends").publicStatic.tags, ["legends"]);
    assert.deepEqual(getEndpoint("catalog.positions.list").publicStatic.tags, ["positions"]);
    const verify = getEndpoint("admin.positions.verify");
    assert.equal(verify.auth, "admin");
    assert.equal(verify.cache, "no-store");
    assert.equal(getEndpoint("admin.legends.list").auth, "admin");
    const revalidate = getEndpoint("learn.revalidate");
    assert.equal(revalidate.auth, "internal");
    assert.equal(revalidate.path, "/api/internal/revalidate");
    assert.deepEqual(rateLimitsOf(revalidate), []);
    const progress = getEndpoint("learn.lessons.progress");
    assert.equal(progress.auth, "member");
    assert.equal(progress.maxBodyBytes, 8_192);
    assert.deepEqual(progress.rateLimit, { bucket: "train-write", limit: 120, windowSec: 60, by: "user" });
    assert.deepEqual(getEndpoint("learn.openings.drill").rateLimit, progress.rateLimit);
    assert.equal(getEndpoint("learn.progress").cache, "no-store");
    for (const id of ["learn.progress", "learn.lessons.progress", "learn.openings.drill"] as const) {
      assert.equal(getEndpoint(id).auth, "member", id);
    }
  });

  it("declares the native apps' read endpoints: GETs only, public ones on the CDN, the rest private", () => {
    const expected = {
      "catalog.legends.get": ["/api/catalog/legends/{slug}", "public", "public-static"],
      "catalog.lessons.list": ["/api/catalog/lessons", "public", "public-static"],
      "help.content": ["/api/help", "public", "public-static"],
      "legal.content": ["/api/content/legal/{id}", "public", "public-static"],
      "share.get": ["/api/share/{code}", "public", "public-static"],
      "learn.lessons.get": ["/api/learn/lessons/{slug}", "member", "no-store"],
      "play.hub": ["/api/play/hub", "member", "no-store"],
      "play.legend.resume": ["/api/play/legend/{slug}/resume", "member", "no-store"],
      "train.prefs.get": ["/api/train/prefs", "member", "no-store"],
      "accounts.preview": ["/api/accounts/{provider}/preview", "user", "no-store"],
      "me.profile.overview": ["/api/me/profile/overview", "user", "private-etag"],
      "review.completeView": ["/api/review/{ref}/complete", "user", "private-etag"],
    } as const;
    for (const [id, [path, auth, cache]] of Object.entries(expected)) {
      const e = getEndpoint(id as keyof typeof expected);
      assert.deepEqual([e.method, e.path, e.auth, e.cache], ["GET", path, auth, cache], id);
      assert.ok(!("body" in e), `${id}: no body`);
    }
    // The catalogue reads follow the P8 pattern; a share's image and page stay cacheable for the time CAT/SH use.
    for (const id of ["catalog.legends.get", "catalog.lessons.list"] as const) {
      assert.equal(getEndpoint(id).versionParam, "v", id);
      assert.equal(getEndpoint(id).immutableWhenCurrent, true, id);
    }
    assert.deepEqual(getEndpoint("share.get").publicStatic.tags, ["shares"]);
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
