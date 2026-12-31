// P10-WP3A on real persona data (phase-10 plan §12.4 `milestones-evaluate.test`, §12.3 `reminders.int`; §7.8, §8.9,
// §8.11): a booted worker (ENGINE=fake, the `deps.account` group, VAPID keys, NOTIFY_SENDING=on, the dry-run email
// transport, WS_INTERNAL_URL = the verifying /internal/emit sink) grades the `p10-profile` persona's real CC0 games
// (packages/chess-fixtures, written by the persona writer) and extracts their Mistake Bank cards. Then:
//
//   hook        not enrolled (account-v3 never written anything for the member): the analysis enqueues nothing. Enrolled
//               (a push device, the derived opt-ins): a live game analysed after a 5-minute wait enqueues the member's
//               debounced MILESTONES_EVALUATE and a REVIEW_READY that the worker pushes to the local push service
//   milestones  the evaluation awards FIRST_REVIEW on the graded games and emits `milestone:awarded` through
//               /internal/emit (kid wk, schema-valid, member's room only); a second run awards nothing; a silent run
//               (B14) writes the rows with notifiedAt and emits nothing
//   reminders   the p10-reminders slice plans one NOTIFY_REMINDERS row per distinct reminder minute (a re-plan inserts
//               nothing); the run inserts MISTAKES_DUE with the real due-card count and the drain delivers it; a member
//               who trained today or is no longer entitled gets nothing; the p10-notify persona (no graded game) at the
//               same minute, with a device, is a candidate with nothing due and gets nothing
//   dst         p10-dst recomputes a Europe/Berlin member's reminder minute across the 2027-03-28 change
//   weekly      the weekly run's counts equal the member's week in game_players
// Runs as replay_worker when TEST_WORKER_DATABASE_URL is set. Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { PushPayload } from "@repo/contracts/http/notifications";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { PrismaClient } from "@repo/db";
import { writeP10Persona } from "@repo/db/seed/p10-personas";
import { reminderBody, reminderUtcMinute } from "@repo/domain/notify/schedule";
import webpush from "web-push";
import { bootWorker, type RunningWorker } from "../../boot";
import { loadEnv, parseAccountSettings } from "../../config/env";
import { DryRunTransport } from "../../notify/transport";
import { WebPushSender } from "../../notify/webpush";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { FakeClock, realClock } from "../../scheduler/clock";
import { p10Dst } from "../../scheduler/recurring/p10-dst";
import { p10RemindersSlice } from "../../scheduler/recurring/p10-reminders";
import type { HousekeepingCtx } from "../../scheduler/recurring/types";
import { Emitter, RecordingEmitter } from "../../socket/emit";
import { jobContext, jobOutcome, setupP10Int, startEmitSink, startPushSink, type PushSink } from "../../testing/p10";
import { makeUser, run, skipInt, TEST_URL, type IntEnv, type TestUser, createdUserIds } from "../../testing/pg";
import { notifyRemindersHandler } from "../notify/reminders";
import { notifyWeeklyHandler, weekBounds } from "../notify/weekly";
import { milestonesEvaluateHandler } from "./milestones-evaluate";

const SLOT = 11;
const k = () => randomBytes(32).toString("base64");
const vapid = webpush.generateVAPIDKeys();
const CLICK = `click-${"k".repeat(40)}`;
const UNSUB = `unsub-${"s".repeat(40)}`;
const accountEnv = {
  NOTIFY_SENDING: "on",
  EMAIL_TRANSPORT: "dry-run",
  WEB_APP_URL: "http://localhost:4000",
  UNSUBSCRIBE_SECRET: UNSUB,
  PUSH_CLICK_SECRET: CLICK,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:hello@playchess.tech",
};
const settings = parseAccountSettings(accountEnv, "test");

/**
 * `ENGINE=stockfish` runs this file with the native engine (the one real-engine pass): ENGINE_PATH from the
 * environment, else from apps/analysis-worker/.env.local-dev as the e2e worker fixture reads it (never printed).
 */
function engineEnv(): Record<string, string> {
  if (process.env.ENGINE !== "stockfish") return { ENGINE: "fake" };
  let path = process.env.ENGINE_PATH;
  if (!path && existsSync(".env.local-dev")) path = /^ENGINE_PATH=(.*)$/m.exec(readFileSync(".env.local-dev", "utf8"))?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!path) throw new Error("ENGINE=stockfish needs ENGINE_PATH");
  return { ENGINE: "stockfish", ENGINE_PATH: path };
}

/** A fixed-offset zone where it is now between 12:00 and 14:59. */
function daytimeZone(): string {
  for (let off = -12; off <= 14; off++) {
    const h = (new Date().getUTCHours() + off + 24) % 24;
    if (h >= 12 && h < 15) return off === 0 ? "Etc/GMT" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
  }
  throw new Error("no zone");
}

describe("P10 jobs on the p10-profile persona (Postgres, booted worker ENGINE=fake)", { skip: skipInt }, () => {
  let env: IntEnv;
  let worker: RunningWorker | null = null;
  let db: PrismaClient;
  let sink: PushSink;
  let emits: Awaited<ReturnType<typeof startEmitSink>>;
  let member: TestUser & { email: string };
  const extra: TestUser[] = [];
  const ring = `wk:${k()},webwk:${k()},ws:${k()}`;
  const keys = parseKeyRing(ring);

  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;

  async function kick(): Promise<boolean> {
    await env.owner.query(
      `WITH moved AS (
         DELETE FROM public.jobs j
          WHERE j.kind IN ('ANALYZE_GAME', 'EXTRACT_MISTAKES') AND j.status = 'QUEUED'
            AND j."gameId" IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = $1::bigint)
         RETURNING j.*)
       INSERT INTO ${env.schema}.jobs SELECT * FROM moved ON CONFLICT DO NOTHING`,
      [member.id],
    );
    return wake();
  }

  async function wake(): Promise<boolean> {
    const body = JSON.stringify({ v: 1, reason: "test", runAt: new Date().toISOString() });
    const res = await fetch(`http://127.0.0.1:${worker!.port}/internal/analysis/kick`, {
      method: "POST",
      headers: { ...signInternal({ keys, kid: "webwk", method: "POST", path: "/internal/analysis/kick", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    return res.status === 202;
  }

  async function until(check: () => Promise<boolean>, ms = 60_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const openJobs = async (kinds: string[]) =>
    (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE status IN ('QUEUED', 'RUNNING') AND kind::text = ANY($1)`, [kinds]))[0]!.n;

  before(async () => {
    env = await setupP10Int("p10pipe");
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    sink = await startPushSink();
    emits = await startEmitSink(keys);
    const u = await makeUser(env.owner, "p10pipe");
    const [row] = await q<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [u.id]);
    member = { ...u, email: row!.email };
    await env.owner.query(
      `UPDATE users SET plan = 'player', "planInterval" = 'month', "subscriptionId" = 'p10wp3a_' || id, "subscriptionStatus" = 'active',
              "currentPeriodEnd" = now() + interval '30 days', "subscriptionUpdatedAt" = now(), onboarded = true WHERE id = $1`,
      [member.id],
    );
    worker = await bootWorker(
      loadEnv({
        APP_ENV: "test",
        IMPORT_PAUSED: "on",
        WORKER_DATABASE_URL: env.workerUrl,
        INTERNAL_API_SECRET: ring,
        ...engineEnv(),
        WORKER_ID: "int-p10wp3a",
        PORT: "0",
        WS_INTERNAL_URL: emits.base,
        EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-p10wp3a-")), "evals.sqlite"),
        ...accountEnv,
      }),
      // FIX-1 (verify-1 tests-quality 8): this file's drains take only this file's members' notifications.
      { log: silentLogger, notifyScopeUserIds: createdUserIds },
    );
    await writeP10Persona(db, member.email, "p10-profile", { slot: SLOT, kick, pollMs: 100, timeoutMs: 180_000 });
    await until(async () => (await openJobs(["ANALYZE_GAME", "EXTRACT_MISTAKES"])) === 0, 120_000);
  });
  after(async () => {
    await worker?.shutdown();
    const ids = [member?.id, ...extra.map((e) => e.id)].filter(Boolean);
    if (ids.length) {
      await env.owner.query(`DELETE FROM notifications WHERE "userId" = ANY($1::bigint[])`, [ids]);
      await env.owner.query(`DELETE FROM user_milestones WHERE "userId" = ANY($1::bigint[])`, [ids]);
      await env.owner.query(`DELETE FROM push_subscriptions WHERE "userId" = ANY($1::bigint[])`, [ids]);
    }
    // The throwaway members' reminder settings (p10-dst's Berlin and London members) would otherwise join the DST runs
    // that a later run of this file plans on the same database.
    const extraIds = extra.map((e) => e.id);
    if (extraIds.length) await env.owner.query(`DELETE FROM user_settings WHERE "userId" = ANY($1::bigint[])`, [extraIds]);
    await db?.$disconnect();
    await sink?.close();
    await emits?.close();
    await env?.close();
  });

  /** Queues a live-game analysis of one more ungraded persona game (created 5 minutes ago) and waits until it is done. */
  async function analyseAnotherGame(): Promise<{ id: string; ref: string }> {
    const [game] = await q<{ id: string; ref: string }>(
      `SELECT g.id::text AS id, g."referenceId" AS ref FROM game_players gp JOIN games g ON g.id = gp."gameId"
        WHERE gp."userId" = $1 AND g."analysisStatus" <> 'DONE' AND gp.source = 'REPLAY' AND g.mode = 'ONLINE'
          AND NOT EXISTS (SELECT 1 FROM ${env.schema}.jobs j WHERE j."gameId" = g.id) ORDER BY g.id LIMIT 1`,
      [member.id],
    );
    assert.ok(game, "an ungraded online game of the persona");
    await env.owner.query(
      `INSERT INTO ${env.schema}.jobs (kind, priority, "dedupeKey", "gameId", payload, "runAt", "createdAt")
       VALUES ('ANALYZE_GAME', 80, $1, $2::bigint, $3::jsonb, now() AT TIME ZONE 'UTC', (now() AT TIME ZONE 'UTC') - interval '5 minutes')`,
      [`analyze:${game.id}`, game.id, JSON.stringify({ v: 1, gameId: game.id, gameRef: game.ref, reason: "live_end" })],
    );
    await env.owner.query(`UPDATE games SET "analysisStatus" = 'QUEUED' WHERE id = $1`, [game.id]);
    assert.ok(await wake());
    await until(async () => (await q(`SELECT 1 FROM games WHERE id = $1 AND "analysisStatus" = 'DONE'`, [game.id])).length === 1);
    return game;
  }

  it("the analysis hook enqueues nothing for a member P10 never enrolled (account-v3 off)", async () => {
    const [graded] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE gp."userId" = $1 AND g."analysisStatus" = 'DONE'`,
      [member.id],
    );
    assert.ok(graded!.n >= 2, "the persona's games were graded by this worker");
    // No P10 state at all (the persona's milestone rows are what an earlier evaluation would have left: removed).
    await env.owner.query(`DELETE FROM user_milestones WHERE "userId" = $1`, [member.id]);
    await env.owner.query(`DELETE FROM ${env.schema}.jobs WHERE "dedupeKey" = $1`, [`ms:${member.id}`]);
    const game = await analyseAnotherGame();
    const [jobs] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE kind = 'MILESTONES_EVALUATE' AND "dedupeKey" = $1`, [`ms:${member.id}`]);
    assert.equal(jobs!.n, 0, "no MILESTONES_EVALUATE");
    assert.equal((await q(`SELECT 1 FROM notifications WHERE "userId" = $1`, [member.id])).length, 0, `no REVIEW_READY for ${game.ref}`);
  });

  it("enrolled: a live game analysed after a long wait → MILESTONES_EVALUATE queued and REVIEW_READY pushed to the device", async () => {
    // What account-v3's own writers leave behind: a push device (ME-9b) and the derived opt-ins (the prefs writer).
    const d = sink.device();
    await env.owner.query(
      `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
       VALUES ($1, $2, $3, $4, $5, 'desktop', now() AT TIME ZONE 'UTC')`,
      [`cpp${run}`.padEnd(25, "0").slice(0, 25), member.id, d.endpoint, d.p256dh, d.auth],
    );
    await env.owner.query(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "pushOptIns", "emailOptIns", "updatedAt")
       VALUES ($1, '{}', 1, '{REVIEW_READY,MISTAKES_DUE}', '{WEEKLY_PROGRESS}', now())
       ON CONFLICT ("userId") DO UPDATE SET "pushOptIns" = EXCLUDED."pushOptIns", "emailOptIns" = EXCLUDED."emailOptIns"`,
      [member.id],
    );
    // REVIEW_READY respects quiet hours ([22:00, 08:00) local): the member lives where it is now early afternoon, so
    // the push goes now whatever the time of the run (the deferral itself is proved in notify-dispatch.int.test.ts).
    await env.owner.query(`UPDATE users SET "timeZone" = $2 WHERE id = $1`, [member.id, daytimeZone()]);
    const game = await analyseAnotherGame();
    const [ms] = await q<{ status: string; trigger: string; delaySec: number }>(
      `SELECT status::text AS status, payload->>'trigger' AS trigger, extract(epoch FROM "runAt" - (now() AT TIME ZONE 'UTC'))::int AS "delaySec"
         FROM ${env.schema}.jobs WHERE "dedupeKey" = $1`,
      [`ms:${member.id}`],
    );
    assert.equal(ms?.status, "QUEUED");
    assert.equal(ms?.trigger, "analysis");
    assert.ok(ms!.delaySec > 0 && ms!.delaySec <= 60, "debounced about 60 s");
    await until(async () => sink.received(d.token).length >= 1, 60_000);
    const payload = PushPayload.parse(sink.received(d.token)[0]!.payload);
    assert.equal(payload.kind, "REVIEW_READY");
    assert.equal(payload.url, `/review/${game.ref}`);
    const [rr] = await q<{ pushStatus: string }>(`SELECT "pushStatus"::text AS "pushStatus" FROM notifications WHERE "dedupeKey" = $1`, [`review_ready:${member.ref}:${game.ref}`]);
    assert.equal(rr?.pushStatus, "SENT");
  });

  it("MILESTONES_EVALUATE awards on the graded games and emits milestone:awarded through /internal/emit; once", async () => {
    // The booted worker runs the queued evaluation as soon as it is due.
    await env.owner.query(`UPDATE ${env.schema}.jobs SET "runAt" = now() AT TIME ZONE 'UTC' WHERE "dedupeKey" = $1`, [`ms:${member.id}`]);
    assert.ok(await wake());
    await until(async () => (await q(`SELECT 1 FROM ${env.schema}.jobs WHERE "dedupeKey" = $1 AND status = 'DONE'`, [`ms:${member.id}`])).length === 1);
    const rows = await q<{ kind: string; achieved: boolean; notified: boolean; progress: number }>(
      `SELECT kind, ("achievedAt" IS NOT NULL) AS achieved, ("notifiedAt" IS NOT NULL) AS notified, progress FROM user_milestones WHERE "userId" = $1 ORDER BY kind, key`,
      [member.id],
    );
    const first = rows.find((r) => r.kind === "FIRST_REVIEW");
    assert.deepEqual(first, { kind: "FIRST_REVIEW", achieved: true, notified: true, progress: 1 });
    const reviews = rows.find((r) => r.kind === "REVIEWS_100");
    const [graded] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE gp."userId" = $1 AND g."analysisStatus" = 'DONE'`,
      [member.id],
    );
    assert.equal(reviews?.progress, graded!.n, "REVIEWS_100 progress = the member's graded games");
    await until(async () => emits.frames.some((f) => f.event === "milestone:awarded"), 10_000);
    const awarded = emits.frames.filter((f) => f.event === "milestone:awarded");
    assert.deepEqual(emits.refused, [], JSON.stringify(emits.refused));
    assert.ok(awarded.every((f) => f.kid === "wk" && f.targets.length === 1 && f.targets[0] === member.ref));
    assert.ok(awarded.some((f) => (f.data as { kind: string }).kind === "FIRST_REVIEW"));
    assert.equal(awarded.length, rows.filter((r) => r.achieved).length, "one frame per award");

    // Again by hand: nothing new is awarded or emitted.
    await worker!.shutdown();
    worker = null;
    const emitter = new Emitter({ baseUrl: emits.base, keys, log: silentLogger, metrics: new Metrics({ workerId: "t", bootId: "1", version: "0", profile: "sf18-v1" }, Date.now()), nowMs: () => Date.now() });
    const before = emits.frames.length;
    const again = await jobContext(env, "MILESTONES_EVALUATE", { v: 1, userId: member.id, trigger: "backstop" }, { clock: realClock(), emitter });
    assert.equal(await milestonesEvaluateHandler({ settings }).run(again.ctx), "done");
    assert.equal((await jobOutcome(env, again.jobId)).result?.awarded, 0);
    assert.equal(emits.frames.length, before);
  });

  it("a silent run (B14) writes the awards with notifiedAt and emits nothing", async () => {
    await env.owner.query(`DELETE FROM user_milestones WHERE "userId" = $1`, [member.id]);
    const recording = new RecordingEmitter();
    const { ctx, jobId } = await jobContext(env, "MILESTONES_EVALUATE", { v: 1, userId: member.id, trigger: "backfill", silent: true }, { clock: realClock(), emitter: recording });
    assert.equal(await milestonesEvaluateHandler({ settings }).run(ctx), "done");
    const out = await jobOutcome(env, jobId);
    assert.equal(out.status, "DONE");
    assert.equal(out.result?.awarded, 0);
    assert.deepEqual(recording.sent, []);
    const [first] = await q<{ notified: boolean }>(`SELECT ("notifiedAt" IS NOT NULL) AS notified FROM user_milestones WHERE "userId" = $1 AND kind = 'FIRST_REVIEW'`, [member.id]);
    assert.equal(first?.notified, true);
  });

  it("reminders: the slice plans one row per distinct minute (once); the run pushes the real due count; trained-today and non-members get nothing", async () => {
    // The run fires at the member's reminder minute, outside quiet hours by construction; this test runs it now, so the
    // member lives in a zone where it is now early afternoon.
    const tz = daytimeZone();
    const minute = reminderUtcMinute(tz, "19:00", new Date())!;
    await env.owner.query(`UPDATE users SET "timeZone" = $2 WHERE id = $1`, [member.id, tz]);
    await env.owner.query(`UPDATE user_settings SET "reminderUtcMinute" = $2 WHERE "userId" = $1`, [member.id, minute]);
    // The extracted bank cards fall due (time passes).
    const cards = await q<{ n: number }>(
      `WITH c AS (UPDATE training_cards SET due = (now() AT TIME ZONE 'UTC') - interval '1 hour'
                   WHERE "userId" = $1 AND deck = 'BANK' AND ("suspendedUntil" IS NULL) RETURNING 1)
       SELECT count(*)::int AS n FROM c`,
      [member.id],
    );
    assert.ok(cards[0]!.n >= 1, "the worker's extraction wrote bank cards for the persona's graded games");

    const slice = p10RemindersSlice(() => 24);
    const hctx = {
      db: env.db,
      clock: realClock(),
      log: silentLogger,
      metrics: new Metrics({ workerId: "t", bootId: "1", version: "0", profile: "sf18-v1" }, Date.now()),
      signal: new AbortController().signal,
      now: new Date(),
      evalCache: null,
      evalCacheMaxBytes: 0,
    } satisfies HousekeepingCtx;
    for (let i = 0; i < 2; i++) await slice.after!(hctx, [await env.db.query(slice.statements!(hctx)[0]!)]);
    const planned = await q<{ dedupeKey: string; minute: number }>(
      `SELECT "dedupeKey", (payload->>'minute')::int AS minute FROM ${env.schema}.jobs WHERE kind = 'NOTIFY_REMINDERS' AND (payload->>'minute')::int = $1`,
      [minute],
    );
    assert.equal(planned.length, 1, "one row for the minute, planned twice");
    assert.match(planned[0]!.dedupeKey, new RegExp(`^rem:\\d{4}-\\d{2}-\\d{2}:${minute}$`));

    const sends = sink.received().length;
    const handler = notifyRemindersHandler({ settings }, { transport: new DryRunTransport(), push: new WebPushSender({ vapid: settings.vapid!, pushClickSecret: CLICK, appEnv: "test" }), scopeUserIds: [member.id] });
    const day = new Date().toISOString().slice(0, 10);
    const first = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day, minute }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(first.ctx), "done");
    const result = (await jobOutcome(env, first.jobId)).result!;
    assert.equal(result.inserted, 1, JSON.stringify(result));
    const [due] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM training_cards WHERE "userId" = $1 AND deck = 'BANK' AND due <= now() AT TIME ZONE 'UTC'`, [member.id]);
    const pushed = sink.received().slice(sends).map((m) => PushPayload.parse(m.payload));
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0]!.kind, "MISTAKES_DUE");
    assert.equal(pushed[0]!.body, reminderBody(due!.n));

    // Trained today (P5's training day, in the worker's training_days) → no reminder; not entitled → not a candidate.
    await env.owner.query(`DELETE FROM notifications WHERE "userId" = $1 AND kind = 'MISTAKES_DUE'`, [member.id]);
    const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(Date.now() - 4 * 3_600_000));
    await env.owner.query(`INSERT INTO ${env.schema}.training_days ("userId", day, "bankReviewed", "updatedAt") VALUES ($1, $2::date, 3, now())`, [member.id, localDay]);
    const second = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day, minute }, { clock: realClock(), emitter: new RecordingEmitter() });
    await handler.run(second.ctx);
    assert.deepEqual([(await jobOutcome(env, second.jobId)).result?.trainedToday, (await jobOutcome(env, second.jobId)).result?.inserted], [1, 0]);
    await env.owner.query(`DELETE FROM ${env.schema}.training_days WHERE "userId" = $1`, [member.id]);
    await env.owner.query(`UPDATE users SET "subscriptionStatus" = NULL WHERE id = $1`, [member.id]);
    const third = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day, minute }, { clock: realClock(), emitter: new RecordingEmitter() });
    await handler.run(third.ctx);
    assert.equal((await jobOutcome(env, third.jobId)).result?.candidates, 0);
    await env.owner.query(`UPDATE users SET "subscriptionStatus" = 'active' WHERE id = $1`, [member.id]);
  });

  it("reminders with the p10-notify persona at the same minute: it has no graded game, so nothing is due and only the bank owner is reminded", async () => {
    // p10-notify as its reset writes it (Asia/Kolkata, default channels, no device, no notification), then what
    // account-v3's own writers add when the member turns push on: a device and the derived reminder minute.
    const u = await makeUser(env.owner, "p10notify");
    extra.push(u);
    const [row] = await q<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [u.id]);
    await env.owner.query(
      `UPDATE users SET plan = 'player', "planInterval" = 'month', "subscriptionId" = 'p10wp3a_' || id, "subscriptionStatus" = 'active',
              "currentPeriodEnd" = now() + interval '30 days', "subscriptionUpdatedAt" = now(), onboarded = true WHERE id = $1`,
      [u.id],
    );
    const persona = await writeP10Persona(db, row!.email, "p10-notify", { slot: SLOT + 1 });
    assert.equal(persona.persona, "p10-notify");
    const [state] = await q<{ tz: string; subs: number; notes: number }>(
      `SELECT "timeZone" AS tz, (SELECT count(*)::int FROM push_subscriptions WHERE "userId" = $1) AS subs,
              (SELECT count(*)::int FROM notifications WHERE "userId" = $1) AS notes FROM users WHERE id = $1`,
      [u.id],
    );
    assert.deepEqual(state, { tz: "Asia/Kolkata", subs: 0, notes: 0 });
    const minute = (await q<{ m: number }>(`SELECT "reminderUtcMinute" AS m FROM user_settings WHERE "userId" = $1`, [member.id]))[0]!.m;
    const d = sink.device();
    await env.owner.query(
      `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
       VALUES ($1, $2, $3, $4, $5, 'android', now() AT TIME ZONE 'UTC')`,
      [`cpn${run}`.padEnd(25, "0").slice(0, 25), u.id, d.endpoint, d.p256dh, d.auth],
    );
    await env.owner.query(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "reminderUtcMinute", "pushOptIns", "updatedAt")
       VALUES ($1, '{}', 1, $2, '{MISTAKES_DUE}', now())
       ON CONFLICT ("userId") DO UPDATE SET "reminderUtcMinute" = EXCLUDED."reminderUtcMinute", "pushOptIns" = EXCLUDED."pushOptIns"`,
      [u.id, minute],
    );

    const handler = notifyRemindersHandler({ settings }, { transport: new DryRunTransport(), push: new WebPushSender({ vapid: settings.vapid!, pushClickSecret: CLICK, appEnv: "test" }), scopeUserIds: [member.id, u.id] });
    const sends = sink.received().length;
    const { ctx, jobId } = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day: new Date().toISOString().slice(0, 10), minute }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(ctx), "done");
    const result = (await jobOutcome(env, jobId)).result!;
    assert.deepEqual([result.candidates, result.due, result.inserted], [2, 1, 1], JSON.stringify(result));
    assert.deepEqual(sink.received(d.token), [], "the p10-notify device got nothing");
    const pushed = sink.received().slice(sends).map((m) => PushPayload.parse(m.payload));
    assert.deepEqual(pushed.map((p) => p.kind), ["MISTAKES_DUE"]);
    assert.equal((await q(`SELECT 1 FROM notifications WHERE "userId" = $1`, [u.id])).length, 0);
  });

  it("p10-dst recomputes a Europe/Berlin member's reminder minute across the 2027-03-28 change", async () => {
    const b = await makeUser(env.owner, "p10dst");
    extra.push(b);
    await env.owner.query(`UPDATE users SET "timeZone" = 'Europe/Berlin' WHERE id = $1`, [b.id]);
    const before = new Date("2027-03-27T21:00:00Z");
    const stale = reminderUtcMinute("Europe/Berlin", "19:00", new Date("2027-03-20T12:00:00Z"));
    await env.owner.query(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "updatedAt")
       VALUES ($1, '{"notifications":{"reminderTime":"19:00","channels":{"mistakes_due":{"push":true}}}}', 1, $2, 1260, 360, now())`,
      [b.id, stale],
    );
    const clock = new FakeClock(before.getTime());
    await p10Dst.run!({ db: env.db, clock, log: silentLogger, metrics: new Metrics({ workerId: "t", bootId: "1", version: "0", profile: "sf18-v1" }, clock.now()), signal: new AbortController().signal, now: before, evalCache: null, evalCacheMaxBytes: 0 });
    const [row] = await q<{ r: number; qs: number; qe: number }>(`SELECT "reminderUtcMinute" AS r, "quietStartUtcMinute" AS qs, "quietEndUtcMinute" AS qe FROM user_settings WHERE "userId" = $1`, [b.id]);
    assert.equal(stale, 18 * 60, "19:00 CET = 18:00 UTC");
    assert.deepEqual(row, { r: 17 * 60, qs: 21 * 60, qe: 6 * 60 }, "19:00 and 08:00 on 28 March (CEST); 22:00 on 27 March (CET)");
  });

  // verify-2 C5a: on the spring-forward Sunday a London 21:30 reminder falls at 20:30 UTC, before Sunday's recompute;
  // Saturday's run plans a run scoped to the members stored at 21:30 UTC, and a scoped run reads only those members.
  it("p10-dst plans a scoped reminder run for London 21:30 on 2027-03-28 at 20:30 UTC; a scoped run reads only its members", async () => {
    const l = await makeUser(env.owner, "p10dstl");
    extra.push(l);
    await env.owner.query(`UPDATE users SET "timeZone" = 'Europe/London' WHERE id = $1`, [l.id]);
    await env.owner.query(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "reminderUtcMinute", "updatedAt")
       VALUES ($1, '{"notifications":{"reminderTime":"21:30","channels":{"mistakes_due":{"push":true}}}}', 1, 1290, now())`,
      [l.id],
    );
    const sat = new Date("2027-03-27T21:00:00Z");
    // The Berlin test above ran p10-dst at the same instant: when the database already held London 21:30 members (rows
    // of other files or of an earlier run), it planned this run without `l`, and the planner keeps an existing run.
    await env.owner.query(`DELETE FROM ${env.schema}.jobs WHERE kind = 'NOTIFY_REMINDERS' AND "dedupeKey" LIKE 'rem:2027-03-28:%'`);
    const clock = new FakeClock(sat.getTime());
    await p10Dst.run!({ db: env.db, clock, log: silentLogger, metrics: new Metrics({ workerId: "t", bootId: "1", version: "0", profile: "sf18-v1" }, clock.now()), signal: new AbortController().signal, now: sat, evalCache: null, evalCacheMaxBytes: 0 });
    const [planned] = await q<{ at: string; users: string[]; minute: number }>(
      `SELECT to_char("runAt", 'YYYY-MM-DD"T"HH24:MI') AS at, payload->'users' AS users, (payload->>'minute')::int AS minute
         FROM ${env.schema}.jobs WHERE kind = 'NOTIFY_REMINDERS' AND "dedupeKey" = 'rem:2027-03-28:1290:dst1230'`,
    );
    assert.ok(planned, "the scoped run is planned");
    assert.equal(planned.at, "2027-03-28T20:30");
    assert.equal(planned.minute, 1290);
    assert.ok(planned.users.includes(l.id), `the London member ${l.id} is in its scope ${JSON.stringify(planned.users)}`);
    const [stored] = await q<{ r: number }>(`SELECT "reminderUtcMinute" AS r FROM user_settings WHERE "userId" = $1`, [l.id]);
    assert.equal(stored!.r, 1290, "Saturday's 21:30 GMT occurrence keeps the stored minute");

    // A scoped run of `member`'s minute that names only the London member reads nobody; naming `member` reads it.
    const minute = (await q<{ m: number }>(`SELECT "reminderUtcMinute" AS m FROM user_settings WHERE "userId" = $1`, [member.id]))[0]!.m;
    const handler = notifyRemindersHandler({ settings }, { transport: new DryRunTransport(), push: new WebPushSender({ vapid: settings.vapid!, pushClickSecret: CLICK, appEnv: "test" }), scopeUserIds: [member.id, l.id] });
    const day = new Date().toISOString().slice(0, 10);
    const other = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day, minute, users: [l.id] }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(other.ctx), "done");
    assert.equal((await jobOutcome(env, other.jobId)).result!.candidates, 0);
    const own = await jobContext(env, "NOTIFY_REMINDERS", { v: 1, day, minute, users: [member.id] }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(own.ctx), "done");
    assert.equal((await jobOutcome(env, own.jobId)).result!.candidates, 1);
  });

  it("weekly: the run's counts are the member's ISO week in game_players (one digest when there was activity)", async () => {
    const tz = (await q<{ tz: string }>(`SELECT "timeZone" AS tz FROM users WHERE id = $1`, [member.id]))[0]!.tz;
    const now = new Date();
    const { start } = weekBounds(now, tz);
    const [week] = await q<{ games: number }>(
      `SELECT count(*)::int AS games FROM game_players WHERE "userId" = $1 AND "endedAt" >= $2::timestamptz AT TIME ZONE 'UTC' AND "endedAt" < $3::timestamptz AT TIME ZONE 'UTC'`,
      [member.id, start.toISOString(), now.toISOString()],
    );
    const handler = notifyWeeklyHandler({ settings }, { transport: new DryRunTransport(), push: null, scopeUserIds: [member.id] });
    const { ctx, jobId } = await jobContext(env, "NOTIFY_WEEKLY", { v: 1, timeZone: tz, isoWeek: "2026-W49" }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await handler.run(ctx), "done");
    const result = (await jobOutcome(env, jobId)).result!;
    assert.equal(result.members, 1);
    const [n] = await q<{ data: { games: number } | null }>(`SELECT data FROM notifications WHERE "userId" = $1 AND kind = 'WEEKLY_PROGRESS'`, [member.id]);
    if (week!.games > 0) {
      assert.equal(result.inserted, 1);
      assert.equal(n?.data?.games, week!.games);
    } else {
      assert.equal(result.inserted, 0, "a week without games or training sends nothing");
    }
  });
});
