// The HOUSEKEEPING `challenges` slice against Postgres (phase-09 plan §7.8, §6.4 `challenges_open_idx`, data-model
// P14), as role replay_worker (TEST_WORKER_DATABASE_URL: packages/db/scripts/roles/replay_worker.p9.sql's column
// grants). The file's own copy of `challenges` (testing/pg.ts PRIVATE_TABLES) holds links in every state and age; the
// two statements run in one batch, exactly as HOUSEKEEPING sends them, and `after()` logs the counts.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { HousekeepingCtx } from "./types";
import type { Logger, LogFields } from "../../obs/log";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { realClock } from "../clock";
import { makeUser, run, setupInt, skipInt, type IntEnv } from "../../testing/pg";
import { RECURRING_SLICES } from ".";
import { challengesSlice, expireChallengesStatement, pruneChallengesStatement } from "./challenges";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("HOUSEKEEPING challenges slice (Postgres)", { skip: skipInt }, () => {
  let env: IntEnv;
  let seq = 0;

  before(async () => {
    env = await setupInt("chl");
  });
  after(async () => {
    await env?.close();
  });

  /** A link in the file's private table, `createdHoursAgo` old, expiring `expiresInHours` from now (negative = past). */
  async function link(creatorId: string, status: string, createdHoursAgo: number, expiresInHours: number): Promise<string> {
    seq++;
    const code = `${run}${seq}`.toUpperCase().replace(/[ILOU]/g, "A").replace(/[^0-9A-Z]/g, "0").slice(-8).padStart(8, "0");
    await env.owner.query(
      `INSERT INTO ${env.schema}.challenges (code, "creatorId", "startFrom", "startFen", "initialSeconds", "incrementSeconds",
                                            "creatorColor", rated, status, "expiresAt", "createdAt")
       VALUES ($1, $2, 'START', $3, 300, 3, 'random', true, $4::"ChallengeStatus",
               (now() AT TIME ZONE 'UTC') + ($5::int * interval '1 hour'), (now() AT TIME ZONE 'UTC') - ($6::int * interval '1 hour'))`,
      [code, creatorId, INITIAL_FEN, status, expiresInHours, createdHoursAgo],
    );
    return code;
  }

  async function statusOf(code: string): Promise<string | null> {
    const { rows } = await env.owner.query<{ status: string }>(`SELECT status::text AS status FROM ${env.schema}.challenges WHERE code = $1`, [code]);
    return rows[0]?.status ?? null;
  }

  it("is registered before the planner and rides in the batch as two statements", () => {
    const ids = RECURRING_SLICES.map((s) => s.id);
    assert.ok(ids.includes("challenges"));
    assert.ok(ids.indexOf("challenges") < ids.indexOf("housekeeping-plan"), "the planner stays last");
    const ctx = {} as HousekeepingCtx;
    assert.deepEqual(
      challengesSlice.statements!(ctx).map((s) => s.text),
      [expireChallengesStatement().text, pruneChallengesStatement().text],
    );
    for (const s of challengesSlice.statements!(ctx)) {
      assert.match(s.text, /\(now\(\) AT TIME ZONE 'UTC'\)/, "UTC comparisons (interface-check §0.6)");
      assert.doesNotMatch(s.text, /[^(]now\(\)(?! AT TIME ZONE)/);
    }
  });

  it("the daily expiry is planned on the partial open-links index (challenges_open_idx), never a Seq Scan (plan §6.4, §9.2)", async () => {
    // verify-1 plan minor 2: the expiry had no EXPLAIN gate. The private table copies the index (LIKE … INCLUDING ALL)
    // under its own name: the partial one on status = 'OPEN' is the copy of challenges_open_idx.
    const { rows: idx } = await env.owner.query<{ name: string }>(
      `SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename = 'challenges' AND indexdef LIKE '%WHERE%OPEN%'`,
      [env.schema],
    );
    assert.equal(idx.length, 1, JSON.stringify(idx));
    const client = await env.owner.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path = ${env.schema}, public`);
      await client.query("SET LOCAL enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": unknown }>(`EXPLAIN (FORMAT JSON) ${expireChallengesStatement().text}`, [
        ...expireChallengesStatement().values,
      ]);
      const plan = JSON.stringify(rows[0]!["QUERY PLAN"]);
      assert.ok(plan.includes(`"Index Name":"${idx[0]!.name}"`), plan);
      assert.ok(!/"Node Type":"Seq Scan","[^}]*"Relation Name":"challenges"/.test(plan), plan);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("expires open links past expiresAt and prunes closed links older than 30 days; accepted and fresh links stay", async () => {
    const creator = await makeUser(env.owner, "chl");
    const openFresh = await link(creator.id, "OPEN", 2, 22);
    const openPast = await link(creator.id, "OPEN", 25, -1);
    const openPastOld = await link(creator.id, "OPEN", 31 * 24, -30 * 24);
    const cancelledRecent = await link(creator.id, "CANCELLED", 3, 21);
    const cancelledOld = await link(creator.id, "CANCELLED", 31 * 24, -30 * 24);
    const declinedOld = await link(creator.id, "DECLINED", 40 * 24, -39 * 24);
    const expiredOld = await link(creator.id, "EXPIRED", 30 * 24 + 1, -29 * 24);
    const expired29 = await link(creator.id, "EXPIRED", 29 * 24, -28 * 24);
    const acceptedOld = await link(creator.id, "ACCEPTED", 60 * 24, -59 * 24);

    const logs: { message: string; fields?: LogFields }[] = [];
    const log: Logger = { ...silentLogger, info: (message, fields) => void logs.push({ message, fields }), child: () => log };
    const clock = realClock();
    const ctx: HousekeepingCtx = {
      db: env.db,
      clock,
      log,
      metrics: new Metrics({ workerId: "int-chl", bootId: "00000001", version: "0", profile: "sf18-v1" }, clock.now()),
      signal: new AbortController().signal,
      now: new Date(),
      evalCache: null,
      evalCacheMaxBytes: 0,
    };

    const trips0 = env.db.counters.roundTrips;
    const rows = await env.db.batch(challengesSlice.statements!(ctx));
    assert.equal(env.db.counters.roundTrips - trips0, 1, "one round trip for both statements");
    await challengesSlice.after!(ctx, rows);

    assert.equal(await statusOf(openFresh), "OPEN");
    assert.equal(await statusOf(openPast), "EXPIRED", "expired today, pruned in 30 days");
    assert.equal(await statusOf(openPastOld), null, "expired and older than 30 days: gone in the same run");
    assert.equal(await statusOf(cancelledRecent), "CANCELLED");
    assert.equal(await statusOf(cancelledOld), null);
    assert.equal(await statusOf(declinedOld), null);
    assert.equal(await statusOf(expiredOld), null);
    assert.equal(await statusOf(expired29), "EXPIRED");
    assert.equal(await statusOf(acceptedOld), "ACCEPTED", "accepted links point at their game and stay");

    assert.deepEqual(logs, [{ message: "challenges housekeeping", fields: { expired: 2, deleted: 4 } }]);

    // Idempotent: a second run changes nothing.
    const again = await env.db.batch(challengesSlice.statements!(ctx));
    assert.deepEqual(again.map((r) => Object.values(r[0] ?? {})[0]), [0, 0]);
  });
});
