// EXPORT_BUILD against a real Postgres and the local S3 fake (phase-10 plan §8.13, §12.4 `export-build.test.ts`; build
// plan WP5 acceptance "the export ZIP has the 8 entries, built from p10-profile's real rows into the S3 fake; games.pgn
// replays; memory stays bounded; export:ready fires"):
//   - the member is written by @repo/db's `writeP10Persona(…, "p10-profile")`: real CC0 online games, P3's legend
//     games and Chess.com fixture games through the real importer mapper, two of them graded by this file's own worker
//     (ENGINE=fake) and their mistakes extracted. The coach thread and the training attempt are inserted here as the
//     web's P7/P5 writers would (no worker-side writer exists for those two tables);
//   - the handler streams the ZIP into the fake (R2_PRIVATE_BUCKET, `exports/{ref}/{exportRef}.zip`); the test reads the
//     central directory itself: exactly the 8 EXPORT_ENTRIES; every game of games.pgn replays with chess.js to
//     `games.fen`; no address, token or provider id anywhere in the archive; the row READY with `expiresAt` 7 days on,
//     the `export_ready` ACCOUNT email row and its drain, `export:ready` to the member's room; a duplicate run skips;
//   - 2,000 games (the member's real games' moves, copied) stream with the heap growing less than 64 MB;
//   - the account deleted while the archive streams (verify-1 C2): the purge's `exports/<ref>/` listing ran while the
//     upload was in flight and found nothing; the handler then finds the row gone and deletes the archive itself, and
//     the same when the deletion commits between that check and the READY batch (the FK on the notification fails);
//   - failures: an R2 outage retries after 15 s with the row back to QUEUED; the last attempt ends FAILED with
//     `export_failed`; no R2 configured → FAILED + `export_failed`, never retried; no row → skipped.
// Runs as replay_worker when TEST_WORKER_DATABASE_URL is set (needs P10-WP5's grant patch). Skipped without
// TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Chess } from "chess.js";
import { EXPORT_ENTRIES } from "@repo/contracts/http/account";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { PrismaClient } from "@repo/db";
import { writeP10Persona } from "@repo/db/seed/p10-personas";
import { bootWorker, type RunningWorker } from "../../boot";
import { loadEnv, parseAccountSettings, type AccountSettings } from "../../config/env";
import { silentLogger } from "../../obs/log";
import { realClock } from "../../scheduler/clock";
import { RecordingEmitter } from "../../socket/emit";
import { RecordingProductEvents } from "../../obs/posthog";
import { jobContext, jobOutcome, setupP10Int } from "../../testing/p10";
import { makeUser, run, skipInt, TEST_URL, WORKER_URL, type IntEnv, type TestUser, createdUserIds } from "../../testing/pg";
import { deletePrefix, r2Client } from "../../r2/client";
import type { Statement } from "../../db/client";
import { stmt } from "../../db/client";
import { startS3Fake, type S3Fake } from "../../testing/s3-fake";
import { readZip, splitPgnGames } from "../../testing/zip";
import { exportBuildHandler, exportKey, isForeignKeyViolation } from "./export-build";

const k = () => randomBytes(32).toString("base64");
const SLOT = 12;
const DAY_MS = 86_400_000;

describe("EXPORT_BUILD (Postgres + S3 fake)", { skip: skipInt }, () => {
  let env: IntEnv;
  let worker: RunningWorker | null = null;
  let db: PrismaClient;
  let fake: S3Fake;
  let member: TestUser & { email: string };
  let bulk: TestUser;
  let settings: AccountSettings;
  const ring = `wk:${k()},webwk:${k()},ws:${k()}`;
  const web = parseKeyRing(ring);
  let exportSeq = 0;

  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;
  const newRef = () => `cx${run}${String(++exportSeq).padStart(3, "0")}`.padEnd(25, "0").slice(0, 25);

  async function queueExport(u: TestUser): Promise<string> {
    const ref = newRef();
    await env.owner.query(`INSERT INTO data_export_jobs ("referenceId", "userId", status, "requestedAt") VALUES ($1, $2, 'QUEUED', now())`, [ref, u.id]);
    return ref;
  }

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
    const body = JSON.stringify({ v: 1, reason: "test", runAt: new Date().toISOString() });
    const res = await fetch(`http://127.0.0.1:${worker!.port}/internal/analysis/kick`, {
      method: "POST",
      headers: { ...signInternal({ keys: web, kid: "webwk", method: "POST", path: "/internal/analysis/kick", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    return res.status === 202;
  }

  async function workerIdle(ms = 90_000): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      const [r] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE status IN ('QUEUED', 'RUNNING') AND kind IN ('ANALYZE_GAME', 'EXTRACT_MISTAKES')`);
      if (r!.n === 0) return;
      if (Date.now() > end) throw new Error(`${r!.n} worker job(s) still open`);
      await new Promise((res) => setTimeout(res, 100));
    }
  }

  async function runExport(u: TestUser, ref: string, opts: { pageSize?: number; settingsOverride?: AccountSettings; attempts?: number } = {}) {
    const emitter = new RecordingEmitter();
    const { ctx, jobId, telemetry } = await jobContext(env, "EXPORT_BUILD", { v: 1, userId: u.id, exportRef: ref }, { clock: realClock(), emitter });
    if (opts.attempts) {
      ctx.job.attempts = opts.attempts;
      await env.owner.query(`UPDATE ${env.schema}.jobs SET attempts = $2 WHERE id = $1`, [jobId, opts.attempts]);
    }
    const events = new RecordingProductEvents();
    const handler = exportBuildHandler({ settings: opts.settingsOverride ?? settings, events }, opts.pageSize ? { pageSize: opts.pageSize } : {});
    const outcome = await handler.run(ctx);
    return { outcome, jobId, emitter, telemetry, events };
  }

  const exportRow = async (ref: string) =>
    (
      await q<{ status: string; r2Key: string | null; bytes: number | null; counts: Record<string, number> | null; error: string | null; readyMs: number | null; expiresMs: number | null }>(
        `SELECT status::text AS status, "r2Key", bytes, counts, error, (extract(epoch FROM "readyAt") * 1000)::float8 AS "readyMs",
                (extract(epoch FROM "expiresAt") * 1000)::float8 AS "expiresMs"
           FROM data_export_jobs WHERE "referenceId" = $1`,
        [ref],
      )
    )[0]!;

  before(async () => {
    env = await setupP10Int("p10export");
    // coach.json reads the public coach tables (P7's private copies in testing/pg are for its housekeeping tests).
    await env.owner.query(`DROP TABLE ${env.schema}.coach_messages, ${env.schema}.coach_threads`);
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    fake = await startS3Fake();
    settings = parseAccountSettings(
      {
        R2_ACCOUNT_ID: "fakeaccount",
        R2_ACCESS_KEY_ID: fake.accessKeyId,
        R2_SECRET_ACCESS_KEY: fake.secretAccessKey,
        R2_BUCKET: "media",
        R2_PRIVATE_BUCKET: "private",
        R2_ENDPOINT: fake.url,
        WEB_APP_URL: "https://dev.replay.test",
      },
      "test",
    );
    const a = await makeUser(env.owner, "p10export");
    member = { ...a, email: (await q<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [a.id]))[0]!.email };
    bulk = await makeUser(env.owner, "p10bulk");
    await env.owner.query(
      `UPDATE users SET plan = 'player', "planInterval" = 'month', "subscriptionId" = 'p10exp_' || id, "subscriptionStatus" = 'active',
              "currentPeriodEnd" = now() + interval '30 days', "subscriptionUpdatedAt" = now(), onboarded = true WHERE id = $1`,
      [member.id],
    );
    worker = await bootWorker(
      loadEnv({
        APP_ENV: "test",
        IMPORT_PAUSED: "on",
        WORKER_DATABASE_URL: env.workerUrl,
        INTERNAL_API_SECRET: ring,
        ENGINE: "fake",
        WORKER_ID: "int-p10exp",
        PORT: "0",
        EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-p10exp-")), "evals.sqlite"),
      }),
      // FIX-1 (verify-1 tests-quality 8): this file's drains take only this file's members' notifications.
      { log: silentLogger, notifyScopeUserIds: createdUserIds },
    );
    await writeP10Persona(db, member.email, "p10-profile", { slot: SLOT, kick, pollMs: 100, timeoutMs: 180_000 });
    await workerIdle();
    // A coach conversation and a training review, as P7's and P5's web writers leave them.
    const [card] = await q<{ id: string }>(`SELECT id::text AS id FROM training_cards WHERE "userId" = $1 ORDER BY id LIMIT 1`, [member.id]);
    if (card) {
      await env.owner.query(
        `INSERT INTO training_attempts ("clientAttemptId", "userId", "cardId", deck, kind, theme, solved, "firstTry", "timeMs", grade, "reviewedAt")
         SELECT $1, $2, c.id, c.deck, c.kind, c.theme, true, true, 8400, 'GOOD', now() FROM training_cards c WHERE c.id = $3`,
        [randomUUID(), member.id, card.id],
      );
    }
    const [game] = await q<{ id: string }>(`SELECT "gameId"::text AS id FROM game_players WHERE "userId" = $1 ORDER BY "gameId" LIMIT 1`, [member.id]);
    const [thread] = await q<{ id: string }>(
      `INSERT INTO coach_threads ("referenceId", "userId", kind, "subjectKey", "gameId", "lastMessageAt")
       VALUES ($1, $2, 'GAME', $3, $4, now()) RETURNING id::text AS id`,
      [`cct${run}`.padEnd(25, "0").slice(0, 25), member.id, `g${game!.id}`, game!.id],
    );
    await env.owner.query(
      `INSERT INTO coach_messages ("referenceId", "threadId", "userId", role, kind, text, status)
       VALUES ($1, $3, $4, 'USER', 'TYPED', 'Why was 14... Nf6 a mistake?', 'COMPLETE'),
              ($2, $3, $4, 'COACH', 'TYPED', 'It left the e5 pawn without a defender.', 'COMPLETE')`,
      [`ccm${run}a`.padEnd(25, "0").slice(0, 25), `ccm${run}b`.padEnd(25, "0").slice(0, 25), thread!.id, member.id],
    );
  });

  after(async () => {
    await worker?.shutdown();
    await fake?.close();
    await db?.$disconnect();
    await env?.close();
  });

  it("builds the 8-entry ZIP from the persona's real rows; games.pgn replays to games.fen; READY, email, export:ready", async () => {
    const ref = await queueExport(member);
    const { outcome, jobId, emitter, events } = await runExport(member, ref, { pageSize: 5 });
    assert.equal(outcome, "done");
    const job = await jobOutcome(env, jobId);
    assert.equal(job.status, "DONE");
    // Plan §10.1: `data_export_ready {games, bytes}` once, as the member (a registered shape: nothing refused).
    assert.deepEqual(events.refused, []);
    assert.deepEqual(events.events.map((e) => [e.event, e.distinctId]), [["data_export_ready", member.ref]]);

    const row = await exportRow(ref);
    assert.equal(row.status, "READY");
    assert.equal(row.r2Key, exportKey(member.ref, ref));
    assert.equal(row.expiresMs! - row.readyMs!, 7 * DAY_MS);
    const stored = fake.objects.get(`private/${row.r2Key}`);
    assert.ok(stored, "the archive is in the private bucket");
    assert.equal(stored.contentType, "application/zip");
    assert.equal(row.bytes, stored.body.length);
    assert.equal(events.events[0]!.props.bytes, row.bytes, "the event carries the archive size");
    assert.equal(events.events[0]!.props.games, row.counts?.games);

    const entries = readZip(stored.body);
    assert.deepEqual(entries.map((e) => e.name), [...EXPORT_ENTRIES]);
    assert.equal(entries.find((e) => e.name === "games.pgn")!.method, 0, "the PGN is stored");
    const text = (name: string) => entries.find((e) => e.name === name)!.data.toString("utf8");

    // games.pgn: one game per game_players row of the member, each replays to games.fen.
    const games = await q<{ ref: string; fen: string | null }>(
      `SELECT g."referenceId" AS ref, g.fen FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE gp."userId" = $1`,
      [member.id],
    );
    assert.ok(games.length >= 12, `persona games: ${games.length}`);
    const pgns = splitPgnGames(text("games.pgn"));
    assert.equal(pgns.length, games.length);
    assert.equal(row.counts?.games, games.length);
    const fenOf = new Map(games.map((g) => [g.ref, g.fen]));
    let compared = 0;
    for (const pgn of pgns) {
      const site = /\[Site "https:\/\/dev\.replay\.test\/review\/(c[a-z0-9]+)"\]/.exec(pgn);
      assert.ok(site, `Site tag: ${pgn.slice(0, 200)}`);
      const chess = new Chess();
      chess.loadPgn(pgn);
      const fen = fenOf.get(site[1]!);
      assert.notEqual(fen, undefined, `game ${site[1]} is the member's`);
      if (fen) {
        assert.equal(chess.fen(), fen, `final FEN of ${site[1]}`);
        compared++;
      }
    }
    assert.ok(compared >= 10, `games compared with games.fen: ${compared}`);

    const reviews = JSON.parse(text("reviews.json")) as { reviews: { game: string; moments: { judgement: string | null }[]; summary: string[] }[] };
    const graded = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE gp."userId" = $1 AND g."analysisStatus" = 'DONE'`,
      [member.id],
    );
    assert.equal(reviews.reviews.length, graded[0]!.n);
    assert.ok(reviews.reviews.length >= 2);
    assert.ok(reviews.reviews.every((r) => Array.isArray(r.summary) && r.summary.length > 0));
    const bank = JSON.parse(text("mistake-bank.json")) as { mistakes: { fen: string; bestMove: string; card: unknown; lastResults: unknown[] }[] };
    const [mistakes] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM mistakes WHERE "userId" = $1`, [member.id]);
    assert.equal(bank.mistakes.length, mistakes!.n);
    assert.ok(bank.mistakes.length > 0, "the worker extracted mistakes from the graded games");
    assert.ok(bank.mistakes.some((m) => m.lastResults.length === 1), "the reviewed card carries its last result");
    const history = JSON.parse(text("training-history.json")) as { reviews: { grade: string }[] };
    assert.deepEqual(history.reviews.map((r) => r.grade), ["good"]);
    const coach = JSON.parse(text("coach.json")) as { threads: { messages: { from: string; text: string }[] }[] };
    assert.deepEqual(
      coach.threads[0]!.messages.map((m) => m.from),
      ["you", "coach"],
    );
    // The coach text reached the archive only through export_coach_threads() while the export was RUNNING: now that it
    // is READY the function returns nothing, and the worker's role still cannot read the text columns (P7, m7.int).
    assert.deepEqual(await env.db.query(stmt(`SELECT id FROM export_coach_threads($1::bigint, 0, 100)`, [member.id])), []);
    if (WORKER_URL !== TEST_URL) {
      await assert.rejects(env.db.query(stmt(`SELECT text FROM coach_messages LIMIT 1`)), (e: { code?: string }) => e.code === "42501");
    }
    const profile = JSON.parse(text("profile.json")) as Record<string, unknown> & { linkedAccounts: { provider: string; username: string }[]; membership: { status: string } };
    assert.equal(profile.username, `p10a_${SLOT}`);
    assert.equal(profile.membership.status, "active");
    assert.ok(profile.linkedAccounts.length >= 1 && profile.linkedAccounts.every((l) => l.username && Object.keys(l).length === 3));
    const settingsJson = JSON.parse(text("settings.json")) as { preferences: unknown };
    assert.ok(settingsJson.preferences !== undefined);
    assert.match(text("README.txt"), /games\.pgn/);

    // No address, token, provider id or card data anywhere.
    const all = entries.map((e) => e.data.toString("utf8")).join("\n");
    assert.ok(!all.includes(member.email), "no email address");
    assert.ok(!/tokenEnc|verifyCode|subscriptionId|billingCustomerId|p10exp_/i.test(all), "no token, provider id or customer id");

    // The email row (the web's ACCOUNT shape), its drain, and the socket frame.
    const [mail] = await q<{ kind: string; emailStatus: string; pushStatus: string; data: { template: string; expiresOn: string } }>(
      `SELECT kind::text AS kind, "emailStatus"::text AS "emailStatus", "pushStatus"::text AS "pushStatus", data FROM notifications WHERE "dedupeKey" = $1`,
      [`account:export_ready:${ref}`],
    );
    assert.deepEqual([mail!.kind, mail!.emailStatus, mail!.pushStatus, mail!.data.template], ["ACCOUNT", "PENDING", "SKIPPED", "export_ready"]);
    assert.match(mail!.data.expiresOn, /^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
    const drains = await q(`SELECT 1 FROM ${env.schema}.jobs WHERE kind = 'NOTIFY_DISPATCH' AND status = 'QUEUED'`);
    assert.ok(drains.length >= 1, "a NOTIFY_DISPATCH drain row");
    assert.equal(emitter.sent.length, 1);
    assert.equal(emitter.sent[0]!.event, "export:ready");
    assert.deepEqual(emitter.sent[0]!.userRefs, [member.ref]);
    assert.deepEqual(emitter.sent[0]!.data, { v: 1, jobRef: ref, expiresAt: new Date(row.expiresMs!).toISOString() });

    // A duplicate run of the same export changes nothing.
    const again = await runExport(member, ref);
    assert.deepEqual((await jobOutcome(env, again.jobId)).result, { skipped: "already_ready" });
    assert.equal(again.emitter.sent.length, 0);
  });

  it("streams 2,000 games with the heap growing less than 64 MB", async (t) => {
    const [source] = await q<{ moves: string; fen: string; startingFen: string }>(
      `SELECT g.moves, g.fen, g."startingFen" FROM game_players gp JOIN games g ON g.id = gp."gameId"
        WHERE gp."userId" = $1 AND g.source = 'REPLAY' AND g.mode = 'ONLINE' AND length(g.moves) > 200 ORDER BY g.id LIMIT 1`,
      [member.id],
    );
    assert.ok(source, "a real online game to copy");
    await env.owner.query(
      `WITH g AS (
         INSERT INTO games ("referenceId", "creatorId", status, "startingFen", "initialTimeSeconds", "incrementSeconds",
                            "creatorTimeRemaining", "opponentTimeRemaining", "expiresAt", "updatedAt", mode, "whitePlayerId",
                            moves, fen, "plyCount", "whiteName", "blackName", outcome, "completedAt", "startedAt")
         SELECT 'cb' || $1 || lpad(i::text, 5, '0') || 'a', $2, 'COMPLETED', $3, 300, 3, 300, 300, now() + interval '1 day', now(), 'ONLINE', $2,
                $4, $5, 80, 'bulk_member', 'Opponent ' || i, 'WHITE', now(), now() - (i || ' minutes')::interval
           FROM generate_series(1, 2000) AS i
         RETURNING id)
       INSERT INTO game_players ("gameId", "userId", color, mode, "opponentName", "updatedAt")
       SELECT id, $2, 'w', 'ONLINE', 'Opponent', now() FROM g`,
      [run.slice(0, 10), bulk.id, source!.startingFen, source!.moves, source!.fen],
    );
    const ref = await queueExport(bulk);
    global.gc?.();
    const base = process.memoryUsage().heapUsed;
    let peak = base;
    const timer = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }, 10);
    let outcome: string;
    try {
      ({ outcome } = await runExport(bulk, ref));
    } finally {
      clearInterval(timer);
    }
    peak = Math.max(peak, process.memoryUsage().heapUsed);
    assert.equal(outcome, "done");
    const row = await exportRow(ref);
    assert.equal(row.status, "READY");
    assert.equal(row.counts?.games, 2000);
    const pgn = readZip(fake.objects.get(`private/${row.r2Key}`)!.body).find((e) => e.name === "games.pgn")!.data.toString("utf8");
    const games = splitPgnGames(pgn);
    assert.equal(games.length, 2000);
    const last = new Chess();
    last.loadPgn(games[1999]!);
    assert.equal(last.fen(), source!.fen);
    const growthMb = (peak - base) / 1024 / 1024;
    t.diagnostic(`heap growth ${growthMb.toFixed(1)} MB for 2,000 games, ${row.bytes} bytes zipped`);
    assert.ok(growthMb < 64, `heap grew ${growthMb.toFixed(1)} MB`);
  });

  it("an R2 outage retries after 15 s with the row QUEUED; the last attempt ends FAILED with export_failed", async () => {
    const ref = await queueExport(member);
    fake.failNext("put", 50, 503);
    fake.failNext("create", 50, 503);
    try {
      const first = await runExport(member, ref);
      assert.equal(first.outcome, "failed");
      const [job] = await q<{ status: string; inSec: number; lastError: string }>(
        `SELECT status::text AS status, extract(epoch FROM ("runAt" - (now() AT TIME ZONE 'UTC')))::float8 AS "inSec", "lastError"
           FROM ${env.schema}.jobs WHERE id = $1`,
        [first.jobId],
      );
      assert.equal(job!.status, "QUEUED");
      assert.ok(job!.inSec > 10 && job!.inSec <= 15.5, `retry in ${job!.inSec} s`);
      assert.match(job!.lastError, /^internal: r2 upload failed/);
      assert.equal((await exportRow(ref)).status, "QUEUED");
      assert.equal(first.telemetry.exceptions.length, 1);

      const last = await runExport(member, ref, { attempts: 3 });
      assert.equal(last.outcome, "failed");
      assert.equal((await jobOutcome(env, last.jobId)).status, "FAILED");
      const row = await exportRow(ref);
      assert.equal(row.status, "FAILED");
      const mails = await q(`SELECT 1 FROM notifications WHERE "dedupeKey" = $1 AND kind = 'ACCOUNT' AND "emailStatus" = 'PENDING'`, [`account:export_failed:${ref}`]);
      assert.equal(mails.length, 1);
      assert.equal(last.emitter.sent.length, 0);
    } finally {
      fake.failNext("put", 0);
      fake.failNext("create", 0);
    }
  });

  // The member's account is deleted at `when` of the build: right after RUNNING is written (the upload then streams
  // while the purge lists an empty prefix), or right before the READY batch (the deletion commits between the
  // handler's re-check and its batch: the notification's FK fails; the purge that follows would find the archive, so it
  // is not run here, which leaves the handler's own discard as the only thing that can delete it). The deletion is the
  // cascade the web's deletion transaction runs (DELETE FROM users); the purge's r2_delete is the real deletePrefix.
  for (const when of ["during_upload", "before_ready"] as const) {
    it(`an account deleted ${when.replace("_", " ")} leaves no archive behind (the purge's listing ran too early)`, async () => {
      const doomed = await makeUser(env.owner, `p10xd${when === "during_upload" ? "u" : "r"}`);
      const ref = await queueExport(doomed);
      const prefix = `exports/${doomed.ref}/`;
      let purgeSaw: number | null = null;
      const emitter = new RecordingEmitter();
      const { ctx, jobId } = await jobContext(env, "EXPORT_BUILD", { v: 1, userId: doomed.id, exportRef: ref }, { clock: realClock(), emitter });
      const realDb = ctx.db;
      const deleteAccount = async () => {
        await env.owner.query(`DELETE FROM users WHERE id = $1`, [doomed.id]);
        if (when !== "during_upload") return;
        purgeSaw = fake.keys("private", prefix).length;
        await deletePrefix(r2Client(settings.r2!), "private", prefix);
      };
      const wrapped = Object.create(realDb) as typeof realDb;
      wrapped.batch = async (statements: Statement[]) => {
        const text = statements.map((s) => s.text).join("\n");
        if (when === "before_ready" && text.includes("'READY'")) await deleteAccount();
        const out = await realDb.batch(statements);
        if (when === "during_upload" && text.includes("SET status = 'RUNNING'")) await deleteAccount();
        return out;
      };
      ctx.db = wrapped;
      const outcome = await exportBuildHandler({ settings, events: new RecordingProductEvents() }).run(ctx);
      assert.equal(outcome, "done");
      if (when === "during_upload") assert.equal(purgeSaw, 0, "the purge listed the prefix before the archive existed");
      assert.deepEqual(fake.keys("private", prefix), [], "no archive of the deleted member is left");
      assert.deepEqual((await jobOutcome(env, jobId)).result, { skipped: "deleted_during_build" });
      assert.equal((await q(`SELECT 1 FROM data_export_jobs WHERE "referenceId" = $1`, [ref])).length, 0);
      assert.equal(emitter.sent.length, 0);
    });
  }

  it("isForeignKeyViolation knows Postgres 23503 only", () => {
    assert.equal(isForeignKeyViolation({ code: "23503" }), true);
    assert.equal(isForeignKeyViolation({ code: "23505" }), false);
    assert.equal(isForeignKeyViolation(new Error("x")), false);
  });

  it("without R2 the row fails at once with export_failed; an unknown export is skipped", async () => {
    const ref = await queueExport(member);
    const none = await runExport(member, ref, { settingsOverride: { ...settings, r2: null } });
    assert.equal(none.outcome, "done");
    assert.deepEqual((await jobOutcome(env, none.jobId)).result, { skipped: "not_configured" });
    assert.equal((await exportRow(ref)).status, "FAILED");
    assert.equal((await q(`SELECT 1 FROM notifications WHERE "dedupeKey" = $1`, [`account:export_failed:${ref}`])).length, 1);

    const missing = await runExport(member, newRef());
    assert.deepEqual((await jobOutcome(env, missing.jobId)).result, { skipped: "no_export" });
  });
});
