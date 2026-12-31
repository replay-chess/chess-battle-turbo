// The queue's and the rated game's pure parts (phase-09 plan 7.7, 8.2.1, 8.4, 8.6, 8.8) and the commands on a server
// without a database (no Postgres needed). The Postgres behaviour is queue.int.test.ts.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { QUEUE_CONFIG_FAST, QUEUE_CONFIG_REAL } from "@repo/game-core/matchmaking/config";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { MIN_LEGEND_POOL } from "@repo/game-core/matchmaking/position-of-day";
import { MAX_RATED_BALANCE_CP } from "@repo/game-core/rating/rules";
import { loadEnv } from "../src/config/env";
import { timingFor } from "../src/config/timing";
import { finishPlanOf, ratedSideOf, ratingBucketOf, ratingPairOf, sessionRatingOf, stakesOf } from "../src/game/ratedGame";
import { RatingCache, defaultRating, ratingOfRow } from "../src/game/ratingCache";
import { SessionRegistry } from "../src/game/SessionRegistry";
import { planRepair } from "../src/game/repairRatings";
import { AbortLimiter } from "../src/queue/abortLimiter";
import { initialsOf } from "../src/queue/bucket";
import { ColorHistory } from "../src/queue/colorHistory";
import { PREWARM_IDLE_MS, prewarmDue } from "../src/queue/prewarm";
import { identityOf } from "../src/queue/store";
import { cmd, connect, startServer, user } from "./helpers";

const DAY = 86_400_000;
const row = (over: Partial<Parameters<typeof ratingOfRow>[0]> = {}) => ({
  rating: 1184.37,
  rd: 61.2,
  volatility: 0.0598,
  games: 42,
  peak: 1230,
  peakAt: new Date("2026-10-01T10:00:00Z"),
  seededFrom: "chesscom",
  seedRating: 1100,
  seedRd: 200,
  updatedAt: new Date("2026-11-10T12:00:00Z"),
  ...over,
});

describe("config", () => {
  test("RATINGS_APPLY defaults on; off is parsed; the queue constants follow TIMING_PROFILE", () => {
    assert.equal(loadEnv({ APP_ENV: "test" }).ratingsApply, true);
    assert.equal(loadEnv({ APP_ENV: "test", RATINGS_APPLY: "off" }).ratingsApply, false);
    assert.throws(() => loadEnv({ APP_ENV: "test", RATINGS_APPLY: "maybe" }), /RATINGS_APPLY/);
    assert.equal(timingFor({ timingProfile: "fast", overrides: {} }).queue, QUEUE_CONFIG_FAST);
    assert.equal(timingFor({ timingProfile: "real", overrides: {} }).queue, QUEUE_CONFIG_REAL);
    assert.equal(QUEUE_CONFIG_FAST.WIDEN_AT_MS, 2_000);
    assert.equal(QUEUE_CONFIG_FAST.TIMEOUT_MS, 12_000);
  });
});

describe("rating cache (plan 7.7)", () => {
  test("token values, exact rows, and the newer-wins rule", () => {
    const c = new RatingCache();
    assert.deepEqual(c.get("u1", "BLITZ"), defaultRating(), "nothing known: Glickman's defaults");
    c.fromToken("u1", { blitz: [1184, 61, 42] }, 1_000);
    assert.equal(c.get("u1", "BLITZ").rating, 1184);
    assert.equal(c.get("u1", "BLITZ").exact, false);
    c.fromIdentity("u1", { userId: 7n, avatarUrl: "https://img.example/a.png", rows: [{ pool: "BLITZ", ...row() }] }, 2_000);
    assert.equal(c.userId("u1"), 7n);
    assert.equal(c.known("u1"), true);
    assert.equal(c.get("u1", "BLITZ").rating, 1184.37, "the exact row");
    // A newer token minted from the same row keeps the exact value (σ, updatedAt).
    c.fromToken("u1", { blitz: [1184, 61, 42] }, 3_000);
    assert.equal(c.get("u1", "BLITZ").exact, true);
    // A newer token that says something else wins (a seed or a recompute happened elsewhere).
    c.fromToken("u1", { blitz: [1250, 80, 43] }, 4_000);
    assert.deepEqual([c.get("u1", "BLITZ").rating, c.get("u1", "BLITZ").exact], [1250, false]);
    // An older token never overwrites.
    c.fromToken("u1", { blitz: [999, 80, 43] }, 500);
    assert.equal(c.get("u1", "BLITZ").rating, 1250);
    // A finish written later wins over the token.
    c.set("u1", "BLITZ", { ...ratingOfRow(row({ rating: 1262.5, games: 44 })) }, 5_000);
    assert.equal(c.get("u1", "BLITZ").rating, 1262.5);
    assert.equal(c.peek("u1", "RAPID"), null);
  });

  test("regression: rating-cache-stale (INTEGRATE-3): the database saying 'no row' drops a stale row value", () => {
    const c = new RatingCache();
    // A seed-rule token (no row yet), then this process's finish wrote a row.
    c.fromToken("u2", { blitz: [1430, 200, 0] }, 1_000);
    c.set("u2", "BLITZ", { ...ratingOfRow(row({ rating: 1338.2, games: 1 })) }, 2_000);
    assert.equal(c.get("u2", "BLITZ").rating, 1338.2);
    // The rows are deleted (persona reset, a repair rollback); a later session load's lateral finds none.
    c.noRow("u2", "BLITZ", 3_000);
    assert.deepEqual([c.get("u2", "BLITZ").rating, c.get("u2", "BLITZ").games, c.get("u2", "BLITZ").row], [1430, 0, false], "the seed-rule token");
    // Without a seed-rule token (only a token minted from the old row): Glickman's defaults.
    c.fromToken("u3", { blitz: [1338, 80, 1] }, 1_000);
    c.noRow("u3", "BLITZ", 2_000);
    assert.deepEqual(c.get("u3", "BLITZ"), defaultRating());
    // A value learnt after the read (a finish this process wrote meanwhile) is kept.
    c.set("u3", "BLITZ", { ...ratingOfRow(row({ rating: 1510, games: 1 })) }, 5_000);
    c.noRow("u3", "BLITZ", 4_000);
    assert.equal(c.get("u3", "BLITZ").rating, 1510);
    // A complete identity read without the pool says the same.
    c.fromIdentity("u3", { userId: 8n, avatarUrl: null, rows: [] }, 6_000);
    assert.deepEqual(c.get("u3", "BLITZ"), defaultRating());
  });

  test("regression: rating-cache-stale (INTEGRATE-3): a rated session whose lateral found no row ignores a cached row value", () => {
    const c = new RatingCache();
    const now = 10_000;
    const registry = { deps: { ratings: c, now: () => now } } as unknown as SessionRegistry;
    const fallback = SessionRegistry.prototype.ratingFallback.call(registry)!;
    c.set("cw", "BLITZ", { ...ratingOfRow(row({ rating: 1338.2, games: 1 })) }, 5_000);
    assert.equal(fallback("cw", "BLITZ", false).rating, 1338.2, "no lateral (a queue game): the cache");
    assert.deepEqual(fallback("cw", "BLITZ", true), defaultRating(), "the lateral ran and found no row: never the stale value");
  });

  test("the identity read's rows: a member without rows is known, with defaults", () => {
    assert.equal(identityOf([]), null);
    const id = identityOf([
      { id: 9n, avatarUrl: null, pool: null, rating: null, rd: null, volatility: null, games: null, peak: null, peakAt: null, seededFrom: null, seedRating: null, seedRd: null, updatedAt: null },
    ]);
    assert.deepEqual(id, { userId: 9n, avatarUrl: null, rows: [] });
  });
});

describe("rated game (plan 8.6, 8.8)", () => {
  const start = new Date("2026-11-18T10:00:00Z").getTime();
  const w = ratedSideOf(1n, "cw", ratingOfRow(row()), start);
  const b = ratedSideOf(2n, "cb", ratingOfRow(row({ rating: 1240, rd: 90, games: 4, seededFrom: "lichess" })), start);
  const sr = sessionRatingOf({ pool: "BLITZ", startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", startAt: start, w, b });

  test("inactivity is applied once, up to the game's start; seed rows are never inflated", () => {
    assert.ok(w.pre.rd > 61.2, "8 idle days inflate RD");
    const seed = ratedSideOf(3n, "cs", ratingOfRow(row({ games: 0, rd: 250, updatedAt: new Date(start - 400 * DAY) })), start);
    assert.equal(seed.pre.rd, 250);
  });

  test("stakes equal the finish's deltas exactly; the pair is the wire shape", () => {
    const stakes = stakesOf(sr);
    for (const [winner, key] of [["w", "win"], [null, "draw"], ["b", "loss"]] as const) {
      const plan = finishPlanOf(sr, winner, new Date(start + 600_000));
      assert.equal(plan.updates.w.delta, stakes.w[key], `White ${key}`);
      const pair = ratingPairOf("BLITZ", plan.updates);
      assert.equal(pair.w.pool, "blitz");
      assert.equal(pair.b.provisional, false, "Black: 4 games + this one = 5, no longer provisional");
    }
  });

  test("the finish input: games + 1, anchors kept for existing rows, defaults as anchors for a first row", () => {
    const plan = finishPlanOf(sr, "w", new Date(start + 600_000));
    assert.equal(plan.input.w.games, 43);
    assert.equal(plan.input.w.seededFrom, "chesscom");
    assert.equal(plan.input.w.seedRating, 1100);
    const fresh = ratedSideOf(4n, "cf", defaultRating(), start);
    assert.deepEqual(fresh.seed, { from: null, rating: 1500, rd: 350 });
    assert.equal(ratingBucketOf(1184), 1100);
  });

  test("planRepair keeps the side the finish applied and recomputes the other from its current row", () => {
    const endedAt = new Date(start + 600_000);
    const plan = finishPlanOf(sr, "w", endedAt);
    const rows = [
      { userId: 1n, pool: "BLITZ" as const, ...row({ games: plan.input.w.games, rating: plan.input.w.rating, updatedAt: endedAt }) },
      { userId: 2n, pool: "BLITZ" as const, ...row({ rating: 1252, rd: 90, games: 5 }) },
    ];
    const out = planRepair({ gameId: 1n, rating: sr, winner: "w", endedAt }, rows);
    assert.equal(out.sides.w.applied, true);
    assert.equal(out.sides.w.update.after, plan.updates.w.after);
    assert.equal(out.sides.b.applied, false);
    assert.equal(out.sides.b.update.before, 1252, "from the current row");
    assert.equal(out.sides.b.update.games, 6);
  });
});

describe("queue helpers", () => {
  test("abort limit: 3 in 10 min → 5 min cooldown; older events do not count", () => {
    const l = new AbortLimiter(QUEUE_CONFIG_REAL.ABORT_LIMIT);
    l.record("u", 0);
    l.record("u", 11 * 60_000);
    l.record("u", 12 * 60_000);
    assert.equal(l.retryAfterMs("u", 12 * 60_000), null, "the first is outside the window");
    l.record("u", 13 * 60_000);
    assert.equal(l.retryAfterMs("u", 13 * 60_000), 5 * 60_000);
    assert.equal(l.retryAfterMs("u", 18 * 60_000), null);
  });

  test("colour history: whites − blacks over the last 10", () => {
    const h = new ColorHistory();
    for (let i = 0; i < 12; i++) h.record("u", "w");
    h.record("u", "b");
    assert.equal(h.balance("u"), 8);
    assert.equal(h.balance("nobody"), 0);
  });

  test("initials and the prewarm rule", () => {
    assert.equal(initialsOf("Martin Kowalski"), "MK");
    assert.equal(initialsOf("martin_k"), "MK");
    assert.equal(initialsOf("alice"), "A");
    assert.equal(prewarmDue(null, 0), true);
    assert.equal(prewarmDue(1_000, 1_000 + PREWARM_IDLE_MS - 1), false);
    assert.equal(prewarmDue(1_000, 1_000 + PREWARM_IDLE_MS), true);
  });

  test("the generated legend pool obeys the build rules (≥ 3 entries or none, |balanceCp| ≤ 150)", () => {
    assert.ok(LEGEND_POOL.length === 0 || LEGEND_POOL.length >= MIN_LEGEND_POOL);
    for (const p of LEGEND_POOL) assert.ok(Math.abs(p.balanceCp) <= MAX_RATED_BALANCE_CP);
  });
});

describe("queue commands without a database", () => {
  test("queue:join answers internal, queue:leave ok; a drain answers draining", async () => {
    const server = await startServer();
    try {
      const u = user("q");
      // The P2-shape token (no `r`: play-hub-v3 off for the viewer) never searches. regression: verify-2 R2-2.
      const { socket: flagsOff } = await connect(server.url, u);
      const refused = await cmd(flagsOff, "queue:join", { tc: "5+3", position: "start", color: "random" });
      assert.deepEqual({ ok: refused.ok, code: refused.code }, { ok: false, code: "not_allowed" });
      flagsOff.close();
      const { socket } = await connect(server.url, u, { r: { blitz: [1500, 350, 0] } });
      const ack = await cmd(socket, "queue:join", { tc: "5+3", position: "start", color: "random" });
      assert.deepEqual({ ok: ack.ok, code: ack.code }, { ok: false, code: "internal" });
      assert.deepEqual(await cmd(socket, "queue:leave", {}), { ok: true });
      const bad = await cmd(socket, "queue:join", { tc: "4+0", position: "start", color: "random" });
      assert.equal(bad.ok, false, "a preset the hub does not offer is refused by the contract");
      server.handle.registry.draining = true;
      await new Promise((r) => setTimeout(r, 2_050));
      const draining = await cmd(socket, "queue:join", { tc: "5+3", position: "start", color: "random" });
      assert.equal(draining.code, "draining");
    } finally {
      await server.close();
    }
  });
});
