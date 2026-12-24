// The BACKUP job end to end (phase-13 plan §7.6, §8.6, §12.1 `pgdump.int.test.ts`) on a real Postgres 17 and the
// local S3 fake (R2 is an outside party; interface check N29), with the real pg_dump / pg_restore (through the
// BACKUP_PG_DUMP_CMD / BACKUP_PG_RESTORE_CMD wrappers: locally `docker exec … rc-p13-dev-pg pg_dump`, N30):
//
//   - a scheduled Sunday run dumps the int database as `replay_backup` (TEST_BACKUP_DATABASE_URL): the daily object
//     decrypts with the test identity, its sha256 matches, `pg_restore --list` of the plaintext shows a TABLE DATA
//     entry for every public table, the metadata keys are present, the Sunday weekly copy exists, no tmp object and no
//     open multipart upload is left; the final batch wrote `backup.completed` (§7.6 meta), the next day's row and DONE;
//     Sentry check-ins `worker-backup` in_progress → ok;
//   - a second run of the same day reuses the stored copy (the bucket lock forbids an overwrite) and its final batch's
//     next-day insert is a no-op (one row per dedupe key);
//   - a short TOC (pg_dump told to skip one table's data) fails the attempt: QUEUED again in 15 min, `backup.failed`
//     with stage `toc`, nothing stored, the next day's row still there, check-ins in_progress → error; the last attempt
//     is FAILED;
//   - an upload error in the middle of a multipart upload (an 8 MB incompressible table in a scratch database) aborts
//     it: AbortMultipartUpload sent, no upload left open, nothing stored;
//   - a scheduled row with BACKUP_ENABLED off ends DONE `skipped: "disabled"` without a dump; a manual row runs under
//     the dev prefix and plans no next row.
// The worker's statements run as replay_worker when TEST_WORKER_DATABASE_URL is set (its jobs table private). Skipped
// without TEST_DATABASE_URL / TEST_BACKUP_DATABASE_URL, or when the dump command is not on PATH.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import pg from "pg";
import { parseBackupSettings, type BackupSettings } from "../config/env";
import { backupHandler, BACKUP_MONITOR } from "../jobs/backup";
import { realClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { jobContext, jobOutcome } from "../testing/p10";
import { run, setupInt, TEST_URL, type IntEnv } from "../testing/pg";
import { startS3Fake, type S3Fake } from "../testing/s3-fake";
import { dailyKey, weeklyKey } from "./keys";
import { META, missingTables, onPath, parseToc, pgDumpVersion, pgEnvFromUrl, baseChildEnv } from "./pgdump";

// Test-only names (ci.yml / the harness' p10db export them), never a build input.
// eslint-disable-next-line turbo/no-undeclared-env-vars
const BACKUP_URL = process.env.TEST_BACKUP_DATABASE_URL;
/** The harness' psql wrapper names the container; pg_dump / pg_restore run through the same `docker exec`. */
// eslint-disable-next-line turbo/no-undeclared-env-vars
const fromPsql = (tool: string) => process.env.LAUNCH_PSQL?.replace(/\bpsql$/, tool);
const DUMP_CMD = process.env.BACKUP_PG_DUMP_CMD ?? fromPsql("pg_dump") ?? "pg_dump";
const RESTORE_CMD = process.env.BACKUP_PG_RESTORE_CMD ?? fromPsql("pg_restore") ?? "pg_restore";
const skip = !TEST_URL
  ? "TEST_DATABASE_URL not set"
  : !BACKUP_URL
    ? "TEST_BACKUP_DATABASE_URL not set (role replay_backup)"
    : !onPath(DUMP_CMD.split(/\s+/)[0]!)
      ? "no pg_dump (or docker) on PATH"
      : false;

const BUCKET = "replay-backups-test";
const SUNDAY = "2027-01-03"; // ISO week 2026-W53
const PART = 5 * 1024 * 1024;

/** pg_restore --list of a plaintext dump, through the restore wrapper. */
function restoreList(plain: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const [cmd, ...args] = RESTORE_CMD.split(/\s+/);
    const p = spawn(cmd!, [...args, "--list"], { env: baseChildEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (s: string) => (out += s));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`pg_restore --list exited ${String(code)}`))));
    p.stdin.on("error", () => undefined);
    p.stdin.end(plain);
  });
}

describe("BACKUP job (Postgres 17 + pg_dump + age + S3 fake)", { skip }, () => {
  let env: IntEnv;
  let s3: S3Fake;
  let identity: string;
  let recipient: string;
  let owner: pg.Pool;
  const prefix = `neon/test-${run}`.toLowerCase();
  const scratchDb = `p13e2_bk_${run}`.toLowerCase();

  const settingsFor = (over: Record<string, string> = {}): BackupSettings =>
    parseBackupSettings(
      {
        BACKUP_ENABLED: "true",
        BACKUP_PREFIX: prefix,
        BACKUP_DATABASE_URL: BACKUP_URL!,
        BACKUP_AGE_RECIPIENT: recipient,
        BACKUP_PG_DUMP_CMD: DUMP_CMD,
        BACKUP_PG_RESTORE_CMD: RESTORE_CMD,
        R2_BACKUP_BUCKET: BUCKET,
        R2_BACKUP_ACCESS_KEY_ID: s3.accessKeyId,
        R2_BACKUP_SECRET_ACCESS_KEY: s3.secretAccessKey,
        R2_BACKUP_ENDPOINT: s3.url,
        ...over,
      },
      "test",
    );
  const handler = (settings: BackupSettings) => backupHandler({ settings, pipeline: { prefixArgv: [], partBytes: PART } });
  const ctxFor = async (payload: { v: 1; day: string; manual?: true }, attempts = 1) => {
    const c = await jobContext(env, "BACKUP", payload, { clock: realClock(), emitter: new RecordingEmitter() });
    c.ctx.job.maxAttempts = 4;
    c.ctx.job.attempts = attempts;
    await env.owner.query(`UPDATE ${env.schema}.jobs SET "maxAttempts" = 4, attempts = $2 WHERE id = $1`, [c.jobId, attempts]);
    return c;
  };
  const audits = async (action: string, day: string) =>
    (
      await env.owner.query<{ meta: Record<string, unknown>; actorKind: string; category: string }>(
        `SELECT meta, "actorKind"::text AS "actorKind", category::text AS category FROM audit_logs
          WHERE action = $1 AND "targetId" = $2 AND meta->>'key' LIKE $3 ORDER BY id`,
        [action, day, `${prefix}/%`],
      )
    ).rows;
  const job = async (id: string) =>
    (
      await env.owner.query<{ status: string; attempts: number; lastError: string | null; dueInSec: number; result: Record<string, unknown> | null }>(
        `SELECT status::text AS status, attempts, "lastError", extract(epoch FROM "runAt" - (now() AT TIME ZONE 'UTC'))::float8 AS "dueInSec", result
           FROM ${env.schema}.jobs WHERE id = $1`,
        [id],
      )
    ).rows[0]!;
  const nextRows = async (day: string) =>
    (await env.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${env.schema}.jobs WHERE "dedupeKey" = $1`, [`backup:${day}`])).rows[0]!.n;
  const decrypt = async (body: Buffer) => {
    const d = new Decrypter();
    d.addIdentity(identity);
    return Buffer.from(await d.decrypt(new Uint8Array(body)));
  };

  before(async () => {
    env = await setupInt("p13backup");
    owner = new pg.Pool({ connectionString: TEST_URL, max: 2 });
    // pg_dump refuses a newer server ("aborting because of server version mismatch", exit 1). Said once here, with the
    // versions, instead of every test failing on `pg_dump exited 1` (CI run 51594844270: the runner image's pg_dump
    // 16 against the postgres:17 service; ci.yml installs postgresql-client-17 for this suite).
    const dumpLine = await pgDumpVersion(DUMP_CMD.split(/\s+/), baseChildEnv());
    const dumpMajor = Number(/\b(\d+)(?:\.\d+)*\b/.exec(dumpLine.replace(/^.*?\)\s*/, ""))?.[1]);
    const serverNum = Number((await owner.query<{ v: string }>("SELECT current_setting('server_version_num') AS v")).rows[0]!.v);
    const serverMajor = Math.floor(serverNum / 10_000);
    assert.ok(dumpMajor >= serverMajor, `${dumpLine} cannot dump a PostgreSQL ${serverMajor} server: install postgresql-client-${serverMajor} (ci.yml does)`);
    s3 = await startS3Fake();
    identity = await generateX25519Identity();
    recipient = await identityToRecipient(identity);
  });
  // A fault the SDK did not consume (the multipart case arms more than it retries) must not reach the next test.
  afterEach(() => s3?.clearFailures());
  after(async () => {
    await s3?.close();
    await owner?.query(`DROP DATABASE IF EXISTS ${scratchDb}`).catch(() => undefined);
    await owner?.end();
    await env?.close();
  });

  it("a Sunday run stores a decryptable, complete dump with its metadata and the weekly copy; DONE, audit, next row, check-ins", async () => {
    const { ctx, jobId, telemetry } = await ctxFor({ v: 1, day: SUNDAY });
    const ran = await handler(settingsFor()).run(ctx);
    assert.equal(ran, "done", (await job(jobId)).lastError ?? "");

    const key = dailyKey(prefix, SUNDAY);
    const weekly = weeklyKey(prefix, new Date(`${SUNDAY}T12:00:00Z`));
    assert.equal(weekly, `${prefix}/weekly/2026-W53.dump.age`);
    assert.deepEqual(s3.keys(BUCKET, `${prefix}/`), [key, weekly].sort(), "the daily and weekly copies, no tmp object");
    assert.equal(s3.openUploads, 0);
    const stored = s3.objects.get(`${BUCKET}/${key}`)!;
    assert.deepEqual(Object.keys(stored.metadata ?? {}).sort(), Object.values(META).sort());
    assert.equal(stored.metadata![META.jobId], jobId);
    assert.equal(stored.metadata![META.sha256], createHash("sha256").update(stored.body).digest("hex"));
    assert.equal(Number(stored.metadata![META.cipherBytes]), stored.body.length);
    assert.match(stored.metadata![META.schemaHead]!, /^\d{14}_/);
    assert.match(stored.metadata![META.pgDumpVersion]!, /pg_dump \(PostgreSQL\) 17/);
    assert.deepEqual(s3.objects.get(`${BUCKET}/${weekly}`)!.body, stored.body, "the weekly copy is the daily object");

    const plain = await decrypt(stored.body);
    assert.equal(plain.length, Number(stored.metadata![META.plainBytes]));
    assert.equal(plain.subarray(0, 5).toString("latin1"), "PGDMP", "a pg_dump custom-format archive");
    const toc = parseToc(await restoreList(plain));
    const tables = (
      await owner.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`,
      )
    ).rows.map((r) => r.relname);
    assert.ok(tables.length >= 50, `${tables.length} public tables`);
    assert.deepEqual(missingTables(toc, tables), [], "every public table has its TABLE DATA entry");
    assert.equal(toc.entries, Number(stored.metadata![META.tocEntries]));
    const users = (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`)).rows[0]!.n;
    assert.ok(users > 0 && toc.tableData.has("public.users"), "the real rows of the int database are in it");

    const outcome = await jobOutcome(env, jobId);
    assert.equal(outcome.status, "DONE");
    assert.equal(outcome.result?.key, key);
    const [row, ...more] = await audits("backup.completed", SUNDAY);
    assert.deepEqual(more, []);
    assert.equal(row?.category, "SYSTEM");
    assert.equal(row?.actorKind, "WORKER");
    for (const k of ["key", "plainBytes", "cipherBytes", "sha256", "tocEntries", "schemaHead", "durationMs", "backupsTotalBytes"]) {
      assert.ok(row?.meta[k] !== undefined && row.meta[k] !== null, `meta.${k}`);
    }
    assert.equal(row?.meta.key, key);
    assert.equal(row?.meta.sha256, stored.metadata![META.sha256]);
    assert.equal(row?.meta.backupsTotalBytes, stored.body.length * 2, "daily + weekly under the prefix");
    assert.equal(row?.meta.weeklyKey, weekly);
    assert.equal(row?.meta.suspectShrink, false);
    assert.equal(await nextRows("2027-01-04"), 1, "the next day's row");
    assert.deepEqual(telemetry.checkIns, [
      { monitor: BACKUP_MONITOR, status: "in_progress" },
      { monitor: BACKUP_MONITOR, status: "ok" },
    ]);
  });

  it("a second run of the day reuses the stored copy; the next-day insert is a no-op", async () => {
    const before = s3.objects.get(`${BUCKET}/${dailyKey(prefix, SUNDAY)}`)!.body;
    const putsBefore = s3.log.filter((l) => l.startsWith("put ") || l.startsWith("create ")).length;
    const { ctx, jobId } = await ctxFor({ v: 1, day: SUNDAY });
    assert.equal(await handler(settingsFor()).run(ctx), "done");
    assert.equal((await jobOutcome(env, jobId)).status, "DONE");
    assert.equal(s3.log.filter((l) => l.startsWith("put ") || l.startsWith("create ")).length, putsBefore, "no new upload");
    assert.deepEqual(s3.objects.get(`${BUCKET}/${dailyKey(prefix, SUNDAY)}`)!.body, before);
    assert.equal(await nextRows("2027-01-04"), 1, "ON CONFLICT (\"dedupeKey\") DO NOTHING");
    const rows = await audits("backup.completed", SUNDAY);
    assert.equal(rows.length, 2);
    assert.equal(rows[1]?.meta.reused, true);
  });

  it("a short TOC fails the attempt: retried in 15 min, backup.failed, nothing stored, next row kept; the last attempt is FAILED", async () => {
    const day = "2027-01-05";
    const short = settingsFor({ BACKUP_PG_DUMP_CMD: `${DUMP_CMD} --exclude-table-data=public.users` });
    const { ctx, jobId, telemetry } = await ctxFor({ v: 1, day });
    assert.equal(await handler(short).run(ctx), "failed");
    const j = await job(jobId);
    assert.equal(j.status, "QUEUED");
    assert.ok(j.dueInSec > 880 && j.dueInSec <= 900, `retry in ${j.dueInSec} s`);
    assert.match(j.lastError ?? "", /^internal: backup toc: 1 of \d+ tables have no TABLE DATA entry$/);
    assert.equal(s3.keys(BUCKET, `${prefix}/daily/${day}`).length, 0);
    assert.deepEqual(s3.keys(BUCKET, `${prefix}/tmp/`), [], "nothing partial");
    assert.equal(s3.openUploads, 0);
    assert.equal(await nextRows("2027-01-06"), 1, "one bad night does not stop the schedule");
    assert.deepEqual(telemetry.checkIns.map((c) => c.status), ["in_progress", "error"]);
    const failed = (
      await env.owner.query<{ meta: Record<string, unknown> }>(
        `SELECT meta FROM audit_logs WHERE action = 'backup.failed' AND "targetId" = $1 AND at > now() - interval '10 minutes' ORDER BY id DESC LIMIT 1`,
        [day],
      )
    ).rows[0];
    assert.deepEqual(
      { stage: failed?.meta.stage, attempt: failed?.meta.attempt, retriesLeft: failed?.meta.retriesLeft, terminal: failed?.meta.terminal },
      { stage: "toc", attempt: 1, retriesLeft: 3, terminal: false },
    );

    const last = await ctxFor({ v: 1, day }, 4);
    assert.equal(await handler(short).run(last.ctx), "failed");
    assert.equal((await job(last.jobId)).status, "FAILED");
  });

  it("an upload error in a multipart upload aborts it: nothing stored, no upload left open", async () => {
    await owner.query(`CREATE DATABASE ${scratchDb}`);
    const scratchUrl = new URL(TEST_URL!);
    scratchUrl.pathname = `/${scratchDb}`;
    const scratch = new pg.Client({ connectionString: scratchUrl.toString() });
    await scratch.connect();
    try {
      await scratch.query(`CREATE TABLE blobs (id int PRIMARY KEY, b bytea NOT NULL)`);
      for (let i = 0; i < 8; i++) await scratch.query(`INSERT INTO blobs VALUES ($1, $2)`, [i, randomBytes(1024 * 1024)]);
    } finally {
      await scratch.end();
    }
    const day = "2027-01-07";
    s3.failNext("part", 20, 500); // more than the SDK's own retries (maxAttempts 3 per part)
    const { ctx, jobId } = await ctxFor({ v: 1, day });
    // the scratch database is the owner's (replay_backup has no grants there); APP_ENV=test allows it
    assert.equal(await handler(settingsFor({ BACKUP_DATABASE_URL: scratchUrl.toString() })).run(ctx), "failed");
    assert.ok(s3.log.some((l) => l.startsWith(`abort ${BUCKET}/${prefix}/tmp/${jobId}-1.dump.age`)), "AbortMultipartUpload sent");
    assert.equal(s3.openUploads, 0);
    assert.deepEqual(s3.keys(BUCKET, `${prefix}/daily/${day}`), []);
    assert.deepEqual(s3.keys(BUCKET, `${prefix}/tmp/`), []);
    assert.match((await job(jobId)).lastError ?? "", /^internal: backup upload: /);
  });

  it("retention under the bucket lock: a late-written copy is not selected, a refused delete is a warning, the backup is DONE", async () => {
    const DAY_MS = 86_400_000;
    const ago = (n: number) => new Date(Date.now() - n * DAY_MS);
    const keyOf = (n: number) => dailyKey(prefix, ago(n).toISOString().slice(0, 10));
    const plant = (key: string, written: Date) => s3.objects.set(`${BUCKET}/${key}`, { body: Buffer.from("old copy"), contentType: "application/octet-stream", lastModified: written });
    // The owner's lock is longer than the job assumes (30 d): a 20-day-old copy is selected and refused.
    s3.lockFor(`${prefix}/daily/`, 30 * DAY_MS);
    const late = keyOf(25); // day D-25, written 3 days ago by a late run: locked from its creation, not selected
    const locked = keyOf(20); // selected (20 > 14 days), refused by the 30-day lock
    const old = keyOf(40); // selected and deleted
    plant(late, ago(3));
    plant(locked, ago(20));
    plant(old, ago(40));
    const day = "2027-01-11";
    const { ctx, jobId } = await ctxFor({ v: 1, day });
    assert.equal(await handler(settingsFor()).run(ctx), "done", (await job(jobId)).lastError ?? "");
    assert.equal((await jobOutcome(env, jobId)).status, "DONE");
    const left = s3.keys(BUCKET, `${prefix}/daily/`);
    assert.ok(left.includes(late), "the late copy is kept (its lock runs from its creation)");
    assert.ok(left.includes(locked), "the refused delete leaves the object");
    assert.ok(!left.includes(old), "the other eligible delete still happened");
    assert.ok(s3.log.some((l) => l.startsWith(`delete ${BUCKET}/${locked}`) && l.endsWith("403")), "the delete was asked and refused");
    assert.ok(!s3.log.some((l) => l.startsWith(`delete ${BUCKET}/${late}`)), "the late copy's delete was never asked");
    const [row] = await audits("backup.completed", day);
    assert.equal(row?.meta.retentionRefused, 1);
    assert.equal(row?.meta.deleted, 1);
    assert.equal(await nextRows("2027-01-12"), 1, "tomorrow's row is planned");
  });

  it("BACKUP_ENABLED off: a scheduled row is skipped without a dump; a manual row runs under the prefix and plans nothing", async () => {
    const off = settingsFor({ BACKUP_ENABLED: "false" });
    const listsBefore = s3.log.length;
    const sched = await ctxFor({ v: 1, day: "2027-01-08" });
    assert.equal(await handler(off).run(sched.ctx), "done");
    assert.deepEqual((await jobOutcome(env, sched.jobId)).result, { skipped: "disabled", day: "2027-01-08" });
    assert.equal(s3.log.length, listsBefore, "no R2 call");
    assert.deepEqual(sched.telemetry.checkIns, []);

    const manual = await ctxFor({ v: 1, day: "2027-01-08", manual: true });
    const ran = await handler(off).run(manual.ctx);
    assert.equal(ran, "done", (await job(manual.jobId)).lastError ?? "");
    const daily = s3.keys(BUCKET, `${prefix}/daily/`).filter((k) => k.includes("-manual-"));
    assert.equal(daily.length, 1);
    assert.equal(await nextRows("2027-01-09"), 0, "a manual run plans no next row");
    assert.deepEqual(manual.telemetry.checkIns, [], "no cron monitor for a manual run");
    const plain = await decrypt(s3.objects.get(`${BUCKET}/${daily[0]}`)!.body);
    assert.equal(plain.subarray(0, 5).toString("latin1"), "PGDMP");
    assert.equal(pgEnvFromUrl(BACKUP_URL!).PGUSER, "replay_backup");
  });
});
