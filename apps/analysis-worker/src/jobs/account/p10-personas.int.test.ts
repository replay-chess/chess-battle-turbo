// P10 persona reset modes against a real Postgres and a real worker (phase-10 plan 6.10; build plan WP0-SCHEMA
// "each persona reset is idempotent on pool users, with rows written by the product writers (real CC0 games analysed
// by the worker with the fake engine)"). Every one of the twelve modes runs twice through @repo/db's
// `writeP10Persona` on two members of this run (a target and its slot partner, @test.invalid users), with an
// in-process worker (ENGINE=fake) grading the persona games: P3's seed builders and writer, P3's `enqueueAnalysisSql`,
// the worker's ANALYZE_GAME and EXTRACT_MISTAKES. The second run must leave exactly the rows of the first.
//
// This file's worker claims from its own copy of `jobs` (testing/pg.ts `setupInt`, so parallel int files never steal
// each other's rows); the kick handed to the persona writer therefore moves the persona games' queued jobs into that
// copy before it signs the wake-up. Runs as replay_worker when TEST_WORKER_DATABASE_URL is set. Skipped without
// TEST_DATABASE_URL. Needs the content seed (the Opera and Kasparov–Topalov positions, CHESS_BOT_001).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { PrismaClient } from "@repo/db";
import { clearP10State, writeP10Persona, type P10PersonaReport } from "@repo/db/seed/p10-personas";
import { P10_PERSONA_NAMES, P10_PAYMENT_FAILURE, type P10PersonaName } from "@repo/db/seed/p10-persona-states";
import { bootWorker, type RunningWorker } from "../../boot";
import { loadEnv } from "../../config/env";
import { silentLogger } from "../../obs/log";
import { makeUser, run, setupInt, skipInt, TEST_URL, type IntEnv, type TestUser, createdUserIds } from "../../testing/pg";

const k = () => randomBytes(32).toString("base64");
/** The slots the members stand in for (never 17-24); usernames are `<prefix>_15` / `<prefix>_16`. */
const SLOT = 15;
const PARTNER_SLOT = 16;

describe("P10 persona resets (Postgres, worker ENGINE=fake)", { skip: skipInt }, () => {
  let env: IntEnv;
  let worker: RunningWorker | null = null;
  let db: PrismaClient;
  let member: TestUser & { email: string };
  let partner: TestUser & { email: string };
  const ring = `wk:${k()},webwk:${k()},ws:${k()}`;
  const web = parseKeyRing(ring);

  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;

  async function emailOf(u: TestUser): Promise<string> {
    return (await q<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [u.id]))[0]!.email;
  }

  /** The kick a persona reset uses: the persona games' queued jobs move into this worker's `jobs`, then a signed wake. */
  async function kick(): Promise<boolean> {
    await env.owner.query(
      `WITH moved AS (
         DELETE FROM public.jobs j
          WHERE j.kind IN ('ANALYZE_GAME', 'EXTRACT_MISTAKES') AND j.status = 'QUEUED'
            AND j."gameId" IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = ANY($1::bigint[]))
         RETURNING j.*)
       INSERT INTO ${env.schema}.jobs SELECT * FROM moved ON CONFLICT DO NOTHING`,
      [[member.id, partner.id]],
    );
    const body = JSON.stringify({ v: 1, reason: "test", runAt: new Date().toISOString() });
    const res = await fetch(`http://127.0.0.1:${worker!.port}/internal/analysis/kick`, {
      method: "POST",
      headers: {
        ...signInternal({ keys: web, kid: "webwk", method: "POST", path: "/internal/analysis/kick", body, nowMs: Date.now() }),
        "content-type": "application/json",
      },
      body,
    });
    return res.status === 202;
  }

  /** This worker's extraction of the persona games has finished (its rows live in the private `jobs`). */
  async function extractionsDone(ms = 60_000): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      const [r] = await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE status IN ('QUEUED', 'RUNNING')
            AND kind IN ('ANALYZE_GAME', 'EXTRACT_MISTAKES')`,
      );
      if (r!.n === 0) return;
      if (Date.now() > end) throw new Error(`${r!.n} worker job(s) still open`);
      await new Promise((res) => setTimeout(res, 100));
    }
  }

  async function reset(name: P10PersonaName): Promise<P10PersonaReport> {
    const r = await writeP10Persona(db, member.email, name, {
      slot: SLOT,
      partnerEmail: partner.email,
      partnerSlot: PARTNER_SLOT,
      kick,
      pollMs: 100,
      timeoutMs: 120_000,
    });
    await extractionsDone();
    return r;
  }

  /** Every row a P10 reset decides, as one comparable value. */
  async function snapshot(u: TestUser) {
    const [user] = await q(
      `SELECT username, "usernameKey", visibility::text AS visibility, "usernameChangedAt", "displayName",
              "timeZone", "scheduledPlanKey", ("scheduledChangeAt" IS NOT NULL) AS "switchSet",
              ("pausedFrom" IS NOT NULL) AS paused, "lastPaymentFailureReason"
         FROM users WHERE id = $1`,
      [u.id],
    );
    const counts = await q(
      `SELECT
         (SELECT count(*)::int FROM game_players WHERE "userId" = $1 AND source = 'REPLAY' AND mode = 'ONLINE') AS online,
         (SELECT count(*)::int FROM game_players WHERE "userId" = $1 AND mode = 'LEGEND_BOT') AS legend,
         (SELECT count(*)::int FROM game_players WHERE "userId" = $1 AND source = 'CHESSCOM') AS imported,
         (SELECT count(*)::int FROM game_players gp JOIN games g ON g.id = gp."gameId"
           WHERE gp."userId" = $1 AND g."analysisStatus" = 'DONE') AS graded,
         (SELECT count(*)::int FROM game_players WHERE "userId" = $1 AND "opponentUserId" = $2) AS "vsPartner",
         (SELECT count(*)::int FROM linked_accounts WHERE "userId" = $1) AS links,
         (SELECT count(*)::int FROM reports WHERE "reporterId" = $1) AS "reportsBy",
         (SELECT count(*)::int FROM reports WHERE "reportedUserId" = $1) AS "reportsAbout",
         (SELECT count(*)::int FROM username_history WHERE "userId" = $1) AS history,
         (SELECT count(*)::int FROM user_blocks WHERE "blockerId" = $1 OR "blockedId" = $1) AS blocks,
         (SELECT count(*)::int FROM push_subscriptions WHERE "userId" = $1) AS push,
         (SELECT count(*)::int FROM notifications WHERE "userId" = $1) AS notifications,
         (SELECT count(*)::int FROM data_export_jobs WHERE "userId" = $1) AS exports,
         (SELECT count(*)::int FROM public.jobs WHERE "userId" = $1 AND kind = 'MILESTONES_EVALUATE') AS "msJobs"`,
      [u.id, u === member ? partner.id : member.id],
    );
    const milestones = await q(
      `SELECT kind, key, progress, target, ("achievedAt" IS NOT NULL) AS achieved FROM user_milestones WHERE "userId" = $1 ORDER BY kind, key`,
      [u.id],
    );
    const settings = await q(`SELECT prefs, "pushOptIns", "emailOptIns", "reminderUtcMinute" FROM user_settings WHERE "userId" = $1`, [u.id]);
    return { user, counts: counts[0], milestones, settings };
  }

  /** P10 rows a member may hold from earlier use; every reset removes them. */
  async function plantP10Rows(u: TestUser): Promise<void> {
    const other = u === member ? partner : member;
    await env.owner.query(`INSERT INTO username_history ("oldKey", "oldName", "userId") VALUES ($1, $1, $2) ON CONFLICT DO NOTHING`, [`old_${run}`.slice(0, 20), u.id]);
    await env.owner.query(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [other.id, u.id]);
    await env.owner.query(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, platform, "userId", "referenceId")
       VALUES ($1, 'p256', 'auth', 'web', $2, $3) ON CONFLICT DO NOTHING`,
      [`https://push.invalid/${run}/${u.id}`, u.id, `cps${run}${u.id}`.slice(0, 25)],
    );
    await env.owner.query(
      `INSERT INTO notifications ("referenceId", "userId", kind, "dedupeKey", title, body) VALUES ($1, $2, 'TEST', $3, 't', 'b')
       ON CONFLICT DO NOTHING`,
      [`cnt${run}${u.id}`.slice(0, 25), u.id, `test:${run}:${u.id}`],
    );
    await env.owner.query(`INSERT INTO data_export_jobs ("referenceId", "userId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [`cex${run}${u.id}`.slice(0, 25), u.id]);
    await env.owner.query(
      `INSERT INTO user_milestones ("userId", kind, key, title, "updatedAt") VALUES ($1, 'STREAK_7', '', '7-day training streak', now())
       ON CONFLICT DO NOTHING`,
      [u.id],
    );
    await env.owner.query(
      `INSERT INTO public.jobs (kind, priority, "dedupeKey", "userId", payload, "runAt", "maxAttempts")
       VALUES ('MILESTONES_EVALUATE', 10, $1, $2::bigint, jsonb_build_object('v', 1, 'userId', $3::text, 'trigger', 'backfill', 'silent', true),
               now() + interval '1 year', 3)
       ON CONFLICT ("dedupeKey") DO NOTHING`,
      [`ms:${u.id}`, u.id, String(u.id)],
    );
    await env.owner.query(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "reminderUtcMinute", "pushOptIns", "emailOptIns", "updatedAt")
       VALUES ($1, '{"board":{"theme":"walnut"}}', 3, 810, '{MISTAKES_DUE}', '{WEEKLY_PROGRESS}', now())
       ON CONFLICT ("userId") DO UPDATE SET prefs = EXCLUDED.prefs, "reminderUtcMinute" = 810, "pushOptIns" = EXCLUDED."pushOptIns",
         "emailOptIns" = EXCLUDED."emailOptIns"`,
      [u.id],
    );
    await env.owner.query(`UPDATE users SET bio = 'old bio', visibility = 'PRIVATE', "usernameChangedAt" = now() - interval '3 days' WHERE id = $1`, [u.id]);
  }

  before(async () => {
    env = await setupInt("p10pers");
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    const a = await makeUser(env.owner, "p10persona");
    const b = await makeUser(env.owner, "p10partner");
    member = { ...a, email: await emailOf(a) };
    partner = { ...b, email: await emailOf(b) };
    // Both are paying members (P1's `member` billing, as the persona tool's UPDATE writes it before the P10 writer).
    await env.owner.query(
      `UPDATE users SET plan = 'player', "planInterval" = 'month', "subscriptionId" = 'p10int_' || id, "subscriptionStatus" = 'active',
              "currentPeriodEnd" = now() + interval '30 days', "subscriptionUpdatedAt" = now(), onboarded = true
        WHERE id = ANY($1::bigint[])`,
      [[member.id, partner.id]],
    );
    worker = await bootWorker(
      loadEnv({
        APP_ENV: "test",
        IMPORT_PAUSED: "on",
        WORKER_DATABASE_URL: env.workerUrl,
        INTERNAL_API_SECRET: ring,
        ENGINE: "fake",
        WORKER_ID: "int-p10pers",
        PORT: "0",
        EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-p10pers-")), "evals.sqlite"),
      }),
      // FIX-1 (verify-1 tests-quality 8): this file's drains take only this file's members' notifications.
      { log: silentLogger, notifyScopeUserIds: createdUserIds },
    );
  });
  after(async () => {
    await worker?.shutdown();
    await db?.$disconnect();
    await env?.close();
  });

  for (const name of P10_PERSONA_NAMES) {
    it(`${name}: clears every P10 row, writes its state, and a second reset leaves the same rows`, async () => {
      await plantP10Rows(member);
      const first = await reset(name);
      const a = await snapshot(member);
      const second = await reset(name);
      const b = await snapshot(member);
      assert.deepEqual(b, a, `${name}: the second reset changed rows`);
      assert.deepEqual(second.gameRefs, first.gameRefs, `${name}: the game refs are deterministic`);

      // Every P10 row of the member is gone; the M10 columns are back to their defaults.
      const c = a.counts as Record<string, number>;
      for (const key of ["history", "blocks", "push", "notifications", "exports", "msJobs"]) assert.equal(c[key], 0, `${name}: ${key}`);
      const u = a.user as Record<string, unknown>;
      assert.equal(u.visibility, "PUBLIC");
      assert.equal(u.usernameChangedAt, null);
      assert.equal(u.displayName, null);
      assert.equal(first.cleared.blocks >= 1 && first.cleared.pushSubscriptions === 1 && first.cleared.notifications === 1, true, name);
      const s = (a.settings as Record<string, unknown>[])[0]!;
      assert.deepEqual([s.prefs, s.pushOptIns, s.emailOptIns, s.reminderUtcMinute], [{}, [], [], null], `${name}: default prefs`);
      assert.match(String(u.username), new RegExp(`^p10[a-z]_${SLOT}$`));
      assert.equal(u.usernameKey, String(u.username).toLowerCase());

      switch (name) {
        case "p10-profile":
          assert.equal(u.username, `p10a_${SLOT}`);
          assert.deepEqual([c.online, c.legend, c.imported, c.graded, c.links], [7, 2, 3, 2, 1]);
          assert.deepEqual(a.milestones, [
            { kind: "FIRST_REVIEW", key: "", progress: 2, target: 1, achieved: true },
            { kind: "RATING_PEAK", key: "blitz", progress: 1, target: 1, achieved: true },
            { kind: "REVIEWS_100", key: "", progress: 2, target: 100, achieved: false },
          ]);
          assert.equal(first.analysed, 2);
          break;
        case "p10-rival": {
          assert.deepEqual([c.online, c.vsPartner, c.graded, c.legend, c.imported], [6, 6, 2, 0, 0]);
          const results = await q<{ result: string; n: number }>(
            `SELECT result::text AS result, count(*)::int AS n FROM game_players WHERE "userId" = $1 GROUP BY 1 ORDER BY 1`,
            [member.id],
          );
          assert.deepEqual(results, [{ result: "DRAW", n: 1 }, { result: "LOSS", n: 2 }, { result: "WIN", n: 3 }]);
          // The partner holds the other side of each game (the h2h card reads game_players_h2h_idx from both sides).
          const [p] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM game_players WHERE "userId" = $1 AND "opponentUserId" = $2`, [partner.id, member.id]);
          assert.equal(p!.n, 6);
          const [newest] = await q<{ age: number }>(
            `SELECT extract(epoch FROM (now() AT TIME ZONE 'UTC') - max("endedAt"))::int AS age FROM game_players WHERE "userId" = $1`,
            [member.id],
          );
          assert.ok(newest!.age < 3600, "the newest game ended within the last hour");
          break;
        }
        case "p10-delete": {
          assert.deepEqual([c.online, c.vsPartner, c.graded, c.links, c.reportsBy, c.reportsAbout], [1, 1, 1, 1, 1, 2]);
          const [m] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM mistakes WHERE "userId" = ANY($1::bigint[])`, [[member.id, partner.id]]);
          assert.ok(m!.n >= 1, "the worker extracted mistakes from the graded game");
          const statuses = await q<{ status: string }>(`SELECT status::text AS status FROM reports WHERE "reportedUserId" = $1 ORDER BY 1`, [member.id]);
          assert.deepEqual(statuses.map((r) => r.status), ["DISMISSED", "OPEN"]);
          break;
        }
        case "p10-notify":
          assert.equal(u.timeZone, "Asia/Kolkata");
          break;
        // QA's exact profile modes: new_user has no game and no link; not_linked has the 2 legend games and no link.
        case "p10-newcomer":
          assert.equal(u.username, `p10w_${SLOT}`);
          assert.deepEqual([c.online, c.legend, c.imported, c.graded, c.links], [0, 0, 0, 0, 0]);
          break;
        case "p10-unlinked":
          assert.equal(u.username, `p10l_${SLOT}`);
          assert.deepEqual([c.online, c.legend, c.imported, c.graded, c.links], [0, 2, 0, 0, 0]);
          break;
        case "p10-pastdue":
          assert.equal(u.lastPaymentFailureReason, P10_PAYMENT_FAILURE.reason);
          break;
        case "p10-paused": {
          assert.equal(u.paused, true);
          const [w] = await q<{ from: number; until: number }>(
            `SELECT round(extract(epoch FROM (now() AT TIME ZONE 'UTC') - "pausedFrom") / 86400)::int AS from,
                    round(extract(epoch FROM "pausedUntil" - (now() AT TIME ZONE 'UTC')) / 86400)::int AS until
               FROM users WHERE id = $1`,
            [member.id],
          );
          assert.deepEqual(w, { from: 2, until: 28 });
          break;
        }
        case "p10-switching": {
          assert.equal(u.scheduledPlanKey, "monthly");
          const [w] = await q<{ same: boolean; days: number }>(
            `SELECT "scheduledChangeAt" = "currentPeriodEnd" AS same,
                    round(extract(epoch FROM "scheduledChangeAt" - (now() AT TIME ZONE 'UTC')) / 86400)::int AS days FROM users WHERE id = $1`,
            [member.id],
          );
          assert.deepEqual(w, { same: true, days: 200 });
          break;
        }
        default:
          break;
      }
      if (name !== "p10-paused") assert.equal(u.paused, false, `${name}: no pause window`);
      if (name !== "p10-switching") assert.equal(u.scheduledPlanKey, null, `${name}: no scheduled switch`);
      if (name !== "p10-pastdue") assert.equal(u.lastPaymentFailureReason, null, `${name}: no failed renewal`);
    });
  }

  it("clearP10State keeps M4's failed-renewal columns when a P4 persona just wrote them, and refuses shared letters", async () => {
    await env.owner.query(`UPDATE users SET "lastPaymentFailedAt" = now() - interval '1 day', "lastPaymentFailureReason" = 'insufficient_funds' WHERE id = $1`, [member.id]);
    await clearP10State(db, member.email, { keepPaymentFailure: true });
    assert.deepEqual(await q(`SELECT "lastPaymentFailureReason" AS r FROM users WHERE id = $1`, [member.id]), [{ r: "insufficient_funds" }]);
    await clearP10State(db, member.email);
    assert.deepEqual(await q(`SELECT "lastPaymentFailureReason" AS r FROM users WHERE id = $1`, [member.id]), [{ r: null }]);
    await assert.rejects(clearP10State(db, "e2e-playera+clerk_test@chessbattle.dev"), /shared e2e user/);
  });

  it("refuses pool users 17-24 as target or slot partner, and a partner persona without a partner", async () => {
    await assert.rejects(writeP10Persona(db, member.email, "p10-username", { slot: 18 }), /staging seed/);
    await assert.rejects(
      writeP10Persona(db, member.email, "p10-rival", { slot: 16, partnerEmail: partner.email, partnerSlot: 17, kick }),
      /staging seed/,
    );
    await assert.rejects(writeP10Persona(db, member.email, "p10-delete", { slot: "S" }), /slot partner/);
  });
});
